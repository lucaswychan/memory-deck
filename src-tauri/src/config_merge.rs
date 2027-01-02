use anyhow::{Context, Result};
use serde_json::{Map as JsonMap, Value as JsonValue};
use std::collections::BTreeMap;
use toml_edit::{Array, DocumentMut, Item, Table, Value as TomlValue};

#[derive(Debug, Clone)]
pub struct McpEntryPayload {
    pub server_id: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    pub entry_style: String, // "standard" | "opencode"
    pub remote_url: Option<String>,
    pub bearer_token: Option<String>,
    /// Native remote HTTP format per client:
    /// "url" | "server_url" | "http_url" | "type_http" | "opencode_remote" | "codex_toml" | "hermes_yaml" | "stdio_proxy"
    pub remote_style: String,
}

/// Strip `//` line comments and `/* ... */` block comments from JSONC while respecting quoted strings.
pub fn strip_jsonc_comments(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    let mut in_str = false;
    let mut escape = false;

    while i < chars.len() {
        let c = chars[i];
        if in_str {
            out.push(c);
            if escape {
                escape = false;
            } else if c == '\\' {
                escape = true;
            } else if c == '"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        if c == '"' {
            in_str = true;
            out.push(c);
            i += 1;
            continue;
        }
        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
            i += 2;
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i = (i + 2).min(chars.len());
            continue;
        }
        out.push(c);
        i += 1;
    }
    out
}

/// Surgical JSON / JSONC tree merge preserving all sibling keys and existing MCP servers.
pub fn merge_json_mcp(
    existing_raw: &str,
    root_key: &str,
    payload: &McpEntryPayload,
    is_jsonc: bool,
) -> Result<String> {
    let trimmed = existing_raw.trim();
    let mut root_val: JsonValue = if trimmed.is_empty() {
        JsonValue::Object(JsonMap::new())
    } else {
        let clean = if is_jsonc {
            strip_jsonc_comments(trimmed)
        } else {
            trimmed.to_string()
        };
        serde_json::from_str(&clean).with_context(|| "Failed to parse existing JSON/JSONC config")?
    };

    let root_obj = root_val
        .as_object_mut()
        .with_context(|| "Root JSON value must be an object")?;

    // Support nested JSON paths using `/` (e.g., "mcp/servers" for OpenClaw) while keeping
    // literal dotted keys (e.g., "amp.mcpServers" for Sourcegraph Amp) as a single object key.
    let key_segments: Vec<&str> = root_key.split('/').filter(|s| !s.is_empty()).collect();
    if key_segments.is_empty() {
        anyhow::bail!("MCP JSON root_key cannot be empty");
    }
    let mut cur_obj = root_obj;
    for seg in key_segments {
        let entry = cur_obj
            .entry(seg.to_string())
            .or_insert_with(|| JsonValue::Object(JsonMap::new()));
        if !entry.is_object() {
            *entry = JsonValue::Object(JsonMap::new());
        }
        cur_obj = entry.as_object_mut().unwrap();
    }
    let servers_obj = cur_obj;

    let use_native_remote = payload
        .remote_url
        .as_deref()
        .map(|u| !u.trim().is_empty())
        .unwrap_or(false)
        && payload.remote_style != "stdio_proxy";

    let server_val = if use_native_remote {
        let url = payload.remote_url.as_deref().unwrap_or("").trim().to_string();
        let mut obj = JsonMap::new();
        let mut headers = JsonMap::new();
        if let Some(tok) = payload.bearer_token.as_deref().filter(|t| !t.trim().is_empty()) {
            headers.insert(
                "Authorization".to_string(),
                JsonValue::String(format!("Bearer {}", tok.trim())),
            );
        }
        match payload.remote_style.as_str() {
            "server_url" => {
                obj.insert("serverUrl".to_string(), JsonValue::String(url));
            }
            "http_url" => {
                obj.insert("httpUrl".to_string(), JsonValue::String(url));
            }
            "type_http" => {
                obj.insert("type".to_string(), JsonValue::String("http".to_string()));
                obj.insert("url".to_string(), JsonValue::String(url));
            }
            "opencode_remote" => {
                obj.insert("type".to_string(), JsonValue::String("remote".to_string()));
                obj.insert("url".to_string(), JsonValue::String(url));
                obj.insert("enabled".to_string(), JsonValue::Bool(true));
            }
            _ => {
                obj.insert("url".to_string(), JsonValue::String(url));
            }
        }
        if !headers.is_empty() {
            obj.insert("headers".to_string(), JsonValue::Object(headers));
        }
        JsonValue::Object(obj)
    } else if payload.entry_style == "opencode" {
        let mut cmd_arr = vec![JsonValue::String(payload.command.clone())];
        for a in &payload.args {
            cmd_arr.push(JsonValue::String(a.clone()));
        }
        let mut env_obj = JsonMap::new();
        for (k, v) in &payload.env {
            env_obj.insert(k.clone(), JsonValue::String(v.clone()));
        }
        let mut obj = JsonMap::new();
        obj.insert("type".to_string(), JsonValue::String("local".to_string()));
        obj.insert("command".to_string(), JsonValue::Array(cmd_arr));
        if !env_obj.is_empty() {
            obj.insert("environment".to_string(), JsonValue::Object(env_obj));
        }
        obj.insert("enabled".to_string(), JsonValue::Bool(true));
        JsonValue::Object(obj)
    } else {
        let mut obj = JsonMap::new();
        obj.insert(
            "command".to_string(),
            JsonValue::String(payload.command.clone()),
        );
        obj.insert(
            "args".to_string(),
            JsonValue::Array(
                payload
                    .args
                    .iter()
                    .map(|a| JsonValue::String(a.clone()))
                    .collect(),
            ),
        );
        if !payload.env.is_empty() {
            let mut env_obj = JsonMap::new();
            for (k, v) in &payload.env {
                env_obj.insert(k.clone(), JsonValue::String(v.clone()));
            }
            obj.insert("env".to_string(), JsonValue::Object(env_obj));
        }
        JsonValue::Object(obj)
    };

    servers_obj.insert(payload.server_id.clone(), server_val);
    let formatted = serde_json::to_string_pretty(&root_val)?;
    Ok(format!("{formatted}\n"))
}

/// Surgical CST/AST TOML merge via `toml_edit`, preserving comments, ordering, and sibling servers.
pub fn merge_toml_mcp(
    existing_raw: &str,
    root_key: &str,
    payload: &McpEntryPayload,
) -> Result<String> {
    let mut doc: DocumentMut = if existing_raw.trim().is_empty() {
        DocumentMut::new()
    } else {
        existing_raw
            .parse::<DocumentMut>()
            .with_context(|| "Failed to parse existing TOML config")?
    };

    if !doc.contains_key(root_key) {
        let mut t = Table::new();
        t.set_implicit(true);
        doc[root_key] = Item::Table(t);
    }

    let servers_table = doc[root_key]
        .as_table_mut()
        .with_context(|| format!("TOML key '{root_key}' is not a table"))?;

    let mut entry_table = Table::new();
    let use_native_remote = payload
        .remote_url
        .as_deref()
        .map(|u| !u.trim().is_empty())
        .unwrap_or(false)
        && payload.remote_style != "stdio_proxy";

    if use_native_remote {
        let url = payload.remote_url.as_deref().unwrap_or("").trim().to_string();
        entry_table["url"] = toml_edit::value(url);
        if let Some(tok) = payload.bearer_token.as_deref().filter(|t| !t.trim().is_empty()) {
            let mut hdr_table = Table::new();
            hdr_table["Authorization"] = toml_edit::value(format!("Bearer {}", tok.trim()));
            let hdr_key = if payload.remote_style == "grok_toml" {
                "headers"
            } else {
                "http_headers"
            };
            entry_table[hdr_key] = Item::Table(hdr_table);
        }
    } else {
        entry_table["command"] = toml_edit::value(payload.command.clone());

        let mut arr = Array::new();
        for arg in &payload.args {
            arr.push(TomlValue::from(arg.as_str()));
        }
        entry_table["args"] = toml_edit::value(arr);

        if !payload.env.is_empty() {
            let mut env_table = Table::new();
            for (k, v) in &payload.env {
                env_table[k] = toml_edit::value(v.clone());
            }
            entry_table["env"] = Item::Table(env_table);
        }
    }

    servers_table[&payload.server_id] = Item::Table(entry_table);

    let out = doc.to_string();
    // Round-trip safety verification
    let _: DocumentMut = out
        .parse()
        .with_context(|| "Merged TOML failed validation")?;
    Ok(out)
}

fn yaml_quote(s: &str) -> String {
    let escaped = s.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{escaped}\"")
}

fn leading_spaces(line: &str) -> usize {
    line.bytes().take_while(|b| *b == b' ').count()
}

fn is_blank_or_comment(line: &str) -> bool {
    let t = line.trim();
    t.is_empty() || t.starts_with('#')
}

/// Find the line range `(header_idx, end_idx)` of a key block at a specific indentation level
/// within `[search_start, search_end)`.
fn find_yaml_block(
    lines: &[String],
    search_start: usize,
    search_end: usize,
    indent: usize,
    key: &str,
) -> Option<(usize, usize)> {
    let prefix = format!("{}{}:", " ".repeat(indent), key);
    let mut header_idx = None;
    for idx in search_start..search_end {
        let line = &lines[idx];
        if is_blank_or_comment(line) {
            continue;
        }
        let sp = leading_spaces(line);
        if sp < indent {
            break;
        }
        if sp == indent && line.starts_with(&prefix) {
            let rest = &line[prefix.len()..];
            if rest.is_empty()
                || rest.starts_with(' ')
                || rest.starts_with('\t')
                || rest.starts_with('#')
            {
                header_idx = Some(idx);
                break;
            }
        }
    }

    let start = header_idx?;
    let mut end = start + 1;
    while end < search_end {
        let line = &lines[end];
        if is_blank_or_comment(line) {
            end += 1;
            continue;
        }
        if leading_spaces(line) <= indent {
            break;
        }
        end += 1;
    }
    // Trim trailing blank lines from the block range so insertions stay tight inside the block
    while end > start + 1 && lines[end - 1].trim().is_empty() {
        end -= 1;
    }
    Some((start, end))
}

fn verify_yaml_preservation(before_raw: &str, after_raw: &str) -> Result<serde_yaml::Value> {
    let after_val: serde_yaml::Value = serde_yaml::from_str(after_raw)
        .with_context(|| "Merged YAML failed serde_yaml validation")?;

    if !before_raw.trim().is_empty() {
        let before_val: serde_yaml::Value = serde_yaml::from_str(before_raw)
            .with_context(|| "Original YAML could not be parsed")?;
        if let (Some(bmap), Some(amap)) = (before_val.as_mapping(), after_val.as_mapping()) {
            for (k, _) in bmap {
                if !amap.contains_key(k) {
                    anyhow::bail!(
                        "YAML safety guard tripped: top-level key {:?} was lost during merge",
                        k
                    );
                }
            }
        }
    }
    Ok(after_val)
}

/// Non-destructively inject `value` into a nested YAML string list (e.g. `skills.external_dirs`)
/// while preserving all comments, formatting, and sibling keys (such as Hermes bundled skills config).
pub fn inject_yaml_array_path(
    existing_raw: &str,
    dotted_path: &str,
    value: &str,
) -> Result<String> {
    let parts: Vec<&str> = dotted_path.split('.').filter(|p| !p.is_empty()).collect();
    if parts.len() != 2 {
        anyhow::bail!(
            "yaml_array_inject currently expects a 2-level path like 'skills.external_dirs', got '{dotted_path}'"
        );
    }
    let (parent_key, list_key) = (parts[0], parts[1]);

    // Check idempotency via parsed YAML first
    if !existing_raw.trim().is_empty() {
        let parsed: serde_yaml::Value =
            serde_yaml::from_str(existing_raw).with_context(|| "Existing YAML is invalid")?;
        if let Some(seq) = parsed
            .get(parent_key)
            .and_then(|p| p.get(list_key))
            .and_then(|v| v.as_sequence())
        {
            if seq.iter().any(|item| item.as_str() == Some(value)) {
                return Ok(existing_raw.to_string());
            }
        }
    }

    let mut lines: Vec<String> = if existing_raw.is_empty() {
        Vec::new()
    } else {
        existing_raw.lines().map(|l| l.to_string()).collect()
    };

    let item_line = format!("    - {}", yaml_quote(value));

    if let Some((p_start, p_end)) = find_yaml_block(&lines, 0, lines.len(), 0, parent_key) {
        // Check if parent line had inline empty map like `skills: {}`
        if lines[p_start].trim() == format!("{parent_key}: {{}}") {
            lines[p_start] = format!("{parent_key}:");
        }
        if let Some((l_start, l_end)) = find_yaml_block(&lines, p_start + 1, p_end, 2, list_key) {
            let trimmed_header = lines[l_start].trim();
            if trimmed_header == format!("{list_key}: []") {
                lines[l_start] = format!("  {list_key}:");
                lines.insert(l_start + 1, item_line);
            } else if let Some(rest) = trimmed_header
                .strip_prefix(&format!("{list_key}:"))
                .map(|r| r.trim())
                .filter(|r| r.starts_with('[') && r.ends_with(']'))
            {
                // Convert inline flow array `[a, b]` to block sequence cleanly
                let parsed: serde_yaml::Value = serde_yaml::from_str(rest)?;
                let mut new_lines = vec![format!("  {list_key}:")];
                if let Some(seq) = parsed.as_sequence() {
                    for el in seq {
                        if let Some(s) = el.as_str() {
                            new_lines.push(format!("    - {}", yaml_quote(s)));
                        }
                    }
                }
                new_lines.push(item_line);
                lines.splice(l_start..l_start + 1, new_lines);
            } else {
                lines.insert(l_end, item_line);
            }
        } else {
            lines.insert(p_end, item_line);
            lines.insert(p_end, format!("  {list_key}:"));
        }
    } else {
        if !lines.is_empty() && !lines.last().unwrap().trim().is_empty() {
            lines.push(String::new());
        }
        lines.push(format!("{parent_key}:"));
        lines.push(format!("  {list_key}:"));
        lines.push(item_line);
    }

    let result = format!("{}\n", lines.join("\n"));
    let parsed = verify_yaml_preservation(existing_raw, &result)?;
    let has_val = parsed
        .get(parent_key)
        .and_then(|p| p.get(list_key))
        .and_then(|v| v.as_sequence())
        .map(|seq| seq.iter().any(|item| item.as_str() == Some(value)))
        .unwrap_or(false);
    if !has_val {
        anyhow::bail!("YAML array injection verification failed for {dotted_path}");
    }
    Ok(result)
}

/// Comment-preserving surgical YAML MCP server merge (e.g. `~/.hermes/config.yaml` -> `mcp_servers`).
pub fn merge_yaml_mcp(
    existing_raw: &str,
    root_key: &str,
    payload: &McpEntryPayload,
) -> Result<String> {
    // Capture sibling MCP server names before merge so we can assert none are lost
    let mut existing_siblings: Vec<String> = Vec::new();
    if !existing_raw.trim().is_empty() {
        let parsed: serde_yaml::Value =
            serde_yaml::from_str(existing_raw).with_context(|| "Existing YAML is invalid")?;
        if let Some(map) = parsed.get(root_key).and_then(|m| m.as_mapping()) {
            for (k, _) in map {
                if let Some(s) = k.as_str() {
                    if s != payload.server_id {
                        existing_siblings.push(s.to_string());
                    }
                }
            }
        }
    }

    let use_native_remote = payload
        .remote_url
        .as_deref()
        .map(|u| !u.trim().is_empty())
        .unwrap_or(false)
        && payload.remote_style != "stdio_proxy";

    let mut entry_lines = vec![format!("  {}:", payload.server_id)];
    if payload.entry_style == "goose" {
        entry_lines.push("    enabled: true".to_string());
        entry_lines.push(format!("    name: {}", yaml_quote(&payload.server_id)));
        if use_native_remote {
            let url = payload.remote_url.as_deref().unwrap_or("").trim();
            entry_lines.push("    type: streamable_http".to_string());
            entry_lines.push(format!("    uri: {}", yaml_quote(url)));
            if let Some(tok) = payload.bearer_token.as_deref().filter(|t| !t.trim().is_empty()) {
                entry_lines.push("    headers:".to_string());
                entry_lines.push(format!(
                    "      Authorization: {}",
                    yaml_quote(&format!("Bearer {}", tok.trim()))
                ));
            }
        } else {
            entry_lines.push("    type: stdio".to_string());
            entry_lines.push(format!("    cmd: {}", yaml_quote(&payload.command)));
            if !payload.args.is_empty() {
                entry_lines.push("    args:".to_string());
                for arg in &payload.args {
                    entry_lines.push(format!("      - {}", yaml_quote(arg)));
                }
            }
            if !payload.env.is_empty() {
                entry_lines.push("    envs:".to_string());
                for (k, v) in &payload.env {
                    entry_lines.push(format!("      {k}: {}", yaml_quote(v)));
                }
            }
        }
    } else if use_native_remote {
        let url = payload.remote_url.as_deref().unwrap_or("").trim();
        entry_lines.push(format!("    url: {}", yaml_quote(url)));
        if let Some(tok) = payload.bearer_token.as_deref().filter(|t| !t.trim().is_empty()) {
            entry_lines.push("    headers:".to_string());
            entry_lines.push(format!(
                "      Authorization: {}",
                yaml_quote(&format!("Bearer {}", tok.trim()))
            ));
        }
    } else {
        entry_lines.push(format!("    command: {}", yaml_quote(&payload.command)));
        if !payload.args.is_empty() {
            entry_lines.push("    args:".to_string());
            for arg in &payload.args {
                entry_lines.push(format!("      - {}", yaml_quote(arg)));
            }
        }
        if !payload.env.is_empty() {
            entry_lines.push("    env:".to_string());
            for (k, v) in &payload.env {
                entry_lines.push(format!("      {k}: {}", yaml_quote(v)));
            }
        }
    }

    let mut lines: Vec<String> = if existing_raw.is_empty() {
        Vec::new()
    } else {
        existing_raw.lines().map(|l| l.to_string()).collect()
    };

    if let Some((r_start, r_end)) = find_yaml_block(&lines, 0, lines.len(), 0, root_key) {
        if lines[r_start].trim() == format!("{root_key}: {{}}") {
            lines[r_start] = format!("{root_key}:");
        }
        if let Some((s_start, s_end)) =
            find_yaml_block(&lines, r_start + 1, r_end, 2, &payload.server_id)
        {
            lines.splice(s_start..s_end, entry_lines);
        } else {
            lines.splice(r_end..r_end, entry_lines);
        }
    } else {
        if !lines.is_empty() && !lines.last().unwrap().trim().is_empty() {
            lines.push(String::new());
        }
        lines.push(format!("{root_key}:"));
        lines.extend(entry_lines);
    }

    let result = format!("{}\n", lines.join("\n"));
    let parsed = verify_yaml_preservation(existing_raw, &result)?;

    // Verify all existing sibling MCP servers survived AND our new server is present
    let map = parsed
        .get(root_key)
        .and_then(|v| v.as_mapping())
        .with_context(|| format!("Merged YAML missing '{root_key}' mapping"))?;
    for sib in &existing_siblings {
        if !map.contains_key(serde_yaml::Value::String(sib.clone())) {
            anyhow::bail!("YAML safety guard tripped: sibling MCP server '{sib}' was lost");
        }
    }
    if !map.contains_key(serde_yaml::Value::String(payload.server_id.clone())) {
        anyhow::bail!(
            "Merged YAML missing newly inserted MCP server '{}'",
            payload.server_id
        );
    }
    Ok(result)
}

/// Check whether a config file currently contains `server_id` under `root_key` with a valid absolute command.
pub fn inspect_mcp_entry(
    raw: &str,
    format: &str,
    root_key: &str,
    server_id: &str,
) -> Option<(String, Vec<String>)> {
    if raw.trim().is_empty() {
        return None;
    }
    match format {
        "json" | "jsonc" => {
            let clean = if format == "jsonc" {
                strip_jsonc_comments(raw)
            } else {
                raw.to_string()
            };
            let v: JsonValue = serde_json::from_str(&clean).ok()?;
            let mut container = &v;
            for seg in root_key.split('/').filter(|s| !s.is_empty()) {
                container = container.get(seg)?;
            }
            let entry = container.get(server_id)?;
            // Native remote HTTP entry (`url`, `serverUrl`, or `httpUrl`)
            for key in ["url", "serverUrl", "httpUrl"] {
                if let Some(u) = entry.get(key).and_then(|c| c.as_str()) {
                    if !u.trim().is_empty() {
                        return Some((u.trim().to_string(), vec!["remote".to_string()]));
                    }
                }
            }
            if let Some(cmd) = entry.get("command").and_then(|c| c.as_str()) {
                let args = entry
                    .get("args")
                    .and_then(|a| a.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|x| x.as_str().map(|s| s.to_string()))
                            .collect()
                    })
                    .unwrap_or_default();
                return Some((cmd.to_string(), args));
            }
            // OpenCode style: command is an array
            if let Some(arr) = entry.get("command").and_then(|c| c.as_array()) {
                let strs: Vec<String> = arr
                    .iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect();
                if let Some((first, rest)) = strs.split_first() {
                    return Some((first.clone(), rest.to_vec()));
                }
            }
            None
        }
        "toml" => {
            let doc: DocumentMut = raw.parse().ok()?;
            let entry = doc.get(root_key)?.as_table()?.get(server_id)?.as_table()?;
            if let Some(u) = entry.get("url").and_then(|v| v.as_str()) {
                if !u.trim().is_empty() {
                    return Some((u.trim().to_string(), vec!["remote".to_string()]));
                }
            }
            let cmd = entry.get("command")?.as_str()?.to_string();
            let args = entry
                .get("args")
                .and_then(|a| a.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            Some((cmd, args))
        }
        "yaml" => {
            let v: serde_yaml::Value = serde_yaml::from_str(raw).ok()?;
            let entry = v.get(root_key)?.get(server_id)?;
            for key in ["url", "uri"] {
                if let Some(u) = entry.get(key).and_then(|v| v.as_str()) {
                    if !u.trim().is_empty() {
                        return Some((u.trim().to_string(), vec!["remote".to_string()]));
                    }
                }
            }
            let cmd = entry
                .get("command")
                .or_else(|| entry.get("cmd"))?
                .as_str()?
                .to_string();
            let args = entry
                .get("args")
                .and_then(|a| a.as_sequence())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            Some((cmd, args))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_payload(style: &str) -> McpEntryPayload {
        let mut env = BTreeMap::new();
        env.insert(
            "BASIC_MEMORY_CONFIG_DIR".to_string(),
            "/Users/test/.memorydeck/index".to_string(),
        );
        env.insert(
            "BASIC_MEMORY_ENSURE_FRONTMATTER_ON_SYNC".to_string(),
            "false".to_string(),
        );
        McpEntryPayload {
            server_id: "memorydeck-memory".to_string(),
            command: "/Users/test/.local/bin/uvx".to_string(),
            args: vec![
                "--from".to_string(),
                "basic-memory".to_string(),
                "basic-memory".to_string(),
                "mcp".to_string(),
                "--project".to_string(),
                "vault".to_string(),
            ],
            env,
            entry_style: style.to_string(),
            remote_url: None,
            bearer_token: None,
            remote_style: "stdio_proxy".to_string(),
        }
    }

    #[test]
    fn test_remote_http_merges_across_json_jsonc_toml_yaml() {
        let make_remote = |remote_style: &str| McpEntryPayload {
            server_id: "memorydeck-memory".to_string(),
            command: "/Users/test/.memorydeck/bin/memorydeck-mcp".to_string(),
            args: vec!["--remote".into(), "https://example.run.app/mcp".into()],
            env: BTreeMap::new(),
            entry_style: "standard".to_string(),
            remote_url: Some("https://example.run.app/mcp".to_string()),
            bearer_token: Some("mdk_test_token_12345".to_string()),
            remote_style: remote_style.to_string(),
        };

        // Antigravity (serverUrl)
        let agy = merge_json_mcp("{}", "mcpServers", &make_remote("server_url"), false).unwrap();
        let agy_v: JsonValue = serde_json::from_str(&agy).unwrap();
        assert_eq!(agy_v["mcpServers"]["memorydeck-memory"]["serverUrl"], "https://example.run.app/mcp");
        assert_eq!(agy_v["mcpServers"]["memorydeck-memory"]["headers"]["Authorization"], "Bearer mdk_test_token_12345");
        assert_eq!(inspect_mcp_entry(&agy, "json", "mcpServers", "memorydeck-memory").unwrap().0, "https://example.run.app/mcp");

        // Claude Code / VS Code (type: http + url)
        let cc = merge_json_mcp("{}", "mcpServers", &make_remote("type_http"), false).unwrap();
        let cc_v: JsonValue = serde_json::from_str(&cc).unwrap();
        assert_eq!(cc_v["mcpServers"]["memorydeck-memory"]["type"], "http");
        assert_eq!(cc_v["mcpServers"]["memorydeck-memory"]["url"], "https://example.run.app/mcp");

        // OpenCode (jsonc remote)
        let oc = merge_json_mcp("// comment\n{}", "mcp", &make_remote("opencode_remote"), true).unwrap();
        let oc_v: JsonValue = serde_json::from_str(&oc).unwrap();
        assert_eq!(oc_v["mcp"]["memorydeck-memory"]["type"], "remote");
        assert_eq!(oc_v["mcp"]["memorydeck-memory"]["enabled"], true);

        // Codex TOML (url + http_headers preserving comments & siblings)
        let codex_orig = "# Codex\n[mcp_servers.other]\ncommand = \"/bin/true\"\n";
        let codex = merge_toml_mcp(codex_orig, "mcp_servers", &make_remote("codex_toml")).unwrap();
        assert!(codex.contains("# Codex"));
        assert!(codex.contains("[mcp_servers.other]"));
        assert!(codex.contains("url = \"https://example.run.app/mcp\""));
        assert!(codex.contains("Authorization = \"Bearer mdk_test_token_12345\""));
        assert_eq!(inspect_mcp_entry(&codex, "toml", "mcp_servers", "memorydeck-memory").unwrap().0, "https://example.run.app/mcp");

        // Hermes YAML (url + headers preserving sibling Notion server)
        let hermes_orig = "mcp_servers:\n  notion:\n    url: https://mcp.notion.com/mcp\n";
        let hermes = merge_yaml_mcp(hermes_orig, "mcp_servers", &make_remote("hermes_yaml")).unwrap();
        let hv: serde_yaml::Value = serde_yaml::from_str(&hermes).unwrap();
        assert_eq!(hv["mcp_servers"]["notion"]["url"], "https://mcp.notion.com/mcp");
        assert_eq!(hv["mcp_servers"]["memorydeck-memory"]["url"], "https://example.run.app/mcp");
        assert_eq!(hv["mcp_servers"]["memorydeck-memory"]["headers"]["Authorization"], "Bearer mdk_test_token_12345");
        assert_eq!(inspect_mcp_entry(&hermes, "yaml", "mcp_servers", "memorydeck-memory").unwrap().0, "https://example.run.app/mcp");
    }

    #[test]
    fn test_json_merge_preserves_existing_servers_and_keys() {
        let orig = r#"{
  "numStartups": 42,
  "mcpServers": {
    "notion": {
      "url": "https://mcp.notion.com/mcp"
    }
  }
}"#;
        let merged = merge_json_mcp(orig, "mcpServers", &sample_payload("standard"), false).unwrap();
        let parsed: JsonValue = serde_json::from_str(&merged).unwrap();
        assert_eq!(parsed["numStartups"], 42);
        assert_eq!(
            parsed["mcpServers"]["notion"]["url"],
            "https://mcp.notion.com/mcp"
        );
        assert_eq!(
            parsed["mcpServers"]["memorydeck-memory"]["command"],
            "/Users/test/.local/bin/uvx"
        );
    }

    #[test]
    fn test_json_merge_handles_empty_zero_byte_file() {
        let merged = merge_json_mcp("", "mcpServers", &sample_payload("standard"), false).unwrap();
        let (cmd, args) =
            inspect_mcp_entry(&merged, "json", "mcpServers", "memorydeck-memory").unwrap();
        assert_eq!(cmd, "/Users/test/.local/bin/uvx");
        assert!(args.contains(&"basic-memory".to_string()));
    }

    #[test]
    fn test_jsonc_opencode_merge() {
        let orig = r#"{
  // OpenCode schema
  "$schema": "https://opencode.ai/config.json"
}"#;
        let merged = merge_json_mcp(orig, "mcp", &sample_payload("opencode"), true).unwrap();
        let (cmd, args) = inspect_mcp_entry(&merged, "jsonc", "mcp", "memorydeck-memory").unwrap();
        assert_eq!(cmd, "/Users/test/.local/bin/uvx");
        assert_eq!(args[0], "--from");
    }

    #[test]
    fn test_toml_merge_preserves_comments_and_sibling_servers() {
        let orig = r#"# User Codex Configuration
model = "gpt-5"

[mcp_servers.node_repl]
command = "/usr/local/bin/node"
args = ["repl.js"]

[projects."/Users/test/demo"]
trust_level = "trusted"
"#;
        let merged = merge_toml_mcp(orig, "mcp_servers", &sample_payload("standard")).unwrap();
        assert!(merged.contains("# User Codex Configuration"));
        assert!(merged.contains("[mcp_servers.node_repl]"));
        assert!(merged.contains("[projects.\"/Users/test/demo\"]"));
        let (cmd, _) =
            inspect_mcp_entry(&merged, "toml", "mcp_servers", "memorydeck-memory").unwrap();
        assert_eq!(cmd, "/Users/test/.local/bin/uvx");
    }

    #[test]
    fn test_yaml_hermes_skills_inject_and_mcp_merge_preserve_comments() {
        let orig = r#"# Hermes config
memory:
  memory_char_limit: 2200
  user_char_limit: 1375
skills:
  # keep bundled skills intact
  creation_nudge_interval: 15
mcp_servers:
  notion:
    url: https://mcp.notion.com/mcp
    tools:
      include:
        - notion-fetch
dashboard:
  enabled: true
"#;
        let step1 =
            inject_yaml_array_path(orig, "skills.external_dirs", "/Users/test/agent_memory/03_skills")
                .unwrap();
        // Idempotent second call
        let step1_again = inject_yaml_array_path(
            &step1,
            "skills.external_dirs",
            "/Users/test/agent_memory/03_skills",
        )
        .unwrap();
        assert_eq!(step1, step1_again);

        let step2 = merge_yaml_mcp(&step1, "mcp_servers", &sample_payload("standard")).unwrap();
        assert!(step2.contains("# Hermes config"));
        assert!(step2.contains("# keep bundled skills intact"));
        assert!(step2.contains("creation_nudge_interval: 15"));
        assert!(step2.contains("notion-fetch"));
        assert!(step2.contains("dashboard:"));

        // Re-running MCP merge updates in-place cleanly without duplication
        let step3 = merge_yaml_mcp(&step2, "mcp_servers", &sample_payload("standard")).unwrap();
        assert_eq!(step2, step3);

        let parsed: serde_yaml::Value = serde_yaml::from_str(&step3).unwrap();
        assert_eq!(parsed["skills"]["creation_nudge_interval"], 15);
        assert_eq!(
            parsed["skills"]["external_dirs"][0],
            "/Users/test/agent_memory/03_skills"
        );
        assert_eq!(
            parsed["mcp_servers"]["notion"]["url"],
            "https://mcp.notion.com/mcp"
        );
        assert_eq!(
            parsed["mcp_servers"]["memorydeck-memory"]["command"],
            "/Users/test/.local/bin/uvx"
        );
    }

    #[test]
    fn test_nested_json_path_openclaw_literal_dotted_amp_and_goose_yaml() {
        // 1. OpenClaw nested JSON path: `mcp/servers` -> {"mcp": {"servers": {"memorydeck-memory": ...}}}
        let openclaw_orig = r#"{
  "gateway": { "port": 18789 },
  "mcp": {
    "servers": {
      "context7": { "command": "npx", "args": ["-y", "context7-mcp"] }
    }
  }
}"#;
        let openclaw_merged =
            merge_json_mcp(openclaw_orig, "mcp/servers", &sample_payload("standard"), false)
                .unwrap();
        let oc_val: JsonValue = serde_json::from_str(&openclaw_merged).unwrap();
        assert_eq!(oc_val["gateway"]["port"], 18789);
        assert_eq!(oc_val["mcp"]["servers"]["context7"]["command"], "npx");
        assert_eq!(
            oc_val["mcp"]["servers"]["memorydeck-memory"]["command"],
            "/Users/test/.local/bin/uvx"
        );
        let (oc_cmd, _) =
            inspect_mcp_entry(&openclaw_merged, "json", "mcp/servers", "memorydeck-memory")
                .unwrap();
        assert_eq!(oc_cmd, "/Users/test/.local/bin/uvx");

        // 2. Amp literal dotted top-level JSON key: `amp.mcpServers`
        let amp_orig = r#"{ "amp.model": "sonnet" }"#;
        let amp_merged =
            merge_json_mcp(amp_orig, "amp.mcpServers", &sample_payload("standard"), false).unwrap();
        let amp_val: JsonValue = serde_json::from_str(&amp_merged).unwrap();
        assert_eq!(amp_val["amp.model"], "sonnet");
        assert_eq!(
            amp_val["amp.mcpServers"]["memorydeck-memory"]["command"],
            "/Users/test/.local/bin/uvx"
        );
        let (amp_cmd, _) =
            inspect_mcp_entry(&amp_merged, "json", "amp.mcpServers", "memorydeck-memory").unwrap();
        assert_eq!(amp_cmd, "/Users/test/.local/bin/uvx");

        // 3. Goose YAML `extensions` entry style (`cmd`, `type: stdio`, `enabled: true`, `envs`)
        let goose_orig = "# Goose config\nGOOSE_PROVIDER: anthropic\nextensions:\n  developer:\n    enabled: true\n    type: builtin\n";
        let goose_merged =
            merge_yaml_mcp(goose_orig, "extensions", &sample_payload("goose")).unwrap();
        assert!(goose_merged.contains("# Goose config"));
        assert!(goose_merged.contains("developer:"));
        let gv: serde_yaml::Value = serde_yaml::from_str(&goose_merged).unwrap();
        assert_eq!(gv["extensions"]["memorydeck-memory"]["type"], "stdio");
        assert_eq!(gv["extensions"]["memorydeck-memory"]["enabled"], true);
        assert_eq!(
            gv["extensions"]["memorydeck-memory"]["cmd"],
            "/Users/test/.local/bin/uvx"
        );
        let (g_cmd, g_args) =
            inspect_mcp_entry(&goose_merged, "yaml", "extensions", "memorydeck-memory").unwrap();
        assert_eq!(g_cmd, "/Users/test/.local/bin/uvx");
        assert!(g_args.contains(&"basic-memory".to_string()));
        // Idempotent second merge
        let goose_again =
            merge_yaml_mcp(&goose_merged, "extensions", &sample_payload("goose")).unwrap();
        assert_eq!(goose_merged, goose_again);
    }
}
