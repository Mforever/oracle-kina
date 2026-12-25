"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const EDITION_PATH = path.join(__dirname, "..", "server", "data", "edition-2027.json");

test("издание 2027: 260 знаков, уникальные slug, последовательность Кин 1..260", () => {
  const edition = JSON.parse(fs.readFileSync(EDITION_PATH, "utf8"));
  assert.equal(edition.year, 2027);
  assert.equal(edition.signs.length, 260);

  const slugs = new Set();
  const SEALS = [
    "Имиш", "Ик", "Акбаль", "Кан", "Чикчан", "Кими", "Маник", "Ламат", "Мулук", "Ок",
    "Чуэн", "Эб", "Бен", "Иш", "Мен", "Киб", "Кабан", "Эцнаб", "Кауак", "Ахау",
  ];
  const TONES = [
    "Магнитный", "Лунный", "Электрический", "Самосущный", "Обертонный", "Ритмический",
    "Резонансный", "Галактический", "Солнечный", "Планетарный", "Спектральный",
    "Кристаллический", "Космический",
  ];

  for (let index = 0; index < edition.signs.length; index += 1) {
    const sign = edition.signs[index];
    const expectedKin = index + 1;
    assert.equal(sign.id, expectedKin);
    assert.equal(sign.kin, expectedKin);
    assert.equal(sign.tone_id, ((expectedKin - 1) % 13) + 1);
    assert.equal(sign.tone_name_ru, TONES[(expectedKin - 1) % 13]);
    assert.equal(sign.seal_id, (expectedKin - 1) % 20);
    assert.equal(sign.seal_name_ru, SEALS[(expectedKin - 1) % 20]);
    assert.equal(sign.name_ru, `${sign.tone_name_ru} ${sign.seal_name_ru}`);
    assert.match(sign.slug, /^[a-z0-9-]+$/);
    assert.equal(slugPressedUnique(slugs, sign.slug), true, `дубль slug: ${sign.slug}`);

    assert.ok(sign.glyph_emoji && !sign.glyph_emoji.includes("?"), `emoji Кин ${expectedKin}`);
    assert.ok(sign.stone && !sign.stone.includes("?"), `камень Кин ${expectedKin}`);
    assert.ok(sign.totem && !sign.totem.includes("?"));
    assert.ok(sign.short_text.length >= 80, `short_text Кин ${expectedKin}`);
    assert.ok(sign.full_text.length >= 400, `full_text Кин ${expectedKin}`);

    const content = sign.content;
    assert.equal(content.editionYear, 2027);
    assert.equal(content.totem, sign.totem);
    assert.equal(content.stone, sign.stone);
    assert.equal(content.color, sign.color);
    assert.ok(content.sphere && content.sphere.key && content.sphere.label && content.sphere.text);
    assert.match(content.sphere.text, /2027/);
    assert.ok(content.totemText.length > 40);
    assert.ok(content.stoneText.startsWith(sign.stone));
    assert.ok(content.colorText.length > 40);
    assert.ok(content.powerMonth && content.powerText);
    assert.ok(content.cautionMonth && content.cautionText);
    assert.ok(content.advice.length > 40);
    assert.ok(content.practice.length > 40);
    assert.ok(content.fullText.length > 400);
    assert.ok(!/2026/.test(content.fullText) && !/2026/.test(sign.full_text));
  }

  assert.equal(edition.signs[0].name_ru, "Магнитный Имиш");
  assert.equal(edition.signs[0].slug, "1-magnitnyy-imish");
  assert.equal(edition.signs[159].name_ru, "Самосущный Ахау");
  assert.equal(edition.signs[159].slug, "160-samosushchnyy-akhau");
  assert.equal(edition.signs[259].name_ru, "Космический Ахау");
  assert.equal(edition.signs[259].slug, "260-kosmicheskiy-akhau");
});

test("в издании нет обрывков кодировки и старого года издания", () => {
  const raw = fs.readFileSync(EDITION_PATH, "utf8");
  assert.ok(!raw.includes("????"), "найдены символы ???? (битая кодировка)");
  assert.ok(!/\b2026\b/.test(raw), "в издании 2027 остались упоминания 2026 года");
  const edition = JSON.parse(raw);
  assert.ok(!JSON.stringify(edition).includes("Dreamspell") || edition.methodology.includes("Dreamspell"));
});

function slugPressedUnique(set, slug) {
  if (set.has(slug)) return false;
  set.add(slug);
  return true;
}
