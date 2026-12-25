"use strict";

const { escapeHtml } = require("./services/security");

function baseSecurityHeaders(config) {
  const headers = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  if (config.isProduction) {
    headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  }
  return headers;
}

function contentSecurityPolicy(config, nonce) {
  const scriptSrc = [`'self'`];
  if (nonce) scriptSrc.push(`'nonce-${nonce}'`);
  const imgSrc = [`'self'`, "data:"];
  const connectSrc = [`'self'`];
  const frameSrc = [];
  const metrikaId = String((config.analytics && config.analytics.metrikaId) || "").trim();
  if (/^\d{5,12}$/.test(metrikaId)) {
    // Яндекс Метрика подключается только после согласия на аналитические cookie.
    scriptSrc.push("https://mc.yandex.ru");
    imgSrc.push("https://mc.yandex.ru");
    connectSrc.push("https://mc.yandex.ru");
    frameSrc.push("https://mc.yandex.ru");
  }
  const directives = [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    "style-src 'self'",
    `img-src ${imgSrc.join(" ")}`,
    "font-src 'self'",
    `connect-src ${connectSrc.join(" ")}`,
    "media-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  if (frameSrc.length) directives.push(`frame-src ${frameSrc.join(" ")}`);
  if (config.isProduction) directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}

function send(res, status, body, headers = {}) {
  const outHeaders = { ...headers };
  if (body !== null && body !== undefined && !("Content-Length" in outHeaders)) {
    const buffer = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
    outHeaders["Content-Length"] = String(buffer.length);
    res.writeHead(status, outHeaders);
    res.end(res.headOnly ? undefined : buffer);
    return;
  }
  res.writeHead(status, outHeaders);
  res.end();
}

function sendJson(res, status, data, headers = {}) {
  send(res, status, JSON.stringify(data), {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
}

function sendHtml(res, status, html, { config, nonce, headers = {}, csp = true } = {}) {
  const outHeaders = {
    "Content-Type": "text/html; charset=utf-8",
    ...baseSecurityHeaders(config),
    ...headers,
  };
  if (csp) outHeaders["Content-Security-Policy"] = contentSecurityPolicy(config, nonce);
  send(res, status, html, outHeaders);
}

function sendText(res, status, text, headers = {}) {
  send(res, status, text, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
}

function redirect(res, location, status = 302, headers = {}) {
  send(res, status, null, { Location: location, "Cache-Control": "no-store", ...headers });
}

function templateValues(config, settings, extras = {}) {
  const telegram = String(settings.contact_telegram || "@oraclekina");
  const telegramUrl = `https://t.me/${telegram.replace(/^@/, "")}`;
  return {
    siteUrl: escapeHtml(config.siteUrl),
    editionYear: String(config.editionYear),
    price: extras.price || "",
    priceCents: String(settings.price_cents ?? 29900),
    priceRub: (Number(settings.price_cents ?? 29900) / 100).toFixed(2),
    metrikaId: /^\d{5,12}$/.test(String((config.analytics && config.analytics.metrikaId) || "").trim())
      ? String(config.analytics.metrikaId).trim()
      : "",
    contactEmail: escapeHtml(settings.contact_email || ""),
    contactTelegram: escapeHtml(telegram),
    contactTelegramUrl: escapeHtml(telegramUrl),
    legalName: escapeHtml(settings.legal_name || ""),
    legalInn: escapeHtml(settings.legal_inn || ""),
    siteName: escapeHtml(settings.site_name || "Оракул Кина"),
    ...extras,
  };
}

function renderTemplate(template, values) {
  return String(template).replace(/\{\{(\w+)\}\}/g, (match, key) => {
    if (Object.prototype.hasOwnProperty.call(values, key)) return String(values[key]);
    return "";
  });
}

module.exports = {
  baseSecurityHeaders,
  contentSecurityPolicy,
  send,
  sendJson,
  sendHtml,
  sendText,
  redirect,
  templateValues,
  renderTemplate,
};
