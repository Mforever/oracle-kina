"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const { createDatabase } = require("../server/db");

test("база: миграция orders.npd_receipt_at для существующей базы", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oracle-kina-db-"));
  const dbPath = path.join(dir, "legacy.sqlite");
  try {
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        public_id TEXT NOT NULL UNIQUE,
        access_key_hash TEXT NOT NULL,
        email TEXT NOT NULL,
        birth_date TEXT NOT NULL,
        sign_id INTEGER NOT NULL,
        edition_year INTEGER NOT NULL,
        amount_cents INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'RUB',
        provider TEXT NOT NULL,
        provider_payment_id TEXT UNIQUE,
        status TEXT NOT NULL DEFAULT 'pending',
        confirmation_url TEXT,
        created_at TEXT NOT NULL,
        paid_at TEXT,
        email_sent_at TEXT
      );
    `);
    legacy.close();

    const db = createDatabase(dbPath, 2027);
    try {
      const columns = db
        .prepare("PRAGMA table_info(orders)")
        .all()
        .map((row) => row.name);
      assert.ok(columns.includes("npd_receipt_at"));
      const indexes = db
        .prepare("PRAGMA index_list(orders)")
        .all()
        .map((row) => row.name);
      assert.ok(indexes.includes("idx_orders_npd_receipt"));
    } finally {
      db.close();
    }

    // Повторное открытие уже мигрированной базы не падает
    const reopened = createDatabase(dbPath, 2027);
    try {
      const columns = reopened
        .prepare("PRAGMA table_info(orders)")
        .all()
        .map((row) => row.name);
      assert.equal(columns.filter((name) => name === "npd_receipt_at").length, 1);
    } finally {
      reopened.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
