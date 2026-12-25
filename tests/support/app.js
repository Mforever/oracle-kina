"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

const { loadConfig } = require("../../server/config");
const { createApp } = require("../../server/index");

const ADMIN_PASSWORD = "test-admin-password-123";
const SITE_URL = "https://maya-calendar.ru";
const BASE_ENV = {
  NODE_ENV: "test",
  ADMIN_PASSWORD,
  PAYMENTS_PROVIDER: "mock",
  SITE_URL,
  DATABASE_PATH: ":memory:",
};

async function startTestApp(options = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oracle-kina-test-"));
  const env = { ...BASE_ENV, ...(options.env || {}) };
  if (!options.env || !("OUTBOX_DIR" in options.env)) {
    env.OUTBOX_DIR = path.join(tmpDir, "outbox");
  }
  const config = loadConfig(env);
  if (options.config) Object.assign(config, options.config);
  const app = createApp({
    config,
    logger: () => {},
    quiet: true,
    payments: options.payments,
    updater: options.updater,
    requestRestart: options.requestRestart,
  });
  const server = http.createServer(app.handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function request(urlPath, init = {}) {
    const headers = { ...(init.headers || {}) };
    let body = init.body;
    if (body !== undefined && typeof body !== "string" && !Buffer.isBuffer(body)) {
      const hasType = Object.keys(headers).some((k) => k.toLowerCase() === "content-type");
      if (!hasType) headers["Content-Type"] = "application/json";
      body = JSON.stringify(body);
    }
    const response = await fetch(baseUrl + urlPath, {
      method: init.method || "GET",
      headers,
      body,
      redirect: init.redirect || "manual",
      signal: AbortSignal.timeout(15000),
    });
    const buffer = Buffer.from(await response.arrayBuffer());
    const text = buffer.toString("utf8");
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch (_) {
      json = null;
    }
    return {
      status: response.status,
      headers: response.headers,
      text,
      json,
      location: response.headers.get("location"),
    };
  }

  function setCookiesFrom(response) {
    if (typeof response.headers.getSetCookie === "function") {
      return response.headers.getSetCookie();
    }
    const single = response.headers.get("set-cookie");
    return single ? [single] : [];
  }

  function cookieHeaderFrom(response) {
    return setCookiesFrom(response)
      .map((value) => String(value).split(";")[0])
      .join("; ");
  }

  function readOutbox() {
    const dir = config.outboxDir;
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => {
        const file = path.join(dir, name);
        const stat = fs.statSync(file);
        return { file, mtimeMs: stat.mtimeMs, ...JSON.parse(fs.readFileSync(file, "utf8")) };
      })
      .sort((a, b) => a.mtimeMs - b.mtimeMs);
  }

  async function close() {
    if (typeof server.closeAllConnections === "function") server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    try {
      app.db.close();
    } catch (_) {
      /* уже закрыта */
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return {
    app,
    config,
    server,
    baseUrl,
    tmpDir,
    request,
    setCookiesFrom,
    cookieHeaderFrom,
    readOutbox,
    close,
  };
}

async function createOrder(request, overrides = {}) {
  const payload = {
    date: "21.12.2012",
    email: "user@example.com",
    agree: true,
    ...overrides,
  };
  return request("/api/orders", { method: "POST", body: payload });
}

async function completeMockOrder(request, orderId, accessKey) {
  return request("/api/payments/mock/complete", {
    method: "POST",
    body: { orderId, accessKey },
  });
}

async function loginAdmin(request, password = ADMIN_PASSWORD) {
  const response = await request("/api/admin/login", {
    method: "POST",
    body: { password },
  });
  const cookie = response.headers.getSetCookie
    ? response.headers
        .getSetCookie()
        .map((value) => String(value).split(";")[0])
        .join("; ")
    : "";
  return { response, cookie, csrf: response.json && response.json.csrf };
}

function tokenFromUrl(url) {
  const match = /[?&]token=([^&#\s"]+)/.exec(String(url || ""));
  return match ? decodeURIComponent(match[1]) : null;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

module.exports = {
  ADMIN_PASSWORD,
  SITE_URL,
  startTestApp,
  createOrder,
  completeMockOrder,
  loginAdmin,
  tokenFromUrl,
  escapeRegExp,
};
