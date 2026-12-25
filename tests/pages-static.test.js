"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { todayString, calculateKin } = require("../server/mayan");
const { startTestApp, ADMIN_PASSWORD, SITE_URL } = require("./support/app");

const edition = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "server", "data", "edition-2027.json"), "utf8"),
);

function nonceFromCsp(header) {
  const match = /'nonce-([^']+)'/.exec(String(header || ""));
  return match ? match[1] : null;
}

test("главная и статика: заголовки безопасности, CSP с nonce, цена и Метрика", async () => {
  const t = await startTestApp({
    env: {
      YANDEX_METRIKA_ID: "12345678",
      YOOKASSA_SHOP_ID: "shop",
      YOOKASSA_SECRET_KEY: "super-secret-value",
      PAYMENTS_PROVIDER: "mock",
    },
  });
  try {
    const home = await t.request("/");
    assert.equal(home.status, 200);
    assert.match(home.headers.get("content-type"), /^text\/html; charset=utf-8/);
    assert.equal(home.headers.get("x-content-type-options"), "nosniff");
    assert.equal(home.headers.get("x-frame-options"), "DENY");
    assert.equal(home.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
    assert.match(home.headers.get("permissions-policy"), /camera=\(\)/);
    assert.equal(home.headers.get("cross-origin-opener-policy"), "same-origin");
    assert.equal(home.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.equal(home.headers.get("strict-transport-security"), null, "HSTS только в production");
    assert.equal(home.headers.get("cache-control"), "no-cache");
    assert.ok(Number(home.headers.get("content-length")) > 1000);

    const csp = home.headers.get("content-security-policy");
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self' 'nonce-/);
    assert.match(csp, /https:\/\/mc\.yandex\.ru/);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    const nonce = nonceFromCsp(csp);
    assert.ok(nonce);
    assert.ok(home.text.includes(`nonce="${nonce}"`), "JSON-LD использует nonce из CSP");
    assert.match(home.text, /<meta name="ok-metrika-id" content="12345678">/);
    assert.ok(home.text.includes("299 ₽"));
    assert.ok(!/\{\{\w+\}\}/.test(home.text), "неподставленные плейсхолдеры");
    assert.ok(!home.text.includes("oracle-kina.ru"));
    assert.ok(!home.text.includes(ADMIN_PASSWORD));
    assert.ok(!home.text.includes("super-secret-value"));
    assert.ok(home.text.includes("ИП Руденко Дмитрий Сергеевич"));
    assert.ok(home.text.includes("550608187157"));
    // JSON-LD валиден
    const ldMatch = /<script type="application\/ld\+json" nonce="[^"]+">([\s\S]*?)<\/script>/.exec(
      home.text,
    );
    assert.ok(ldMatch);
    assert.doesNotThrow(() => JSON.parse(ldMatch[1]));

    // Одноразовый nonce
    const home2 = await t.request("/");
    assert.notEqual(nonceFromCsp(home2.headers.get("content-security-policy")), nonce);

    // HEAD
    const head = await t.request("/", { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.text, "");
    assert.ok(Number(head.headers.get("content-length")) > 1000);

    // Статика и MIME
    const css = await t.request("/css/site.css");
    assert.equal(css.status, 200);
    assert.match(css.headers.get("content-type"), /^text\/css/);
    assert.match(css.headers.get("cache-control"), /public, max-age=300/);
    assert.ok(css.text.includes("@font-face"));
    assert.ok(!css.text.includes("https://fonts."), "шрифты локальные");

    const js = await t.request("/js/main.js");
    assert.equal(js.status, 200);
    assert.match(js.headers.get("content-type"), /^text\/javascript/);
    assert.ok(!js.text.includes("innerHTML"));

    const img = await t.request("/images/hero-mask.jpg");
    assert.equal(img.status, 200);
    assert.equal(img.headers.get("content-type"), "image/jpeg");
    assert.match(img.headers.get("cache-control"), /public, max-age=86400/);

    const font = await t.request("/fonts/forum-cyrillic.woff2");
    assert.equal(font.status, 200);
    assert.equal(font.headers.get("content-type"), "font/woff2");

    const manifest = await t.request("/site.webmanifest");
    assert.equal(manifest.status, 200);
    assert.match(manifest.headers.get("content-type"), /application\/manifest\+json/);
    assert.equal(manifest.json.short_name, "Оракул Кина");
    assert.equal(manifest.json.icons.length, 5);

    const yandexVerification = await t.request("/yandex_1a62f7d4c08ad407.html");
    assert.equal(yandexVerification.status, 200);
    assert.match(yandexVerification.headers.get("content-type"), /^text\/html; charset=utf-8/);
    assert.ok(yandexVerification.text.includes("Verification: 1a62f7d4c08ad407"));

    // Алиасы страниц
    const oracle = await t.request("/oracle");
    assert.equal(oracle.status, 200);
    assert.equal(oracle.headers.get("cache-control"), "no-store");
    assert.equal(oracle.headers.get("referrer-policy"), "no-referrer");
    assert.ok(!/\{\{\w+\}\}/.test(oracle.text));
    assert.ok(oracle.headers.get("content-security-policy").includes("'nonce-"));

    const success = await t.request("/payment/success");
    assert.equal(success.status, 200);
    assert.equal(success.headers.get("cache-control"), "no-store");
    assert.equal(success.headers.get("referrer-policy"), "no-referrer");

    const mockPage = await t.request("/payment/mock");
    assert.equal(mockPage.status, 200);
    assert.equal(mockPage.headers.get("cache-control"), "no-store");

    const restorePage = await t.request("/vosstanovit-dostup");
    assert.equal(restorePage.status, 200);
    assert.equal(restorePage.headers.get("cache-control"), "no-cache");

    const adminPage = await t.request("/admin");
    assert.equal(adminPage.status, 200);
    assert.equal(adminPage.headers.get("cache-control"), "no-store");
    assert.equal(adminPage.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.ok(adminPage.text.includes("/css/admin.css"));

    // /index.html → /
    const indexAlias = await t.request("/index.html");
    assert.equal(indexAlias.status, 301);
    assert.equal(indexAlias.location, "/");

    // Публичная конфигурация без секретов
    const publicConfig = await t.request("/api/public-config");
    assert.equal(publicConfig.status, 200);
    assert.equal(publicConfig.json.siteUrl, SITE_URL);
    assert.equal(publicConfig.json.editionYear, 2027);
    assert.equal(publicConfig.json.price.amountCents, 29900);
    assert.equal(publicConfig.json.price.formatted, "299 ₽");
    assert.equal(publicConfig.json.mockPayments, true);
    assert.equal(publicConfig.json.contacts.telegramUrl, "https://t.me/oraclekina");
    assert.equal(publicConfig.json.legal.inn, "550608187157");
    assert.equal(publicConfig.headers.get("cache-control"), "no-store");
    assert.ok(!publicConfig.text.includes(ADMIN_PASSWORD));
    assert.ok(!publicConfig.text.includes("super-secret-value"));

    const health = await t.request("/api/health");
    assert.equal(health.status, 200);
    assert.deepEqual(health.json, { ok: true, editionYear: 2027 });
  } finally {
    await t.close();
  }
});

test("CSS и JS не используют innerHTML, а все клиентские скрипты на месте", () => {
  const publicDir = path.join(__dirname, "..", "public");
  const jsFiles = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".js")) jsFiles.push(full);
    }
  })(path.join(publicDir, "js"));
  assert.ok(jsFiles.length >= 7);
  for (const file of jsFiles) {
    const source = fs.readFileSync(file, "utf8");
    assert.ok(!/\.innerHTML\s*=/.test(source), `innerHTML в ${path.basename(file)}`);
    assert.ok(!/insertAdjacentHTML/.test(source), `insertAdjacentHTML в ${path.basename(file)}`);
    assert.ok(!/document\.write/.test(source), `document.write в ${path.basename(file)}`);
  }
});

test("страницы знаков, знак дня, sitemap и robots", async () => {
  const t = await startTestApp();
  try {
    const sign160 = edition.signs[159];
    const sign159 = edition.signs[158];
    const sign161 = edition.signs[160];

    const page = await t.request(`/znak/${sign160.slug}`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type"), /^text\/html/);
    assert.equal(page.headers.get("cache-control"), "public, max-age=60");
    assert.ok(page.text.includes(`<title>${sign160.name_ru} — знак календаря Цолькин (Кин 160)`));
    assert.ok(page.text.includes(`rel="canonical" href="${SITE_URL}/znak/${sign160.slug}"`));
    assert.ok(page.text.includes(sign160.short_text));
    assert.ok(page.text.includes(`href="/znak/${sign159.slug}"`));
    assert.ok(page.text.includes(`href="/znak/${sign161.slug}"`));
    assert.ok(!/\{\{\w+\}\}/.test(page.text));
    const csp = page.headers.get("content-security-policy");
    assert.ok(nonceFromCsp(csp));
    assert.ok(page.text.includes(`nonce="${nonceFromCsp(csp)}"`));
    // SSR не сливает платный полный текст и персональные разделы
    assert.ok(!page.text.includes(sign160.content.advice.slice(0, 60)));
    assert.ok(!page.text.includes(sign160.content.practice.slice(0, 60)));
    assert.ok(page.text.includes("299 ₽"));
    const ldMatch = /<script type="application\/ld\+json" nonce="[^"]+">([\s\S]*?)<\/script>/.exec(
      page.text,
    );
    assert.ok(ldMatch);
    assert.doesNotThrow(() => JSON.parse(ldMatch[1]));

    // 301 без слэша
    const slash = await t.request(`/znak/${sign160.slug}/`);
    assert.equal(slash.status, 301);
    assert.equal(slash.location, `/znak/${sign160.slug}`);

    assert.equal((await t.request("/znak")).status, 301);
    assert.equal((await t.request("/znak")).location, "/znak-dnya");
    assert.equal((await t.request("/znak/no-such-sign")).status, 404);
    assert.equal((await t.request("/znak/BAD_SLUG")).status, 404);

    // Знак дня
    const today = todayString("Europe/Moscow");
    const todayInfo = calculateKin(today);
    const todaySign = edition.signs[todayInfo.kin - 1];
    const daily = await t.request("/znak-dnya");
    assert.equal(daily.status, 200);
    assert.equal(daily.headers.get("cache-control"), "public, max-age=60");
    assert.ok(daily.text.includes(today));
    assert.ok(daily.text.includes(todaySign.name_ru));
    assert.ok(daily.text.includes(`Кин ${todayInfo.kin}`));
    assert.ok(!/\{\{\w+\}\}/.test(daily.text));
    const dailySlash = await t.request("/znak-dnya/");
    assert.equal(dailySlash.status, 301);
    assert.equal(dailySlash.location, "/znak-dnya");

    // Отписка без/с неверным токеном
    const unsub = await t.request("/unsubscribe?token=invalid");
    assert.equal(unsub.status, 200);
    assert.ok(unsub.text.includes("Ссылка недействительна"));
    assert.match(unsub.text, /<meta name="robots" content="noindex, nofollow">/);
    assert.equal(unsub.headers.get("cache-control"), "no-store");

    // Sitemap: 260 знаков + 11 фиксированных URL
    const sitemap = await t.request("/sitemap.xml");
    assert.equal(sitemap.status, 200);
    assert.match(sitemap.headers.get("content-type"), /^application\/xml/);
    assert.ok(sitemap.text.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.equal((sitemap.text.match(/<url>/g) || []).length, 271);
    for (const sign of edition.signs) {
      assert.ok(sitemap.text.includes(`${SITE_URL}/znak/${sign.slug}`), sign.slug);
    }
    assert.ok(sitemap.text.includes(`${SITE_URL}/biblioteka/`));
    assert.ok(sitemap.text.includes(`${SITE_URL}/biblioteka/kak-ustroen-czolkin.html`));
    assert.ok(sitemap.text.includes(`${SITE_URL}/legal/offer.html`));

    const robots = await t.request("/robots.txt");
    assert.equal(robots.status, 200);
    assert.ok(robots.text.includes("Disallow: /admin"));
    assert.ok(robots.text.includes("Disallow: /api/"));
    assert.ok(robots.text.includes("Disallow: /oracle"));
    assert.ok(robots.text.includes(`Sitemap: ${SITE_URL}/sitemap.xml`));
  } finally {
    await t.close();
  }
});

test("библиотека, юридические страницы и шаблонизация", async () => {
  const t = await startTestApp();
  try {
    const articlePages = [
      "/biblioteka/",
      "/biblioteka/kak-ustroen-czolkin.html",
      "/biblioteka/kin-ton-i-pechat.html",
      "/biblioteka/totemy-kamni-i-cveta.html",
    ];
    const legalPages = [
      "/legal/offer.html",
      "/legal/privacy.html",
      "/legal/consent.html",
      "/legal/cookies.html",
      "/legal/refund.html",
    ];
    const pages = [...articlePages, ...legalPages];
    for (const pagePath of pages) {
      const page = await t.request(pagePath);
      assert.equal(page.status, 200, pagePath);
      assert.match(page.headers.get("content-type"), /^text\/html/, pagePath);
      assert.ok(!/\{\{\w+\}\}/.test(page.text), `плейсхолдеры в ${pagePath}`);
      assert.ok(page.text.includes("ИП Руденко Дмитрий Сергеевич"), pagePath);
      assert.ok(page.text.includes("oracle.kina@yandex.ru"), pagePath);
      assert.ok(page.text.includes("https://t.me/oraclekina"), pagePath);
      assert.ok(!page.text.includes("oracle-kina.ru"), pagePath);
      assert.ok(page.headers.get("content-security-policy"), pagePath);
    }
    for (const pagePath of articlePages) {
      const page = await t.request(pagePath);
      const csp = page.headers.get("content-security-policy");
      assert.ok(nonceFromCsp(csp), pagePath);
      const ldMatch = /<script type="application\/ld\+json" nonce="([^"]+)">([\s\S]*?)<\/script>/.exec(
        page.text,
      );
      assert.ok(ldMatch, `JSON-LD в ${pagePath}`);
      assert.equal(ldMatch[1], nonceFromCsp(csp), `nonce JSON-LD в ${pagePath}`);
      assert.doesNotThrow(() => JSON.parse(ldMatch[2]), `JSON-LD валиден в ${pagePath}`);
    }

    const offer = await t.request("/legal/offer.html");
    assert.ok(offer.text.includes("299 ₽"));
    assert.ok(offer.text.includes("550608187157"));

    // Внутренние ссылки библиотеки ведут на существующие страницы
    const library = await t.request("/biblioteka/");
    for (const match of library.text.matchAll(/href="(\/[^"#?]*)/g)) {
      const href = match[1];
      if (href.startsWith("/css/") || href.startsWith("/js/") || href.startsWith("/favicon")) continue;
      const target = await t.request(href);
      assert.ok(target.status === 200 || target.status === 301, `битая ссылка ${href}`);
    }
  } finally {
    await t.close();
  }
});

test("404, методы, обход путей, dotfiles и запрет доступа к серверным файлам", async () => {
  const t = await startTestApp();
  try {
    const notFound = await t.request("/no-such-page");
    assert.equal(notFound.status, 404);
    assert.match(notFound.headers.get("content-type"), /^text\/html/);
    assert.ok(notFound.text.includes("Страница не найдена"));
    assert.ok(notFound.headers.get("content-security-policy"));
    assert.ok(!notFound.text.includes("at Object."), "нет stack trace");

    const apiNotFound = await t.request("/api/no-such");
    assert.equal(apiNotFound.status, 404);
    assert.match(apiNotFound.headers.get("content-type"), /^application\/json/);
    assert.deepEqual(apiNotFound.json, { ok: false, error: "Не найдено" });

    // Методы
    const postRoot = await t.request("/", { method: "POST" });
    assert.equal(postRoot.status, 405);
    assert.match(postRoot.headers.get("content-type"), /^text\/plain/);
    const patchApi = await t.request("/api/sign", { method: "PATCH", body: {} });
    assert.equal(patchApi.status, 405);
    assert.equal(patchApi.headers.get("allow"), "POST");
    const postHealth = await t.request("/api/health", { method: "POST", body: {} });
    assert.equal(postHealth.status, 405);
    assert.equal(postHealth.headers.get("allow"), "GET");
    const options = await t.request("/api/health", { method: "OPTIONS" });
    assert.equal(options.status, 405);

    // Обход путей, dotfiles и серверные файлы
    const blockedPaths = [
      "/..%2fpackage.json",
      "/css/..%2f..%2fpackage.json",
      "/.env",
      "/%2eenv",
      "/.git%2fconfig",
      "/server/index.js",
      "/server/data/edition-2027.json",
      "/data/maya.sqlite",
      "/package.json",
      "/node_modules/nodemailer/package.json",
    ];
    for (const blocked of blockedPaths) {
      const res = await t.request(blocked);
      assert.equal(res.status, 404, blocked);
      assert.ok(!res.text.includes("createApp"), blocked);
      assert.ok(!res.text.includes("ADMIN_PASSWORD"), blocked);
      assert.ok(!res.text.includes("rootDir"), blocked);
    }
    const backslash = await t.request("/..%5cpackage.json");
    assert.equal(backslash.status, 400);
    const badEncoding = await t.request("/%E0%A4%A");
    assert.equal(badEncoding.status, 400);
  } finally {
    await t.close();
  }
});

test("без Метрики CSP не пускает mc.yandex.ru; production добавляет HSTS", async () => {
  const dev = await startTestApp();
  try {
    const home = await dev.request("/");
    assert.equal(home.status, 200);
    assert.ok(!home.headers.get("content-security-policy").includes("mc.yandex.ru"));
    assert.match(home.text, /<meta name="ok-metrika-id" content="">/);
  } finally {
    await dev.close();
  }

  const prod = await startTestApp({
    env: {
      NODE_ENV: "production",
      ADMIN_PASSWORD: "production-password-long",
      PAYMENTS_PROVIDER: "mock",
    },
  });
  try {
    const home = await prod.request("/");
    assert.equal(home.status, 200);
    assert.equal(
      home.headers.get("strict-transport-security"),
      "max-age=31536000; includeSubDomains",
    );
    assert.match(home.headers.get("content-security-policy"), /upgrade-insecure-requests/);
    assert.ok(!home.headers.get("content-security-policy").includes("mc.yandex.ru"));
  } finally {
    await prod.close();
  }
});

test("в режиме ЮKassa /payment/mock недоступен", async () => {
  const payments = {
    provider: "yookassa",
    supportsWebhook: true,
    async createPayment() {
      throw new Error("не используется");
    },
    async fetchPayment() {
      throw new Error("не используется");
    },
  };
  const t = await startTestApp({
    env: { PAYMENTS_PROVIDER: "yookassa", YOOKASSA_SHOP_ID: "s", YOOKASSA_SECRET_KEY: "k" },
    payments,
  });
  try {
    assert.equal((await t.request("/payment/mock")).status, 404);
    assert.equal((await t.request("/api/public-config")).json.mockPayments, false);
  } finally {
    await t.close();
  }
});
