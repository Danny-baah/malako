import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = __dirname;
const PORT = parseInt(process.env.PORT || "3000", 10);

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const raw = fs.readFileSync(filePath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnvFile(path.join(ROOT_DIR, ".env"));
loadEnvFile(path.join(ROOT_DIR, ".env.local"));
process.env.MALAWKO_LOCAL_DEV = "1";

let vercelRewrites = [];
try {
  const vercelCfg = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, "vercel.json"), "utf8")
  );
  if (Array.isArray(vercelCfg.rewrites)) {
    vercelRewrites = vercelCfg.rewrites;
  }
} catch (err) {
  console.warn("[dev-server] Could not read vercel.json rewrites:", err.message);
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};

function enhanceResponse(res) {
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (obj) => {
    if (!res.headersSent) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
    }
    res.end(JSON.stringify(obj));
    return res;
  };
  res.send = (data) => {
    if (typeof data === "object" && data !== null && !Buffer.isBuffer(data)) {
      return res.json(data);
    }
    res.end(data);
    return res;
  };
  return res;
}

function readRequestBody(req, maxBytes = 6 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("payload_too_large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function resolveStaticPath(urlPath) {
  let clean = decodeURIComponent(urlPath.split("?")[0].split("#")[0]);

  const normalized = clean.length > 1 && clean.endsWith("/") ? clean.slice(0, -1) : clean;
  for (const rule of vercelRewrites) {
    if (rule.source === clean || rule.source === normalized) {
      clean = rule.destination;
      break;
    }
  }

  if (clean === "/" || clean === "") {
    clean = "/index.html";
  }

  const safeRel = clean.replace(/^\/+/, "");
  const fullPath = path.resolve(ROOT_DIR, safeRel);
  if (!fullPath.startsWith(ROOT_DIR)) {
    return null;
  }

  if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
    return fullPath;
  }

  if (!path.extname(fullPath)) {
    const htmlCandidate = fullPath + ".html";
    if (fs.existsSync(htmlCandidate) && fs.statSync(htmlCandidate).isFile()) {
      return htmlCandidate;
    }
  }

  return null;
}

async function handleApiRequest(req, res, apiPath) {
  const rel = apiPath.replace(/^\/+/, "");
  const jsFile = path.resolve(ROOT_DIR, rel.endsWith(".js") ? rel : `${rel}.js`);
  if (!jsFile.startsWith(path.join(ROOT_DIR, "api")) || !fs.existsSync(jsFile)) {
    enhanceResponse(res).status(404).json({ error: "api_not_found" });
    return;
  }

  enhanceResponse(res);

  try {
    const rawBody = await readRequestBody(req);
    if (rawBody) {
      try {
        req.body = JSON.parse(rawBody);
      } catch {
        req.body = rawBody;
      }
    } else {
      req.body = {};
    }
  } catch (err) {
    if (err.message === "payload_too_large") {
      res.status(413).json({ error: "payload_too_large" });
      return;
    }
    res.status(400).json({ error: "invalid_body" });
    return;
  }

  try {
    const modUrl = `${pathToFileURL(jsFile).href}?t=${Date.now()}`;
    const mod = await import(modUrl);
    await mod.default(req, res);
  } catch (err) {
    console.error("[dev-server] API Error:", err);
    if (!res.headersSent) {
      res.status(500).json({ error: "internal_server_error", detail: err.message });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}

function serveStaticFile(req, res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  const stat = fs.statSync(filePath);

  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");

  const range = req.headers.range;
  if (range) {
    const match = range.match(/bytes=(\d*)-(\d*)/);
    if (match) {
      const start = match[1] ? parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(parseInt(match[2], 10), stat.size - 1) : stat.size - 1;
      if (start >= stat.size || start > end) {
        res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
        "Content-Type": contentType,
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
  }

  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": stat.size,
    "Accept-Ranges": "bytes",
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || "/").split("?")[0];

  if (urlPath.startsWith("/api/")) {
    await handleApiRequest(req, res, urlPath);
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method Not Allowed");
    return;
  }

  const filePath = resolveStaticPath(req.url || "/");
  if (!filePath) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("404 Not Found");
    return;
  }

  serveStaticFile(req, res, filePath);
});

function startServer(port, attemptsLeft = 10) {
  const onError = (err) => {
    server.removeAllListeners("listening");
    if (err.code === "EADDRINUSE" && attemptsLeft > 0) {
      console.log(`[dev-server] Port ${port} belegt, versuche Port ${port + 1}...`);
      startServer(port + 1, attemptsLeft - 1);
      return;
    }
    console.error("[dev-server] Server error:", err);
    process.exit(1);
  };

  server.once("error", onError);
  server.listen(port, () => {
    server.removeListener("error", onError);
    const hasKey = Boolean(process.env.RESEND_API_KEY);
    const toEmail = process.env.TO_EMAIL || "info@ecvorschau.de";
    console.log(`\n====================================================`);
    console.log(`  Malawko Elektrotechnik — Local Dev Server`);
    console.log(`====================================================`);
    console.log(`  URL:         http://localhost:${port}/`);
    console.log(`  API route:   http://localhost:${port}/api/contact`);
    console.log(`  Target Mail: ${toEmail}`);
    console.log(
      `  Resend Mode: ${
        hasKey
          ? "LIVE (RESEND_API_KEY found)"
          : "LOCAL PREVIEW (no RESEND_API_KEY in .env.local — formatted emails logged in terminal)"
      }`
    );
    console.log(`====================================================\n`);
  });
}

startServer(PORT);
