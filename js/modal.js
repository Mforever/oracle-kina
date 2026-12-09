window.Oracle = window.Oracle || {};

Oracle.modal = (function () {
  const $ = (id) => document.getElementById(id);

  const overlay = $("modalOverlay");
  const closeBtn = $("modalClose");
  const glyph = $("modalGlyph");
  const name = $("modalSignName");
  const subtitle = $("modalSignSubtitle");
  const text = $("modalTypedText");
  const offer = $("modalOfferBlock");

  // Актуальная цена с сервера (единый источник правды), дефолт 299
  let currentPrice = 299;
  fetch("/api/site-config")
    .then((r) => r.json())
    .then((s) => {
      if (s && Number(s.price) > 0) currentPrice = Number(s.price);
    })
    .catch(() => {});

  function open() {
    overlay.classList.add("active");
    document.body.classList.add("no-scroll");

    // Продающий блок без поля почты
    offer.innerHTML = `
      <div class="offer-preview">
        <div class="offer-preview-title">В полном Оракуле ты получишь:</div>
        <div class="offer-features">
          <div class="offer-feature"><span class="offer-icon">🐆</span> Тотемное животное и его влияние</div>
          <div class="offer-feature"><span class="offer-icon">💎</span> Камень-талисман на 2026 год</div>
          <div class="offer-feature"><span class="offer-icon">🎨</span> Цвет силы для важных дней</div>
          <div class="offer-feature"><span class="offer-icon">🌟</span> Месяц наибольшей удачи</div>
          <div class="offer-feature"><span class="offer-icon">⚠️</span> Опасный месяц — когда быть осторожным</div>
          <div class="offer-feature"><span class="offer-icon">📜</span> Главный совет года от древних</div>
        </div>
      </div>
      <p class="modal-price-new">${currentPrice} ₽ <span class="price-note">единоразово</span></p>
      <p class="modal-offer-sub">Узнай свою судьбу на год по цене чашки кофе</p>
      <button class="btn-primary" id="modalPayBtn">Открыть полный Оракул</button>
      <p class="modal-message" id="modalMessageBox" role="status"></p>
      <p class="modal-guarantee">Оплата через ЮKassa &middot; Мгновенный доступ &middot; Навсегда</p>
    `;

    name.textContent = "";
    subtitle.textContent = "";
    text.textContent = "";
    offer.classList.remove("visible");

    // Вешаем обработчик на кнопку
    setTimeout(() => {
      const payBtn = document.getElementById("modalPayBtn");
      if (payBtn) {
        payBtn.addEventListener("click", () => {
          // Сохраняем данные о знаке для страницы
          const glyphEmoji =
            document.querySelector(".modal-glyph img")?.alt === "Маска майя"
              ? "🔮"
              : JSON.parse(
                  localStorage.getItem("lastSign") ||
                    sessionStorage.getItem("lastSign") ||
                    "{}",
                )?.mayan?.glyph_emoji || "🔮";

          sessionStorage.setItem(
            "lastSign",
            JSON.stringify({
              date: Oracle.state.currentDate,
              mayan: {
                name_ru: name.textContent || "Твой знак",
                name_original: subtitle.textContent.split(" · ")[0] || "",
                glyph_emoji: glyphEmoji,
              },
            }),
          );
          window.location.href = "pages/full-oracle.html";
        });
      }
    }, 100);
  }

  function close() {
    overlay.classList.remove("active");
    document.body.classList.remove("no-scroll");
  }

  function showResult(data) {
    if (!data || !data.mayan) {
      name.textContent = "Знак не найден";
      text.textContent = "Проверь дату рождения и попробуй снова.";
      return;
    }
    const m = data.mayan;
    name.textContent = m.name_ru || "";
    const sub = [];
    if (m.name_original) sub.push(m.name_original);
    if (m.id) sub.push("Кин " + m.id);
    subtitle.textContent = sub.join(" · ");
    text.textContent = m.short_text || "";

    // Сохраняем данные о знаке глобально
    sessionStorage.setItem(
      "lastSign",
      JSON.stringify({
        date: Oracle.state.currentDate,
        mayan: {
          name_ru: m.name_ru,
          name_original: m.name_original,
          glyph_emoji: m.glyph_emoji,
          id: m.id,
        },
      }),
    );

    if (data.alreadyPaid) {
      offer.innerHTML = `
        <p class="modal-offer-title">Этот гороскоп уже оплачен</p>
        <a href="pages/oracle.html?payment=success" class="btn-primary">Открыть Оракул →</a>
        <p class="modal-guarantee" style="margin-top:16px;">
          <a href="#" id="resendLink" style="color:var(--gold); text-decoration:underline;">Отправить на почту повторно</a>
        </p>
      `;
      offer.classList.add("visible");
      setTimeout(() => {
        const resendLink = document.getElementById("resendLink");
        if (resendLink) {
          resendLink.addEventListener("click", function (e) {
            e.preventDefault();
            const saved = JSON.parse(
              localStorage.getItem("oracleData") || "{}",
            );
            const email = saved.email || prompt("Введи email для отправки:");
            if (email && Oracle.state.currentDate) {
              Oracle.api
                .createPayment(email, Oracle.state.currentDate)
                .then(() => alert("Отправлено!"));
            }
          });
        }
      }, 100);
    } else {
      setTimeout(() => offer.classList.add("visible"), 500);
    }
  }

  closeBtn.addEventListener("click", close);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && overlay.classList.contains("active")) close();
  });

  return { open, close, showResult };
})();
