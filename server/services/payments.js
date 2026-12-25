"use strict";

const { randomId } = require("./security");

const YOOKASSA_API = "https://api.yookassa.ru/v3";

function rubAmount(cents) {
  return (Number(cents) / 100).toFixed(2);
}

function yookassaAuth(shopId, secretKey) {
  return "Basic " + Buffer.from(`${shopId}:${secretKey}`).toString("base64");
}

async function yookassaRequest(config, method, pathName, body, idempotenceKey) {
  const headers = {
    Authorization: yookassaAuth(config.payments.shopId, config.payments.secretKey),
    Accept: "application/json",
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (idempotenceKey) headers["Idempotence-Key"] = idempotenceKey;

  let response;
  try {
    response = await fetch(`${YOOKASSA_API}${pathName}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch (_) {
    throw new Error("Платёжный сервис временно недоступен");
  }

  let data = null;
  try {
    data = await response.json();
  } catch (_) {
    data = null;
  }
  if (!response.ok) {
    const safeDescription =
      data && typeof data.description === "string" ? data.description : `HTTP ${response.status}`;
    const error = new Error(`ЮKassa: ${safeDescription}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function createPayments(config) {
  const provider = config.payments.provider;

  async function createPayment(order) {
    const returnUrl = `${config.payments.returnUrlBase}/payment/success?order=${encodeURIComponent(order.publicId)}`;

    if (provider === "mock") {
      return {
        provider: "mock",
        id: `mock-${randomId(10)}`,
        status: "pending",
        confirmationUrl: `${config.siteUrl}/payment/mock?order=${encodeURIComponent(order.publicId)}`,
      };
    }

    const payment = await yookassaRequest(
      config,
      "POST",
      "/payments",
      {
        amount: { value: rubAmount(order.amountCents), currency: order.currency || "RUB" },
        capture: true,
        confirmation: { type: "redirect", return_url: returnUrl },
        description: `Оракул Кина · ${order.editionYear} — персональный отчёт`,
        metadata: { order_id: order.publicId },
      },
      `order-${order.publicId}`,
    );
    return {
      provider: "yookassa",
      id: payment.id,
      status: payment.status,
      confirmationUrl: payment.confirmation?.confirmation_url || "",
    };
  }

  async function fetchPayment(providerPaymentId) {
    if (provider !== "yookassa") {
      throw new Error("Проверка платежа доступна только для ЮKassa");
    }
    return yookassaRequest(config, "GET", `/payments/${encodeURIComponent(providerPaymentId)}`);
  }

  return {
    provider,
    supportsWebhook: provider === "yookassa",
    createPayment,
    fetchPayment,
  };
}

module.exports = { createPayments, rubAmount };
