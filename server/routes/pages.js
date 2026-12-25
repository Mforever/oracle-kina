"use strict";

const crypto = require("crypto");
const path = require("path");
const { getSettings } = require("../db");
const {
  renderSignPage,
  renderDailyPage,
  renderUnsubscribePage,
  renderErrorPage,
  formatPrice,
} = require("../views/pages");
const { sendHtml, sendText, redirect } = require("../http");

function makeNonce() {
  return crypto.randomBytes(16).toString("base64");
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function sendNotFound(res, { config, db, nonce }) {
  const settings = getSettings(db);
  const html = renderErrorPage({
    status: 404,
    title: "Страница не найдена",
    message: "Возможно, ссылка устарела или в адресе опечатка. Начните с главной страницы или найдите знак через калькулятор.",
    config,
    settings,
    nonce,
  });
  sendHtml(res, 404, html, { config, nonce });
}

function sendServerError(res, { config, db, nonce }) {
  try {
    const settings = getSettings(db);
    const html = renderErrorPage({
      status: 500,
      title: "Что-то пошло не так",
      message: "Мы уже разбираемся. Попробуйте обновить страницу через минуту или напишите в поддержку.",
      config,
      settings,
      nonce,
    });
    sendHtml(res, 500, html, { config, nonce });
  } catch (_) {
    sendText(res, 500, "Внутренняя ошибка сервера");
  }
}

function buildSitemap(config, db) {
  const today = new Date().toISOString().slice(0, 10);
  const base = config.siteUrl;
  const urls = [
    { loc: `${base}/`, lastmod: today, changefreq: "weekly", priority: "1.0" },
    { loc: `${base}/znak-dnya`, lastmod: today, changefreq: "daily", priority: "0.9" },
    { loc: `${base}/biblioteka/`, lastmod: today, changefreq: "weekly", priority: "0.7" },
    { loc: `${base}/biblioteka/kak-ustroen-czolkin.html`, lastmod: today, changefreq: "monthly", priority: "0.6" },
    { loc: `${base}/biblioteka/kin-ton-i-pechat.html`, lastmod: today, changefreq: "monthly", priority: "0.6" },
    { loc: `${base}/biblioteka/totemy-kamni-i-cveta.html`, lastmod: today, changefreq: "monthly", priority: "0.6" },
    { loc: `${base}/legal/offer.html`, lastmod: today, changefreq: "yearly", priority: "0.2" },
    { loc: `${base}/legal/privacy.html`, lastmod: today, changefreq: "yearly", priority: "0.2" },
    { loc: `${base}/legal/consent.html`, lastmod: today, changefreq: "yearly", priority: "0.2" },
    { loc: `${base}/legal/cookies.html`, lastmod: today, changefreq: "yearly", priority: "0.2" },
    { loc: `${base}/legal/refund.html`, lastmod: today, changefreq: "yearly", priority: "0.2" },
  ];
  const rows = db
    .prepare(
      `SELECT s.slug, c.updated_at FROM signs s
       JOIN sign_content c ON c.sign_id = s.id AND c.edition_year = ?
       WHERE c.status = 'published' ORDER BY s.id ASC`,
    )
    .all(config.editionYear);
  for (const row of rows) {
    urls.push({
      loc: `${base}/znak/${row.slug}`,
      lastmod: String(row.updated_at || "").slice(0, 10) || today,
      changefreq: "monthly",
      priority: "0.7",
    });
  }
  const body = urls
    .map(
      (u) =>
        `  <url>\n    <loc>${escapeXml(u.loc)}</loc>\n    <lastmod>${escapeXml(u.lastmod)}</lastmod>\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

async function handleDynamicPages(ctx) {
  const { req, res, pathname, config, db, oracle } = ctx;
  const method = req.method;
  const isRead = method === "GET" || method === "HEAD";

  if (pathname === "/znak" || pathname === "/znak/") {
    if (!isRead) {
      sendText(res, 405, "Метод не поддерживается", { Allow: "GET" });
      return true;
    }
    redirect(res, "/znak-dnya", 301);
    return true;
  }

  if (pathname === "/znak-dnya" || pathname === "/znak-dnya/") {
    if (pathname.endsWith("/")) {
      redirect(res, "/znak-dnya", 301);
      return true;
    }
    if (!isRead) {
      sendText(res, 405, "Метод не поддерживается", { Allow: "GET" });
      return true;
    }
    const today = oracle.getTodayPreview();
    if (today.error) {
      sendNotFound(res, { config, db, nonce: makeNonce() });
      return true;
    }
    const settings = getSettings(db);
    const nonce = makeNonce();
    const html = renderDailyPage({
      sign: today.row,
      date: today.date,
      config,
      settings,
      nonce,
    });
    sendHtml(res, 200, html, {
      config,
      nonce,
      headers: { "Cache-Control": "public, max-age=60" },
    });
    return true;
  }

  const signMatch = /^\/znak\/([^/]+)\/?$/.exec(pathname);
  if (signMatch) {
    const slug = signMatch[1];
    if (pathname.endsWith("/")) {
      redirect(res, `/znak/${slug}`, 301);
      return true;
    }
    if (!/^[a-z0-9-]{1,120}$/.test(slug)) return false;
    if (!isRead) {
      sendText(res, 405, "Метод не поддерживается", { Allow: "GET" });
      return true;
    }
    const row = oracle.getPublishedSignBySlug(slug);
    if (!row) return false;
    const settings = getSettings(db);
    const nonce = makeNonce();
    const related = oracle.getRelatedSigns(row);
    const html = renderSignPage({ sign: row, config, settings, related, nonce });
    sendHtml(res, 200, html, {
      config,
      nonce,
      headers: { "Cache-Control": "public, max-age=60" },
    });
    return true;
  }

  if (pathname === "/unsubscribe") {
    if (!isRead) {
      sendText(res, 405, "Метод не поддерживается", { Allow: "GET" });
      return true;
    }
    const token = ctx.url.searchParams.get("token");
    let ok = false;
    try {
      ok = oracle.unsubscribe(token);
    } catch (_) {
      ok = false;
    }
    const settings = getSettings(db);
    const html = renderUnsubscribePage({ config, settings, ok });
    sendHtml(res, 200, html, {
      config,
      headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
    });
    return true;
  }

  if (pathname === "/sitemap.xml") {
    if (!isRead) {
      sendText(res, 405, "Метод не поддерживается", { Allow: "GET" });
      return true;
    }
    sendText(res, 200, buildSitemap(config, db), {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    });
    return true;
  }

  if (pathname === "/robots.txt") {
    if (!isRead) {
      sendText(res, 405, "Метод не поддерживается", { Allow: "GET" });
      return true;
    }
    const body = [
      "User-agent: *",
      "Allow: /",
      "Disallow: /admin",
      "Disallow: /api/",
      "Disallow: /oracle",
      "Disallow: /payment/",
      "Disallow: /unsubscribe",
      "Clean-param: token /oracle",
      "",
      `Sitemap: ${config.siteUrl}/sitemap.xml`,
      "",
    ].join("\n");
    sendText(res, 200, body, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    });
    return true;
  }

  return false;
}

module.exports = {
  handleDynamicPages,
  sendNotFound,
  sendServerError,
  makeNonce,
  buildSitemap,
  escapeXml,
  formatPrice,
};
