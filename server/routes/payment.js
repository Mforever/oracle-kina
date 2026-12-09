const { getMayanData, getZodiacData } = require("../mayan");
const { sendEmail, getFullEmailTemplate } = require("../email");
const config = require("../config");
const { readSettings } = require("../settings");
const fs = require("fs");
const path = require("path");
const YooKassa = require("yookassa");

const yooKassa = new YooKassa({
  shopId: config.YOOKASSA.shopId,
  secretKey: config.YOOKASSA.secretKey,
});

async function paymentRoute(req, res, body) {
  try {
    const d = JSON.parse(body);

    // Email теперь опциональный
    const email = d.email || "";
    const date = d.date;
    // Анонимный идентификатор клиента (используется для проверки «уже оплачено»)
    const clientId = typeof d.clientId === "string" ? d.clientId.slice(0, 128) : "";

    if (!date) {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Нужна дата" }));
      return;
    }

    console.log("💰 Платёж:", email || "без email", date);

    const mayan = getMayanData(date);
    const zodiac = getZodiacData(date);

    // Создаём платёж в ЮKassa (цена — из единого настроечного файла)
    const settings = readSettings();
    const price = Number(settings.price) > 0 ? Number(settings.price) : 299;
    const payment = await yooKassa.createPayment({
      amount: {
        value: price.toFixed(2),
        currency: "RUB",
      },
      capture: true,
      confirmation: {
        type: "redirect",
        return_url: config.SITE_URL + "/pages/oracle.html?payment=success",
      },
      description: "Полный Оракул Кина на 2026 год",
      metadata: {
        email: email,
        date: date,
      },
    });

    console.log("✅ Платёж создан:", payment.id);

    // Отправляем письмо только если есть email
    if (email && email.includes("@")) {
      const emailHtml = getFullEmailTemplate(mayan, zodiac, date);
      await sendEmail(
        email,
        "🔮 Твой полный Оракул Кина на 2026 год",
        emailHtml,
      );
    }

    // Сохраняем заказ
    const ordersPath = path.join(__dirname, "..", "..", "orders.json");
    let orders = [];
    try {
      if (fs.existsSync(ordersPath)) {
        orders = JSON.parse(fs.readFileSync(ordersPath, "utf-8"));
      }
    } catch (e) {}
    orders.push({
      email: email,
      clientId: clientId,
      date: date,
      mayanId: mayan?.id,
      mayanName: mayan?.name_ru,
      paymentId: payment.id,
      status: payment.status,
      createdAt: new Date().toISOString(),
    });
    fs.writeFileSync(ordersPath, JSON.stringify(orders, null, 2));

    // Сохраняем подписчика только если есть email
    if (email && email.includes("@")) {
      const subsPath = path.join(__dirname, "..", "..", "subscribers.json");
      let subs = [];
      try {
        if (fs.existsSync(subsPath)) {
          subs = JSON.parse(fs.readFileSync(subsPath, "utf-8"));
        }
      } catch (e) {}
      if (!subs.find((s) => s.email === email)) {
        subs.push({ email: email, date: new Date().toISOString() });
        fs.writeFileSync(subsPath, JSON.stringify(subs, null, 2));
      }
    }

    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        success: true,
        paymentUrl: payment.confirmation.confirmation_url,
        fullText: mayan?.full_text || "",
        zodiacText: zodiac?.full_text || "",
        mayanName: mayan?.name_ru || "",
        glyph: mayan?.glyph_emoji || "",
        price: Number(price),
      }),
    );
  } catch (e) {
    console.error("❌ Ошибка оплаты:", e.message);
    res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({ error: "Ошибка создания платежа. Попробуй позже." }),
    );
  }
}

module.exports = { paymentRoute };
