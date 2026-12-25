(function () {
  "use strict";

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function capitalize(value) {
    var text = String(value || "");
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
  }

  function showError(container, message) {
    clear(container);
    var box = make("div", "oracle-status");
    box.appendChild(make("p", "eyebrow", "Доступ к Оракулу"));
    box.appendChild(make("h1", "", "Ссылка не сработала"));
    box.appendChild(make("p", "lead", message));
    var actions = make("div", "button-row is-centered");
    var restore = make("a", "btn btn-gold", "Восстановить доступ по email");
    restore.setAttribute("href", "/vosstanovit-dostup");
    var home = make("a", "btn btn-outline-dark", "На главную");
    home.setAttribute("href", "/");
    actions.appendChild(restore);
    actions.appendChild(home);
    box.appendChild(actions);
    container.appendChild(box);
  }

  function addTag(list, text) {
    if (text) list.appendChild(make("li", "tag", text));
  }

  function renderCard(grid, eyebrow, title, text) {
    if (!text) return;
    var card = make("section", "oracle-card");
    card.appendChild(make("p", "eyebrow", eyebrow));
    card.appendChild(make("h2", "", title));
    card.appendChild(make("p", "", text));
    grid.appendChild(card);
  }

  function renderWide(container, title, paragraphs) {
    var list = (paragraphs || []).filter(Boolean);
    if (!list.length) return;
    var wide = make("section", "oracle-wide");
    wide.appendChild(make("h2", "", title));
    list.forEach(function (text) {
      wide.appendChild(make("p", "", text));
    });
    container.appendChild(wide);
  }

  function renderOracle(container, data) {
    var sign = data.sign || {};
    var content = data.content || {};
    clear(container);

    var hero = make("section", "oracle-hero");
    var glyph = make("div", "sign-glyph", sign.glyph_emoji || "✦");
    glyph.setAttribute("aria-hidden", "true");
    hero.appendChild(glyph);

    var heroText = make("div", "oracle-hero-text");
    heroText.appendChild(
      make("p", "eyebrow", "Оракул Кина · " + (data.editionYear || 2027))
    );
    var h1 = make("h1", "", sign.name_ru || "");
    h1.id = "oracle-title";
    heroText.appendChild(h1);
    heroText.appendChild(
      make("p", "sign-latin", (sign.name_original || "") + " · Кин " + (sign.id || "") + " из 260")
    );
    var tags = make("ul", "tag-list");
    tags.setAttribute("aria-label", "Характеристики знака");
    if (sign.tone) {
      addTag(tags, "Тон " + sign.tone.id + " · " + sign.tone.name_ru);
      addTag(tags, sign.tone.quality);
    }
    if (sign.seal) {
      addTag(tags, "Печать · " + sign.seal.name_ru);
      addTag(tags, sign.seal.element + " · " + sign.seal.direction);
      addTag(tags, "Тотем · " + sign.seal.totem);
    }
    heroText.appendChild(tags);
    hero.appendChild(heroText);
    container.appendChild(hero);

    var shortText = content.shortText || content.short_text || sign.short_text || "";
    if (shortText) container.appendChild(make("p", "oracle-quote", shortText));

    var grid = make("div", "oracle-grid");
    if (content.sphere) {
      renderCard(
        grid,
        "Главная тема 2027 года",
        capitalize(content.sphere.label),
        content.sphere.text
      );
    }
    renderCard(grid, "Тотем-проводник", capitalize(content.totem), content.totemText);
    var stoneName = Array.isArray(content.stone)
      ? content.stone.join(", ")
      : content.stone;
    renderCard(grid, "Камень-талисман", capitalize(stoneName), content.stoneText);
    renderCard(grid, "Цвет силы", capitalize(content.color), content.colorText);
    renderCard(
      grid,
      "Месяц наибольшей силы",
      capitalize(content.powerMonth),
      content.powerText
    );
    renderCard(
      grid,
      "Месяц внимания",
      capitalize(content.cautionMonth),
      content.cautionText
    );
    if (grid.childNodes.length) container.appendChild(grid);

    var adviceText = [content.advice, content.practice].filter(Boolean);
    renderWide(container, "Совет года и практика", adviceText);

    var full = String(content.fullText || "").split(/\n{2,}/).map(function (p) {
      return p.trim();
    });
    renderWide(container, "Полный текст Оракула", full);

    var disclaimer = make("section", "oracle-wide");
    disclaimer.appendChild(make("p", "hint", "Материалы носят развлекательный характер и не являются медицинской, юридической, финансовой или иной профессиональной рекомендацией. Ответственность за решения остаётся за вами. Ссылка на отчёт постоянная — не пересылайте её посторонним."));
    container.appendChild(disclaimer);

    var actions = make("div", "oracle-actions");
    var printBtn = make("button", "btn btn-dark", "Распечатать или сохранить в PDF");
    printBtn.type = "button";
    printBtn.addEventListener("click", function () {
      window.print();
    });
    var restoreLink = make("a", "btn btn-outline", "Как восстановить доступ");
    restoreLink.setAttribute("href", "/vosstanovit-dostup");
    var homeLink = make("a", "btn btn-outline", "На главную");
    homeLink.setAttribute("href", "/");
    actions.appendChild(printBtn);
    actions.appendChild(restoreLink);
    actions.appendChild(homeLink);
    container.appendChild(actions);
  }

  var TOKEN_KEY = "ok_oracle_token";

  function readStoredToken() {
    try {
      return window.sessionStorage.getItem(TOKEN_KEY) || "";
    } catch (_) {
      return "";
    }
  }

  function storeToken(token) {
    try {
      if (token) window.sessionStorage.setItem(TOKEN_KEY, token);
      else window.sessionStorage.removeItem(TOKEN_KEY);
    } catch (_) {
      /* sessionStorage может быть недоступен */
    }
  }

  var container = document.getElementById("oracle-content");
  if (!container) return;

  var params = new URLSearchParams(window.location.search);
  var queryToken = params.get("token");
  var token = queryToken || readStoredToken();
  if (!token) {
    showError(
      container,
      "В адресе нет ключа доступа. Откройте постоянную ссылку из письма или запросите её заново по email, указанному при оплате."
    );
    return;
  }
  if (queryToken) {
    storeToken(queryToken);
    // Убираем токен из адресной строки, чтобы он не попадал в печать/PDF
    // (браузер печатает URL страницы в нижнем колонтитуле).
    try {
      if (window.history && typeof window.history.replaceState === "function") {
        window.history.replaceState(null, "", window.location.pathname);
      }
    } catch (_) {
      /* ignore */
    }
  }

  fetch("/api/oracle?token=" + encodeURIComponent(token), {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  })
    .then(function (response) {
      return response
        .json()
        .catch(function () {
          return null;
        })
        .then(function (data) {
          if (!response.ok || !data || data.ok === false) {
            var error = new Error(
              (data && data.error) ||
                "Не удалось открыть Оракул. Попробуйте обновить страницу или восстановить доступ."
            );
            error.status = response.status;
            throw error;
          }
          return data;
        });
    })
    .then(function (data) {
      renderOracle(container, data);
      document.title = (data.sign && data.sign.name_ru ? data.sign.name_ru + " — " : "") + "Оракул Кина · 2027";
      var heading = document.getElementById("oracle-title");
      if (heading) {
        heading.setAttribute("tabindex", "-1");
        heading.focus({ preventScroll: true });
      }
    })
    .catch(function (err) {
      if (err && err.status === 404) storeToken("");
      var message =
        err && err.status === 404
          ? "Ссылка недействительна или устарела. Запросите новую на странице восстановления доступа — мы отправим её на email, указанный при оплате."
          : (err && err.message) ||
            "Не удалось загрузить отчёт. Проверьте соединение и попробуйте ещё раз.";
      showError(container, message);
    });
})();
