(function () {
  "use strict";

  var STORAGE_KEY = "ok_cookie_consent_v1";

  function readChoice() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (parsed && (parsed.choice === "all" || parsed.choice === "necessary")) {
        return parsed;
      }
    } catch (_) {
      /* localStorage может быть недоступен */
    }
    return null;
  }

  function saveChoice(choice) {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ choice: choice, at: new Date().toISOString() })
      );
    } catch (_) {
      /* ignore */
    }
  }

  function metrikaId() {
    var meta = document.querySelector('meta[name="ok-metrika-id"]');
    var id = meta ? String(meta.getAttribute("content") || "").trim() : "";
    return /^\d{5,12}$/.test(id) ? id : "";
  }

  function loadMetrika() {
    var id = metrikaId();
    if (!id || window.__okMetrikaLoaded) return;
    window.__okMetrikaLoaded = true;
    (function (m, e, t, r, i, k, a) {
      m[i] =
        m[i] ||
        function () {
          (m[i].a = m[i].a || []).push(arguments);
        };
      m[i].l = 1 * new Date();
      for (var j = 0; j < e.scripts.length; j++) {
        if (e.scripts[j].src === r) return;
      }
      k = e.createElement(t);
      a = e.getElementsByTagName(t)[0];
      k.async = 1;
      k.src = r;
      a.parentNode.insertBefore(k, a);
    })(window, document, "script", "https://mc.yandex.ru/metrika/tag.js", "ym");
    window.ym(id, "init", {
      clickmap: true,
      trackLinks: true,
      accurateTrackBounce: true,
      webvisor: false,
    });
  }

  function applyChoice(choice) {
    saveChoice(choice);
    if (choice === "all") loadMetrika();
  }

  function removeBanner() {
    var existing = document.querySelector(".cookie-banner");
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function showBanner() {
    if (document.querySelector(".cookie-banner")) return;
    var banner = el("div", "cookie-banner");
    banner.setAttribute("role", "region");
    banner.setAttribute("aria-label", "Настройки cookie");
    banner.setAttribute("aria-live", "polite");

    var text = el("p", "", "");
    text.appendChild(
      document.createTextNode(
        "Мы используем необходимые cookie для работы сайта и оплаты. Аналитику подключаем только с вашего согласия. "
      )
    );
    var link = el("a", "", "Подробнее в политике cookie");
    link.setAttribute("href", "/legal/cookies.html");
    text.appendChild(link);
    text.appendChild(document.createTextNode("."));

    var actions = el("div", "cookie-actions");
    var necessary = el("button", "btn btn-small btn-ghost", "Только необходимые");
    necessary.type = "button";
    necessary.addEventListener("click", function () {
      applyChoice("necessary");
      removeBanner();
    });
    var all = el("button", "btn btn-small btn-gold", "Принять аналитику");
    all.type = "button";
    all.addEventListener("click", function () {
      applyChoice("all");
      removeBanner();
    });
    actions.appendChild(necessary);
    actions.appendChild(all);
    banner.appendChild(text);
    banner.appendChild(actions);
    document.body.appendChild(banner);
  }

  var stored = readChoice();
  if (stored && stored.choice === "all") {
    loadMetrika();
  } else if (!stored) {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", showBanner);
    } else {
      showBanner();
    }
  }

  window.OkConsent = {
    choice: function () {
      var current = readChoice();
      return current ? current.choice : null;
    },
    reset: function () {
      try {
        window.localStorage.removeItem(STORAGE_KEY);
      } catch (_) {
        /* ignore */
      }
      removeBanner();
      showBanner();
    },
  };

  document.addEventListener("DOMContentLoaded", function () {
    var resetBtn = document.getElementById("cookie-reset");
    if (resetBtn) {
      resetBtn.addEventListener("click", function (event) {
        event.preventDefault();
        window.OkConsent.reset();
      });
    }
  });
})();
