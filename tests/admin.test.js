"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  ADMIN_PASSWORD,
  startTestApp,
  createOrder,
  completeMockOrder,
  loginAdmin,
} = require("./support/app");

function adminHeaders(auth, extra = {}) {
  return { Cookie: auth.cookie, "X-CSRF-Token": auth.csrf, ...extra };
}

test("админка: вход, сессия, CSRF, выход, блокировка при брутфорсе", async () => {
  const t = await startTestApp();
  try {
    // Без сессии админ-API закрыт
    assert.equal((await t.request("/api/admin/me")).status, 401);
    assert.equal((await t.request("/api/admin/stats")).status, 401);
    assert.equal((await t.request("/api/admin/orders")).status, 401);
    assert.equal((await t.request("/api/admin/settings", { method: "PATCH", body: {} })).status, 401);

    // Неверный пароль
    for (let i = 0; i < 4; i += 1) {
      const wrong = await loginAdmin(t.request, "wrong-password");
      assert.equal(wrong.response.status, 401);
      assert.equal(wrong.response.json.ok, false);
    }
    // Успешный вход сбрасывает счётчик неудач
    const login = await loginAdmin(t.request);
    assert.equal(login.response.status, 200);
    assert.equal(login.response.json.ok, true);
    assert.ok(login.csrf && login.csrf.length >= 20);
    const setCookie = t.setCookiesFrom(login.response).join("; ");
    assert.match(setCookie, /^ok_admin=[^;]+/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    assert.match(setCookie, /Path=\//);
    assert.ok(!/Secure/i.test(setCookie), "в dev без HTTPS флаг Secure не ставится");
    assert.equal(
      t.app.db.prepare("SELECT COUNT(*) AS c FROM login_attempts").get().c,
      0,
    );

    const me = await t.request("/api/admin/me", { headers: { Cookie: login.cookie } });
    assert.equal(me.status, 200);
    assert.equal(me.json.authenticated, true);
    assert.equal(me.json.csrf, login.csrf);
    assert.equal(me.json.editionYear, 2027);
    assert.equal(me.json.paymentsProvider, "mock");
    assert.equal(me.json.mailMode, "outbox");
    assert.equal(me.json.password, undefined);

    // Мутация без CSRF-заголовка отклоняется
    const noCsrf = await t.request("/api/admin/settings", {
      method: "PATCH",
      headers: { Cookie: login.cookie },
      body: { price_cents: 39900 },
    });
    assert.equal(noCsrf.status, 403);
    const wrongCsrf = await t.request("/api/admin/settings", {
      method: "PATCH",
      headers: { Cookie: login.cookie, "X-CSRF-Token": "bad-token" },
      body: { price_cents: 39900 },
    });
    assert.equal(wrongCsrf.status, 403);
    assert.equal(
      (await t.request("/api/admin/settings", { headers: { Cookie: login.cookie } })).json.settings
        .price_cents,
      29900,
    );

    // Выход требует CSRF и убивает сессию
    assert.equal(
      (await t.request("/api/admin/logout", { method: "POST", headers: { Cookie: login.cookie } }))
        .status,
      403,
    );
    const logout = await t.request("/api/admin/logout", {
      method: "POST",
      headers: adminHeaders(login),
    });
    assert.equal(logout.status, 200);
    assert.match(t.setCookiesFrom(logout).join("; "), /Max-Age=0/);
    assert.equal(
      (await t.request("/api/admin/me", { headers: { Cookie: login.cookie } })).status,
      401,
    );

    // Истёкшая сессия удаляется
    const second = await loginAdmin(t.request);
    t.app.db.prepare("UPDATE sessions SET expires_at = ?").run(Date.now() - 1000);
    assert.equal(
      (await t.request("/api/admin/me", { headers: { Cookie: second.cookie } })).status,
      401,
    );
    assert.equal(t.app.db.prepare("SELECT COUNT(*) AS c FROM sessions").get().c, 0);
  } finally {
    await t.close();
  }
});

test("админка: блокировка после 5 неверных попыток входа", async () => {
  const t = await startTestApp();
  try {
    for (let i = 0; i < 5; i += 1) {
      const attempt = await loginAdmin(t.request, `wrong-${i}`);
      assert.equal(attempt.response.status, 401);
    }
    const blocked = await loginAdmin(t.request);
    assert.equal(blocked.response.status, 429);
    assert.ok(Number(blocked.response.headers.get("retry-after")) >= 1);
    assert.equal(blocked.cookie, "");
    // Неудачи залогированы
    assert.equal(
      t.app.db.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'admin.login_failed'").get().c,
      5,
    );
  } finally {
    await t.close();
  }
});

test("админка: в production cookie получает Secure", async () => {
  const t = await startTestApp({
    env: {
      NODE_ENV: "production",
      ADMIN_PASSWORD: "very-long-production-password",
      PAYMENTS_PROVIDER: "mock",
    },
  });
  try {
    const login = await loginAdmin(t.request, "very-long-production-password");
    assert.equal(login.response.status, 200);
    const setCookie = t.setCookiesFrom(login.response).join("; ");
    assert.match(setCookie, /Secure/i);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    // В production без SMTP письма не пишутся в outbox
    assert.equal(t.readOutbox().length, 0);
  } finally {
    await t.close();
  }
});

test("админка: настройки цены, знаки, аудит и экспорт CSV", async () => {
  const t = await startTestApp();
  try {
    const auth = await loginAdmin(t.request);
    assert.equal(auth.response.status, 200);

    // --- Настройки ---
    const settingsGet = await t.request("/api/admin/settings", { headers: { Cookie: auth.cookie } });
    assert.equal(settingsGet.status, 200);
    assert.equal(settingsGet.json.settings.price_cents, 29900);

    for (const badBody of [
      { price_cents: 35050 },
      { price_cents: 0 },
      { legal_inn: "abc" },
      { contact_email: "not-an-email" },
      { unknown_key: 1 },
      {},
    ]) {
      const bad = await t.request("/api/admin/settings", {
        method: "PATCH",
        headers: adminHeaders(auth),
        body: badBody,
      });
      assert.equal(bad.status, 400, JSON.stringify(badBody));
    }

    const priceUpdate = await t.request("/api/admin/settings", {
      method: "PATCH",
      headers: adminHeaders(auth),
      body: { price_cents: 34900 },
    });
    assert.equal(priceUpdate.status, 200);
    assert.equal(priceUpdate.json.settings.price_cents, 34900);

    const publicConfig = await t.request("/api/public-config");
    assert.equal(publicConfig.json.price.amountCents, 34900);
    assert.equal(publicConfig.json.price.formatted, "349 ₽");
    const home = await t.request("/");
    assert.equal(home.status, 200);
    assert.ok(home.text.includes("349 ₽"));
    assert.ok(!home.text.includes("299 ₽"));
    assert.ok(!/\{\{\w+\}\}/.test(home.text), "в HTML остались неподставленные плейсхолдеры");

    const signPreview = await t.request("/api/sign", {
      method: "POST",
      body: { date: "21.12.2012" },
    });
    assert.equal(signPreview.json.price.amountCents, 34900);

    // --- Знаки ---
    const signsList = await t.request("/api/admin/signs", { headers: { Cookie: auth.cookie } });
    assert.equal(signsList.status, 200);
    assert.equal(signsList.json.items.length, 260);
    const search = await t.request("/api/admin/signs?q=%D0%90%D1%85%D0%B0%D1%83", {
      headers: { Cookie: auth.cookie },
    });
    assert.equal(search.json.items.length, 13);
    const byKin = await t.request("/api/admin/signs?q=160", { headers: { Cookie: auth.cookie } });
    assert.equal(byKin.json.items.length, 1);
    assert.equal(byKin.json.items[0].id, 160);

    const signGet = await t.request("/api/admin/signs/160", { headers: { Cookie: auth.cookie } });
    assert.equal(signGet.status, 200);
    assert.equal(signGet.json.sign.name_ru, "Самосущный Ахау");
    assert.equal(signGet.json.sign.status, "published");
    assert.equal((await t.request("/api/admin/signs/999", { headers: { Cookie: auth.cookie } })).status, 404);

    // PATCH без CSRF → 403
    assert.equal(
      (
        await t.request("/api/admin/signs/160", {
          method: "PATCH",
          headers: { Cookie: auth.cookie },
          body: { status: "draft" },
        })
      ).status,
      403,
    );
    for (const badBody of [
      { short_text: "мало" },
      { full_text: "мало" },
      { status: "archived" },
      {},
    ]) {
      const bad = await t.request("/api/admin/signs/160", {
        method: "PATCH",
        headers: adminHeaders(auth),
        body: badBody,
      });
      assert.equal(bad.status, 400, JSON.stringify(badBody));
    }

    const newShort = "Обновлённое краткое описание знака Самосущный Ахау для проверки админки.";
    const newFull = "Обновлённый полный текст знака Самосущный Ахау. ".repeat(8).trim();
    const updated = await t.request("/api/admin/signs/160", {
      method: "PATCH",
      headers: adminHeaders(auth),
      body: { short_text: newShort, full_text: newFull, status: "draft" },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.json.sign.status, "draft");
    assert.equal(updated.json.sign.short_text, newShort);

    // Черновик скрыт с сайта
    const previewDraft = await t.request("/api/sign", {
      method: "POST",
      body: { date: "21.12.2012" },
    });
    assert.equal(previewDraft.status, 400);
    assert.equal((await t.request("/znak/160-samosushchnyy-akhau")).status, 404);

    const publish = await t.request("/api/admin/signs/160", {
      method: "PATCH",
      headers: adminHeaders(auth),
      body: { status: "published" },
    });
    assert.equal(publish.status, 200);
    const previewPublished = await t.request("/api/sign", {
      method: "POST",
      body: { date: "21.12.2012" },
    });
    assert.equal(previewPublished.status, 200);
    assert.equal(previewPublished.json.sign.short_text, newShort);
    assert.equal((await t.request("/znak/160-samosushchnyy-akhau")).status, 200);

    // --- Заказ по новой цене + синхронизация content_json ---
    const order = await createOrder(t.request);
    assert.equal(order.status, 201);
    assert.equal(order.json.amountCents, 34900);
    const completed = await completeMockOrder(t.request, order.json.orderId, order.json.accessKey);
    assert.equal(completed.status, 200);
    const claim = await t.request("/api/orders/claim", {
      method: "POST",
      body: { orderId: order.json.orderId, accessKey: order.json.accessKey },
    });
    const token = new URL(claim.json.oracleUrl, "https://x").searchParams.get("token");
    const oracle = await t.request(`/api/oracle?token=${encodeURIComponent(token)}`);
    assert.equal(oracle.status, 200);
    assert.equal(oracle.json.content.fullText, newFull);
    assert.equal(oracle.json.content.shortText, newShort);
    assert.equal(oracle.json.sign.name_ru, "Самосущный Ахау");

    // --- Статистика ---
    const stats = await t.request("/api/admin/stats", { headers: { Cookie: auth.cookie } });
    assert.equal(stats.status, 200);
    assert.equal(stats.json.orders.total, 1);
    assert.equal(stats.json.orders.paid, 1);
    assert.equal(stats.json.revenueCents, 34900);
    assert.equal(stats.json.editionYear, 2027);

    // --- Аудит ---
    const audit = await t.request("/api/admin/audit", { headers: { Cookie: auth.cookie } });
    assert.equal(audit.status, 200);
    const actions = audit.json.items.map((item) => item.action);
    assert.ok(actions.includes("admin.login"));
    assert.ok(actions.includes("settings.updated"));
    assert.ok(actions.includes("sign.updated"));
    assert.ok(actions.includes("order.created"));
    assert.ok(actions.includes("order.paid"));
    const limitedAudit = await t.request("/api/admin/audit?limit=2", {
      headers: { Cookie: auth.cookie },
    });
    assert.equal(limitedAudit.json.items.length, 2);
    // Детали аудита не содержат пароль
    assert.ok(!JSON.stringify(audit.json).includes(ADMIN_PASSWORD));

    // --- CSV-экспорт ---
    const ordersCsv = await t.request("/api/admin/export/orders.csv", {
      headers: { Cookie: auth.cookie },
    });
    assert.equal(ordersCsv.status, 200);
    assert.match(ordersCsv.headers.get("content-type"), /^text\/csv/);
    assert.match(ordersCsv.headers.get("content-disposition"), /attachment; filename="orders-\d{4}-\d{2}-\d{2}\.csv"/);
    assert.ok(ordersCsv.text.startsWith("\uFEFF"));
    assert.ok(ordersCsv.text.includes("order_id,email,birth_date,kin,sign,amount_rub,currency,status"));
    assert.ok(ordersCsv.text.includes("user@example.com"));
    assert.ok(ordersCsv.text.includes(",349.00,RUB,paid,"));
    assert.ok(ordersCsv.text.includes("Самосущный Ахау"));

    const subscribersCsv = await t.request("/api/admin/export/subscribers.csv", {
      headers: { Cookie: auth.cookie },
    });
    assert.equal(subscribersCsv.status, 200);
    assert.ok(subscribersCsv.text.startsWith("\uFEFF"));
    assert.ok(subscribersCsv.text.includes("id,email,consent,source,created_at,unsubscribed_at"));
    assert.equal(
      (await t.request("/api/admin/export/orders.csv", { headers: {} })).status,
      401,
    );
  } finally {
    await t.close();
  }
});

test("админка: отметка «Чек НПД сформирован» и фильтр оплаченных без чека", async () => {
  const t = await startTestApp();
  try {
    const auth = await loginAdmin(t.request);
    const pending = await createOrder(t.request, { email: "pending-npd@example.com" });
    const paid = await createOrder(t.request, { email: "paid-npd1@example.com" });
    await completeMockOrder(t.request, paid.json.orderId, paid.json.accessKey);
    const paid2 = await createOrder(t.request, { email: "paid-npd2@example.com" });
    await completeMockOrder(t.request, paid2.json.orderId, paid2.json.accessKey);

    const receiptUrl = (orderId) => `/api/admin/orders/${orderId}/npd-receipt`;

    // CSRF и валидация тела
    assert.equal(
      (
        await t.request(receiptUrl(paid.json.orderId), {
          method: "POST",
          headers: { Cookie: auth.cookie },
          body: { formed: true },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await t.request(receiptUrl(paid.json.orderId), {
          method: "POST",
          headers: adminHeaders(auth),
          body: { formed: "yes" },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await t.request(receiptUrl(paid.json.orderId), {
          method: "POST",
          headers: adminHeaders(auth),
          body: {},
        })
      ).status,
      400,
    );

    // Отметить можно только оплаченный существующий заказ
    assert.equal(
      (
        await t.request(receiptUrl(pending.json.orderId), {
          method: "POST",
          headers: adminHeaders(auth),
          body: { formed: true },
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await t.request(receiptUrl("c".repeat(24)), {
          method: "POST",
          headers: adminHeaders(auth),
          body: { formed: true },
        })
      ).status,
      404,
    );

    // До отметки оба оплаченных заказа без чека
    const missingBefore = await t.request("/api/admin/orders?receipt=missing", {
      headers: { Cookie: auth.cookie },
    });
    assert.equal(missingBefore.status, 200);
    assert.equal(missingBefore.json.total, 2);
    assert.ok(
      missingBefore.json.items.every((item) => item.status === "paid" && item.npd_receipt_at === null),
    );
    const doneBefore = await t.request("/api/admin/orders?receipt=done", {
      headers: { Cookie: auth.cookie },
    });
    assert.equal(doneBefore.json.total, 0);

    // Ставим отметку
    const marked = await t.request(receiptUrl(paid.json.orderId), {
      method: "POST",
      headers: adminHeaders(auth),
      body: { formed: true },
    });
    assert.equal(marked.status, 200);
    assert.equal(marked.json.ok, true);
    assert.equal(marked.json.marked, true);
    assert.ok(marked.json.npdReceiptAt);
    const markedAt = marked.json.npdReceiptAt;

    // Повторная отметка идемпотентна и не меняет дату
    const markedAgain = await t.request(receiptUrl(paid.json.orderId), {
      method: "POST",
      headers: adminHeaders(auth),
      body: { formed: true },
    });
    assert.equal(markedAgain.status, 200);
    assert.equal(markedAgain.json.marked, true);
    assert.equal(markedAgain.json.npdReceiptAt, markedAt);

    const missingAfter = await t.request("/api/admin/orders?receipt=missing", {
      headers: { Cookie: auth.cookie },
    });
    assert.equal(missingAfter.json.total, 1);
    assert.equal(missingAfter.json.items[0].email, "paid-npd2@example.com");
    assert.equal(missingAfter.json.items[0].npd_receipt_at, null);

    const doneAfter = await t.request("/api/admin/orders?receipt=done", {
      headers: { Cookie: auth.cookie },
    });
    assert.equal(doneAfter.json.total, 1);
    assert.equal(doneAfter.json.items[0].email, "paid-npd1@example.com");
    assert.equal(doneAfter.json.items[0].npd_receipt_at, markedAt);

    const missingSearch = await t.request("/api/admin/orders?receipt=missing&q=paid-npd2", {
      headers: { Cookie: auth.cookie },
    });
    assert.equal(missingSearch.json.total, 1);

    // В списке без фильтра поле присутствует у всех заказов
    const all = await t.request("/api/admin/orders", { headers: { Cookie: auth.cookie } });
    assert.equal(all.json.total, 3);
    const byEmail = new Map(all.json.items.map((item) => [item.email, item]));
    assert.equal(byEmail.get("paid-npd1@example.com").npd_receipt_at, markedAt);
    assert.equal(byEmail.get("paid-npd2@example.com").npd_receipt_at, null);
    assert.equal(byEmail.get("pending-npd@example.com").npd_receipt_at, null);

    // Статистика
    const stats = await t.request("/api/admin/stats", { headers: { Cookie: auth.cookie } });
    assert.equal(stats.json.orders.paid, 2);
    assert.equal(stats.json.orders.paidWithoutReceipt, 1);
    assert.equal(stats.json.orders.paidWithReceipt, 1);

    // CSV содержит дату отметки
    const csv = await t.request("/api/admin/export/orders.csv", {
      headers: { Cookie: auth.cookie },
    });
    assert.ok(csv.text.includes("email_sent_at,npd_receipt_at"));
    assert.ok(csv.text.includes(markedAt));

    // Снятие отметки
    const unmarked = await t.request(receiptUrl(paid.json.orderId), {
      method: "POST",
      headers: adminHeaders(auth),
      body: { formed: false },
    });
    assert.equal(unmarked.status, 200);
    assert.equal(unmarked.json.marked, false);
    assert.equal(unmarked.json.npdReceiptAt, null);
    const missingFinal = await t.request("/api/admin/orders?receipt=missing", {
      headers: { Cookie: auth.cookie },
    });
    assert.equal(missingFinal.json.total, 2);

    const audit = await t.request("/api/admin/audit?limit=100", {
      headers: { Cookie: auth.cookie },
    });
    const actions = audit.json.items.map((item) => item.action);
    assert.ok(actions.includes("order.npd_receipt_marked"));
    assert.ok(actions.includes("order.npd_receipt_unmarked"));
  } finally {
    await t.close();
  }
});

test("админка: управление заказами и подписчиками", async () => {
  const t = await startTestApp();
  try {
    const auth = await loginAdmin(t.request);
    assert.equal(auth.response.status, 200);

    // Заказы: pending, paid, canceled
    const pending = await createOrder(t.request, { email: "pending@example.com" });
    const paid = await createOrder(t.request, { email: "paid@example.com" });
    await completeMockOrder(t.request, paid.json.orderId, paid.json.accessKey);
    const canceled = await createOrder(t.request, { email: "under_score@example.com" });
    await t.request("/api/payments/mock/cancel", {
      method: "POST",
      body: { orderId: canceled.json.orderId, accessKey: canceled.json.accessKey },
    });
    assert.equal(t.readOutbox().length, 1);

    const list = await t.request("/api/admin/orders", { headers: { Cookie: auth.cookie } });
    assert.equal(list.status, 200);
    assert.equal(list.json.total, 3);
    assert.equal(list.json.items.length, 3);
    assert.equal(list.json.items[0].public_id, canceled.json.orderId);
    assert.ok(list.json.items.every((item) => item.sign_name === "Самосущный Ахау"));

    const paidOnly = await t.request("/api/admin/orders?status=paid", { headers: { Cookie: auth.cookie } });
    assert.equal(paidOnly.json.total, 1);
    assert.equal(paidOnly.json.items[0].email, "paid@example.com");

    const searchEmail = await t.request("/api/admin/orders?q=paid%40example.com", {
      headers: { Cookie: auth.cookie },
    });
    assert.equal(searchEmail.json.total, 1);
    const searchWildcard = await t.request("/api/admin/orders?q=%25", {
      headers: { Cookie: auth.cookie },
    });
    assert.equal(searchWildcard.json.total, 0, "символ % в поиске экранируется");
    const searchUnderscore = await t.request("/api/admin/orders?q=under_score", {
      headers: { Cookie: auth.cookie },
    });
    assert.equal(searchUnderscore.json.total, 1);

    const page = await t.request("/api/admin/orders?limit=1&offset=1", {
      headers: { Cookie: auth.cookie },
    });
    assert.equal(page.json.items.length, 1);
    assert.equal(page.json.total, 3);
    assert.equal(page.json.limit, 1);
    assert.equal(page.json.offset, 1);

    // Отмена pending
    assert.equal(
      (
        await t.request(`/api/admin/orders/${pending.json.orderId}/cancel`, {
          method: "POST",
          headers: { Cookie: auth.cookie },
        })
      ).status,
      403,
    );
    const cancelPending = await t.request(`/api/admin/orders/${pending.json.orderId}/cancel`, {
      method: "POST",
      headers: adminHeaders(auth),
    });
    assert.equal(cancelPending.status, 200);
    assert.equal(cancelPending.json.status, "canceled");
    assert.equal(
      (
        await t.request(`/api/admin/orders/${pending.json.orderId}/cancel`, {
          method: "POST",
          headers: adminHeaders(auth),
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await t.request(`/api/admin/orders/${paid.json.orderId}/cancel`, {
          method: "POST",
          headers: adminHeaders(auth),
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await t.request(`/api/admin/orders/${"a".repeat(24)}/cancel`, {
          method: "POST",
          headers: adminHeaders(auth),
        })
      ).status,
      404,
    );

    // Переотправка доступа
    assert.equal(
      (
        await t.request(`/api/admin/orders/${canceled.json.orderId}/resend`, {
          method: "POST",
          headers: adminHeaders(auth),
        })
      ).status,
      409,
    );
    const resend = await t.request(`/api/admin/orders/${paid.json.orderId}/resend`, {
      method: "POST",
      headers: adminHeaders(auth),
    });
    assert.equal(resend.status, 200);
    assert.equal(resend.json.delivered, true);
    assert.equal(resend.json.mode, "outbox");
    assert.equal(t.readOutbox().length, 2);

    // Сверка в mock-режиме: оплаченный — уже оплачен, ожидающий — 400
    const reconcilePaid = await t.request(`/api/admin/orders/${paid.json.orderId}/reconcile`, {
      method: "POST",
      headers: adminHeaders(auth),
    });
    assert.equal(reconcilePaid.status, 200);
    assert.equal(reconcilePaid.json.paid, true);
    const reconcileCanceled = await t.request(`/api/admin/orders/${pending.json.orderId}/reconcile`, {
      method: "POST",
      headers: adminHeaders(auth),
    });
    assert.equal(reconcileCanceled.status, 400);
    assert.equal(
      (
        await t.request(`/api/admin/orders/${"b".repeat(24)}/resend`, {
          method: "POST",
          headers: adminHeaders(auth),
        })
      ).status,
      404,
    );

    // Подписчики
    await t.request("/api/subscribe", {
      method: "POST",
      body: { email: "sub1@example.com", agree: true },
    });
    await t.request("/api/subscribe", {
      method: "POST",
      body: { email: "sub2@example.com", agree: true },
    });
    const subs = await t.request("/api/admin/subscribers", { headers: { Cookie: auth.cookie } });
    assert.equal(subs.status, 200);
    assert.equal(subs.json.total, 2);
    assert.equal(subs.json.items[0].email, "sub2@example.com");
    const subSearch = await t.request("/api/admin/subscribers?q=sub1", {
      headers: { Cookie: auth.cookie },
    });
    assert.equal(subSearch.json.total, 1);
    const subId = subSearch.json.items[0].id;
    assert.equal(
      (await t.request(`/api/admin/subscribers/${subId}`, { method: "DELETE", headers: { Cookie: auth.cookie } }))
        .status,
      403,
    );
    const deleted = await t.request(`/api/admin/subscribers/${subId}`, {
      method: "DELETE",
      headers: adminHeaders(auth),
    });
    assert.equal(deleted.status, 200);
    assert.equal(
      (await t.request(`/api/admin/subscribers/${subId}`, { method: "DELETE", headers: adminHeaders(auth) }))
        .status,
      404,
    );
    const subsAfter = await t.request("/api/admin/subscribers", { headers: { Cookie: auth.cookie } });
    assert.equal(subsAfter.json.total, 1);
    assert.equal(subsAfter.json.items[0].email, "sub2@example.com");

    // Итоговая статистика
    const stats = await t.request("/api/admin/stats", { headers: { Cookie: auth.cookie } });
    assert.equal(stats.json.orders.total, 3);
    assert.equal(stats.json.orders.paid, 1);
    assert.equal(stats.json.orders.canceled, 2);
    assert.equal(stats.json.revenueCents, 29900);
    assert.equal(stats.json.subscribers.active, 1);

    // Аудит действий администратора
    const audit = await t.request("/api/admin/audit?limit=100", { headers: { Cookie: auth.cookie } });
    const actions = audit.json.items.map((item) => item.action);
    assert.ok(actions.includes("order.canceled"));
    assert.ok(actions.includes("order.access_resent"));
    assert.ok(actions.includes("order.reconciled"));
    assert.ok(actions.includes("subscriber.deleted"));
    // Неизвестный маршрут
    assert.equal(
      (await t.request("/api/admin/nope", { headers: { Cookie: auth.cookie } })).status,
      404,
    );
  } finally {
    await t.close();
  }
});
