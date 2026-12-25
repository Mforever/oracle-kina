"use strict";

const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

const DEFAULT_SETTINGS = {
  price_cents: 29900,
  currency: "RUB",
  site_name: "Оракул Кина",
  contact_email: "oracle.kina@yandex.ru",
  contact_telegram: "@oraclekina",
  legal_name: "ИП Руденко Дмитрий Сергеевич",
  legal_inn: "550608187157",
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS signs (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name_ru TEXT NOT NULL,
  name_original TEXT NOT NULL,
  glyph_emoji TEXT NOT NULL DEFAULT '',
  seal_id INTEGER NOT NULL,
  seal_key TEXT NOT NULL,
  seal_name_ru TEXT NOT NULL,
  seal_name_original TEXT NOT NULL,
  element TEXT NOT NULL,
  direction TEXT NOT NULL,
  totem TEXT NOT NULL,
  stone TEXT NOT NULL,
  color TEXT NOT NULL,
  tone_id INTEGER NOT NULL,
  tone_name_ru TEXT NOT NULL,
  tone_name_original TEXT NOT NULL,
  tone_quality TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sign_content (
  sign_id INTEGER NOT NULL REFERENCES signs(id) ON DELETE CASCADE,
  edition_year INTEGER NOT NULL,
  short_text TEXT NOT NULL,
  full_text TEXT NOT NULL,
  content_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'published',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (sign_id, edition_year)
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id TEXT NOT NULL UNIQUE,
  access_key_hash TEXT NOT NULL,
  email TEXT NOT NULL,
  birth_date TEXT NOT NULL,
  sign_id INTEGER NOT NULL REFERENCES signs(id),
  edition_year INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'RUB',
  provider TEXT NOT NULL,
  provider_payment_id TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  confirmation_url TEXT,
  created_at TEXT NOT NULL,
  paid_at TEXT,
  email_sent_at TEXT,
  npd_receipt_at TEXT
);

CREATE TABLE IF NOT EXISTS entitlements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS subscribers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  consent INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'site',
  created_at TEXT NOT NULL,
  unsubscribed_at TEXT,
  unsubscribe_token_hash TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  csrf_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  blocked_until INTEGER
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL DEFAULT 'system',
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  details TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL UNIQUE,
  payload TEXT,
  received_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_email ON orders(email);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_provider_payment ON orders(provider_payment_id);
CREATE INDEX IF NOT EXISTS idx_entitlements_order ON entitlements(order_id);
CREATE INDEX IF NOT EXISTS idx_sign_content_year ON sign_content(edition_year);
`;

function nowIso() {
  return new Date().toISOString();
}

function loadEdition(editionYear) {
  const file = path.join(__dirname, "data", `edition-${editionYear}.json`);
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function seedDatabase(db, editionYear) {
  const insertSetting = db.prepare(
    "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
  );
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    insertSetting.run(key, JSON.stringify(value));
  }

  const edition = loadEdition(editionYear);
  const upsertSign = db.prepare(`
    INSERT INTO signs (
      id, slug, name_ru, name_original, glyph_emoji, seal_id, seal_key,
      seal_name_ru, seal_name_original, element, direction, totem, stone, color,
      tone_id, tone_name_ru, tone_name_original, tone_quality
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      slug = excluded.slug,
      name_ru = excluded.name_ru,
      name_original = excluded.name_original,
      glyph_emoji = excluded.glyph_emoji,
      seal_id = excluded.seal_id,
      seal_key = excluded.seal_key,
      seal_name_ru = excluded.seal_name_ru,
      seal_name_original = excluded.seal_name_original,
      element = excluded.element,
      direction = excluded.direction,
      totem = excluded.totem,
      stone = excluded.stone,
      color = excluded.color,
      tone_id = excluded.tone_id,
      tone_name_ru = excluded.tone_name_ru,
      tone_name_original = excluded.tone_name_original,
      tone_quality = excluded.tone_quality
  `);
  const insertContent = db.prepare(`
    INSERT OR IGNORE INTO sign_content (
      sign_id, edition_year, short_text, full_text, content_json, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'published', ?, ?)
  `);
  const ts = nowIso();
  for (const sign of edition.signs) {
    upsertSign.run(
      sign.id,
      sign.slug,
      sign.name_ru,
      sign.name_original,
      sign.glyph_emoji || "",
      sign.seal_id,
      sign.seal_key,
      sign.seal_name_ru,
      sign.seal_name_original,
      sign.element,
      sign.direction,
      sign.totem,
      sign.stone,
      sign.color,
      sign.tone_id,
      sign.tone_name_ru,
      sign.tone_name_original,
      sign.tone_quality,
    );
    insertContent.run(
      sign.id,
      editionYear,
      sign.short_text,
      sign.full_text,
      JSON.stringify(sign.content),
      ts,
      ts,
    );
  }
}

function withTransaction(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch (_) {
      /* ignore rollback errors */
    }
    throw err;
  }
}

function migrateSchema(db) {
  // Миграция существующих баз: ручная отметка «Чек НПД сформирован».
  const orderColumns = db
    .prepare("PRAGMA table_info(orders)")
    .all()
    .map((row) => row.name);
  if (!orderColumns.includes("npd_receipt_at")) {
    db.exec("ALTER TABLE orders ADD COLUMN npd_receipt_at TEXT");
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_orders_npd_receipt ON orders(npd_receipt_at)");
}

function createDatabase(dbPath, editionYear = 2027) {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  if (dbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec(SCHEMA);
  migrateSchema(db);
  withTransaction(db, () => seedDatabase(db, editionYear));
  return db;
}

function getSetting(db, key, fallback = null) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value);
  } catch (_) {
    return fallback;
  }
}

function getSettings(db) {
  const rows = db.prepare("SELECT key, value FROM settings").all();
  const out = {};
  for (const row of rows) {
    try {
      out[row.key] = JSON.parse(row.value);
    } catch (_) {
      out[row.key] = row.value;
    }
  }
  return { ...DEFAULT_SETTINGS, ...out };
}

function setSetting(db, key, value) {
  db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, JSON.stringify(value));
}

function logAudit(db, { actor = "system", action, entity = null, entityId = null, details = null }) {
  db.prepare(
    "INSERT INTO audit_log (actor, action, entity, entity_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(
    actor,
    action,
    entity,
    entityId == null ? null : String(entityId),
    details == null ? null : typeof details === "string" ? details : JSON.stringify(details),
    nowIso(),
  );
}

module.exports = {
  DEFAULT_SETTINGS,
  createDatabase,
  getSetting,
  getSettings,
  setSetting,
  logAudit,
  withTransaction,
  nowIso,
};
