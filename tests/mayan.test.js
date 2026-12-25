"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  calculateKin,
  validateBirthDate,
  todayString,
  todayDateInZone,
  parseDate,
  gregorianToJdn,
  GMT_CORRELATION_JDN,
} = require("../server/mayan");

test("корреляция GMT 584283 и опорная дата 21.12.2012", () => {
  assert.equal(GMT_CORRELATION_JDN, 584283);
  const anchor = calculateKin("21.12.2012");
  assert.equal(anchor.jdn, 2456283);
  assert.equal(anchor.daysSinceCreation, 1872000);
  assert.equal(anchor.kin, 160);
  assert.equal(anchor.tone, 4);
  assert.equal(anchor.sealIndex, 19);
  const next = calculateKin("22.12.2012");
  assert.equal(next.kin, 161);
  assert.equal(next.tone, 5);
  assert.equal(next.sealIndex, 0);
});

test("начало Длинного счёта соответствует JDN 584283", () => {
  assert.equal(gregorianToJdn(21, 12, 2012), 2456283);
  assert.equal(2456283 - GMT_CORRELATION_JDN, 1872000);
  // 0.0.0.0.0 = JDN 584283: сдвиг от опорного дня даёт Кин 160 = 4 Ахау
  const zeroKin = ((0 + 159) % 260) + 1;
  assert.equal(zeroKin, 160);
  assert.equal(((zeroKin - 1) % 13) + 1, 4);
  assert.equal((zeroKin - 1) % 20, 19);
  assert.equal(todayString("UTC", new Date("2012-12-21T12:00:00Z")), "21.12.2012");
  assert.equal(todayDateInZone(new Date("2012-12-21T23:30:00Z"), "Europe/Moscow").day, 22);
});

test("последовательность Кин 1..260: тон и печать идут синхронно", () => {
  // Проверяем весь цикл через сдвиг от 21.12.2012 (Кин 160).
  const base = Date.UTC(2012, 11, 21, 12, 0, 0);
  for (let offset = 0; offset < 260; offset += 1) {
    const date = new Date(base + offset * 86400000);
    const dateStr = [
      String(date.getUTCDate()).padStart(2, "0"),
      String(date.getUTCMonth() + 1).padStart(2, "0"),
      String(date.getUTCFullYear()),
    ].join(".");
    const info = calculateKin(dateStr);
    const expectedKin = ((160 - 1 + offset) % 260) + 1;
    assert.equal(info.kin, expectedKin, `offset ${offset}`);
    assert.equal(info.tone, ((expectedKin - 1) % 13) + 1);
    assert.equal(info.sealIndex, (expectedKin - 1) % 20);
  }
});

test("валидность даты рождения: формат, диапазон, будущее, високосные годы", () => {
  const now = new Date("2026-12-25T12:00:00Z");
  assert.deepEqual(validateBirthDate("21.12.2012", now, "Europe/Moscow"), {
    valid: true,
    date: "21.12.2012",
    parts: { day: 21, month: 12, year: 2012 },
  });
  assert.equal(validateBirthDate("29.02.2000", now).valid, true);
  assert.equal(validateBirthDate("29.02.1900", now).valid, false);
  assert.equal(validateBirthDate("31.02.2000", now).valid, false);
  assert.equal(validateBirthDate("1.1.2000", now).valid, false);
  assert.equal(validateBirthDate("21-12-2012", now).valid, false);
  assert.equal(validateBirthDate("01.01.1899", now).valid, false);
  assert.equal(validateBirthDate("01.01.1900", now).valid, true);
  assert.equal(validateBirthDate("26.12.2026", now).valid, false);
  assert.equal(validateBirthDate("25.12.2026", now).valid, true);
  assert.equal(validateBirthDate("", now).valid, false);
  assert.equal(validateBirthDate(null, now).valid, false);
  assert.equal(parseDate("31.04.2020"), null);
  assert.equal(parseDate("30.04.2020").day, 30);
});
