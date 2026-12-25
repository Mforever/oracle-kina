"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { startTestApp, createOrder, tokenFromUrl } = require("./support/app");

function createFakeYooKassa() {
  let seq = 0;
  let lastPaymentId = null;
  let current = null;
  let failFetch = false;
  const calls = [];

  return {
    provider: "yookassa",
    supportsWebhook: true,
    calls,
    get lastPaymentId() {
      return lastPaymentId;
    },
    setFailFetch(value) {
      failFetch = value;
    },
    pending() {
      current = {
        id: lastPaymentId,
        status: "pending",
        amount: { value: (current && current.amount && current.amount.value) || "299.00", currency: "RUB" },
      };
    },
    succeed({ amount = "299.00", currency = "RUB" } = {}) {
      current = { id: lastPaymentId, status: "succeeded", amount: { value: amount, currency } };
    },
    cancel() {
      current = { id: lastPaymentId, status: "canceled" };
    },
    async createPayment(order) {
      seq += 1;
      lastPaymentId = `pay-${seq}`;
      current = {
        id: lastPaymentId,
        status: "pending",
        amount: { value: (order.amountCents / 100).toFixed(2), currency: order.currency },
      };
      calls.push(["create", lastPaymentId, order.publicId]);
      return {
        provider: "yookassa",
        id: lastPaymentId,
        status: "pending",
        confirmationUrl: `https://yookassa.test/checkout/${lastPaymentId}`,
      };
    },
    async fetchPayment(paymentId) {
      calls.push(["fetch", paymentId]);
      if (failFetch) throw new Error("сеть недоступна");
      if (!current || current.id !== paymentId) throw new Error("платёж не найден");
      return current;
    },
  };
}

function webhook(request, paymentId, event = "payment.succeeded", extra = {}) {
  return request("/api/payments/yookassa/webhook", {
    method: "POST",
    body: {
      type: "notification",
      event,
      object: { id: paymentId, status: extra.status || "succeeded", ...extra },
    },
  });
}

test("ЮKassa: вебхук не доверяет телу, проверяет статус/сумму/валюту через API", async () => {
  const payments = createFakeYooKassa();
  const t = await startTestApp({
    env: {
      PAYMENTS_PROVIDER: "yookassa",
      YOOKASSA_SHOP_ID: "shop-id",
      YOOKASSA_SECRET_KEY: "secret-key",
    },
    payments,
  });
  try {
    // В режиме ЮKassa тестовые mock-маршруты отключены
    assert.equal((await t.request("/payment/mock")).status, 404);
    assert.equal(
      (await t.request("/api/payments/mock/complete", { method: "POST", body: {} })).status,
      404,
    );
    assert.equal((await t.request("/api/public-config")).json.mockPayments, false);

    const created = await createOrder(t.request);
    assert.equal(created.status, 201);
    const { orderId, accessKey, paymentUrl } = created.json;
    assert.equal(paymentUrl, "https://yookassa.test/checkout/pay-1");
    const paymentId = payments.lastPaymentId;
    const order = () => t.app.db.prepare("SELECT * FROM orders WHERE public_id = ?").get(orderId);

    // Тело вебхука утверждает «succeeded», но провайдер ещё pending → заказ не оплачен
    const spoofed = await webhook(t.request, paymentId, "payment.succeeded", { status: "succeeded" });
    assert.equal(spoofed.status, 200);
    assert.equal(order().status, "pending");
    assert.equal(t.readOutbox().length, 0);
    assert.ok(payments.calls.some(([kind, id]) => kind === "fetch" && id === paymentId));

    // Провайдер подтверждает успех, но сумма не совпадает
    payments.succeed({ amount: "1.00" });
    const wrongAmount = await webhook(t.request, paymentId);
    assert.equal(wrongAmount.status, 400);
    assert.equal(wrongAmount.json.ok, false);
    assert.equal(order().status, "pending");
    assert.equal(t.readOutbox().length, 0);
    assert.ok(
      t.app.db
        .prepare("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'payment.reconcile_mismatch'")
        .get().c >= 1,
    );

    // Не та валюта
    payments.succeed({ amount: "299.00", currency: "USD" });
    const wrongCurrency = await webhook(t.request, paymentId);
    assert.equal(wrongCurrency.status, 400);
    assert.equal(order().status, "pending");
    assert.equal(t.readOutbox().length, 0);

    // Всё совпало — заказ оплачен, письмо отправлено
    payments.succeed({ amount: "299.00", currency: "RUB" });
    const ok = await webhook(t.request, paymentId);
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json, { ok: true });
    assert.equal(order().status, "paid");
    assert.ok(order().paid_at);
    assert.equal(order().provider, "yookassa");
    assert.equal(order().provider_payment_id, paymentId);
    assert.equal(t.readOutbox().length, 1);
    assert.ok(t.readOutbox()[0].html.includes("/oracle?token="));

    // Повторный вебхук идемпотентен, письмо не дублируется
    const replay = await webhook(t.request, paymentId);
    assert.equal(replay.status, 200);
    assert.equal(t.readOutbox().length, 1);

    // Claim и Оракул работают
    const claim = await t.request("/api/orders/claim", {
      method: "POST",
      body: { orderId, accessKey },
    });
    assert.equal(claim.status, 200);
    assert.equal(claim.json.paid, true);
    const token = tokenFromUrl(claim.json.oracleUrl);
    const oracle = await t.request(`/api/oracle?token=${encodeURIComponent(token)}`);
    assert.equal(oracle.status, 200);
    assert.equal(oracle.json.sign.id, 160);

    // Неизвестный платёж и прочие события
    const unknown = await webhook(t.request, "pay-unknown");
    assert.equal(unknown.status, 200);
    assert.equal(unknown.json.ignored, true);
    const capture = await webhook(t.request, paymentId, "payment.waiting_for_capture");
    assert.equal(capture.status, 200);
    assert.equal(capture.json.ignored, true);
    assert.equal((await webhook(t.request, "", "payment.succeeded")).status, 400);
    assert.equal((await webhook(t.request, paymentId, "refund.succeeded")).json.ignored, true);
    assert.equal(
      (await t.request("/api/payments/yookassa/webhook", { method: "GET" })).status,
      405,
    );
  } finally {
    await t.close();
  }
});

test("ЮKassa: confirm перепроверяет платёж, отмена и недоступность провайдера", async () => {
  const payments = createFakeYooKassa();
  const t = await startTestApp({
    env: {
      PAYMENTS_PROVIDER: "yookassa",
      YOOKASSA_SHOP_ID: "shop-id",
      YOOKASSA_SECRET_KEY: "secret-key",
    },
    payments,
  });
  try {
    // Заказ 1: confirm при pending, затем успех
    const first = await createOrder(t.request, { email: "first@example.com" });
    assert.equal(first.status, 201);
    const order1 = first.json;
    payments.pending();
    const confirmPending = await t.request("/api/orders/confirm", {
      method: "POST",
      body: { orderId: order1.orderId, accessKey: order1.accessKey },
    });
    assert.equal(confirmPending.status, 200);
    assert.equal(confirmPending.json.paid, false);
    assert.equal(confirmPending.json.status, "pending");

    const wrongKey = await t.request("/api/orders/confirm", {
      method: "POST",
      body: { orderId: order1.orderId, accessKey: "wrong" },
    });
    assert.equal(wrongKey.status, 404);

    payments.succeed({ amount: "299.00", currency: "RUB" });
    const confirmPaid = await t.request("/api/orders/confirm", {
      method: "POST",
      body: { orderId: order1.orderId, accessKey: order1.accessKey },
    });
    assert.equal(confirmPaid.status, 200);
    assert.equal(confirmPaid.json.paid, true);
    assert.equal(confirmPaid.json.status, "paid");
    assert.equal(t.readOutbox().length, 1);

    // Confirm для уже оплаченного не обращается к провайдеру
    const fetchCountBefore = payments.calls.filter(([kind]) => kind === "fetch").length;
    const confirmAgain = await t.request("/api/orders/confirm", {
      method: "POST",
      body: { orderId: order1.orderId, accessKey: order1.accessKey },
    });
    assert.equal(confirmAgain.status, 200);
    assert.equal(confirmAgain.json.paid, true);
    assert.equal(
      payments.calls.filter(([kind]) => kind === "fetch").length,
      fetchCountBefore,
    );
    assert.equal(t.readOutbox().length, 1);

    // Заказ 2: отмена через вебхук
    const second = await createOrder(t.request, { email: "second@example.com" });
    const order2 = second.json;
    payments.cancel();
    const canceledHook = await webhook(t.request, payments.lastPaymentId, "payment.canceled", {
      status: "canceled",
    });
    assert.equal(canceledHook.status, 200);
    const row2 = t.app.db.prepare("SELECT status FROM orders WHERE public_id = ?").get(order2.orderId);
    assert.equal(row2.status, "canceled");
    const claim2 = await t.request("/api/orders/claim", {
      method: "POST",
      body: { orderId: order2.orderId, accessKey: order2.accessKey },
    });
    assert.equal(claim2.json.paid, false);
    assert.equal(claim2.json.status, "canceled");
    assert.equal(t.readOutbox().length, 1);

    // Заказ 3: провайдер недоступен → 502, заказ остаётся pending, затем восстанавливается
    const third = await createOrder(t.request, { email: "third@example.com" });
    const order3 = third.json;
    payments.setFailFetch(true);
    const failedHook = await webhook(t.request, payments.lastPaymentId);
    assert.equal(failedHook.status, 502);
    assert.equal(
      t.app.db.prepare("SELECT status FROM orders WHERE public_id = ?").get(order3.orderId).status,
      "pending",
    );
    const failedConfirm = await t.request("/api/orders/confirm", {
      method: "POST",
      body: { orderId: order3.orderId, accessKey: order3.accessKey },
    });
    assert.equal(failedConfirm.status, 502);
    payments.setFailFetch(false);
    payments.succeed({ amount: "299.00", currency: "RUB" });
    const recovered = await t.request("/api/orders/confirm", {
      method: "POST",
      body: { orderId: order3.orderId, accessKey: order3.accessKey },
    });
    assert.equal(recovered.status, 200);
    assert.equal(recovered.json.paid, true);
    assert.equal(t.readOutbox().length, 2);
  } finally {
    await t.close();
  }
});

test("paymentMatchesOrder: id, статус, сумма и валюта", async () => {
  const payments = createFakeYooKassa();
  const t = await startTestApp({
    env: {
      PAYMENTS_PROVIDER: "yookassa",
      YOOKASSA_SHOP_ID: "shop-id",
      YOOKASSA_SECRET_KEY: "secret-key",
    },
    payments,
  });
  try {
    const { paymentMatchesOrder, expectedAmountValue } = t.app.oracle;
    const order = { provider_payment_id: "pay-1", amount_cents: 29900, currency: "RUB" };
    assert.equal(expectedAmountValue(order), "299.00");
    assert.equal(
      paymentMatchesOrder(
        { id: "pay-1", status: "succeeded", amount: { value: "299.00", currency: "RUB" } },
        order,
      ),
      true,
    );
    assert.equal(
      paymentMatchesOrder(
        { id: "pay-1", status: "succeeded", amount: { value: "299.00", currency: "rub" } },
        order,
      ),
      true,
    );
    assert.equal(
      paymentMatchesOrder(
        { id: "pay-2", status: "succeeded", amount: { value: "299.00", currency: "RUB" } },
        order,
      ),
      false,
    );
    assert.equal(
      paymentMatchesOrder(
        { id: "pay-1", status: "pending", amount: { value: "299.00", currency: "RUB" } },
        order,
      ),
      false,
    );
    assert.equal(
      paymentMatchesOrder(
        { id: "pay-1", status: "canceled", amount: { value: "299.00", currency: "RUB" } },
        order,
      ),
      false,
    );
    assert.equal(
      paymentMatchesOrder(
        { id: "pay-1", status: "succeeded", amount: { value: "298.00", currency: "RUB" } },
        order,
      ),
      false,
    );
    assert.equal(
      paymentMatchesOrder(
        { id: "pay-1", status: "succeeded", amount: { value: "299.00", currency: "USD" } },
        order,
      ),
      false,
    );
    assert.equal(
      paymentMatchesOrder(
        { id: "pay-1", status: "succeeded", amount: { value: "299.01", currency: "RUB" } },
        order,
      ),
      false,
    );
    assert.equal(paymentMatchesOrder(null, order), false);
    assert.equal(
      paymentMatchesOrder({ id: "pay-1", status: "succeeded" }, order),
      false,
    );
  } finally {
    await t.close();
  }
});
