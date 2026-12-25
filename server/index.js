"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");

const { loadConfig, assertRunnableConfig } = require("./config");
const { createDatabase, getSettings } = require("./db");
const { createMailer } = require("./services/email");
const { createPayments } = require("./services/payments");
const { createOracleService } = require("./services/oracle");
const { RateLimiter, HttpError, escapeHtml, randomToken } = require("./services/security");
const { createUpdater } = require("./services/updater");
const {
  send,
  sendJson,
  sendHtml,
  sendText,
  redirect,
  baseSecurityHeaders,
  templateValues,
  renderTemplate,
} = require("./http");
const { handlePublicApi } = require("./routes/public");
const { createAdminRouter } = require("./routes/admin");
const {
  handleDynamicPages,
  sendNotFound,
  sendServerError,
  makeNonce,
} = require("./routes/pages");
const { formatPrice } = require("./views/pages");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};
const ALLOWED_EXT = new Set(Object.keys(MIME));

const PAGE_ALIASES = {
  "/oracle": {
    file: "oracle.html",
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  },
  "/payment/success": {
    file: "payment/success.html",
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  },
  "/payment/mock": {
    file: "payment/mock.html",
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
    mockOnly: true,
  },
  "/vosstanovit-dostup": {
    file: "vosstanovit-dostup.html",
    headers: { "Cache-Control": "no-cache" },
  },
  "/admin": { file: "admin/index.html", admin: true },
  "/admin/": { file: "admin/index.html", admin: true },
};

function loadEnv() {
  try {
    const dotenv = require("dotenv");
    if (dotenv && typeof dotenv.config === "function") {
      dotenv.config({ path: path.join(__dirname, "..", ".env"), quiet: true });
    }
  } catch (_) {
    /* .env не обязателен: в production переменные обычно задаёт окружение */
  }
}

function normalisePathname(url) {
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (_) {
    throw new HttpError(400, "Некорректный адрес");
  }
  if (!pathname.startsWith("/")) pathname = `/${pathname}`;
  if (pathname.includes("\0") || pathname.includes("\\")) {
    throw new HttpError(400, "Некорректный адрес");
  }
  const segments = pathname.split("/");
  if (segments.some((s) => s === ".." || s.includes(":") || (s.startsWith(".") && s.length > 0))) {
    throw new HttpError(404, "Не найдено");
  }
  return pathname;
}

function createApp(options = {}) {
  const config = options.config || loadConfig();
  const db = options.db || createDatabase(options.dbPath || config.dbPath, config.editionYear);
  const mailer = options.mailer || createMailer(config);
  const payments = options.payments || createPayments(config);
  const oracle =
    options.oracle || createOracleService({ config, db, mailer, payments });
  const limiter = new RateLimiter();
  const log = options.logger || ((line) => console.log(line));
  const updater = options.updater || createUpdater({ config, logger: log });
  const bootId = randomToken(12);
  const adminRouter = createAdminRouter({ config, db, oracle, mailer, payments, updater });
  const publicDir = path.resolve(config.publicDir);
  const cleanupTimer = setInterval(() => limiter.cleanup(), 5 * 60_000);
  if (typeof cleanupTimer.unref === "function") cleanupTimer.unref();

  async function serveStatic(req, res, pathname) {
    if (req.method !== "GET" && req.method !== "HEAD") return false;

    let rel = null;
    let extraHeaders = {};
    let isAdmin = false;

    if (pathname === "/") {
      rel = "index.html";
    } else if (pathname === "/index.html") {
      redirect(res, "/", 301);
      return true;
    } else if (Object.prototype.hasOwnProperty.call(PAGE_ALIASES, pathname)) {
      const alias = PAGE_ALIASES[pathname];
      if (alias.mockOnly && (payments.provider !== "mock" || config.isProduction)) return false;
      rel = alias.file;
      extraHeaders = alias.headers || {};
      isAdmin = Boolean(alias.admin);
    } else {
      rel = pathname.replace(/^\/+/, "");
      if (pathname.endsWith("/")) rel = `${rel}index.html`;
    }

    const ext = path.extname(rel).toLowerCase();
    if (!ALLOWED_EXT.has(ext)) return false;

    const full = path.resolve(publicDir, rel);
    if (full !== publicDir && !full.startsWith(publicDir + path.sep)) return false;

    let stat;
    try {
      stat = await fs.promises.stat(full);
    } catch (_) {
      return false;
    }
    if (!stat.isFile()) return false;

    if (ext === ".html") {
      let raw;
      try {
        raw = await fs.promises.readFile(full, "utf8");
      } catch (_) {
        return false;
      }
      const settings = getSettings(db);
      const nonce = makeNonce();
      const html = renderTemplate(
        raw,
        templateValues(config, settings, {
          nonce,
          price: escapeHtml(formatPrice(settings.price_cents)),
        }),
      );
      const headers = {
        "Cache-Control": isAdmin ? "no-store" : "no-cache",
        ...extraHeaders,
      };
      if (isAdmin) headers["X-Robots-Tag"] = "noindex, nofollow";
      sendHtml(res, 200, html, { config, nonce, headers });
      return true;
    }

    let data;
    try {
      data = await fs.promises.readFile(full);
    } catch (_) {
      return false;
    }
    const cacheable = [".png", ".jpg", ".jpeg", ".svg", ".ico", ".woff2"].includes(ext);
    send(res, 200, data, {
      ...baseSecurityHeaders(config),
      "Content-Type": MIME[ext],
      "Cache-Control": cacheable ? "public, max-age=86400" : "public, max-age=300",
    });
    return true;
  }

  async function handler(req, res) {
    const startedAt = Date.now();
    let pathname = "/";
    res.headOnly = req.method === "HEAD";
    const finish = () => {
      if (!options.quiet) {
        log(`${req.method} ${pathname} ${res.statusCode} ${Date.now() - startedAt}ms`);
      }
    };
    res.on("finish", finish);

    try {
      const url = new URL(req.url, "http://localhost");
      pathname = normalisePathname(url);

      if (!["GET", "HEAD", "POST", "PATCH", "DELETE", "PUT"].includes(req.method)) {
        if (pathname.startsWith("/api/")) {
          sendJson(res, 405, { ok: false, error: "Метод не поддерживается" });
        } else {
          sendText(res, 405, "Метод не поддерживается");
        }
        return;
      }

      const ctx = {
        req,
        res,
        url,
        pathname,
        config,
        db,
        oracle,
        mailer,
        payments,
        limiter,
        updater,
        bootId,
        requestRestart: options.requestRestart,
      };

      if (pathname.startsWith("/api/admin/")) {
        const handled = await adminRouter.handle(ctx);
        if (handled) return;
        sendJson(res, 404, { ok: false, error: "Не найдено" });
        return;
      }

      if (pathname.startsWith("/api/")) {
        const handled = await handlePublicApi(ctx);
        if (handled) return;
        sendJson(res, 404, { ok: false, error: "Не найдено" });
        return;
      }

      const handledPage = await handleDynamicPages(ctx);
      if (handledPage) return;

      if (req.method !== "GET" && req.method !== "HEAD") {
        sendText(res, 405, "Метод не поддерживается", { Allow: "GET, HEAD" });
        return;
      }

      const handledStatic = await serveStatic(req, res, pathname);
      if (handledStatic) return;

      const nonce = makeNonce();
      sendNotFound(res, { config, db, nonce });
    } catch (err) {
      if (res.headersSent) {
        try {
          res.end();
        } catch (_) {
          /* ignore */
        }
        return;
      }
      if (err instanceof HttpError) {
        res.headOnly = req.method === "HEAD";
        if (pathname.startsWith("/api/")) {
          sendJson(res, err.status, { ok: false, error: err.message });
        } else {
          sendText(res, err.status, err.message);
        }
        return;
      }
      console.error("Необработанная ошибка запроса:", err && err.message ? err.message : err);
      if (pathname.startsWith("/api/")) {
        sendJson(res, 500, { ok: false, error: "Внутренняя ошибка сервера" });
      } else {
        sendServerError(res, { config, db, nonce: makeNonce() });
      }
    }
  }

  return { handler, config, db, oracle, mailer, payments, limiter, updater, bootId };
}

function main() {
  loadEnv();
  let config;
  try {
    config = assertRunnableConfig(loadConfig());
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  let stopping = false;
  let app = null;
  let server = null;
  function shutdown() {
    if (stopping) return;
    stopping = true;
    if (!server) {
      process.exit(0);
      return;
    }
    server.close(() => {
      try {
        if (app && app.db) app.db.close();
      } catch (_) {
        /* ignore */
      }
      process.exit(0);
    });
    if (typeof server.closeIdleConnections === "function") server.closeIdleConnections();
    setTimeout(() => {
      if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      try {
        if (app && app.db) app.db.close();
      } catch (_) {
        /* ignore */
      }
      process.exit(0);
    }, 2500).unref();
  }

  app = createApp({
    config,
    requestRestart: () => {
      setTimeout(shutdown, 300);
    },
  });
  server = http.createServer(app.handler);
  server.headersTimeout = 20_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;

  server.listen(config.port, config.host, () => {
    console.log(
      `Оракул Кина запущен: http://${config.host}:${config.port} · издание ${config.editionYear} · платежи: ${config.payments.provider} · почта: ${app.mailer.mode} · обновление с Git: ${config.update.enabled ? config.update.branch : "выкл"}`,
    );
  });

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (require.main === module) main();

module.exports = { createApp, loadEnv, normalisePathname };
