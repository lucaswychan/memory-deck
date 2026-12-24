//! Ultra-lightweight, zero-dependency blocking HTTP/1.1 client over `std::net::TcpStream`.
//! Replaces `reqwest` + `rustls` + `ring` + `hyper` + `tokio` (~60 crates) for local loopback calls
//! (Syncthing `:8384`, Ollama `:11434`, local MCP health `:7842`).

use anyhow::{Context, Result};
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;
use url::Url;

const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_BODY_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct LocalHttpResponse {
    pub status: u16,
    pub body: Vec<u8>,
}

impl LocalHttpResponse {
    pub fn is_success(&self) -> bool {
        (200..=299).contains(&self.status)
    }

    pub fn json<T: DeserializeOwned>(&self) -> Result<T> {
        serde_json::from_slice(&self.body).context("Failed to decode JSON response body")
    }
}

/// Strictly verify a URL targets local loopback (`127.0.0.1`, `localhost`, or `[::1]`).
pub fn is_loopback_http_url(raw: &str) -> bool {
    let Ok(parsed) = Url::parse(raw.trim()) else {
        return false;
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return false;
    }
    matches!(
        parsed.host_str(),
        Some("127.0.0.1") | Some("localhost") | Some("::1") | Some("[::1]")
    )
}

/// Execute a blocking HTTP/1.1 request cleanly with connect/read/write timeouts and chunked decoding.
pub fn request(
    method: &str,
    raw_url: &str,
    headers: &[(&str, &str)],
    json_body: Option<&Value>,
    timeout: Duration,
    loopback_only: bool,
) -> Result<LocalHttpResponse> {
    let parsed = Url::parse(raw_url.trim()).context("Invalid URL")?;
    if parsed.scheme() != "http" {
        anyhow::bail!("Only local http:// endpoints are supported (got {})", parsed.scheme());
    }
    if loopback_only && !is_loopback_http_url(raw_url) {
        anyhow::bail!("Refusing to send request to non-loopback host");
    }

    let host = parsed
        .host_str()
        .context("URL missing host")?;
    let port = parsed.port_or_known_default().unwrap_or(80);
    let addr_str = format!("{host}:{port}");
    let mut addrs: Vec<std::net::SocketAddr> = addr_str
        .to_socket_addrs()
        .with_context(|| format!("Failed to resolve {addr_str}"))?
        .collect();
    if addrs.is_empty() {
        anyhow::bail!("No socket address resolved for {addr_str}");
    }
    // Prefer IPv4 loopback (127.0.0.1) over IPv6 ([::1]) so macOS `localhost` works with IPv4-only daemons
    addrs.sort_by_key(|a| a.is_ipv6());

    let mut last_err = None;
    let mut stream_opt = None;
    for sock_addr in &addrs {
        match TcpStream::connect_timeout(sock_addr, timeout) {
            Ok(s) => {
                stream_opt = Some(s);
                break;
            }
            Err(e) => last_err = Some(e),
        }
    }
    let mut stream = stream_opt.ok_or_else(|| {
        anyhow::anyhow!(
            "Could not connect to {addr_str}: {}",
            last_err
                .map(|e| e.to_string())
                .unwrap_or_else(|| "connection failed".to_string())
        )
    })?;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));

    let mut path_and_query = parsed.path().to_string();
    if path_and_query.is_empty() {
        path_and_query.push('/');
    }
    if let Some(q) = parsed.query() {
        path_and_query.push('?');
        path_and_query.push_str(q);
    }

    let body_bytes = match json_body {
        Some(v) => serde_json::to_vec(v)?,
        None => Vec::new(),
    };

    let mut req_buf = String::with_capacity(256);
    req_buf.push_str(&format!("{method} {path_and_query} HTTP/1.1\r\n"));
    req_buf.push_str(&format!("Host: {host}:{port}\r\n"));
    req_buf.push_str("Connection: close\r\n");
    req_buf.push_str("Accept: application/json\r\n");
    for (k, v) in headers {
        if !k.contains(['\r', '\n']) && !v.contains(['\r', '\n']) {
            req_buf.push_str(&format!("{k}: {v}\r\n"));
        }
    }
    if !body_bytes.is_empty() || matches!(method, "POST" | "PUT") {
        req_buf.push_str("Content-Type: application/json\r\n");
        req_buf.push_str(&format!("Content-Length: {}\r\n", body_bytes.len()));
    }
    req_buf.push_str("\r\n");

    stream.write_all(req_buf.as_bytes())?;
    if !body_bytes.is_empty() {
        stream.write_all(&body_bytes)?;
    }
    stream.flush()?;

    let mut reader = BufReader::new(stream);
    let mut status_line = String::new();
    let n = reader.read_line(&mut status_line)?;
    if n == 0 {
        anyhow::bail!("Empty HTTP response from {addr_str}");
    }
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .context("Malformed HTTP status line")?;

    let mut content_length: Option<usize> = None;
    let mut is_chunked = false;
    let mut header_bytes = status_line.len();
    loop {
        let mut line = String::new();
        let read = reader.read_line(&mut line)?;
        if read == 0 {
            break;
        }
        header_bytes += read;
        if header_bytes > MAX_HEADER_BYTES {
            anyhow::bail!("HTTP response headers exceeded limit");
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            let kl = k.trim().to_ascii_lowercase();
            let vl = v.trim();
            if kl == "content-length" {
                content_length = vl.parse::<usize>().ok();
            } else if kl == "transfer-encoding" && vl.to_ascii_lowercase().contains("chunked") {
                is_chunked = true;
            }
        }
    }

    let no_body = method.eq_ignore_ascii_case("HEAD")
        || (100..=199).contains(&status)
        || status == 204
        || status == 304;

    let body = if no_body {
        Vec::new()
    } else if is_chunked {
        read_chunked_body(&mut reader)?
    } else if let Some(len) = content_length {
        let clamped = len.min(MAX_BODY_BYTES);
        let mut buf = vec![0u8; clamped];
        reader.read_exact(&mut buf)?;
        buf
    } else {
        let mut buf = Vec::new();
        reader.take(MAX_BODY_BYTES as u64).read_to_end(&mut buf)?;
        buf
    };

    Ok(LocalHttpResponse { status, body })
}

fn read_chunked_body<R: BufRead>(reader: &mut R) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    loop {
        let mut size_line = String::new();
        if reader.read_line(&mut size_line)? == 0 {
            break;
        }
        let hex_part = size_line.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(hex_part, 16)
            .with_context(|| format!("Invalid HTTP chunk size '{hex_part}'"))?;
        if size == 0 {
            // Drain any optional trailer headers until the terminating empty CRLF line
            loop {
                let mut trailer = String::new();
                let n = reader.read_line(&mut trailer)?;
                if n == 0 || trailer.trim_end_matches(['\r', '\n']).is_empty() {
                    break;
                }
            }
            break;
        }
        if size > MAX_BODY_BYTES || out.len().saturating_add(size) > MAX_BODY_BYTES {
            anyhow::bail!("Chunked HTTP response exceeded size limit");
        }
        let start = out.len();
        out.resize(start + size, 0);
        reader.read_exact(&mut out[start..])?;
        let mut crlf = [0u8; 2];
        let _ = reader.read_exact(&mut crlf);
    }
    Ok(out)
}

pub fn get_json(
    url: &str,
    headers: &[(&str, &str)],
    timeout: Duration,
    loopback_only: bool,
) -> Result<LocalHttpResponse> {
    request("GET", url, headers, None, timeout, loopback_only)
}

pub fn post_json(
    url: &str,
    headers: &[(&str, &str)],
    body: Option<&Value>,
    timeout: Duration,
    loopback_only: bool,
) -> Result<LocalHttpResponse> {
    request("POST", url, headers, body, timeout, loopback_only)
}

pub fn put_json(
    url: &str,
    headers: &[(&str, &str)],
    body: &Value,
    timeout: Duration,
    loopback_only: bool,
) -> Result<LocalHttpResponse> {
    request("PUT", url, headers, Some(body), timeout, loopback_only)
}

pub fn delete(
    url: &str,
    headers: &[(&str, &str)],
    timeout: Duration,
    loopback_only: bool,
) -> Result<LocalHttpResponse> {
    request("DELETE", url, headers, None, timeout, loopback_only)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn test_local_http_content_length_and_chunked() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();

        let server = thread::spawn(move || {
            // 1. Handle GET with X-API-Key -> Content-Length JSON
            if let Ok((mut s, _)) = listener.accept() {
                let mut buf = [0u8; 1024];
                let n = s.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                assert!(req.contains("X-API-Key: test-key"));
                let body = r#"{"ok":true,"n":42}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = s.write_all(resp.as_bytes());
            }
            // 2. Handle POST -> chunked JSON
            if let Ok((mut s, _)) = listener.accept() {
                let mut buf = [0u8; 1024];
                let _ = s.read(&mut buf);
                let resp = concat!(
                    "HTTP/1.1 200 OK\r\n",
                    "Transfer-Encoding: chunked\r\n\r\n",
                    "8\r\n{\"hello\"\r\n",
                    "9\r\n:\"world\"}\r\n",
                    "0\r\n\r\n"
                );
                let _ = s.write_all(resp.as_bytes());
            }
        });

        let r1 = get_json(
            &format!("http://127.0.0.1:{port}/status"),
            &[("X-API-Key", "test-key")],
            Duration::from_secs(2),
            true,
        )
        .unwrap();
        assert!(r1.is_success());
        let v1: Value = r1.json().unwrap();
        assert_eq!(v1["n"], 42);

        let r2 = post_json(
            &format!("http://127.0.0.1:{port}/embed"),
            &[],
            Some(&json!({"input":"hi"})),
            Duration::from_secs(2),
            true,
        )
        .unwrap();
        assert!(r2.is_success());
        let v2: Value = r2.json().unwrap();
        assert_eq!(v2["hello"], "world");

        // Non-loopback rejected when loopback_only = true
        assert!(get_json("http://example.com/test", &[], Duration::from_millis(200), true).is_err());

        server.join().unwrap();
    }
}
