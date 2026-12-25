"use strict";

const path = require("path");

const ROOT = path.join(__dirname, "..");

function bool(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  return /^(1|true|yes|on)$/i.test(String(value));
}

function int(value, fallback) {
  const n = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Конфигурация читается из окружения. Секреты никогда не попадают в ответы API
 * и не выводятся в логи. Значения по умолчанию безопасны для локальной разработки,
 * но в production обязательны ADMIN_PASSWORD и явный SITE_URL/PAYMENTS_PROVIDER.
 */
function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || "development";
  const isProduction = nodeEnv === "production";
  const provider =
    env.PAYMENTS_PROVIDER ||
    (env.YOOKASSA_SHOP_ID && env.YOOKASSA_SECRET_KEY ? "yookassa" : "mock");

  return {
    rootDir: ROOT,
    publicDir: path.join(ROOT, "public"),
    nodeEnv,
    isProduction,
    host: env.HOST || "127.0.0.1",
    port: int(env.PORT, 3000),
    siteUrl: String(env.SITE_URL || "https://maya-calendar.ru").replace(/\/+$/, ""),
    adminPassword: env.ADMIN_PASSWORD || "",
    sessionTtlMs: int(env.SESSION_TTL_HOURS, 12) * 60 * 60 * 1000,
    dbPath: env.DATABASE_PATH || path.join(ROOT, "data", "maya.sqlite"),
    editionYear: int(env.EDITION_YEAR, 2027),
    trustProxy: bool(env.TRUST_PROXY, false),
    timezone: env.SITE_TIMEZONE || "Europe/Moscow",
    payments: {
      provider,
      shopId: env.YOOKASSA_SHOP_ID || "",
      secretKey: env.YOOKASSA_SECRET_KEY || "",
      returnUrlBase: String(env.PAYMENT_RETURN_URL || env.SITE_URL || "https://maya-calendar.ru").replace(/\/+$/, ""),
    },
    smtp: {
      host: env.SMTP_HOST || "smtp.yandex.ru",
      port: int(env.SMTP_PORT, 465),
      secure: bool(env.SMTP_SECURE, true),
      user: env.SMTP_USER || "",
      pass: env.SMTP_PASS || "",
      from: env.SMTP_FROM || '"Оракул Кина" <oracle.kina@yandex.ru>',
    },
    outboxDir: env.OUTBOX_DIR || path.join(ROOT, "data", "outbox"),
    mailMode: String(env.MAIL_MODE || "auto").trim().toLowerCase(),
    analytics: {
      metrikaId: env.YANDEX_METRIKA_ID || "",
    },
    update: {
      enabled: bool(env.UPDATE_ENABLED, isProduction),
      branch: String(env.UPDATE_BRANCH || "main").trim() || "main",
      autoRestart: bool(env.UPDATE_AUTO_RESTART, isProduction),
    },
    limits: {
      bodyBytes: int(env.MAX_BODY_BYTES, 64 * 1024),
      signPerMinute: int(env.RATE_SIGN_PER_MINUTE, 60),
      orderPerTenMinutes: int(env.RATE_ORDER_PER_10_MIN, 10),
      subscribePerTenMinutes: int(env.RATE_SUBSCRIBE_PER_10_MIN, 10),
      restorePerTenMinutes: int(env.RATE_RESTORE_PER_10_MIN, 5),
      loginMaxAttempts: int(env.MAX_LOGIN_ATTEMPTS, 5),
      loginBlockMs: int(env.LOGIN_BLOCK_MINUTES, 15) * 60 * 1000,
    },
  };
}

function assertRunnableConfig(config) {
  const errors = [];
  if (!config.adminPassword) {
    errors.push("ADMIN_PASSWORD не задан. Укажите надёжный пароль администратора в .env");
  }
  if (config.adminPassword && config.adminPassword.length < 12 && config.isProduction) {
    errors.push("ADMIN_PASSWORD в production должен быть не короче 12 символов");
  }
  if (config.payments.provider === "yookassa") {
    if (!config.payments.shopId || !config.payments.secretKey) {
      errors.push("Для PAYMENTS_PROVIDER=yookassa нужны YOOKASSA_SHOP_ID и YOOKASSA_SECRET_KEY");
    }
  }
  if (!["yookassa", "mock"].includes(config.payments.provider)) {
    errors.push("PAYMENTS_PROVIDER должен быть yookassa или mock");
  }
  if (config.isProduction && config.payments.provider === "mock") {
    errors.push("PAYMENTS_PROVIDER=mock запрещён в production — укажите yookassa");
  }
  if (!["auto", "smtp", "outbox"].includes(config.mailMode)) {
    errors.push("MAIL_MODE должен быть auto, smtp или outbox");
  }
  if ((config.mailMode === "smtp" || config.isProduction) && (!config.smtp.user || !config.smtp.pass)) {
    errors.push("Нужны SMTP_USER и SMTP_PASS: MAIL_MODE=smtp и production требуют рабочей почты для выдачи доступа");
  }
  if (config.isProduction && config.mailMode === "outbox") {
    errors.push("MAIL_MODE=outbox запрещён в production — письма с доступом не будут доставлены");
  }
  if (config.editionYear !== 2027) {
    errors.push("В этой версии поддерживается только издание 2027 (EDITION_YEAR=2027)");
  }
  if (!/^https?:\/\//.test(config.siteUrl)) {
    errors.push("SITE_URL должен начинаться с http:// или https://");
  }
  if (config.update && config.update.enabled) {
    const branch = config.update.branch;
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch) ||
      branch.includes("..") ||
      branch.endsWith("/")
    ) {
      errors.push("UPDATE_BRANCH содержит недопустимые символы");
    }
  }
  if (errors.length) {
    throw new Error("Конфигурация некорректна:\n- " + errors.join("\n- "));
  }
  return config;
}

module.exports = { loadConfig, assertRunnableConfig };
