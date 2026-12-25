# Оракул Кина · 2027

Сайт `https://maya-calendar.ru`: бесплатный расчёт знака по классическому календарю Цолькин (корреляция GMT 584283), персональный «Оракул» на 2027 год, оплата, автоматическая доставка доступа на email, восстановление доступа, подписка, админка.

> Материалы носят развлекательный и рефлексивный характер и не являются медицинской, психологической, юридической или финансовой рекомендацией. Китайский зодиак и Dreamspell не используются.

## Стек

- Node.js **24+** (`node:http`, `node:sqlite`, `node:crypto`, `node:test`).
- Зависимости рантайма: только `dotenv` и `nodemailer` (SMTP). Новых внешних зависимостей нет.
- Фронтенд: статические HTML/CSS/JS в `public/`, без сборщика. Клиентский JS строит DOM через `createElement`/`textContent`, без `innerHTML`.
- Хранилище: SQLite (`data/maya.sqlite`) с WAL. В тестах — `:memory:`.

## Быстрый старт (локально, mock-платежи и outbox)

```bash
# Node 24+
npm ci                       # только если node_modules ещё нет
cp .env.example .env         # Windows: copy .env.example .env
# В .env задайте ADMIN_PASSWORD и при желании PAYMENTS_PROVIDER=mock
npm start
```

По умолчанию сервер слушает `http://127.0.0.1:3000`. Админка — `/admin`.
В dev без SMTP письма не уходят наружу, а сохраняются JSON-файлами в `data/outbox/` (ссылка доставки/отписки видна внутри). `MAIL_MODE=outbox` полезен, если в `.env` уже лежат боевые SMTP-креды. С mock-провайдером оплата имитируется на `/payment/mock?order=...` — реальные платежи не создаются. В `NODE_ENV=production` mock-платежи и `MAIL_MODE=outbox` запрещены, а `SMTP_USER`/`SMTP_PASS` обязательны: сервер не запустится без рабочей почты, чтобы не принимать оплату без выдачи доступа.

```bash
npm test                     # тесты node:test (изолированная БД в памяти)
npm run build:edition        # пересобрать server/data/edition-2027.json из scripts/build-edition-2027.mjs
```

Сквозной сценарий в mock-режиме:

1. `/` → калькулятор → `POST /api/sign` (бесплатное превью).
2. Оформление → `POST /api/orders` → редирект на `/payment/mock?order=...`.
3. «Оплатить» → `POST /api/payments/mock/complete` → письмо в outbox.
4. `/payment/success?order=...` → `POST /api/orders/claim` → `/oracle?token=...`.

## Переменные окружения

Полный список — в `.env.example`. Ключевые:

| Переменная | Назначение |
| --- | --- |
| `ADMIN_PASSWORD` | Обязателен. В production — не короче 12 символов. |
| `SITE_URL` | Канонический URL (`https://maya-calendar.ru`). |
| `PAYMENTS_PROVIDER` | `yookassa` (prod) или `mock` (dev/тесты). |
| `YOOKASSA_SHOP_ID`, `YOOKASSA_SECRET_KEY` | Ключи ЮKassa (при `yookassa`). |
| `SMTP_USER`, `SMTP_PASS`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_FROM` | Почта. Без SMTP в dev — outbox, в prod письма не отправляются. |
| `YANDEX_METRIKA_ID` | Необязательно. Метрика подключается только после согласия в cookie-баннере. |
| `TRUST_PROXY=true` | Только за доверенным nginx: доверять `X-Real-IP`/`X-Forwarded-For`. |
| `DATABASE_PATH`, `OUTBOX_DIR` | Пути к БД и outbox (по умолчанию `data/`). |
| `EDITION_YEAR=2027` | Версия издания; иное значение намеренно отклоняется. |

Цена по умолчанию — **299 ₽** (`price_cents=29900`), хранится в таблице `settings` и меняется в админке (Настройки). Шаблоны HTML подставляют `{{price}}`, `{{priceRub}}`, `{{priceCents}}`.

## Структура

```
server/
  index.js            приложение, статика, алиасы, шаблонизация HTML
  config.js           загрузка и проверка конфигурации
  mayan.js            классический Цолькин (GMT 584283)
  db.js               схема SQLite, seed, настройки, аудит
  http.js             заголовки, CSP с nonce, ответы, шаблоны
  views/pages.js      SSR страниц знака, дня, отписки, ошибок
  routes/public.js    публичный API, mock-оплата, вебхук ЮKassa
  routes/pages.js     /znak/:slug, /znak-dnya, /sitemap.xml, /robots.txt
  routes/admin.js     вход, сессии, CSRF, заказы, знаки, настройки, экспорт, обновление с Git
  services/           security, payments, email, oracle, updater
  data/edition-2027.json  сгенерированный контент издания (260 знаков)
scripts/build-edition-2027.mjs  генератор контента
public/               фронтенд: главная, оракул, оплата, админка, библиотека, legal
tests/                node:test
deploy/nginx.conf     пример проксирования и HTTPS
docs/                 документация и runbook
```

### Контент знака

В `content_json` и `sign_content` разделены два слоя:

- **вечнозелёный**: Кин, тон (качество), печать (стихия, направление, тотем), согласованные описания;
- **годовой слой 2027**: главная тема года, сфера, тотем/камень/цвет и их тексты, месяцы силы и внимания, совет, практика, полный текст.

Смена года не требует переписывать знак: меняется годовой слой. Расчёт Кина/тона/печати — арифметика; интерпретации — авторские. Тексты в `edition-2027.json` перед публикацией желательно вычитать редакторски.

## API (кратко)

Публичные:

- `GET /api/health`, `GET /api/public-config`
- `POST /api/sign` — `{date}` → превью (без полного текста)
- `POST /api/orders` — `{date, email, agree:true}` → заказ + ссылка на оплату
- `POST /api/orders/status` — `{orderId, accessKey}`
- `POST /api/orders/claim` — `{orderId, accessKey}` → `oracleUrl` (только после `paid`)
- `POST /api/orders/confirm` — сверка платежа у провайдера (ЮKassa)
- `POST /api/payments/mock/complete|cancel` — только в mock-режиме
- `POST /api/payments/yookassa/webhook` — вебхук; тело не является доверенным, статус/сумма/валюта перепроверяются в API ЮKassa
- `POST /api/restore` — `{email}` (единый ответ независимо от наличия заказа)
- `POST /api/subscribe` — `{email, agree:true}`
- `GET /api/oracle?token=...` — полный Оракул по постоянному токену (хранится только SHA-256-хеш)

Админка (`/api/admin/*`, сессия в HttpOnly SameSite=Strict cookie, мутации требуют `x-csrf-token`): login/logout/me, stats, orders (+ reconcile/resend/cancel), subscribers (+ delete), signs (list/get/PATCH short/full/status), settings (GET/PATCH), update (GET status, POST обновить с Git и перезапустить), audit, CSV-экспорт.

## Безопасность

- CSP с одноразовым `nonce` для inline JSON-LD; внешние источники — только `'self'`, а также Яндекс Метрика при заданном ID и после согласия.
- Заголовки: `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, COOP/CORP, HSTS в production.
- Статика отдаётся только из `public/` по whitelist расширений; dotfiles, `..`, `%2F`, `:` и null-байты отклоняются.
- Пароли админки сравниваются за постоянное время, попытки входа ограничены и блокируются.
- Секреты не логируются и не попадают в ответы; `.env`, `data/`, SQLite и старые JSON не коммитятся.
- XSS: сервер экранирует шаблонные значения; клиент не использует `innerHTML`.

## Деплой (кратко)

1. Node 24+, приложение слушает `127.0.0.1:3000` под systemd/pm2 (пример unit — в `docs/incident-runbook.md`).
2. nginx по образцу `deploy/nginx.conf`: HTTPS, редирект `www` и http → https, `client_max_body_size 128k`, проксирование на приложение.
3. В `.env`: `NODE_ENV=production`, `ADMIN_PASSWORD` (≥12 символов), `PAYMENTS_PROVIDER=yookassa`, ключи ЮKassa, SMTP (`MAIL_MODE=auto` или `smtp`), `SITE_URL=https://maya-calendar.ru`, `TRUST_PROXY=true`, `YANDEX_METRIKA_ID` (если нужно).
4. В кабинете ЮKassa укажите webhook URL `https://maya-calendar.ru/api/payments/yookassa/webhook` (события `payment.succeeded`, `payment.canceled`).
5. Проверьте: `/api/health`, `/robots.txt`, `/sitemap.xml`, SSR `/znak/160-samosushchnyy-akhau`, `/znak-dnya`, вход в `/admin`, тестовый заказ с минимальной суммой (или сначала с mock на staging).
6. Юридические страницы в `public/legal/` заполнены реквизитами ИП; **перед публикацией требуется юридическая вычитка**.

Пошаговые действия при утечках, ротации ключей и включении платежей — в `docs/incident-runbook.md`.

## Лицензия

Проприетарный проект. Все права защищены.
