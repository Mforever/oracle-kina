"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { sha256 } = require("../server/services/security");
const {
  startTestApp,
  createOrder,
  completeMockOrder,
  tokenFromUrl,
} = require("./support/app");

test("превью знака: Кин 160, без полного текста, цена из настроек", async () => {
  const t = await startTestApp();
  try {
    const sign160 = await t.request("/api/sign", {
      method: "POST",
      body: { date: "21.12.2012" },
    });
    assert.equal(sign160.status, 200);
    assert.equal(sign160.json.ok, true);
    assert.equal(sign160.json.kin, 160);
    assert.equal(sign160.json.editionYear, 2027);
    assert.equal(sign160.json.sign.name_ru, "Самосущный Ахау");
    assert.equal(sign160.json.sign.tone.id, 4);
    assert.equal(sign160.json.sign.tone.quality, "Форма");
    assert.equal(sign160.json.sign.seal.name_ru, "Ахау");
    assert.equal(sign160.json.sign.seal.element, "Свет");
    assert.equal(sign160.json.sign.seal.totem, "солнце");
    assert.ok(sign160.json.sign.short_text.includes("Самосущный Ахау"));
    assert.equal(sign160.json.price.amountCents, 29900);
    assert.equal(sign160.json.price.currency, "RUB");
    // Важно: бесплатное превью не содержит полного текста и годового слоя
    assert.equal(sign160.json.sign.full_text, undefined);
    assert.equal(sign160.json.fullText, undefined);
    assert.equal(sign160.json.content, undefined);
    assert.ok(!sign160.text.includes("fullText"));
    assert.ok(!sign160.text.includes("advice"));

    const sign1 = await t.request("/api/sign", { method: "POST", body: { date: "21.12.2012" } });
    assert.equal(sign1.status, 200);
    const anotherDate = await t.request("/api/sign", { method: "POST", body: { date: "01.01.2000" } });
    assert.equal(anotherDate.status, 200);
    assert.ok(anotherDate.json.kin >= 1 && anotherDate.json.kin <= 260);

    assert.equal((await t.request("/api/sign", { method: "POST", body: {} })).status, 400);
    assert.equal(
      (await t.request("/api/sign", { method: "POST", body: { date: "31.02.2000" } })).status,
      400,
    );
    assert.equal(
      (await t.request("/api/sign", { method: "POST", body: { date: "01.01.2999" } })).status,
      400,
    );
    assert.equal((await t.request("/api/sign", { method: "GET" })).status, 405);
  } finally {
    await t.close();
  }
});

test("заказ → mock-оплата → письмо → claim → Оракул по токену", async () => {
  const t = await startTestApp();
  try {
    // Валидация оформления
    const noAgree = await createOrder(t.request, { agree: false });
    assert.equal(noAgree.status, 400);
    const badEmail = await createOrder(t.request, { email: "not-an-email" });
    assert.equal(badEmail.status, 400);
    const badDate = await createOrder(t.request, { date: "32.13.2012" });
    assert.equal(badDate.status, 400);

    // Тип контента и размер тела
    const wrongCt = await t.request("/api/orders", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ date: "21.12.2012", email: "user@example.com", agree: true }),
    });
    assert.equal(wrongCt.status, 415);
    const badJson = await t.request("/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not-json",
    });
    assert.equal(badJson.status, 400);

    const created = await createOrder(t.request, { email: " User@Example.COM " });
    assert.equal(created.status, 201);
    const { orderId, accessKey, paymentUrl, amountCents } = created.json;
    assert.equal(created.json.ok, true);
    assert.equal(amountCents, 29900);
    assert.match(orderId, /^[a-f0-9]{24}$/);
    assert.ok(accessKey.length >= 32);
    assert.ok(paymentUrl.startsWith("https://maya-calendar.ru/payment/mock?order="));

    // В БД хранятся только хеши
    const orderRow = t.app.db.prepare("SELECT * FROM orders WHERE public_id = ?").get(orderId);
    assert.equal(orderRow.email, "user@example.com");
    assert.equal(orderRow.status, "pending");
    assert.equal(orderRow.access_key_hash, sha256(accessKey));
    assert.notEqual(orderRow.access_key_hash, accessKey);
    assert.equal(orderRow.provider, "mock");

    // До оплаты: статус pending, claim не выдаёт ссылку, Оракул недоступен
    const statusBefore = await t.request("/api/orders/status", {
      method: "POST",
      body: { orderId, accessKey },
    });
    assert.equal(statusBefore.status, 200);
    assert.deepEqual(statusBefore.json, { ok: true, status: "pending", paid: false });

    const claimBefore = await t.request("/api/orders/claim", {
      method: "POST",
      body: { orderId, accessKey },
    });
    assert.equal(claimBefore.status, 200);
    assert.equal(claimBefore.json.paid, false);
    assert.equal(claimBefore.json.oracleUrl, undefined);
    assert.equal(
      t.app.db.prepare("SELECT COUNT(*) AS c FROM entitlements").get().c,
      0,
    );

    assert.equal(
      (await t.request(`/api/oracle?token=not-a-real-token`)).status,
      404,
    );
    assert.equal((await t.request("/api/oracle")).status, 400);
    assert.equal(
      (
        await t.request("/api/orders/status", {
          method: "POST",
          body: { orderId, accessKey: "wrong-key" },
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await t.request("/api/orders/claim", {
          method: "POST",
          body: { orderId, accessKey: "wrong-key" },
        })
      ).status,
      404,
    );

    // Mock-оплата
    const completed = await completeMockOrder(t.request, orderId, accessKey);
    assert.equal(completed.status, 200);
    assert.equal(completed.json.paid, true);
    assert.equal(completed.json.status, "paid");
    assert.equal(completed.json.emailSent, true);
    assert.equal(completed.json.emailMode, "outbox");

    const paidRow = t.app.db.prepare("SELECT * FROM orders WHERE public_id = ?").get(orderId);
    assert.equal(paidRow.status, "paid");
    assert.ok(paidRow.paid_at);
    assert.ok(paidRow.email_sent_at);
    assert.match(paidRow.provider_payment_id, /^mock-/);

    // Письмо доставлено в outbox с рабочей ссылкой
    const outbox = t.readOutbox();
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].to, "user@example.com");
    assert.match(outbox[0].subject, /2027/);
    assert.ok(outbox[0].subject.includes("Самосущный Ахау"));
    assert.ok(outbox[0].html.includes("/oracle?token="));
    assert.ok(outbox[0].text.includes("Самосущный Ахау"));
    const mailToken = tokenFromUrl(outbox[0].text);
    assert.ok(mailToken);

    // Токен из письма уже открывает Оракул (ссылка постоянная)
    const viaEmail = await t.request(`/api/oracle?token=${encodeURIComponent(mailToken)}`);
    assert.equal(viaEmail.status, 200);
    assert.equal(viaEmail.json.ok, true);
    assert.equal(viaEmail.json.editionYear, 2027);
    assert.equal(viaEmail.json.sign.id, 160);
    assert.equal(viaEmail.json.sign.name_ru, "Самосущный Ахау");
    assert.ok(viaEmail.json.content.fullText.length > 400);
    assert.ok(viaEmail.json.content.shortText.includes("Самосущный Ахау"));
    assert.ok(viaEmail.json.content.sphere.text.includes("2027"));
    assert.ok(viaEmail.json.content.advice);
    assert.ok(viaEmail.json.content.practice);
    assert.equal(viaEmail.json.email, undefined);
    assert.equal(viaEmail.json.accessKey, undefined);
    assert.equal(viaEmail.headers.get("cache-control"), "no-store");
    assert.equal(viaEmail.headers.get("referrer-policy"), "no-referrer");

    // Повторное complete идемпотентно и не шлёт второе письмо
    const completedAgain = await completeMockOrder(t.request, orderId, accessKey);
    assert.equal(completedAgain.status, 200);
    assert.equal(completedAgain.json.paid, true);
    assert.equal(t.readOutbox().length, 1);

    // Claim выдаёт новый токен; в БД только хеш
    const claim = await t.request("/api/orders/claim", {
      method: "POST",
      body: { orderId, accessKey },
    });
    assert.equal(claim.status, 200);
    assert.equal(claim.json.paid, true);
    assert.match(claim.json.oracleUrl, /^\/oracle\?token=/);
    const claimedToken = tokenFromUrl(claim.json.oracleUrl);
    assert.ok(claimedToken);
    const tokens = t.app.db.prepare("SELECT token_hash FROM entitlements").all();
    assert.ok(tokens.length >= 2);
    for (const row of tokens) {
      assert.equal(row.token_hash.length, 64);
      assert.notEqual(row.token_hash, claimedToken);
    }
    assert.ok(tokens.some((row) => row.token_hash === sha256(claimedToken)));

    const viaClaim = await t.request(`/api/oracle?token=${encodeURIComponent(claimedToken)}`);
    assert.equal(viaClaim.status, 200);
    assert.equal(viaClaim.json.sign.slug, "160-samosushchnyy-akhau");

    // Статус после оплаты
    const statusAfter = await t.request("/api/orders/status", {
      method: "POST",
      body: { orderId, accessKey },
    });
    assert.equal(statusAfter.status, 200);
    assert.deepEqual(statusAfter.json, { ok: true, status: "paid", paid: true });

    // Аудит
    const actions = t.app.db
      .prepare("SELECT action FROM audit_log ORDER BY id")
      .all()
      .map((r) => r.action);
    assert.ok(actions.includes("order.created"));
    assert.ok(actions.includes("payment.created"));
    assert.ok(actions.includes("order.paid"));
    assert.ok(actions.includes("email.delivered"));
  } finally {
    await t.close();
  }
});

test("mock-отмена: заказ нельзя оплатить или открыть", async () => {
  const t = await startTestApp();
  try {
    const created = await createOrder(t.request);
    assert.equal(created.status, 201);
    const { orderId, accessKey } = created.json;

    const canceled = await t.request("/api/payments/mock/cancel", {
      method: "POST",
      body: { orderId, accessKey },
    });
    assert.equal(canceled.status, 200);
    assert.equal(canceled.json.status, "canceled");

    const complete = await completeMockOrder(t.request, orderId, accessKey);
    assert.equal(complete.status, 409);

    const claim = await t.request("/api/orders/claim", {
      method: "POST",
      body: { orderId, accessKey },
    });
    assert.equal(claim.status, 200);
    assert.equal(claim.json.paid, false);
    assert.equal(claim.json.status, "canceled");

    const row = t.app.db.prepare("SELECT status FROM orders WHERE public_id = ?").get(orderId);
    assert.equal(row.status, "canceled");
    assert.equal(t.readOutbox().length, 0);

    const wrongKey = await completeMockOrder(t.request, orderId, "nope");
    assert.equal(wrongKey.status, 404);
  } finally {
    await t.close();
  }
});

test("восстановление доступа и подписка/отписка", async () => {
  const t = await startTestApp();
  try {
    const created = await createOrder(t.request, { email: "buyer@example.com" });
    const { orderId, accessKey } = created.json;
    await completeMockOrder(t.request, orderId, accessKey);
    assert.equal(t.readOutbox().length, 1);

    // Восстановление: оплаченный email получает новую рабочую ссылку
    const restore = await t.request("/api/restore", {
      method: "POST",
      body: { email: " Buyer@Example.com " },
    });
    assert.equal(restore.status, 200);
    assert.equal(restore.json.ok, true);
    assert.match(restore.json.message, /Если оплаченный заказ/);
    let outbox = t.readOutbox();
    assert.equal(outbox.length, 2);
    assert.equal(outbox[1].to, "buyer@example.com");
    assert.match(outbox[1].subject, /Доступ/);
    const restoreToken = tokenFromUrl(outbox[1].text);
    assert.ok(restoreToken);
    const oracle = await t.request(`/api/oracle?token=${encodeURIComponent(restoreToken)}`);
    assert.equal(oracle.status, 200);
    assert.equal(oracle.json.sign.id, 160);

    // Неизвестный email: тот же ответ и никаких писем
    const unknown = await t.request("/api/restore", {
      method: "POST",
      body: { email: "stranger@example.com" },
    });
    assert.equal(unknown.status, 200);
    assert.equal(unknown.json.message, restore.json.message);
    assert.equal(t.readOutbox().length, 2);
    assert.equal(
      (await t.request("/api/restore", { method: "POST", body: { email: "bad" } })).status,
      400,
    );

    // Подписка
    assert.equal(
      (
        await t.request("/api/subscribe", {
          method: "POST",
          body: { email: "reader@example.com", agree: false },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await t.request("/api/subscribe", {
          method: "POST",
          body: { email: "bad", agree: true },
        })
      ).status,
      400,
    );
    const subscribe = await t.request("/api/subscribe", {
      method: "POST",
      body: { email: " Reader@Example.com ", agree: true },
    });
    assert.equal(subscribe.status, 200);
    assert.equal(subscribe.json.ok, true);
    outbox = t.readOutbox();
    assert.equal(outbox.length, 3);
    assert.equal(outbox[2].to, "reader@example.com");
    assert.match(outbox[2].subject, /Подписка/);
    const unsubscribeUrlMatch = /\/unsubscribe\?token=([A-Za-z0-9_-]+)/.exec(outbox[2].text);
    assert.ok(unsubscribeUrlMatch);
    const unsubscribeToken = unsubscribeUrlMatch[1];

    const subRow = t.app.db
      .prepare("SELECT * FROM subscribers WHERE email = ?")
      .get("reader@example.com");
    assert.equal(subRow.consent, 1);
    assert.equal(subRow.unsubscribed_at, null);
    assert.notEqual(subRow.unsubscribe_token_hash, unsubscribeToken);
    assert.equal(subRow.unsubscribe_token_hash, sha256(unsubscribeToken));

    // Повторная активная подписка не шлёт новое письмо
    const dup = await t.request("/api/subscribe", {
      method: "POST",
      body: { email: "reader@example.com", agree: true },
    });
    assert.equal(dup.status, 200);
    assert.equal(t.readOutbox().length, 3);

    // Отписка по ссылке из письма
    const unsub = await t.request(`/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}`);
    assert.equal(unsub.status, 200);
    assert.ok(unsub.text.includes("Вы отписаны"));
    assert.equal(unsub.headers.get("cache-control"), "no-store");
    const afterUnsub = t.app.db
      .prepare("SELECT * FROM subscribers WHERE email = ?")
      .get("reader@example.com");
    assert.equal(afterUnsub.consent, 0);
    assert.ok(afterUnsub.unsubscribed_at);
    assert.equal(afterUnsub.unsubscribe_token_hash, null);

    const unsubAgain = await t.request(`/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}`);
    assert.equal(unsubAgain.status, 200);
    assert.ok(unsubAgain.text.includes("Ссылка недействительна"));
    const badUnsub = await t.request("/unsubscribe?token=nope");
    assert.ok(badUnsub.text.includes("Ссылка недействительна"));

    // Повторная подписка после отписки снова шлёт письмо
    const resub = await t.request("/api/subscribe", {
      method: "POST",
      body: { email: "reader@example.com", agree: true },
    });
    assert.equal(resub.status, 200);
    assert.equal(t.readOutbox().length, 4);
    const resubRow = t.app.db
      .prepare("SELECT * FROM subscribers WHERE email = ?")
      .get("reader@example.com");
    assert.equal(resubRow.consent, 1);
    assert.equal(resubRow.unsubscribed_at, null);
  } finally {
    await t.close();
  }
});

test("лимиты запросов и ограничение размера тела", async () => {
  const t = await startTestApp({
    env: {
      RATE_SIGN_PER_MINUTE: "2",
      RATE_ORDER_PER_10_MIN: "1",
      MAX_BODY_BYTES: "300",
    },
  });
  try {
    assert.equal(
      (await t.request("/api/sign", { method: "POST", body: { date: "21.12.2012" } })).status,
      200,
    );
    assert.equal(
      (await t.request("/api/sign", { method: "POST", body: { date: "22.12.2012" } })).status,
      200,
    );
    const limited = await t.request("/api/sign", { method: "POST", body: { date: "23.12.2012" } });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) >= 1);

    const big = await t.request("/api/subscribe", {
      method: "POST",
      body: { email: "big@example.com", agree: true, pad: "x".repeat(500) },
    });
    assert.equal(big.status, 413);

    const firstOrder = await createOrder(t.request);
    assert.equal(firstOrder.status, 201);
    const secondOrder = await createOrder(t.request, { email: "second@example.com" });
    assert.equal(secondOrder.status, 429);
    assert.ok(Number(secondOrder.headers.get("retry-after")) >= 1);
  } finally {
    await t.close();
  }
});
