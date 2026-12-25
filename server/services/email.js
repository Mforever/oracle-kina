"use strict";

const fs = require("fs");
const path = require("path");
const { escapeHtml, randomId } = require("./security");

function createMailer(config) {
  const hasCredentials = Boolean(config.smtp.user && config.smtp.pass);
  const modeAllowed =
    config.mailMode === undefined || config.mailMode === "auto" || config.mailMode === "smtp";
  const smtpConfigured = hasCredentials && modeAllowed;
  let transporter = null;
  const mode = smtpConfigured ? "smtp" : "outbox";

  if (smtpConfigured) {
    const nodemailer = require("nodemailer");
    transporter = nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: { user: config.smtp.user, pass: config.smtp.pass },
    });
  }

  async function send({ to, subject, html, text }) {
    if (!smtpConfigured) {
      if (config.isProduction) {
        return { delivered: false, mode, error: "SMTP не настроен" };
      }
      fs.mkdirSync(config.outboxDir, { recursive: true });
      const file = path.join(
        config.outboxDir,
        `${Date.now()}-${randomId(4)}.json`,
      );
      fs.writeFileSync(
        file,
        JSON.stringify(
          { to, subject, html, text, createdAt: new Date().toISOString() },
          null,
          2,
        ),
        "utf8",
      );
      return { delivered: true, mode, file };
    }

    try {
      const info = await transporter.sendMail({
        from: config.smtp.from,
        to,
        subject,
        html,
        text,
      });
      return { delivered: true, mode, messageId: info.messageId };
    } catch (err) {
      console.error("Ошибка отправки письма:", err.message);
      return { delivered: false, mode, error: err.message };
    }
  }

  return { mode, send };
}

function layout({ title, intro, bodyHtml, ctaUrl, ctaLabel, footerHtml }) {
  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:24px;background:#f3eee4;color:#26221b;font-family:Georgia,'Times New Roman',serif;">
  <div style="max-width:620px;margin:0 auto;background:#fffdf8;border:1px solid #ded3bd;border-radius:16px;padding:36px 32px;">
    <p style="margin:0 0 8px;font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#8a6a2f;font-family:Arial,sans-serif;">Оракул Кина · Цолькин 2027</p>
    <h1 style="margin:0 0 18px;font-size:28px;line-height:1.25;font-weight:normal;color:#1f1b15;">${escapeHtml(title)}</h1>
    ${intro ? `<p style="margin:0 0 18px;font-size:16px;line-height:1.65;color:#4a4337;">${intro}</p>` : ""}
    ${bodyHtml || ""}
    ${ctaUrl ? `<p style="margin:28px 0 8px;"><a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background:#1f1b15;color:#f6ecd7;text-decoration:none;padding:14px 26px;border-radius:999px;font-family:Arial,sans-serif;font-size:15px;font-weight:bold;">${escapeHtml(ctaLabel || "Открыть")}</a></p>` : ""}
    <hr style="border:0;border-top:1px solid #e6dcc8;margin:28px 0 18px;">
    <div style="font-family:Arial,sans-serif;font-size:12px;line-height:1.6;color:#807869;">
      ${footerHtml || "Это письмо отправлено потому, что вы запросили его на сайте maya-calendar.ru. Материалы носят развлекательный характер и не являются профессиональной рекомендацией."}
    </div>
  </div>
</body></html>`;
}

function textParagraphs(paragraphs) {
  return paragraphs.filter(Boolean).join("\n\n");
}

function buildDeliveryEmail({ sign, content, oracleUrl, siteUrl, supportEmail }) {
  const paragraphs = String(content.fullText || content.full_text || "")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const subject = `Твой Оракул Кина на 2027 год — ${sign.name_ru}`;
  const bodyHtml = `
    <div style="padding:18px 20px;background:#f7f1e4;border-radius:12px;margin:18px 0;">
      <p style="margin:0 0 6px;font-family:Arial,sans-serif;font-size:12px;letter-spacing:1.5px;text-transform:uppercase;color:#8a6a2f;">Твой знак</p>
      <p style="margin:0;font-size:20px;color:#1f1b15;">${escapeHtml(sign.name_ru)} <span style="color:#807869;">· Кин ${escapeHtml(sign.id)}</span></p>
      <p style="margin:6px 0 0;font-size:14px;color:#6f6657;">${escapeHtml(sign.name_original)}</p>
    </div>
    <p style="margin:0 0 12px;font-size:15px;line-height:1.7;color:#3b352b;">${escapeHtml(content.shortText || content.short_text || "")}</p>
    <p style="margin:18px 0 6px;font-family:Arial,sans-serif;font-size:12px;letter-spacing:1.5px;text-transform:uppercase;color:#8a6a2f;">Полный текст</p>
    ${paragraphs.map((p) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.75;color:#3b352b;">${escapeHtml(p)}</p>`).join("")}
    <p style="margin:20px 0 0;font-family:Arial,sans-serif;font-size:13px;line-height:1.6;color:#6f6657;">Ссылка ниже ведёт к вашему отчёту и действует бессрочно для этого издания. Сохраните письмо или отправьте его себе. Если ссылка не открывается, напишите на <a href="mailto:${escapeHtml(supportEmail)}" style="color:#8a6a2f;">${escapeHtml(supportEmail)}</a>.</p>`;
  const html = layout({
    title: "Твой Оракул Кина на 2027 год",
    intro: "Оплата получена. Твой персональный отчёт готов — открыть его можно по кнопке ниже. На странице отчёта есть версия для печати в PDF.",
    bodyHtml,
    ctaUrl: oracleUrl,
    ctaLabel: "Открыть мой Оракул 2027",
    footerHtml: `Сайт: <a href="${escapeHtml(siteUrl)}" style="color:#8a6a2f;">${escapeHtml(siteUrl)}</a> · Поддержка: <a href="mailto:${escapeHtml(supportEmail)}" style="color:#8a6a2f;">${escapeHtml(supportEmail)}</a><br>Материалы носят развлекательный характер и не являются медицинской, юридической или финансовой рекомендацией.`,
  });
  const text = [
    "Оракул Кина · 2027",
    "",
    `${sign.name_ru} · Кин ${sign.id}`,
    sign.name_original,
    "",
    content.shortText || content.short_text || "",
    "",
    ...paragraphs,
    "",
    `Открыть отчёт: ${oracleUrl}`,
    `Поддержка: ${supportEmail}`,
    "",
    "Материалы носят развлекательный характер и не являются профессиональной рекомендацией.",
  ].join("\n");
  return { subject, html, text };
}

function buildRestoreEmail({ oracleUrl, siteUrl, supportEmail, restored = false }) {
  const subject = "Доступ к твоему Оракулу Кина на 2027 год";
  const html = layout({
    title: "Ссылка на твой Оракул 2027",
    intro: restored
      ? "Мы получили запрос на восстановление доступа. Если у вас есть оплаченный заказ, ссылка ниже откроет ваш отчёт."
      : "Вы запросили доступ к оплаченному Оракулу Кина на 2027 год.",
    bodyHtml: `<p style="margin:0;font-size:14px;line-height:1.7;color:#3b352b;">Ссылка постоянная для вашего заказа. Если вы не запрашивали восстановление, просто проигнорируйте письмо.</p>`,
    ctaUrl: oracleUrl,
    ctaLabel: "Открыть Оракул 2027",
    footerHtml: `Сайт: <a href="${escapeHtml(siteUrl)}" style="color:#8a6a2f;">${escapeHtml(siteUrl)}</a> · Поддержка: <a href="mailto:${escapeHtml(supportEmail)}" style="color:#8a6a2f;">${escapeHtml(supportEmail)}</a>`,
  });
  const text = `Ссылка на твой Оракул 2027: ${oracleUrl}\n\nЕсли вы не запрашивали восстановление, проигнорируйте это письмо.\nПоддержка: ${supportEmail}`;
  return { subject, html, text };
}

function buildSubscribeEmail({ siteUrl, unsubscribeUrl }) {
  const subject = "Подписка на «Оракул Кина» подтверждена";
  const html = layout({
    title: "Ты в списке",
    intro: "Спасибо за интерес к календарю Цолькин. Мы будем присылать только редкие письма о новых материалах и издании 2027 года.",
    bodyHtml: `<p style="margin:0;font-size:14px;line-height:1.7;color:#3b352b;">Если передумаете, отписаться можно в один клик: <a href="${escapeHtml(unsubscribeUrl)}" style="color:#8a6a2f;">отписаться</a>.</p>`,
    footerHtml: `Сайт: <a href="${escapeHtml(siteUrl)}" style="color:#8a6a2f;">${escapeHtml(siteUrl)}</a><br>Вы получили письмо, потому что оставили email на сайте.`,
  });
  const text = `Подписка на «Оракул Кина» подтверждена.\nОтписаться: ${unsubscribeUrl}\nСайт: ${siteUrl}`;
  return { subject, html, text };
}

module.exports = {
  createMailer,
  buildDeliveryEmail,
  buildRestoreEmail,
  buildSubscribeEmail,
  textParagraphs,
};
