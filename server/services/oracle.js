"use strict";

const {
  randomId,
  randomToken,
  sha256,
  safeEqual,
  normalizeEmail,
  isValidEmail,
} = require("./security");
const { calculateKin, validateBirthDate, todayString } = require("../mayan");
const { getSetting, getSettings, setSetting, logAudit, withTransaction, nowIso } = require("../db");
const { buildDeliveryEmail, buildRestoreEmail, buildSubscribeEmail } = require("./email");

function parseJson(value, fallback = {}) {
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch (_) {
    return fallback;
  }
}

function createOracleService({ config, db, mailer, payments, clock = () => new Date() }) {
  const editionYear = config.editionYear;

  function getPublishedSign(id) {
    return (
      db
        .prepare(
          `SELECT s.*, c.short_text, c.full_text, c.content_json, c.updated_at
           FROM signs s
           JOIN sign_content c ON c.sign_id = s.id AND c.edition_year = ?
           WHERE s.id = ? AND c.status = 'published'`,
        )
        .get(editionYear, id) || null
    );
  }

  function getPublishedSignBySlug(slug) {
    return (
      db
        .prepare(
          `SELECT s.*, c.short_text, c.full_text, c.content_json, c.updated_at
           FROM signs s
           JOIN sign_content c ON c.sign_id = s.id AND c.edition_year = ?
           WHERE s.slug = ? AND c.status = 'published'`,
        )
        .get(editionYear, slug) || null
    );
  }

  function toPublicSign(row) {
    return {
      id: row.id,
      slug: row.slug,
      name_ru: row.name_ru,
      name_original: row.name_original,
      glyph_emoji: row.glyph_emoji,
      tone: {
        id: row.tone_id,
        name_ru: row.tone_name_ru,
        name_original: row.tone_name_original,
        quality: row.tone_quality,
      },
      seal: {
        id: row.seal_id,
        key: row.seal_key,
        name_ru: row.seal_name_ru,
        name_original: row.seal_name_original,
        element: row.element,
        direction: row.direction,
        totem: row.totem,
      },
      short_text: row.short_text,
    };
  }

  function buildPreview(date, row, timeZone) {
    return {
      date,
      editionYear,
      kin: row.id,
      sign: toPublicSign(row),
      price: {
        amountCents: Number(getSetting(db, "price_cents", 29900)),
        currency: getSetting(db, "currency", "RUB"),
      },
      timezone: timeZone,
    };
  }

  function getPreview(date) {
    const validation = validateBirthDate(date, clock(), config.timezone);
    if (!validation.valid) return { error: validation.error };
    const { kin } = calculateKin(validation.date);
    const row = getPublishedSign(kin);
    if (!row) return { error: "Знак не найден" };
    return { preview: buildPreview(validation.date, row, config.timezone) };
  }

  function getTodayPreview() {
    const date = todayString(config.timezone, clock());
    const { kin } = calculateKin(date);
    const row = getPublishedSign(kin);
    if (!row) return { error: "Знак дня не найден" };
    return { date, kin, row, preview: buildPreview(date, row, config.timezone) };
  }

  function getRelatedSigns(row) {
    const ids = [row.id - 1, row.id + 1].filter((id) => id >= 1 && id <= 260);
    return ids
      .map((id) => getPublishedSign(id))
      .filter(Boolean)
      .map((s) => ({ id: s.id, slug: s.slug, name_ru: s.name_ru, glyph_emoji: s.glyph_emoji }));
  }

  function getFullContent(row) {
    const parsed = parseJson(row.content_json, {});
    return {
      ...parsed,
      editionYear,
      shortText: row.short_text,
      fullText: parsed.fullText || row.full_text,
    };
  }

  function createOrder({ birthDate, email }) {
    const validation = validateBirthDate(birthDate, clock(), config.timezone);
    if (!validation.valid) {
      return { error: validation.error, status: 400 };
    }
    const normalizedEmail = normalizeEmail(email);
    if (!isValidEmail(normalizedEmail)) {
      return { error: "Укажите корректный email", status: 400 };
    }
    const { kin } = calculateKin(validation.date);
    const sign = getPublishedSign(kin);
    if (!sign) return { error: "Знак не найден", status: 500 };

    const amountCents = Number(getSetting(db, "price_cents", 29900));
    const currency = getSetting(db, "currency", "RUB");
    const publicId = randomId(12);
    const accessKey = randomToken(24);
    const now = nowIso();
    const insert = db.prepare(
      `INSERT INTO orders (
        public_id, access_key_hash, email, birth_date, sign_id, edition_year,
        amount_cents, currency, provider, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    );
    const info = insert.run(
      publicId,
      sha256(accessKey),
      normalizedEmail,
      validation.date,
      kin,
      editionYear,
      amountCents,
      currency,
      payments.provider,
      now,
    );
    const orderId = Number(info.lastInsertRowid);
    logAudit(db, {
      action: "order.created",
      entity: "order",
      entityId: publicId,
      details: { amountCents, currency, provider: payments.provider, editionYear },
    });

    return payments
      .createPayment({ publicId, amountCents, currency, editionYear })
      .then((payment) => {
        db.prepare(
          `UPDATE orders
           SET provider_payment_id = ?, confirmation_url = ?, provider = ?
           WHERE id = ?`,
        ).run(payment.id, payment.confirmationUrl, payment.provider, orderId);
        logAudit(db, {
          action: "payment.created",
          entity: "order",
          entityId: publicId,
          details: { provider: payment.provider, providerPaymentId: payment.id },
        });
        return {
          orderId: publicId,
          accessKey,
          paymentUrl: payment.confirmationUrl,
          amountCents,
          currency,
          editionYear,
        };
      })
      .catch((err) => {
        db.prepare("UPDATE orders SET status = 'failed' WHERE id = ?").run(orderId);
        logAudit(db, {
          action: "payment.failed_to_create",
          entity: "order",
          entityId: publicId,
          details: { error: err.message },
        });
        return { error: "Не удалось создать платёж. Попробуйте позже.", status: 502 };
      });
  }

  function verifyOrderAccess(publicId, accessKey) {
    if (typeof publicId !== "string" || typeof accessKey !== "string") return null;
    const order = db.prepare("SELECT * FROM orders WHERE public_id = ?").get(publicId);
    if (!order) return null;
    if (!safeEqual(sha256(accessKey), order.access_key_hash)) return null;
    return order;
  }

  function issueEntitlement(orderId) {
    const token = randomToken(32);
    db.prepare(
      "INSERT INTO entitlements (order_id, token_hash, created_at, expires_at, revoked_at) VALUES (?, ?, ?, NULL, NULL)",
    ).run(orderId, sha256(token), nowIso());
    return token;
  }

  function getOrderStatus(publicId, accessKey) {
    const order = verifyOrderAccess(publicId, accessKey);
    if (!order) return null;
    return { status: order.status, paid: order.status === "paid" };
  }

  function claimOrderAccess(publicId, accessKey) {
    const order = verifyOrderAccess(publicId, accessKey);
    if (!order) return null;
    if (order.status !== "paid") {
      return { status: order.status, paid: false };
    }
    const token = issueEntitlement(order.id);
    logAudit(db, {
      action: "entitlement.claimed",
      entity: "order",
      entityId: order.public_id,
    });
    return {
      status: "paid",
      paid: true,
      oracleUrl: `/oracle?token=${encodeURIComponent(token)}`,
    };
  }

  async function sendDeliveryEmail(order, token) {
    const row = getPublishedSign(order.sign_id);
    if (!row) return { delivered: false, error: "Знак не найден" };
    const content = getFullContent(row);
    const oracleUrl = `${config.siteUrl}/oracle?token=${encodeURIComponent(token)}`;
    const settings = getSettings(db);
    const message = buildDeliveryEmail({
      sign: row,
      content,
      oracleUrl,
      siteUrl: config.siteUrl,
      supportEmail: settings.contact_email,
    });
    const result = await mailer.send({ to: order.email, ...message });
    if (result.delivered) {
      db.prepare("UPDATE orders SET email_sent_at = ? WHERE id = ?").run(nowIso(), order.id);
    }
    logAudit(db, {
      action: result.delivered ? "email.delivered" : "email.failed",
      entity: "order",
      entityId: order.public_id,
      details: { mode: result.mode },
    });
    return result;
  }

  async function markOrderPaid(orderId, providerPaymentId, actor = "system") {
    const outcome = withTransaction(db, () => {
      const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
      if (!order) return { error: "Заказ не найден", status: 404 };
      if (order.status === "paid") {
        return { alreadyPaid: true, order };
      }
      const paidAt = nowIso();
      db.prepare(
        `UPDATE orders
         SET status = 'paid', paid_at = ?, provider_payment_id = COALESCE(provider_payment_id, ?)
         WHERE id = ?`,
      ).run(paidAt, providerPaymentId || null, orderId);
      const token = issueEntitlement(orderId);
      logAudit(db, {
        actor,
        action: "order.paid",
        entity: "order",
        entityId: order.public_id,
        details: { providerPaymentId: providerPaymentId || order.provider_payment_id },
      });
      const updated = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
      return { alreadyPaid: false, order: updated, token };
    });
    if (outcome.alreadyPaid || outcome.error) return outcome;

    const emailResult = await sendDeliveryEmail(outcome.order, outcome.token);
    return { ...outcome, emailResult };
  }

  function markOrderCanceled(orderId, providerPaymentId, actor = "system") {
    const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
    if (!order) return { error: "Заказ не найден", status: 404 };
    if (order.status === "pending") {
      db.prepare(
        "UPDATE orders SET status = 'canceled', provider_payment_id = COALESCE(provider_payment_id, ?) WHERE id = ?",
      ).run(providerPaymentId || null, orderId);
      logAudit(db, {
        actor,
        action: "order.canceled",
        entity: "order",
        entityId: order.public_id,
      });
    }
    return { order: db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId) };
  }

  function findOrderByProviderPayment(providerPaymentId) {
    return (
      db.prepare("SELECT * FROM orders WHERE provider_payment_id = ?").get(providerPaymentId) ||
      null
    );
  }

  function findOrderByPublicId(publicId) {
    return db.prepare("SELECT * FROM orders WHERE public_id = ?").get(publicId) || null;
  }

  function getOrderById(orderId) {
    return db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId) || null;
  }

  async function requestRestore(rawEmail) {
    const email = normalizeEmail(rawEmail);
    if (!isValidEmail(email)) return { error: "Укажите корректный email", status: 400 };
    const order = db
      .prepare(
        "SELECT * FROM orders WHERE lower(email) = ? AND status = 'paid' ORDER BY paid_at DESC, id DESC LIMIT 1",
      )
      .get(email);
    if (!order) return { found: false, delivered: false };
    const token = issueEntitlement(order.id);
    const oracleUrl = `${config.siteUrl}/oracle?token=${encodeURIComponent(token)}`;
    const settings = getSettings(db);
    const message = buildRestoreEmail({
      oracleUrl,
      siteUrl: config.siteUrl,
      supportEmail: settings.contact_email,
      restored: true,
    });
    const result = await mailer.send({ to: email, ...message });
    logAudit(db, {
      action: result.delivered ? "access.restored" : "access.restore_email_failed",
      entity: "order",
      entityId: order.public_id,
      details: { mode: result.mode },
    });
    return { found: true, delivered: result.delivered };
  }

  async function subscribe(rawEmail, source = "site") {
    const email = normalizeEmail(rawEmail);
    if (!isValidEmail(email)) return { error: "Укажите корректный email", status: 400 };
    const existing = db.prepare("SELECT * FROM subscribers WHERE email = ?").get(email);
    if (existing && !existing.unsubscribed_at && existing.consent) {
      return { status: "already_subscribed", emailSent: false };
    }
    const token = randomToken(24);
    const now = nowIso();
    if (existing) {
      db.prepare(
        `UPDATE subscribers
         SET consent = 1, unsubscribed_at = NULL, unsubscribe_token_hash = ?, source = ?, created_at = ?
         WHERE id = ?`,
      ).run(sha256(token), String(source || "site").slice(0, 64), now, existing.id);
    } else {
      db.prepare(
        `INSERT INTO subscribers (email, consent, source, created_at, unsubscribe_token_hash)
         VALUES (?, 1, ?, ?, ?)`,
      ).run(email, String(source || "site").slice(0, 64), now, sha256(token));
    }
    const unsubscribeUrl = `${config.siteUrl}/unsubscribe?token=${encodeURIComponent(token)}`;
    const settings = getSettings(db);
    const message = buildSubscribeEmail({
      siteUrl: config.siteUrl,
      unsubscribeUrl,
      supportEmail: settings.contact_email,
    });
    const result = await mailer.send({ to: email, ...message });
    logAudit(db, {
      action: "subscriber.created",
      entity: "subscriber",
      entityId: existing ? existing.id : email,
      details: { emailSent: result.delivered, mode: result.mode },
    });
    return { status: "subscribed", emailSent: result.delivered };
  }

  function unsubscribe(rawToken) {
    if (!rawToken || typeof rawToken !== "string") return false;
    const hash = sha256(rawToken);
    const row = db
      .prepare("SELECT id FROM subscribers WHERE unsubscribe_token_hash = ?")
      .get(hash);
    if (!row) return false;
    db.prepare(
      "UPDATE subscribers SET consent = 0, unsubscribed_at = ?, unsubscribe_token_hash = NULL WHERE id = ?",
    ).run(nowIso(), row.id);
    logAudit(db, {
      action: "subscriber.unsubscribed",
      entity: "subscriber",
      entityId: row.id,
    });
    return true;
  }

  function getOracleByToken(rawToken) {
    if (!rawToken || typeof rawToken !== "string" || rawToken.length > 256) return null;
    const row = db
      .prepare(
        `SELECT e.id AS entitlement_id, e.revoked_at, e.expires_at,
                o.status AS order_status, o.edition_year, o.paid_at, o.sign_id,
                s.*, c.short_text, c.full_text, c.content_json
         FROM entitlements e
         JOIN orders o ON o.id = e.order_id
         JOIN signs s ON s.id = o.sign_id
         JOIN sign_content c ON c.sign_id = o.sign_id AND c.edition_year = o.edition_year AND c.status = 'published'
         WHERE e.token_hash = ? AND o.status = 'paid'`,
      )
      .get(sha256(rawToken));
    if (!row) return null;
    if (row.revoked_at) return null;
    if (row.expires_at && Date.parse(row.expires_at) < Date.now()) return null;
    if (row.order_status !== "paid") return null;
    const content = getFullContent(row);
    return {
      editionYear: row.edition_year,
      paidAt: row.paid_at,
      sign: toPublicSign(row),
      content,
    };
  }

  function updateSetting(key, value) {
    setSetting(db, key, value);
  }

  function expectedAmountValue(order) {
    return (Number(order.amount_cents) / 100).toFixed(2);
  }

  function paymentMatchesOrder(payment, order) {
    if (!payment || payment.id !== order.provider_payment_id) return false;
    if (payment.status !== "succeeded") return false;
    const amount = payment.amount || {};
    if (String(amount.currency || "").toUpperCase() !== String(order.currency || "RUB").toUpperCase()) {
      return false;
    }
    return Math.round(Number(amount.value) * 100) === Number(order.amount_cents);
  }

  /**
   * Сверка заказа с платёжным провайдером. Никогда не доверяем телу вебхука
   * или клиентскому запросу: сумма, валюта и статус перечитываются из API.
   */
  async function reconcileOrder(publicId, actor = "system") {
    const order = findOrderByPublicId(publicId);
    if (!order) return { error: "Заказ не найден", status: 404 };
    if (order.status === "paid") return { alreadyPaid: true, paid: true, order };
    if (payments.provider !== "yookassa") {
      return { error: "Сверка доступна только для ЮKassa", status: 400 };
    }
    if (!order.provider_payment_id) {
      return { error: "У заказа нет идентификатора платежа", status: 409 };
    }
    let payment;
    try {
      payment = await payments.fetchPayment(order.provider_payment_id);
    } catch (err) {
      logAudit(db, {
        actor,
        action: "payment.reconcile_failed",
        entity: "order",
        entityId: order.public_id,
        details: { error: err.message },
      });
      return { error: "Не удалось получить статус платежа", status: 502 };
    }
    if (payment.status === "succeeded") {
      if (!paymentMatchesOrder(payment, order)) {
        logAudit(db, {
          actor,
          action: "payment.reconcile_mismatch",
          entity: "order",
          entityId: order.public_id,
          details: { paymentStatus: payment.status },
        });
        return { error: "Данные платежа не совпадают с заказом", status: 409 };
      }
      const result = await markOrderPaid(order.id, payment.id, actor);
      return { ...result, paid: true };
    }
    if (payment.status === "canceled") {
      markOrderCanceled(order.id, payment.id, actor);
      return { paid: false, status: "canceled" };
    }
    return { paid: false, status: order.status, paymentStatus: payment.status };
  }

  async function resendOrderAccess(publicId, actor = "admin") {
    const order = findOrderByPublicId(publicId);
    if (!order) return { error: "Заказ не найден", status: 404 };
    if (order.status !== "paid") {
      return { error: "Письмо можно отправить только по оплаченному заказу", status: 409 };
    }
    const token = issueEntitlement(order.id);
    const result = await sendDeliveryEmail(order, token);
    logAudit(db, {
      actor,
      action: "access.resent",
      entity: "order",
      entityId: order.public_id,
      details: { delivered: result.delivered, mode: result.mode },
    });
    return { delivered: result.delivered, mode: result.mode };
  }

  function setNpdReceipt(publicId, formed, actor = "admin") {
    const order = findOrderByPublicId(publicId);
    if (!order) return { error: "Заказ не найден", status: 404 };
    if (formed) {
      if (order.status !== "paid") {
        return { error: "Отметить чек НПД можно только у оплаченного заказа", status: 409 };
      }
      if (order.npd_receipt_at) return { order, alreadyMarked: true };
      const markedAt = nowIso();
      db.prepare("UPDATE orders SET npd_receipt_at = ? WHERE id = ?").run(markedAt, order.id);
      logAudit(db, {
        actor,
        action: "order.npd_receipt_marked",
        entity: "order",
        entityId: order.public_id,
        details: { npdReceiptAt: markedAt },
      });
      return { order: getOrderById(order.id), alreadyMarked: false };
    }
    if (!order.npd_receipt_at) return { order, alreadyMarked: false };
    db.prepare("UPDATE orders SET npd_receipt_at = NULL WHERE id = ?").run(order.id);
    logAudit(db, {
      actor,
      action: "order.npd_receipt_unmarked",
      entity: "order",
      entityId: order.public_id,
    });
    return { order: getOrderById(order.id), alreadyMarked: false };
  }

  function getAdminOrder(publicId) {
    return db
      .prepare(
        `SELECT o.public_id, o.email, o.birth_date, o.sign_id, o.amount_cents, o.currency,
                o.provider, o.provider_payment_id, o.status, o.created_at, o.paid_at,
                o.email_sent_at, s.name_ru AS sign_name, s.slug AS sign_slug
         FROM orders o JOIN signs s ON s.id = o.sign_id
         WHERE o.public_id = ?`,
      )
      .get(publicId) || null;
  }

  return {
    getPreview,
    getTodayPreview,
    getPublishedSign,
    getPublishedSignBySlug,
    getRelatedSigns,
    getFullContent,
    createOrder,
    verifyOrderAccess,
    getOrderStatus,
    claimOrderAccess,
    markOrderPaid,
    markOrderCanceled,
    reconcileOrder,
    resendOrderAccess,
    setNpdReceipt,
    getAdminOrder,
    findOrderByProviderPayment,
    findOrderByPublicId,
    getOrderById,
    requestRestore,
    subscribe,
    unsubscribe,
    getOracleByToken,
    updateSetting,
    issueEntitlement,
    expectedAmountValue,
    paymentMatchesOrder,
  };
}

module.exports = { createOracleService };
