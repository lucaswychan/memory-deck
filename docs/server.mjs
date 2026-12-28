import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname);
const PORT = Number(process.env.PORT) || 8080;
const HOST = "0.0.0.0";

const INSTALL_SCRIPT_URL =
  "https://raw.githubusercontent.com/lucaswychan/memory-deck/main/install.sh";

const BLOCKED_FILES = new Set([
  "server.mjs",
  "package.json",
  "package-lock.json",
  ".gcloudignore",
]);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
};

function securityHeaders(extra = {}) {
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "SAMEORIGIN",
    ...extra,
  };
}

function resolveSafeFile(urlPathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPathname);
  } catch {
    return null;
  }

  let rel = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  if (rel === "reference") rel = "reference.md";
  if (rel === "architecture") rel = "architecture.md";
  if (rel.endsWith("/")) rel += "index.html";

  if (BLOCKED_FILES.has(rel) || rel.startsWith(".") || rel.includes("/.")) {
    return null;
  }

  const fullPath = path.resolve(ROOT_DIR, rel);
  if (fullPath !== ROOT_DIR && !fullPath.startsWith(ROOT_DIR + path.sep)) {
    return null;
  }
  return fullPath;
}

function sendFile(req, res, filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      res.writeHead(404, securityHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
      res.end("Not Found");
      return;
    }
  } catch {
    res.writeHead(404, securityHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    res.end("Not Found");
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  const cacheControl =
    ext === ".html" || ext === ".md"
      ? "public, max-age=300, must-revalidate"
      : "public, max-age=86400";
  const etag = `W/"${stat.size}-${Math.trunc(stat.mtimeMs)}"`;

  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, securityHeaders({ ETag: etag, "Cache-Control": cacheControl }));
    res.end();
    return;
  }

  const rangeHeader = req.headers.range;
  if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
    const [rawStart, rawEnd] = rangeHeader.slice(6).split("-");
    let start = rawStart === "" ? 0 : Number(rawStart);
    let end = rawEnd === "" ? stat.size - 1 : Number(rawEnd);

    if (rawStart === "" && rawEnd !== "") {
      // Suffix byte range: bytes=-N
      const suffix = Number(rawEnd);
      start = Math.max(0, stat.size - suffix);
      end = stat.size - 1;
    }

    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end >= stat.size ||
      start > end
    ) {
      res.writeHead(
        416,
        securityHeaders({
          "Content-Range": `bytes */${stat.size}`,
          "Accept-Ranges": "bytes",
        })
      );
      res.end();
      return;
    }

    const chunkLength = end - start + 1;
    res.writeHead(
      206,
      securityHeaders({
        "Content-Type": contentType,
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Content-Length": chunkLength,
        "Accept-Ranges": "bytes",
        "Cache-Control": cacheControl,
        ETag: etag,
      })
    );

    if (req.method === "HEAD") {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath, { start, end });
    stream.on("error", () => res.destroy());
    stream.pipe(res);
    return;
  }

  res.writeHead(
    200,
    securityHeaders({
      "Content-Type": contentType,
      "Content-Length": stat.size,
      "Accept-Ranges": "bytes",
      "Cache-Control": cacheControl,
      ETag: etag,
    })
  );

  if (req.method === "HEAD") {
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath);
  stream.on("error", () => res.destroy());
  stream.pipe(res);
}

const server = http.createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, securityHeaders({ Allow: "GET, HEAD" }));
    res.end("Method Not Allowed");
    return;
  }

  let pathname = "/";
  try {
    pathname = new URL(req.url || "/", "http://localhost").pathname;
  } catch {
    res.writeHead(400, securityHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    res.end("Bad Request");
    return;
  }

  if (pathname === "/health" || pathname === "/healthz") {
    const body = JSON.stringify({ ok: true, service: "memorydeck-web" });
    res.writeHead(
      200,
      securityHeaders({
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(body),
        "Cache-Control": "no-store",
      })
    );
    res.end(req.method === "HEAD" ? undefined : body);
    return;
  }

  if (pathname === "/install.sh") {
    res.writeHead(
      302,
      securityHeaders({
        Location: INSTALL_SCRIPT_URL,
        "Cache-Control": "public, max-age=300",
      })
    );
    res.end();
    return;
  }

  const filePath = resolveSafeFile(pathname);
  if (!filePath) {
    res.writeHead(404, securityHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    res.end("Not Found");
    return;
  }

  sendFile(req, res, filePath);
});

server.listen(PORT, HOST, () => {
  console.log(`MemoryDeck website listening on http://${HOST}:${PORT}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
