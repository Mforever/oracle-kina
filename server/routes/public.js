"use strict";

const {
  HttpError,
  clientIp,
  normalizeEmail,
  isValidEmail,
  randomId,
} = require("../services/security");
const { readJsonBody } = require("../services/security");
const { sendJson } = require("../http");
const { formatPrice } = require("../views/pages");
const { getSettings } = require("../db");

function limit(res, limiter, key, max, windowMs, message) {
  const result = limiter.hit(key, max, windowMs);
  if (result.allowed) return true;
  sendJson(
    res,
    429,
    { ok: false, error: message || "Слишком много запросов. Попробуйте чуть позже." },
    { "Retry-After": String(result.retryAfterSec) },
  );
  return false;
}

function requireString(value, max = 256) {
  return typeof value === "string" && value.length > 0 && value.length <= max ? value : null;
}

async function handlePublicApi(ctx) {
  const {
    req,
    res,
    url,
    pathname,
    config,
    db,
    oracle,
    payments,
    limiter,
    mailer,
  } = ctx;

  if (!pathname.startsWith("/api/")) return false;
  const method = req.method;

  if (pathname === "/api/health") {
    if (method !== "GET" && method !== "HEAD") {
      sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "GET" });
      return true;
    }
    sendJson(res, 200, { ok: true, editionYear: config.editionYear });
    return true;
  }

  if (pathname === "/api/public-config") {
    if (method !== "GET" && method !== "HEAD") {
      sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "GET" });
      return true;
    }
    const settings = getSettings(db);
    const telegram = String(settings.contact_telegram || "@oraclekina");
    sendJson(
      res,
      200,
      {
        ok: true,
        siteUrl: config.siteUrl,
        editionYear: config.editionYear,
        price: {
          amountCents: Number(settings.price_cents),
          currency: settings.currency || "RUB",
          formatted: formatPrice(settings.price_cents),
        },
        contacts: {
          email: settings.contact_email,
          telegram,
          telegramUrl: `https://t.me/${telegram.replace(/^@/, "")}`,
        },
        legal: { name: settings.legal_name, inn: settings.legal_inn },
        mockPayments: payments.provider === "mock" && !config.isProduction,
      },
      { "Cache-Control": "no-store" },
    );
    return true;
  }

  if (pathname === "/api/sign") {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "POST" });
      return true;
    }
    if (!limit(res, limiter, `sign:${clientIp(req, config)}`, config.limits.signPerMinute, 60_000)) {
      return true;
    }
    const body = await readJsonBody(req, config.limits.bodyBytes);
    const date = requireString(body.date, 32);
    if (!date) {
      sendJson(res, 400, { ok: false, error: "Укажите дату рождения" });
      return true;
    }
    const result = oracle.getPreview(date);
    if (result.error) {
      sendJson(res, 400, { ok: false, error: result.error });
      return true;
    }
    sendJson(res, 200, { ok: true, ...result.preview });
    return true;
  }

  if (pathname === "/api/orders") {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "POST" });
      return true;
    }
    if (
      !limit(
        res,
        limiter,
        `order:${clientIp(req, config)}`,
        config.limits.orderPerTenMinutes,
        10 * 60_000,
        "Слишком много попыток оформления. Попробуйте через несколько минут.",
      )
    ) {
      return true;
    }
    const body = await readJsonBody(req, config.limits.bodyBytes);
    const date = requireString(body.date, 32);
    const email = requireString(body.email, 254);
    if (body.agree !== true) {
      sendJson(res, 400, {
        ok: false,
        error: "Подтвердите согласие с офертой и политикой конфиденциальности",
      });
      return true;
    }
    if (!date || !email || !isValidEmail(normalizeEmail(email))) {
      sendJson(res, 400, { ok: false, error: "Проверьте дату рождения и email" });
      return true;
    }
    const result = await oracle.createOrder({ birthDate: date, email });
    if (result.error) {
      sendJson(res, result.status || 400, { ok: false, error: result.error });
      return true;
    }
    sendJson(res, 201, { ok: true, ...result });
    return true;
  }

  if (pathname === "/api/orders/status") {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "POST" });
      return true;
    }
    if (!limit(res, limiter, `status:${clientIp(req, config)}`, 120, 60_000)) return true;
    const body = await readJsonBody(req, config.limits.bodyBytes);
    const orderId = requireString(body.orderId, 64);
    const accessKey = requireString(body.accessKey, 256);
    if (!orderId || !accessKey) {
      sendJson(res, 400, { ok: false, error: "Недостаточно данных" });
      return true;
    }
    const result = oracle.getOrderStatus(orderId, accessKey);
    if (!result) {
      sendJson(res, 404, { ok: false, error: "Заказ не найден" });
      return true;
    }
    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  if (pathname === "/api/orders/claim") {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "POST" });
      return true;
    }
    if (!limit(res, limiter, `claim:${clientIp(req, config)}`, 30, 60_000)) return true;
    const body = await readJsonBody(req, config.limits.bodyBytes);
    const orderId = requireString(body.orderId, 64);
    const accessKey = requireString(body.accessKey, 256);
    if (!orderId || !accessKey) {
      sendJson(res, 400, { ok: false, error: "Недостаточно данных" });
      return true;
    }
    const result = oracle.claimOrderAccess(orderId, accessKey);
    if (!result) {
      sendJson(res, 404, { ok: false, error: "Заказ не найден" });
      return true;
    }
    sendJson(res, 200, { ok: true, ...result });
    return true;
  }

  if (pathname === "/api/orders/confirm") {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "POST" });
      return true;
    }
    if (!limit(res, limiter, `confirm:${clientIp(req, config)}`, 30, 60_000)) return true;
    const body = await readJsonBody(req, config.limits.bodyBytes);
    const orderId = requireString(body.orderId, 64);
    const accessKey = requireString(body.accessKey, 256);
    if (!orderId || !accessKey) {
      sendJson(res, 400, { ok: false, error: "Недостаточно данных" });
      return true;
    }
    const order = oracle.verifyOrderAccess(orderId, accessKey);
    if (!order) {
      sendJson(res, 404, { ok: false, error: "Заказ не найден" });
      return true;
    }
    if (order.status === "paid") {
      sendJson(res, 200, { ok: true, paid: true, status: "paid" });
      return true;
    }
    if (payments.provider !== "yookassa") {
      sendJson(res, 200, { ok: true, paid: false, status: order.status });
      return true;
    }
    const result = await oracle.reconcileOrder(order.public_id, `client:${clientIp(req, config)}`);
    if (result.error) {
      sendJson(res, result.status || 502, { ok: false, error: result.error });
      return true;
    }
    sendJson(res, 200, {
      ok: true,
      paid: Boolean(result.paid),
      status: result.status || (result.paid ? "paid" : order.status),
    });
    return true;
  }

  if (pathname === "/api/payments/mock/complete") {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "POST" });
      return true;
    }
    if (payments.provider !== "mock" || config.isProduction) {
      sendJson(res, 404, { ok: false, error: "Не найдено" });
      return true;
    }
    if (!limit(res, limiter, `mock:${clientIp(req, config)}`, 30, 60_000)) return true;
    const body = await readJsonBody(req, config.limits.bodyBytes);
    const orderId = requireString(body.orderId, 64);
    const accessKey = requireString(body.accessKey, 256);
    if (!orderId || !accessKey) {
      sendJson(res, 400, { ok: false, error: "Недостаточно данных" });
      return true;
    }
    const order = oracle.verifyOrderAccess(orderId, accessKey);
    if (!order) {
      sendJson(res, 404, { ok: false, error: "Заказ не найден" });
      return true;
    }
    if (order.status === "paid") {
      sendJson(res, 200, { ok: true, paid: true, status: "paid" });
      return true;
    }
    if (order.status !== "pending") {
      sendJson(res, 409, { ok: false, error: "Заказ уже отменён" });
      return true;
    }
    const result = await oracle.markOrderPaid(order.id, `mock-${randomId(8)}`, "mock-provider");
    if (result.error) {
      sendJson(res, result.status || 500, { ok: false, error: result.error });
      return true;
    }
    sendJson(res, 200, {
      ok: true,
      paid: true,
      status: "paid",
      emailSent: Boolean(result.emailResult && result.emailResult.delivered),
      emailMode: result.emailResult ? result.emailResult.mode : mailer.mode,
    });
    return true;
  }

  if (pathname === "/api/payments/mock/cancel") {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "POST" });
      return true;
    }
    if (payments.provider !== "mock" || config.isProduction) {
      sendJson(res, 404, { ok: false, error: "Не найдено" });
      return true;
    }
    const body = await readJsonBody(req, config.limits.bodyBytes);
    const orderId = requireString(body.orderId, 64);
    const accessKey = requireString(body.accessKey, 256);
    if (!orderId || !accessKey) {
      sendJson(res, 400, { ok: false, error: "Недостаточно данных" });
      return true;
    }
    const order = oracle.verifyOrderAccess(orderId, accessKey);
    if (!order) {
      sendJson(res, 404, { ok: false, error: "Заказ не найден" });
      return true;
    }
    oracle.markOrderCanceled(order.id, null, "mock-provider");
    sendJson(res, 200, { ok: true, status: "canceled" });
    return true;
  }

  if (pathname === "/api/payments/yookassa/webhook") {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "POST" });
      return true;
    }
    if (payments.provider !== "yookassa") {
      sendJson(res, 404, { ok: false, error: "Не найдено" });
      return true;
    }
    const body = await readJsonBody(req, config.limits.bodyBytes);
    const event = typeof body.event === "string" ? body.event : "";
    const object = body.object && typeof body.object === "object" ? body.object : {};
    const paymentId = typeof object.id === "string" ? object.id : "";
    if (!event || !paymentId || paymentId.length > 128) {
      sendJson(res, 400, { ok: false, error: "Некорректное событие" });
      return true;
    }
    const supported = ["payment.succeeded", "payment.canceled", "payment.waiting_for_capture"];
    if (!supported.includes(event)) {
      sendJson(res, 200, { ok: true, ignored: true });
      return true;
    }
    if (event === "payment.waiting_for_capture") {
      sendJson(res, 200, { ok: true, ignored: true });
      return true;
    }
    const order = oracle.findOrderByProviderPayment(paymentId);
    if (!order) {
      // Платёж не относится к нашим заказам — подтверждаем получение, чтобы не копить ретраи.
      db.prepare(
        "INSERT OR IGNORE INTO webhook_events (provider, event_id, payload, received_at) VALUES (?, ?, ?, ?)",
      ).run("yookassa", `${event}:${paymentId}:unknown`, null, new Date().toISOString());
      sendJson(res, 200, { ok: true, ignored: true });
      return true;
    }
    // Никогда не доверяем телу вебхука: статус, сумма и валюта перечитываются из API ЮKassa.
    const result = await oracle.reconcileOrder(order.public_id, "yookassa-webhook");
    if (result.error) {
      if (result.status === 502) {
        sendJson(res, 502, { ok: false, error: "Провайдер временно недоступен" });
        return true;
      }
      sendJson(res, 400, { ok: false, error: "Платёж не подтверждён" });
      return true;
    }
    db.prepare(
      "INSERT OR IGNORE INTO webhook_events (provider, event_id, payload, received_at) VALUES (?, ?, ?, ?)",
    ).run(
      "yookassa",
      `${event}:${paymentId}`,
      JSON.stringify({ event, paymentId, status: object.status || null }),
      new Date().toISOString(),
    );
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (pathname === "/api/restore") {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "POST" });
      return true;
    }
    if (
      !limit(
        res,
        limiter,
        `restore:${clientIp(req, config)}`,
        config.limits.restorePerTenMinutes,
        10 * 60_000,
        "Слишком много запросов. Попробуйте позже.",
      )
    ) {
      return true;
    }
    const body = await readJsonBody(req, config.limits.bodyBytes);
    const email = requireString(body.email, 254);
    if (!email || !isValidEmail(normalizeEmail(email))) {
      sendJson(res, 400, { ok: false, error: "Укажите корректный email" });
      return true;
    }
    await oracle.requestRestore(email);
    sendJson(res, 200, {
      ok: true,
      message:
        "Если оплаченный заказ с таким email найден, мы отправили на него письмо со ссылкой на Оракул.",
    });
    return true;
  }

  if (pathname === "/api/subscribe") {
    if (method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "POST" });
      return true;
    }
    if (
      !limit(
        res,
        limiter,
        `subscribe:${clientIp(req, config)}`,
        config.limits.subscribePerTenMinutes,
        10 * 60_000,
        "Слишком много запросов. Попробуйте позже.",
      )
    ) {
      return true;
    }
    const body = await readJsonBody(req, config.limits.bodyBytes);
    const email = requireString(body.email, 254);
    if (body.agree !== true) {
      sendJson(res, 400, { ok: false, error: "Подтвердите согласие на получение писем" });
      return true;
    }
    if (!email || !isValidEmail(normalizeEmail(email))) {
      sendJson(res, 400, { ok: false, error: "Укажите корректный email" });
      return true;
    }
    await oracle.subscribe(email, "site");
    sendJson(res, 200, {
      ok: true,
      message:
        "Если адрес указан верно, мы отправили письмо с подтверждением подписки и ссылкой на отписку.",
    });
    return true;
  }

  if (pathname === "/api/oracle") {
    if (method !== "GET") {
      sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "GET" });
      return true;
    }
    if (!limit(res, limiter, `oracle:${clientIp(req, config)}`, 60, 60_000)) return true;
    const token = url.searchParams.get("token");
    if (!token || token.length > 256) {
      sendJson(res, 400, { ok: false, error: "Ссылка недействительна" });
      return true;
    }
    const data = oracle.getOracleByToken(token);
    if (!data) {
      sendJson(res, 404, {
        ok: false,
        error: "Ссылка недействительна или устарела. Запросите новую на странице восстановления доступа.",
      });
      return true;
    }
    sendJson(
      res,
      200,
      { ok: true, ...data },
      { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
    );
    return true;
  }

  return false;
}

module.exports = { handlePublicApi };
