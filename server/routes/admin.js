"use strict";

const {
  HttpError,
  clientIp,
  parseCookies,
  readJsonBody,
  randomToken,
  sha256,
  safeEqual,
  normalizeEmail,
  isValidEmail,
} = require("../services/security");
const { send, sendJson } = require("../http");
const { getSettings, setSetting, logAudit, withTransaction, nowIso } = require("../db");

const COOKIE_NAME = "ok_admin";
const MUTATING = new Set(["POST", "PATCH", "PUT", "DELETE"]);

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function cookieHeader(config, value, maxAgeSec) {
  const parts = [
    `${COOKIE_NAME}=${value}`,
    "HttpOnly",
    "SameSite=Strict",
    "Path=/",
    `Max-Age=${maxAgeSec}`,
  ];
  if (config.isProduction) parts.push("Secure");
  return parts.join("; ");
}

function csvCell(value) {
  if (value === null || value === undefined) return "";
  const text = String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function toCsv(headers, rows) {
  const lines = [headers.map(csvCell).join(",")];
  for (const row of rows) lines.push(row.map(csvCell).join(","));
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

function createAdminRouter({ config, db, oracle, mailer, payments, updater }) {
  function getSession(req) {
    const cookies = parseCookies(req);
    const token = cookies[COOKIE_NAME];
    if (!token || token.length > 256) return null;
    const hash = sha256(token);
    const row = db.prepare("SELECT * FROM sessions WHERE token_hash = ?").get(hash);
    if (!row) return null;
    if (row.expires_at <= Date.now()) {
      db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hash);
      return null;
    }
    return row;
  }

  function createSession() {
    const token = randomToken(32);
    const csrf = randomToken(24);
    const now = Date.now();
    const expiresAt = now + config.sessionTtlMs;
    db.prepare(
      "INSERT INTO sessions (token_hash, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?)",
    ).run(sha256(token), csrf, now, expiresAt);
    return { token, csrf, expiresAt };
  }

  function audit(req, action, entity, entityId, details = null) {
    logAudit(db, { actor: `admin:${clientIp(req, config)}`, action, entity, entityId, details });
  }

  async function handle(ctx) {
    const { req, res, url, pathname, limiter, bootId, requestRestart } = ctx;
    if (!pathname.startsWith("/api/admin/")) return false;
    const method = req.method;

    if (pathname === "/api/admin/login") {
      if (method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "POST" });
        return true;
      }
      const key = `login:${clientIp(req, config)}`;
      const now = Date.now();
      const attempt = db.prepare("SELECT count, blocked_until FROM login_attempts WHERE key = ?").get(key);
      if (attempt && attempt.blocked_until && attempt.blocked_until > now) {
        const retry = Math.ceil((attempt.blocked_until - now) / 1000);
        sendJson(
          res,
          429,
          { ok: false, error: "Слишком много попыток. Попробуйте позже." },
          { "Retry-After": String(retry) },
        );
        return true;
      }
      const body = await readJsonBody(req, config.limits.bodyBytes);
      const password = typeof body.password === "string" ? body.password : "";
      if (!password || !config.adminPassword || !safeEqual(password, config.adminPassword)) {
        const count = (attempt ? attempt.count : 0) + 1;
        const blockedUntil =
          count >= config.limits.loginMaxAttempts ? now + config.limits.loginBlockMs : null;
        db.prepare(
          `INSERT INTO login_attempts (key, count, blocked_until) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET count = excluded.count, blocked_until = excluded.blocked_until`,
        ).run(key, blockedUntil ? 0 : count, blockedUntil);
        logAudit(db, {
          actor: `login:${clientIp(req, config)}`,
          action: "admin.login_failed",
          entity: "admin",
          details: { blocked: Boolean(blockedUntil) },
        });
        sendJson(res, 401, { ok: false, error: "Неверный пароль" });
        return true;
      }
      db.prepare("DELETE FROM login_attempts WHERE key = ?").run(key);
      const session = createSession();
      logAudit(db, {
        actor: `login:${clientIp(req, config)}`,
        action: "admin.login",
        entity: "admin",
      });
      sendJson(
        res,
        200,
        { ok: true, csrf: session.csrf, expiresAt: session.expiresAt },
        { "Set-Cookie": cookieHeader(config, session.token, Math.floor(config.sessionTtlMs / 1000)) },
      );
      return true;
    }

    // Все остальные /api/admin/* требуют действующую сессию.
    const session = getSession(req);
    if (!session) {
      sendJson(res, 401, { ok: false, authenticated: false, error: "Требуется вход" });
      return true;
    }

    if (MUTATING.has(method)) {
      const headerCsrf = req.headers["x-csrf-token"];
      if (typeof headerCsrf !== "string" || !safeEqual(headerCsrf, session.csrf_token)) {
        sendJson(res, 403, { ok: false, error: "Неверный CSRF-токен" });
        return true;
      }
    }

    if (pathname === "/api/admin/logout") {
      if (method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "POST" });
        return true;
      }
      db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(session.token_hash);
      audit(req, "admin.logout", "admin");
      sendJson(res, 200, { ok: true }, { "Set-Cookie": cookieHeader(config, "", 0) });
      return true;
    }

    if (pathname === "/api/admin/me") {
      if (method !== "GET") {
        sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "GET" });
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        authenticated: true,
        csrf: session.csrf_token,
        expiresAt: session.expires_at,
        editionYear: config.editionYear,
        paymentsProvider: payments.provider,
        mailMode: mailer.mode,
      });
      return true;
    }

    if (pathname === "/api/admin/update") {
      if (!updater) {
        sendJson(res, 503, { ok: false, error: "Модуль обновления недоступен" });
        return true;
      }
      if (method === "GET") {
        const status = await updater.getStatus();
        sendJson(res, 200, { ok: true, update: { ...status, bootId } });
        return true;
      }
      if (method === "POST") {
        try {
          const result = await updater.update();
          audit(req, "update.completed", "system", null, {
            updated: result.updated,
            from: result.oldRevision,
            to: result.newRevision,
            packageChanged: Boolean(result.packageChanged),
            restarting: Boolean(result.restartRequired),
          });
          if (result.updated && result.restartRequired && typeof requestRestart === "function") {
            res.once("finish", () => {
              requestRestart();
            });
          }
          sendJson(res, 200, {
            ok: true,
            ...result,
            restarting: Boolean(result.updated && result.restartRequired && typeof requestRestart === "function"),
          });
        } catch (err) {
          const status = err && Number.isInteger(err.status) ? err.status : 500;
          const message = err && err.message ? err.message : "Не удалось выполнить обновление";
          audit(req, "update.failed", "system", null, {
            status,
            error: message.slice(0, 300),
          });
          sendJson(res, status, { ok: false, error: message });
        }
        return true;
      }
      sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "GET, POST" });
      return true;
    }

    if (pathname === "/api/admin/stats" && method === "GET") {
      const statusRows = db.prepare("SELECT status, COUNT(*) AS count FROM orders GROUP BY status").all();
      const statusCounts = { total: 0, pending: 0, paid: 0, canceled: 0, failed: 0 };
      for (const row of statusRows) {
        statusCounts[row.status] = Number(row.count);
        statusCounts.total += Number(row.count);
      }
      const revenue = db
        .prepare("SELECT COALESCE(SUM(amount_cents), 0) AS total FROM orders WHERE status = 'paid'")
        .get();
      const receipts = db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN status = 'paid' AND npd_receipt_at IS NULL THEN 1 ELSE 0 END), 0) AS without_receipt,
             COALESCE(SUM(CASE WHEN status = 'paid' AND npd_receipt_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS with_receipt
           FROM orders`,
        )
        .get();
      const sub = db
        .prepare("SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN consent = 1 AND unsubscribed_at IS NULL THEN 1 ELSE 0 END), 0) AS active FROM subscribers")
        .get();
      sendJson(res, 200, {
        ok: true,
        orders: {
          ...statusCounts,
          paidWithoutReceipt: Number(receipts.without_receipt),
          paidWithReceipt: Number(receipts.with_receipt),
        },
        revenueCents: Number(revenue.total),
        subscribers: { total: Number(sub.total), active: Number(sub.active) },
        editionYear: config.editionYear,
        paymentsProvider: payments.provider,
      });
      return true;
    }

    if (pathname === "/api/admin/orders" && method === "GET") {
      const status = url.searchParams.get("status") || "";
      const receipt = url.searchParams.get("receipt") || "";
      const q = String(url.searchParams.get("q") || "").trim().slice(0, 120);
      const limitRaw = Number.parseInt(url.searchParams.get("limit") || "50", 10);
      const offsetRaw = Number.parseInt(url.searchParams.get("offset") || "0", 10);
      const pageSize = Math.min(100, Math.max(1, Number.isFinite(limitRaw) ? limitRaw : 50));
      const offset = Math.max(0, Number.isFinite(offsetRaw) ? offsetRaw : 0);
      const where = [];
      const params = [];
      if (status && ["pending", "paid", "canceled", "failed"].includes(status)) {
        where.push("o.status = ?");
        params.push(status);
      }
      if (receipt === "missing") {
        where.push("o.status = 'paid' AND o.npd_receipt_at IS NULL");
      } else if (receipt === "done") {
        where.push("o.status = 'paid' AND o.npd_receipt_at IS NOT NULL");
      }
      if (q) {
        where.push("(o.email LIKE ? ESCAPE '\\' OR o.public_id LIKE ? ESCAPE '\\')");
        const pattern = `%${escapeLike(q)}%`;
        params.push(pattern, pattern);
      }
      const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const total = db
        .prepare(`SELECT COUNT(*) AS count FROM orders o ${whereSql}`)
        .get(...params).count;
      const items = db
        .prepare(
          `SELECT o.public_id, o.email, o.birth_date, o.sign_id, o.amount_cents, o.currency,
                  o.provider, o.provider_payment_id, o.status, o.created_at, o.paid_at,
                  o.email_sent_at, o.npd_receipt_at, s.name_ru AS sign_name, s.glyph_emoji AS sign_glyph
           FROM orders o JOIN signs s ON s.id = o.sign_id
           ${whereSql}
           ORDER BY o.id DESC LIMIT ? OFFSET ?`,
        )
        .all(...params, pageSize, offset);
      sendJson(res, 200, { ok: true, total: Number(total), items, limit: pageSize, offset });
      return true;
    }

    let match = /^\/api\/admin\/orders\/([a-f0-9]{8,64})\/(reconcile|resend|cancel|npd-receipt)$/.exec(pathname);
    if (match) {
      if (method !== "POST") {
        sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "POST" });
        return true;
      }
      const publicId = match[1];
      const action = match[2];
      if (action === "cancel") {
        const order = oracle.findOrderByPublicId(publicId);
        if (!order) {
          sendJson(res, 404, { ok: false, error: "Заказ не найден" });
          return true;
        }
        if (order.status !== "pending") {
          sendJson(res, 409, { ok: false, error: "Отменить можно только ожидающий заказ" });
          return true;
        }
        oracle.markOrderCanceled(order.id, null, "admin");
        audit(req, "order.canceled", "order", publicId);
        sendJson(res, 200, { ok: true, status: "canceled" });
        return true;
      }
      if (action === "npd-receipt") {
        const body = await readJsonBody(req, config.limits.bodyBytes);
        if (typeof body.formed !== "boolean") {
          sendJson(res, 400, { ok: false, error: "Поле formed должно быть true или false" });
          return true;
        }
        const result = oracle.setNpdReceipt(publicId, body.formed, "admin");
        if (result.error) {
          sendJson(res, result.status || 400, { ok: false, error: result.error });
          return true;
        }
        audit(
          req,
          result.order.npd_receipt_at ? "order.npd_receipt_marked" : "order.npd_receipt_unmarked",
          "order",
          publicId,
          { formed: Boolean(result.order.npd_receipt_at), npdReceiptAt: result.order.npd_receipt_at || null },
        );
        sendJson(res, 200, {
          ok: true,
          marked: Boolean(result.order.npd_receipt_at),
          npdReceiptAt: result.order.npd_receipt_at || null,
        });
        return true;
      }
      if (action === "reconcile") {
        const result = await oracle.reconcileOrder(publicId, "admin");
        if (result.error) {
          sendJson(res, result.status || 502, { ok: false, error: result.error });
          return true;
        }
        audit(req, "order.reconciled", "order", publicId, {
          paid: Boolean(result.paid),
          status: result.status || (result.paid ? "paid" : null),
        });
        sendJson(res, 200, {
          ok: true,
          paid: Boolean(result.paid),
          status: result.status || (result.paid ? "paid" : undefined),
        });
        return true;
      }
      const result = await oracle.resendOrderAccess(publicId, "admin");
      if (result.error) {
        sendJson(res, result.status || 400, { ok: false, error: result.error });
        return true;
      }
      audit(req, "order.access_resent", "order", publicId, {
        delivered: result.delivered,
        mode: result.mode,
      });
      sendJson(res, 200, { ok: true, delivered: result.delivered, mode: result.mode });
      return true;
    }

    if (pathname === "/api/admin/subscribers" && method === "GET") {
      const q = String(url.searchParams.get("q") || "").trim().slice(0, 120);
      const limitRaw = Number.parseInt(url.searchParams.get("limit") || "50", 10);
      const offsetRaw = Number.parseInt(url.searchParams.get("offset") || "0", 10);
      const pageSize = Math.min(200, Math.max(1, Number.isFinite(limitRaw) ? limitRaw : 50));
      const offset = Math.max(0, Number.isFinite(offsetRaw) ? offsetRaw : 0);
      const whereSql = q ? "WHERE email LIKE ? ESCAPE '\\'" : "";
      const params = q ? [`%${escapeLike(q)}%`] : [];
      const total = db
        .prepare(`SELECT COUNT(*) AS count FROM subscribers ${whereSql}`)
        .get(...params).count;
      const items = db
        .prepare(
          `SELECT id, email, consent, source, created_at, unsubscribed_at
           FROM subscribers ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`,
        )
        .all(...params, pageSize, offset);
      sendJson(res, 200, { ok: true, total: Number(total), items, limit: pageSize, offset });
      return true;
    }

    match = /^\/api\/admin\/subscribers\/(\d{1,12})$/.exec(pathname);
    if (match) {
      if (method !== "DELETE") {
        sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "DELETE" });
        return true;
      }
      const id = Number(match[1]);
      const info = db.prepare("DELETE FROM subscribers WHERE id = ?").run(id);
      if (!info.changes) {
        sendJson(res, 404, { ok: false, error: "Подписчик не найден" });
        return true;
      }
      audit(req, "subscriber.deleted", "subscriber", id);
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (pathname === "/api/admin/signs" && method === "GET") {
      const q = String(url.searchParams.get("q") || "").trim().slice(0, 120);
      const params = [config.editionYear];
      let whereSql = "";
      if (q) {
        whereSql = "WHERE (s.name_ru LIKE ? ESCAPE '\\' OR s.name_original LIKE ? ESCAPE '\\' OR CAST(s.id AS TEXT) = ?)";
        params.push(`%${escapeLike(q)}%`, `%${escapeLike(q)}%`, q);
      }
      const items = db
        .prepare(
          `SELECT s.id, s.slug, s.name_ru, s.name_original, s.glyph_emoji,
                  s.tone_id, s.tone_name_ru, s.seal_name_ru,
                  c.short_text, substr(c.full_text, 1, 240) AS full_excerpt,
                  c.status, c.updated_at
           FROM signs s
           JOIN sign_content c ON c.sign_id = s.id AND c.edition_year = ?
           ${whereSql}
           ORDER BY s.id ASC`,
        )
        .all(...params);
      sendJson(res, 200, { ok: true, items });
      return true;
    }

    match = /^\/api\/admin\/signs\/(\d{1,3})$/.exec(pathname);
    if (match) {
      const id = Number(match[1]);
      if (id < 1 || id > 260) {
        sendJson(res, 404, { ok: false, error: "Знак не найден" });
        return true;
      }
      if (method === "GET") {
        const row = db
          .prepare(
            `SELECT s.id, s.slug, s.name_ru, s.name_original, s.glyph_emoji, s.tone_id,
                    s.tone_name_ru, s.seal_name_ru, s.element, s.direction, s.totem, s.stone, s.color,
                    c.edition_year, c.short_text, c.full_text, c.status, c.updated_at
             FROM signs s
             JOIN sign_content c ON c.sign_id = s.id AND c.edition_year = ?
             WHERE s.id = ?`,
          )
          .get(config.editionYear, id);
        if (!row) {
          sendJson(res, 404, { ok: false, error: "Знак не найден" });
          return true;
        }
        sendJson(res, 200, { ok: true, sign: row });
        return true;
      }
      if (method === "PATCH") {
        const body = await readJsonBody(req, config.limits.bodyBytes * 2);
        const updates = {};
        if (body.short_text !== undefined) {
          if (typeof body.short_text !== "string") {
            sendJson(res, 400, { ok: false, error: "short_text должен быть строкой" });
            return true;
          }
          const value = body.short_text.trim();
          if (value.length < 20 || value.length > 2000) {
            sendJson(res, 400, { ok: false, error: "Краткое описание: от 20 до 2000 символов" });
            return true;
          }
          updates.short_text = value;
        }
        if (body.full_text !== undefined) {
          if (typeof body.full_text !== "string") {
            sendJson(res, 400, { ok: false, error: "full_text должен быть строкой" });
            return true;
          }
          const value = body.full_text.trim();
          if (value.length < 100 || value.length > 20000) {
            sendJson(res, 400, { ok: false, error: "Полный текст: от 100 до 20000 символов" });
            return true;
          }
          updates.full_text = value;
        }
        if (body.status !== undefined) {
          if (!["published", "draft"].includes(body.status)) {
            sendJson(res, 400, { ok: false, error: "Статус должен быть published или draft" });
            return true;
          }
          updates.status = body.status;
        }
        if (Object.keys(updates).length === 0) {
          sendJson(res, 400, { ok: false, error: "Нет изменений" });
          return true;
        }
        const existing = db
          .prepare("SELECT * FROM sign_content WHERE sign_id = ? AND edition_year = ?")
          .get(id, config.editionYear);
        if (!existing) {
          sendJson(res, 404, { ok: false, error: "Знак не найден" });
          return true;
        }
        let content = {};
        try {
          content = JSON.parse(existing.content_json);
        } catch (_) {
          content = {};
        }
        if (updates.full_text !== undefined) content.fullText = updates.full_text;
        if (updates.short_text !== undefined) content.shortText = updates.short_text;
        const next = {
          short_text: updates.short_text ?? existing.short_text,
          full_text: updates.full_text ?? existing.full_text,
          status: updates.status ?? existing.status,
        };
        db.prepare(
          `UPDATE sign_content
           SET short_text = ?, full_text = ?, content_json = ?, status = ?, updated_at = ?
           WHERE sign_id = ? AND edition_year = ?`,
        ).run(
          next.short_text,
          next.full_text,
          JSON.stringify(content),
          next.status,
          nowIso(),
          id,
          config.editionYear,
        );
        audit(req, "sign.updated", "sign", id, {
          fields: Object.keys(updates),
          status: next.status,
        });
        sendJson(res, 200, { ok: true, sign: { id, ...next, updated_at: nowIso() } });
        return true;
      }
      sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "GET, PATCH" });
      return true;
    }

    if (pathname === "/api/admin/settings") {
      if (method === "GET") {
        sendJson(res, 200, { ok: true, settings: getSettings(db) });
        return true;
      }
      if (method === "PATCH") {
        const body = await readJsonBody(req, config.limits.bodyBytes);
        const allowed = [
          "price_cents",
          "site_name",
          "contact_email",
          "contact_telegram",
          "legal_name",
          "legal_inn",
        ];
        const updates = {};
        for (const key of Object.keys(body)) {
          if (!allowed.includes(key)) {
            sendJson(res, 400, { ok: false, error: `Неизвестная настройка: ${key}` });
            return true;
          }
        }
        if (body.price_cents !== undefined) {
          const value = Number(body.price_cents);
          if (!Number.isInteger(value) || value < 100 || value > 500000 || value % 100 !== 0) {
            sendJson(res, 400, {
              ok: false,
              error: "Цена должна быть целым числом рублей от 1 до 5000",
            });
            return true;
          }
          updates.price_cents = value;
        }
        if (body.site_name !== undefined) {
          const value = typeof body.site_name === "string" ? body.site_name.trim() : "";
          if (value.length < 1 || value.length > 100) {
            sendJson(res, 400, { ok: false, error: "Название сайта: от 1 до 100 символов" });
            return true;
          }
          updates.site_name = value;
        }
        if (body.contact_email !== undefined) {
          const value = normalizeEmail(body.contact_email);
          if (!isValidEmail(value)) {
            sendJson(res, 400, { ok: false, error: "Укажите корректный email поддержки" });
            return true;
          }
          updates.contact_email = value;
        }
        if (body.contact_telegram !== undefined) {
          const value = typeof body.contact_telegram === "string" ? body.contact_telegram.trim() : "";
          if (value.length < 2 || value.length > 64 || /\s/.test(value)) {
            sendJson(res, 400, { ok: false, error: "Telegram: от 2 до 64 символов без пробелов" });
            return true;
          }
          updates.contact_telegram = value.startsWith("@") ? value : `@${value}`;
        }
        if (body.legal_name !== undefined) {
          const value = typeof body.legal_name === "string" ? body.legal_name.trim() : "";
          if (value.length < 2 || value.length > 200) {
            sendJson(res, 400, { ok: false, error: "Юридическое лицо: от 2 до 200 символов" });
            return true;
          }
          updates.legal_name = value;
        }
        if (body.legal_inn !== undefined) {
          const value = typeof body.legal_inn === "string" ? body.legal_inn.trim() : "";
          if (!/^\d{10}(\d{2})?$/.test(value)) {
            sendJson(res, 400, { ok: false, error: "ИНН должен состоять из 10 или 12 цифр" });
            return true;
          }
          updates.legal_inn = value;
        }
        if (Object.keys(updates).length === 0) {
          sendJson(res, 400, { ok: false, error: "Нет изменений" });
          return true;
        }
        withTransaction(db, () => {
          for (const [key, value] of Object.entries(updates)) setSetting(db, key, value);
        });
        audit(req, "settings.updated", "settings", null, {
          keys: Object.keys(updates),
          price_cents: updates.price_cents,
        });
        sendJson(res, 200, { ok: true, settings: getSettings(db) });
        return true;
      }
      sendJson(res, 405, { ok: false, error: "Метод не поддерживается" }, { Allow: "GET, PATCH" });
      return true;
    }

    if (pathname === "/api/admin/audit" && method === "GET") {
      const limitRaw = Number.parseInt(url.searchParams.get("limit") || "100", 10);
      const pageSize = Math.min(200, Math.max(1, Number.isFinite(limitRaw) ? limitRaw : 100));
      const items = db
        .prepare(
          "SELECT id, actor, action, entity, entity_id, details, created_at FROM audit_log ORDER BY id DESC LIMIT ?",
        )
        .all(pageSize);
      sendJson(res, 200, { ok: true, items });
      return true;
    }

    if (pathname === "/api/admin/export/orders.csv" && method === "GET") {
      const rows = db
        .prepare(
          `SELECT o.public_id, o.email, o.birth_date, o.sign_id, s.name_ru, o.amount_cents,
                  o.currency, o.status, o.provider, o.created_at, o.paid_at, o.email_sent_at,
                  o.npd_receipt_at
           FROM orders o JOIN signs s ON s.id = o.sign_id ORDER BY o.id DESC`,
        )
        .all();
      const csv = toCsv(
        [
          "order_id",
          "email",
          "birth_date",
          "kin",
          "sign",
          "amount_rub",
          "currency",
          "status",
          "provider",
          "created_at",
          "paid_at",
          "email_sent_at",
          "npd_receipt_at",
        ],
        rows.map((r) => [
          r.public_id,
          r.email,
          r.birth_date,
          r.sign_id,
          r.name_ru,
          (Number(r.amount_cents) / 100).toFixed(2),
          r.currency,
          r.status,
          r.provider,
          r.created_at,
          r.paid_at,
          r.email_sent_at,
          r.npd_receipt_at,
        ]),
      );
      audit(req, "export.orders", "export");
      send(res, 200, csv, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="orders-${new Date().toISOString().slice(0, 10)}.csv"`,
        "Cache-Control": "no-store",
      });
      return true;
    }

    if (pathname === "/api/admin/export/subscribers.csv" && method === "GET") {
      const rows = db
        .prepare(
          "SELECT id, email, consent, source, created_at, unsubscribed_at FROM subscribers ORDER BY id DESC",
        )
        .all();
      const csv = toCsv(
        ["id", "email", "consent", "source", "created_at", "unsubscribed_at"],
        rows.map((r) => [
          r.id,
          r.email,
          r.consent,
          r.source,
          r.created_at,
          r.unsubscribed_at,
        ]),
      );
      audit(req, "export.subscribers", "export");
      send(res, 200, csv, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="subscribers-${new Date().toISOString().slice(0, 10)}.csv"`,
        "Cache-Control": "no-store",
      });
      return true;
    }

    sendJson(res, 404, { ok: false, error: "Не найдено" });
    return true;
  }

  return { handle };
}

module.exports = { createAdminRouter };
