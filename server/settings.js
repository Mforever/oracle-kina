const fs = require("fs");
const path = require("path");

// Файл с настраиваемыми параметрами сайта (единый источник цены и контактов),
// чтобы не дублировать значения в серверном коде, клиентских скриптах и localStorage.
const SETTINGS_PATH = path.join(__dirname, "..", "settings.json");

const DEFAULTS = {
  price: 299,
  name: "",
  inn: "",
  email: "oracle.kina@yandex.ru",
  telegram: "@oraclekina",
};

function readSettings() {
  try {
    if (fs.existsSync(SETTINGS_PATH)) {
      const data = JSON.parse(fs.readFileSync(SETTINGS_PATH, "utf-8"));
      return { ...DEFAULTS, ...data };
    }
  } catch (e) {
    // повреждённый файл — возвращаем дефолты
  }
  return { ...DEFAULTS };
}

function writeSettings(settings) {
  const next = { ...DEFAULTS, ...settings };
  fs.writeFileSync(SETTINGS_PATH, JSON.stringify(next, null, 2), "utf-8");
  return next;
}

module.exports = { readSettings, writeSettings, SETTINGS_PATH };
