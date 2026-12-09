(function () {
  const $ = (id) => document.getElementById(id);
  const birthDate = $("birthDate");
  const calcBtn = $("calcBtn");

  window.Oracle.state = { currentDate: "" };

  function handleCalc() {
    const d = birthDate.value.trim();
    if (!d) return alert("Введи дату рождения в формате ДД.ММ.ГГГГ");
    if (!Oracle.validate.date(d)) return alert("Некорректная дата.");

    Oracle.state.currentDate = d;

    // Проверяем, есть ли уже оплаченный гороскоп
    const saved =
      localStorage.getItem("oracleData") ||
      sessionStorage.getItem("oracleData");
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed.date === d) {
          window.location.href = "pages/oracle.html?payment=success";
          return;
        }
      } catch (e) {}
    }

    // Запрашиваем знак и сразу редиректим на страницу продажи
    Oracle.api.fetchSign(d).then((data) => {
      if (data && data.mayan) {
        sessionStorage.setItem(
          "lastSign",
          JSON.stringify({
            date: d,
            mayan: {
              name_ru: data.mayan.name_ru,
              name_original: data.mayan.name_original,
              glyph_emoji: data.mayan.glyph_emoji,
              id: data.mayan.id,
            },
          }),
        );
      }
      window.location.href = "pages/full-oracle.html";
    });
  }

  calcBtn.addEventListener("click", (e) => {
    e.preventDefault();
    handleCalc();
  });

  birthDate.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleCalc();
    }
  });

  // Знак дня
  (function loadDailySign() {
    const today = new Date();
    const dd = String(today.getDate()).padStart(2, "0");
    const mm = String(today.getMonth() + 1).padStart(2, "0");
    const yyyy = today.getFullYear();
    const todayStr = dd + "." + mm + "." + yyyy;

    Oracle.api.fetchSign(todayStr).then((data) => {
      const card = document.getElementById("dailyCard");
      if (!card || !data || !data.mayan) return;

      let dailyText = data.mayan.short_text
        .replace(/Вы — /g, "Сегодня энергия дня — ")
        .replace(/Вы /g, "Этот день ")
        .replace(/вас /g, "окружающих ")
        .replace(/вам /g, "миру ")
        .replace(/Ваш /g, "Его ")
        .replace(/ваша /g, "его ")
        .replace(/вас ждёт/g, "этот день несёт");

      const esc = (v) => Oracle.escapeHtml(v);
      card.innerHTML = `
        <div class="daily-glyph">${esc(data.mayan.glyph_emoji) || "🔮"}</div>
        <div class="daily-name">${esc(data.mayan.name_ru)}</div>
        <div class="daily-sub">${esc(data.mayan.name_original)} · Кин ${esc(data.mayan.id)}</div>
        <p class="daily-text">${esc(dailyText)}</p>
        <a href="#top" class="btn-primary daily-btn">Узнать свой знак</a>
      `;
    });
  })();
})();
