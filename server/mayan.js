"use strict";

/**
 * Классический Цолькин (Tzolk'in), корреляция GMT 584283.
 *
 * Опорные точки:
 *   JDN 584283 = 0.0.0.0.0 = 4 Ахау (4 Ajaw). Это соответствует 11 августа 3114 г.
 *   до н.э. по пролептическому григорианскому календарю (13 августа — по юлианскому).
 *   21.12.2012 = 13.0.0.0.0 = 4 Ахау (Кин 160 в последовательности 1..260).
 *
 * Последовательность Кин 1..260:
 *   Кин 1 = 1 Имиш, Кин 2 = 2 Ик, ..., Кин 14 = 1 Иш, ...
 *   тон = ((kin - 1) % 13) + 1
 *   печать = (kin - 1) % 20  (0 = Имиш ... 19 = Ахау)
 *
 * ВАЖНО: это светский/исторический расчёт классического Цолькина, а не
 * «майянский гороскоп» и не система Dreamspell. Интерпретации текстов —
 * авторские и развлекательные.
 */

const GMT_CORRELATION_JDN = 584283;
const KIN_OFFSET = 159; // при D=0 (0.0.0.0.0) получаем Кин 160 = 4 Ахау

const MONTH_DAYS = [
  31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
];

function pad2(n) {
  return String(n).padStart(2, "0");
}

function gregorianToJdn(day, month, year) {
  const a = Math.floor((14 - month) / 12);
  const y = year + 4800 - a;
  const m = month + 12 * a - 3;
  return (
    day +
    Math.floor((153 * m + 2) / 5) +
    365 * y +
    Math.floor(y / 4) -
    Math.floor(y / 100) +
    Math.floor(y / 400) -
    32045
  );
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * Строгий разбор ДД.ММ.ГГГГ. Возвращает {day, month, year} или null.
 */
function parseDate(dateStr) {
  if (typeof dateStr !== "string") return null;
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(dateStr.trim());
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1) return null;
  const maxDay = month === 2 ? (isLeapYear(year) ? 29 : 28) : MONTH_DAYS[month - 1];
  if (day > maxDay) return null;
  return { day, month, year };
}

function formatDate({ day, month, year }) {
  return `${pad2(day)}.${pad2(month)}.${pad2(year)}`;
}

function todayDateInZone(now = new Date(), timeZone = "Europe/Moscow") {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).formatToParts(now);
  const get = (type) => Number(parts.find((p) => p.type === type)?.value);
  return { day: get("day"), month: get("month"), year: get("year") };
}

function todayString(timeZone = "Europe/Moscow", now = new Date()) {
  return formatDate(todayDateInZone(now, timeZone));
}

/**
 * Проверка даты рождения: формат, существование даты, диапазон 1900..сегодня.
 * Будущие даты и даты до 1900 отклоняются.
 */
function validateBirthDate(dateStr, now = new Date(), timeZone = "Europe/Moscow") {
  const parsed = parseDate(dateStr);
  if (!parsed) {
    return { valid: false, error: "Укажите дату в формате ДД.ММ.ГГГГ" };
  }
  if (parsed.year < 1900) {
    return { valid: false, error: "Укажите год рождения начиная с 1900" };
  }
  const today = todayDateInZone(now, timeZone);
  const value = parsed.year * 10000 + parsed.month * 100 + parsed.day;
  const todayValue = today.year * 10000 + today.month * 100 + today.day;
  if (value > todayValue) {
    return { valid: false, error: "Дата рождения не может быть в будущем" };
  }
  return { valid: true, date: formatDate(parsed), parts: parsed };
}

/**
 * Возвращает Кин 1..260, тон 1..13, индекс печати 0..19 и JDN.
 */
function calculateKin(dateStr) {
  const parsed = parseDate(dateStr);
  if (!parsed) throw new Error("Некорректная дата");
  const jdn = gregorianToJdn(parsed.day, parsed.month, parsed.year);
  const daysSinceCreation = jdn - GMT_CORRELATION_JDN;
  const kin = (((daysSinceCreation + KIN_OFFSET) % 260) + 260) % 260 + 1;
  const tone = ((kin - 1) % 13) + 1;
  const sealIndex = (kin - 1) % 20;
  return { kin, tone, sealIndex, jdn, daysSinceCreation };
}

function calculateMayanSign(birthDate) {
  return calculateKin(birthDate).kin;
}

module.exports = {
  GMT_CORRELATION_JDN,
  parseDate,
  formatDate,
  todayString,
  todayDateInZone,
  validateBirthDate,
  calculateKin,
  calculateMayanSign,
  gregorianToJdn,
};
