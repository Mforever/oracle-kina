"use strict";

const { escapeHtml } = require("../services/security");

function formatPrice(cents) {
  const rub = Math.round(Number(cents) / 100);
  return `${rub.toLocaleString("ru-RU")} ₽`;
}

function truncate(text, max = 160) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1).trimEnd() + "…";
}

function renderLayout({
  title,
  description,
  canonical,
  robots = "index, follow",
  jsonLd = null,
  nonce = null,
  body,
  bodyClass = "",
  config,
  settings,
  scripts = ["/js/consent.js"],
  noindex = false,
}) {
  const siteName = settings.site_name || "Оракул Кина";
  const email = settings.contact_email || "oracle.kina@yandex.ru";
  const telegram = settings.contact_telegram || "@oraclekina";
  const telegramUrl = `https://t.me/${String(telegram).replace(/^@/, "")}`;
  const legalName = settings.legal_name || "ИП Руденко Дмитрий Сергеевич";
  const legalInn = settings.legal_inn || "550608187157";
  const safeTitle = escapeHtml(title);
  const safeDesc = escapeHtml(description);
  const ldScript =
    jsonLd == null
      ? ""
      : `<script type="application/ld+json"${nonce ? ` nonce="${escapeHtml(nonce)}"` : ""}>${JSON.stringify(jsonLd).replace(/</g, "\\u003c")}</script>`;

  return `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${safeTitle}</title>
  <meta name="description" content="${safeDesc}">
  <meta name="robots" content="${escapeHtml(noindex ? "noindex, nofollow" : robots)}">
  <link rel="canonical" href="${escapeHtml(canonical)}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="${escapeHtml(siteName)}">
  <meta property="og:locale" content="ru_RU">
  <meta property="og:title" content="${safeTitle}">
  <meta property="og:description" content="${safeDesc}">
  <meta property="og:url" content="${escapeHtml(canonical)}">
  <meta property="og:image" content="${escapeHtml(config.siteUrl)}/images/hero-mask.jpg">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${safeTitle}">
  <meta name="twitter:description" content="${safeDesc}">
  <meta name="twitter:image" content="${escapeHtml(config.siteUrl)}/images/hero-mask.jpg">
  <meta name="theme-color" content="#17140f">
  <meta name="ok-metrika-id" content="${escapeHtml((config.analytics && config.analytics.metrikaId) || "")}">
  <link rel="icon" href="/favicon.ico" sizes="any">
  <link rel="icon" type="image/png" href="/favicon-32x32.png">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="manifest" href="/site.webmanifest">
  <link rel="stylesheet" href="/css/site.css">
  ${ldScript}
</head>
<body${bodyClass ? ` class="${escapeHtml(bodyClass)}"` : ""}>
  <a class="skip-link" href="#main">Перейти к содержанию</a>
  <header class="site-header">
    <div class="wrap header-inner">
      <a class="brand" href="/" aria-label="${escapeHtml(siteName)} — на главную">
        <span class="brand-mark" aria-hidden="true"></span>
        <span class="brand-text">${escapeHtml(siteName)}<span class="brand-sub">Цолькин · 2027</span></span>
      </a>
      <nav class="site-nav" aria-label="Основная навигация">
        <a href="/#calculator">Узнать знак</a>
        <a href="/#offer">Оракул 2027</a>
        <a href="/biblioteka/">Библиотека</a>
        <a href="/znak-dnya">Знак дня</a>
      </nav>
      <a class="btn btn-small btn-dark" href="/#calculator">Рассчитать</a>
    </div>
  </header>
  <main id="main">
    ${body}
  </main>
  <footer class="site-footer">
    <div class="wrap footer-grid">
      <div class="footer-about">
        <p class="footer-brand">${escapeHtml(siteName)}</p>
        <p>Персональный отчёт по календарю Цолькин. Классическая методика, понятный язык, без запугивания.</p>
        <p class="footer-note">Сервис развлекательный. Материалы не являются медицинской, юридической, финансовой или иной профессиональной рекомендацией.</p>
      </div>
      <div>
        <h2>Материалы</h2>
        <ul class="footer-list">
          <li><a href="/biblioteka/">Библиотека о Цолькине</a></li>
          <li><a href="/znak-dnya">Знак дня</a></li>
          <li><a href="/#calculator">Рассчитать знак</a></li>
          <li><a href="/#offer">Оракул 2027</a></li>
          <li><a href="/vosstanovit-dostup">Восстановить доступ</a></li>
        </ul>
      </div>
      <div>
        <h2>Документы</h2>
        <ul class="footer-list">
          <li><a href="/legal/offer.html">Публичная оферта</a></li>
          <li><a href="/legal/privacy.html">Политика конфиденциальности</a></li>
          <li><a href="/legal/consent.html">Согласие на обработку данных</a></li>
          <li><a href="/legal/cookies.html">Cookie и аналитика</a></li>
          <li><a href="/legal/refund.html">Условия возврата</a></li>
        </ul>
      </div>
      <div>
        <h2>Контакты</h2>
        <ul class="footer-list">
          <li><a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a></li>
          <li><a href="${escapeHtml(telegramUrl)}" rel="noopener noreferrer" target="_blank">Telegram ${escapeHtml(telegram)}</a></li>
        </ul>
        <p class="footer-requisites">${escapeHtml(legalName)}<br>ИНН ${escapeHtml(legalInn)}</p>
      </div>
    </div>
    <div class="wrap footer-bottom">
      <p>© 2027 ${escapeHtml(siteName)} · Календарь Цолькин</p>
      <p><a href="/legal/privacy.html">Конфиденциальность</a> · <a href="/legal/offer.html">Оферта</a> · <a href="/legal/refund.html">Возврат</a></p>
    </div>
  </footer>
  ${scripts.map((src) => `<script src="${escapeHtml(src)}" defer></script>`).join("\n  ")}
</body>
</html>`;
}

function signPageBody(sign, { settings, daily = false, dailyDate = "" }) {
  const price = formatPrice(settings.price_cents);
  const name = escapeHtml(sign.name_ru);
  const heading = daily ? "Знак дня" : "Знак календаря Цолькин";
  const kicker = daily ? dailyDate : `Кин ${sign.id}`;
  return `
    <article class="sign-page wrap">
      <nav class="breadcrumbs" aria-label="Хлебные крошки">
        <a href="/">Главная</a><span aria-hidden="true">/</span>
        ${daily ? `<span aria-current="page">Знак дня</span>` : `<a href="/znak-dnya">Знаки</a><span aria-hidden="true">/</span><span aria-current="page">${name}</span>`}
      </nav>

      <header class="sign-hero">
        <div class="sign-glyph" aria-hidden="true">${escapeHtml(sign.glyph_emoji || "✦")}</div>
        <p class="eyebrow">${escapeHtml(heading)} · ${escapeHtml(kicker)}</p>
        <h1>${name}</h1>
        <p class="sign-latin">${escapeHtml(sign.name_original)}</p>
        <ul class="tag-list" aria-label="Характеристики знака">
          <li class="tag">Тон ${escapeHtml(sign.tone_id)} · ${escapeHtml(sign.tone_name_ru)}</li>
          <li class="tag">${escapeHtml(sign.tone_quality)}</li>
          <li class="tag">Печать ${escapeHtml(sign.seal_name_ru)}</li>
          <li class="tag">${escapeHtml(sign.element)} · ${escapeHtml(sign.direction)}</li>
        </ul>
      </header>

      <section class="prose-card" aria-labelledby="short-title">
        <p class="eyebrow">Бесплатно</p>
        <h2 id="short-title">Коротко о знаке</h2>
        <p class="lead">${escapeHtml(sign.short_text)}</p>
      </section>

      <section aria-labelledby="facts-title">
        <div class="section-heading">
          <p class="eyebrow">Паспорт знака</p>
          <h2 id="facts-title">Что известно о ${name}</h2>
        </div>
        <dl class="facts-grid">
          <div class="fact-card"><dt>Тон</dt><dd>${escapeHtml(sign.tone_id)} · ${escapeHtml(sign.tone_name_ru)}</dd><p>${escapeHtml(sign.tone_quality)}</p></div>
          <div class="fact-card"><dt>Печать</dt><dd>${escapeHtml(sign.seal_name_ru)}</dd><p>${escapeHtml(sign.seal_name_original)}</p></div>
          <div class="fact-card"><dt>Стихия</dt><dd>${escapeHtml(sign.element)}</dd><p>Направление силы — ${escapeHtml(sign.direction)}</p></div>
          <div class="fact-card"><dt>Тотем</dt><dd>${escapeHtml(sign.totem)}</dd><p>Символ-проводник знака</p></div>
          <div class="fact-card"><dt>Кин</dt><dd>${escapeHtml(sign.id)} из 260</dd><p>Уникальная комбинация тона и печати</p></div>
        </dl>
      </section>

      <section class="paywall-card" aria-labelledby="full-title">
        <div class="paywall-copy">
          <p class="eyebrow">Полный Оракул · 2027</p>
          <h2 id="full-title">Что открывает полная версия</h2>
          <p>Это не общий гороскоп, а персональный отчёт по вашему знаку на 2027 год: тотем и камень-талисман, цвет силы, месяц наибольшей силы и месяц осторожности, главный совет года и практика.</p>
          <ul class="check-list">
            <li>главная тема 2027 года и сфера роста;</li>
            <li>тотем, камень-талисман и цвет силы;</li>
            <li>месяц наибольшей силы и месяц осторожности;</li>
            <li>совет года и практика на неделю;</li>
            <li>постоянный доступ к отчёту и версия для печати в PDF.</li>
          </ul>
          <p class="paywall-price"><strong>${price}</strong> разово · доступ к изданию 2027 года навсегда</p>
          <div class="button-row">
            <a class="btn btn-gold" href="/#calculator">Рассчитать свой знак бесплатно</a>
            <a class="btn btn-outline" href="/#offer">Подробнее об Оракуле</a>
          </div>
        </div>
        <aside class="paywall-aside">
          <p class="eyebrow">Проверьте сами</p>
          <p>Введите дату рождения на главной и посмотрите бесплатное описание своего знака. Оплата нужна только за полный отчёт.</p>
          <a href="/znak-dnya">Знак дня →</a>
          <a href="/biblioteka/">Как устроен Цолькин →</a>
          <a href="/vosstanovit-dostup">Уже покупали? Восстановить доступ →</a>
        </aside>
      </section>
    </article>`;
}

function renderSignPage({ sign, config, settings, related = [], nonce = null }) {
  const url = `${config.siteUrl}/znak/${sign.slug}`;
  const title = `${sign.name_ru} — знак календаря Цолькин (Кин ${sign.id}) | Оракул Кина`;
  const description = truncate(sign.short_text, 160);
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebPage",
        "@id": `${url}#page`,
        url,
        name: title,
        description,
        inLanguage: "ru-RU",
        isPartOf: { "@type": "WebSite", name: "Оракул Кина", url: `${config.siteUrl}/` },
        about: { "@type": "Thing", name: `${sign.name_ru} (${sign.name_original})` },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Главная", item: `${config.siteUrl}/` },
          { "@type": "ListItem", position: 2, name: "Знаки Цолькина", item: `${config.siteUrl}/znak-dnya` },
          { "@type": "ListItem", position: 3, name: sign.name_ru, item: url },
        ],
      },
    ],
  };
  const relatedHtml =
    related.length === 0
      ? ""
      : `<section class="related-section wrap" aria-labelledby="related-title">
          <div class="section-heading"><p class="eyebrow">Рядом в календаре</p><h2 id="related-title">Другие знаки</h2></div>
          <ul class="related-grid">
            ${related
              .map(
                (s) =>
                  `<li><a href="/znak/${escapeHtml(s.slug)}"><span aria-hidden="true">${escapeHtml(s.glyph_emoji || "✦")}</span> ${escapeHtml(s.name_ru)} <small>Кин ${escapeHtml(s.id)}</small></a></li>`,
              )
              .join("")}
          </ul>
        </section>`;
  return renderLayout({
    title,
    description,
    canonical: url,
    jsonLd,
    nonce,
    config,
    settings,
    body: signPageBody(sign, { settings }) + relatedHtml,
    bodyClass: "page-sign",
  });
}

function renderDailyPage({ sign, date, config, settings, nonce = null }) {
  const url = `${config.siteUrl}/znak-dnya`;
  const title = `Знак дня по календарю Цолькин на ${date} — ${sign.name_ru} | Оракул Кина`;
  const description = truncate(
    `Сегодня, ${date}, в календаре Цолькин день ${sign.name_ru} (Кин ${sign.id}). ${sign.short_text}`,
    160,
  );
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    url,
    name: title,
    description,
    inLanguage: "ru-RU",
    isPartOf: { "@type": "WebSite", name: "Оракул Кина", url: `${config.siteUrl}/` },
  };
  return renderLayout({
    title,
    description,
    canonical: url,
    jsonLd,
    nonce,
    config,
    settings,
    body: signPageBody(sign, { settings, daily: true, dailyDate: date }),
    bodyClass: "page-daily",
  });
}

function renderUnsubscribePage({ config, settings, ok }) {
  const body = `
    <section class="simple-page wrap">
      <p class="eyebrow">Рассылка «Оракул Кина»</p>
      <h1>${ok ? "Вы отписаны" : "Ссылка недействительна"}</h1>
      <p class="lead">${
        ok
          ? "Мы больше не будем присылать письма на этот адрес. Подписку можно оформить снова на главной странице."
          : "Возможно, ссылка уже использована или устарела. Если письма продолжают приходить, напишите нам."
      }</p>
      <div class="button-row">
        <a class="btn btn-dark" href="/">На главную</a>
        <a class="btn btn-outline-dark" href="mailto:${escapeHtml(settings.contact_email || "oracle.kina@yandex.ru")}">Написать в поддержку</a>
      </div>
    </section>`;
  return renderLayout({
    title: "Отписка от рассылки — Оракул Кина",
    description: "Управление подпиской на письма «Оракул Кина».",
    canonical: `${config.siteUrl}/unsubscribe`,
    noindex: true,
    config,
    settings,
    body,
    scripts: [],
  });
}

function renderErrorPage({ status, title, message, config, settings }) {
  const body = `
    <section class="simple-page wrap">
      <p class="eyebrow">Ошибка ${escapeHtml(status)}</p>
      <h1>${escapeHtml(title)}</h1>
      <p class="lead">${escapeHtml(message)}</p>
      <div class="button-row"><a class="btn btn-dark" href="/">На главную</a></div>
    </section>`;
  return renderLayout({
    title: `${title} — Оракул Кина`,
    description: message,
    canonical: `${config.siteUrl}/`,
    noindex: true,
    config,
    settings,
    body,
    scripts: [],
  });
}

module.exports = {
  formatPrice,
  truncate,
  renderLayout,
  renderSignPage,
  renderDailyPage,
  renderUnsubscribePage,
  renderErrorPage,
};
