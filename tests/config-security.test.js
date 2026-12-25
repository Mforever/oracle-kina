"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { loadConfig, assertRunnableConfig } = require("../server/config");
const {
  escapeHtml,
  normalizeEmail,
  isValidEmail,
  sha256,
  safeEqual,
  parseCookies,
  clientIp,
  RateLimiter,
  HttpError,
  maskEmail,
} = require("../server/services/security");
const {
  templateValues,
  renderTemplate,
  contentSecurityPolicy,
} = require("../server/http");

test("конфигурация: безопасные значения по умолчанию и валидация", () => {
  const config = loadConfig({});
  assert.equal(config.siteUrl, "https://maya-calendar.ru");
  assert.equal(config.editionYear, 2027);
  assert.equal(config.payments.provider, "mock");
  assert.equal(config.isProduction, false);
  assert.throws(() => assertRunnableConfig(loadConfig({})), /ADMIN_PASSWORD/);

  const prodShort = loadConfig({ NODE_ENV: "production", ADMIN_PASSWORD: "short" });
  assert.throws(() => assertRunnableConfig(prodShort), /не короче 12/);

  const okMock = loadConfig({
    ADMIN_PASSWORD: "long-enough-password",
    SITE_URL: "https://maya-calendar.ru/",
    PAYMENTS_PROVIDER: "mock",
  });
  assert.equal(assertRunnableConfig(okMock), okMock);
  assert.equal(okMock.siteUrl, "https://maya-calendar.ru");

  const ykMissing = loadConfig({ ADMIN_PASSWORD: "long-enough-password", PAYMENTS_PROVIDER: "yookassa" });
  assert.throws(() => assertRunnableConfig(ykMissing), /YOOKASSA_SHOP_ID/);

  const badProvider = loadConfig({ ADMIN_PASSWORD: "long-enough-password", PAYMENTS_PROVIDER: "stripe" });
  assert.throws(() => assertRunnableConfig(badProvider), /yookassa или mock/);

  const wrongYear = loadConfig({ ADMIN_PASSWORD: "long-enough-password", EDITION_YEAR: "2028" });
  assert.throws(() => assertRunnableConfig(wrongYear), /EDITION_YEAR=2027/);

  const badUrl = loadConfig({ ADMIN_PASSWORD: "long-enough-password", SITE_URL: "maya-calendar.ru" });
  assert.throws(() => assertRunnableConfig(badUrl), /SITE_URL/);

  // Автовыбор провайдера по ключам
  const autoYk = loadConfig({ YOOKASSA_SHOP_ID: "1", YOOKASSA_SECRET_KEY: "2" });
  assert.equal(autoYk.payments.provider, "yookassa");

  // В production mock-платежи и outbox запрещены
  const prodMock = loadConfig({
    NODE_ENV: "production",
    ADMIN_PASSWORD: "long-enough-password",
    PAYMENTS_PROVIDER: "mock",
  });
  assert.throws(() => assertRunnableConfig(prodMock), /PAYMENTS_PROVIDER=mock запрещён/);
  const prodOk = loadConfig({
    NODE_ENV: "production",
    ADMIN_PASSWORD: "long-enough-password",
    PAYMENTS_PROVIDER: "yookassa",
    YOOKASSA_SHOP_ID: "shop",
    YOOKASSA_SECRET_KEY: "secret",
    SMTP_USER: "user",
    SMTP_PASS: "pass",
  });
  assert.equal(assertRunnableConfig(prodOk), prodOk);
  const prodOutbox = loadConfig({
    NODE_ENV: "production",
    ADMIN_PASSWORD: "long-enough-password",
    PAYMENTS_PROVIDER: "yookassa",
    YOOKASSA_SHOP_ID: "shop",
    YOOKASSA_SECRET_KEY: "secret",
    MAIL_MODE: "outbox",
  });
  assert.throws(() => assertRunnableConfig(prodOutbox), /MAIL_MODE=outbox запрещён/);
  const smtpMissing = loadConfig({ ADMIN_PASSWORD: "long-enough-password", MAIL_MODE: "smtp" });
  assert.throws(() => assertRunnableConfig(smtpMissing), /SMTP_USER и SMTP_PASS/);
  const prodNoSmtp = loadConfig({
    NODE_ENV: "production",
    ADMIN_PASSWORD: "long-enough-password",
    PAYMENTS_PROVIDER: "yookassa",
    YOOKASSA_SHOP_ID: "shop",
    YOOKASSA_SECRET_KEY: "secret",
  });
  assert.throws(() => assertRunnableConfig(prodNoSmtp), /SMTP_USER и SMTP_PASS/);
  const badMailMode = loadConfig({ ADMIN_PASSWORD: "long-enough-password", MAIL_MODE: "pigeon" });
  assert.throws(() => assertRunnableConfig(badMailMode), /MAIL_MODE должен быть/);

  // MAIL_MODE=outbox отключает SMTP, даже если креды заданы
  const { createMailer } = require("../server/services/email");
  const forcedOutbox = createMailer(
    loadConfig({ SMTP_USER: "user", SMTP_PASS: "pass", MAIL_MODE: "outbox" }),
  );
  assert.equal(forcedOutbox.mode, "outbox");
  const forcedSmtp = createMailer(loadConfig({ SMTP_USER: "user", SMTP_PASS: "pass", MAIL_MODE: "smtp" }));
  assert.equal(forcedSmtp.mode, "smtp");
  const noCreds = createMailer(loadConfig({}));
  assert.equal(noCreds.mode, "outbox");
});

test("безопасность: экранирование, email, токены, cookie, IP", () => {
  assert.equal(escapeHtml(`<a href="x">'&</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&lt;/a&gt;");
  assert.equal(escapeHtml(null), "");
  assert.equal(normalizeEmail("  User@Example.COM "), "user@example.com");
  assert.equal(isValidEmail("user@example.com"), true);
  assert.equal(isValidEmail("user@example"), false);
  assert.equal(isValidEmail("a b@example.com"), false);
  assert.equal(isValidEmail("user@example.com\r\nBcc: x@y.ru"), false);

  assert.equal(sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(safeEqual("secret", "secret"), true);
  assert.equal(safeEqual("secret", "secreT"), false);
  assert.equal(safeEqual(undefined, ""), true);

  assert.deepEqual(parseCookies({ headers: { cookie: "a=1; b=hello%20world; c" } }), {
    a: "1",
    b: "hello world",
  });

  const req = { headers: {}, socket: { remoteAddress: "10.0.0.5" } };
  assert.equal(clientIp(req, { trustProxy: false }), "10.0.0.5");
  assert.equal(
    clientIp(
      { headers: { "x-real-ip": "1.2.3.4", "x-forwarded-for": "8.8.8.8, 1.2.3.4" }, socket: { remoteAddress: "10.0.0.5" } },
      { trustProxy: true },
    ),
    "1.2.3.4",
  );
  assert.equal(
    clientIp({ headers: { "x-forwarded-for": "8.8.8.8, 9.9.9.9" }, socket: { remoteAddress: "10.0.0.5" } }, { trustProxy: true }),
    "9.9.9.9",
  );
  assert.equal(
    clientIp({ headers: { "x-real-ip": "1.2.3.4" }, socket: { remoteAddress: "10.0.0.5" } }, { trustProxy: false }),
    "10.0.0.5",
  );

  assert.equal(maskEmail("user@example.com"), "u***@example.com");
  assert.equal(maskEmail("bad"), "***");
  const err = new HttpError(413, "too big", "TOO_BIG");
  assert.equal(err.status, 413);
  assert.equal(err.code, "TOO_BIG");
});

test("RateLimiter считает в пределах окна и сбрасывает после", () => {
  const limiter = new RateLimiter();
  assert.equal(limiter.hit("k", 2, 60000).allowed, true);
  assert.equal(limiter.hit("k", 2, 60000).allowed, true);
  const third = limiter.hit("k", 2, 60000);
  assert.equal(third.allowed, false);
  assert.ok(third.retryAfterSec >= 1);
  assert.equal(limiter.hit("other", 1, 60000).allowed, true);
  limiter.cleanup();
  assert.equal(limiter.buckets.size, 2);
});

test("шаблоны: значения экранируются, неизвестные плейсхолдеры пустеют", () => {
  const config = loadConfig({ SITE_URL: "https://maya-calendar.ru", YANDEX_METRIKA_ID: "12345678" });
  const settings = {
    price_cents: 29900,
    contact_email: "oracle.kina@yandex.ru",
    contact_telegram: "@oraclekina",
    legal_name: "ИП <Тест>",
    legal_inn: "123456789012",
    site_name: "Оракул Кина",
  };
  const values = templateValues(config, settings, { nonce: "N1", price: "299 ₽" });
  assert.equal(values.price, "299 ₽");
  assert.equal(values.priceCents, "29900");
  assert.equal(values.priceRub, "299.00");
  assert.equal(values.metrikaId, "12345678");
  assert.equal(values.contactTelegramUrl, "https://t.me/oraclekina");
  assert.equal(values.legalName, "ИП &lt;Тест&gt;");

  const html = renderTemplate(
    "<p>{{price}}|{{priceRub}}|{{legalName}}|{{unknown}}|{{nonce}}</p>",
    values,
  );
  assert.equal(html, "<p>299 ₽|299.00|ИП &lt;Тест&gt;||N1</p>");

  const noMetrika = templateValues(loadConfig({}), settings, {});
  assert.equal(noMetrika.metrikaId, "");

  const cspWith = contentSecurityPolicy(config, "abc");
  assert.match(cspWith, /script-src 'self' 'nonce-abc' https:\/\/mc\.yandex\.ru/);
  assert.match(cspWith, /frame-src https:\/\/mc\.yandex\.ru/);
  const cspWithout = contentSecurityPolicy(loadConfig({}), "abc");
  assert.ok(!cspWithout.includes("mc.yandex.ru"));
  assert.match(cspWithout, /object-src 'none'/);
  assert.match(cspWithout, /frame-ancestors 'none'/);
  const cspInvalidId = contentSecurityPolicy(loadConfig({ YANDEX_METRIKA_ID: "abc" }), "abc");
  assert.ok(!cspInvalidId.includes("mc.yandex.ru"));
  const cspProd = contentSecurityPolicy(loadConfig({ NODE_ENV: "production" }), "abc");
  assert.match(cspProd, /upgrade-insecure-requests/);
});
