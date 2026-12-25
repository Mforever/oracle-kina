(function () {
  "use strict";

  function $(id) {
    return document.getElementById(id);
  }

  function show(el, visible) {
    if (!el) return;
    el.hidden = !visible;
  }

  function setMessage(el, text) {
    if (!el) return;
    el.textContent = text || "";
    el.hidden = !text;
  }

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function prefersReducedMotion() {
    return (
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  function scrollToEl(el) {
    if (!el) return;
    el.scrollIntoView({
      behavior: prefersReducedMotion() ? "auto" : "smooth",
      block: "start",
    });
  }

  function parseJsonSafe(response) {
    return response
      .json()
      .catch(function () {
        return null;
      })
      .then(function (data) {
        if (!response.ok || !data || data.ok === false) {
          var message =
            (data && data.error) ||
            "Сервис временно недоступен. Попробуйте ещё раз через минуту.";
          var error = new Error(message);
          error.status = response.status;
          throw error;
        }
        return data;
      });
  }

  var state = { date: null, preview: null, requestId: 0 };

  var calcForm = $("calc-form");
  if (calcForm) {
    var dateInput = $("birth-date");
    var calcSubmit = $("calc-submit");
    var calcError = $("calc-error");

    if (dateInput) {
      dateInput.addEventListener("input", function () {
        var digits = dateInput.value.replace(/\D/g, "").slice(0, 8);
        var out = digits.slice(0, 2);
        if (digits.length > 2) out += "." + digits.slice(2, 4);
        if (digits.length > 4) out += "." + digits.slice(4, 8);
        dateInput.value = out;
      });
    }

    calcForm.addEventListener("submit", function (event) {
      event.preventDefault();
      if (!dateInput || !calcSubmit) return;
      var value = dateInput.value.trim();
      setMessage(calcError, "");
      if (!/^\d{2}\.\d{2}\.\d{4}$/.test(value)) {
        setMessage(calcError, "Укажите дату в формате ДД.ММ.ГГГГ, например 21.12.2012.");
        dateInput.focus();
        return;
      }
      var requestId = ++state.requestId;
      calcSubmit.disabled = true;
      calcSubmit.textContent = "Считаем…";

      fetch("/api/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ date: value }),
      })
        .then(parseJsonSafe)
        .then(function (data) {
          if (requestId !== state.requestId) return;
          state.date = data.date;
          state.preview = data;
          renderResult(data);
        })
        .catch(function (err) {
          if (requestId !== state.requestId) return;
          state.date = null;
          state.preview = null;
          show($("result"), false);
          updateCheckoutSummary(null);
          setMessage(calcError, err.message);
        })
        .finally(function () {
          if (requestId !== state.requestId) return;
          calcSubmit.disabled = false;
          calcSubmit.textContent = "Рассчитать";
        });
    });
  }

  function renderResult(data) {
    var sign = data.sign;
    var resultSection = $("result");
    if (!resultSection || !sign) return;

    $("result-date").textContent = data.date;
    $("result-glyph").textContent = sign.glyph_emoji || "✦";
    $("result-title").textContent = sign.name_ru;
    $("result-latin").textContent =
      sign.name_original + " · Кин " + data.kin + " из 260";
    $("result-short").textContent = sign.short_text;

    var tags = $("result-tags");
    clear(tags);
    var list = [
      "Тон " + sign.tone.id + " · " + sign.tone.name_ru,
      sign.tone.quality,
      "Печать · " + sign.seal.name_ru,
      sign.seal.element + " · " + sign.seal.direction,
      "Тотем · " + sign.seal.totem,
    ];
    list.forEach(function (text) {
      tags.appendChild(make("li", "tag", text));
    });

    show(resultSection, true);
    updateCheckoutSummary(data);
    scrollToEl(resultSection);
  }

  function updateCheckoutSummary(data) {
    var summary = $("checkout-summary");
    var submit = $("checkout-submit");
    if (!summary || !submit) return;
    clear(summary);
    if (!data || !data.sign) {
      summary.textContent =
        "Знак пока не рассчитан. Заполните дату рождения в начале страницы — после расчёта здесь появится ваш знак и цена.";
      submit.disabled = true;
      return;
    }
    summary.appendChild(document.createTextNode("Ваш знак: "));
    var strong = make(
      "strong",
      "",
      data.sign.name_ru + " · Кин " + data.kin
    );
    summary.appendChild(strong);
    summary.appendChild(
      document.createTextNode(
        " (тон " +
          data.sign.tone.name_ru +
          ", печать " +
          data.sign.seal.name_ru +
          "). Полный Оракул 2027 — разово, доступ навсегда."
      )
    );
    submit.disabled = false;
  }

  var checkoutForm = $("checkout-form");
  if (checkoutForm) {
    var checkoutSubmit = $("checkout-submit");
    var checkoutError = $("checkout-error");
    var emailInput = $("order-email");
    var agreeInput = $("order-agree");
    var initialCheckoutLabel = checkoutSubmit
      ? checkoutSubmit.textContent
      : "Оплатить и открыть Оракул";

    checkoutForm.addEventListener("submit", function (event) {
      event.preventDefault();
      setMessage(checkoutError, "");
      if (!state.preview || !state.date) {
        setMessage(checkoutError, "Сначала рассчитайте знак по дате рождения в начале страницы.");
        scrollToEl($("calculator"));
        if (dateInput) dateInput.focus();
        return;
      }
      var email = emailInput ? emailInput.value.trim() : "";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        setMessage(checkoutError, "Укажите корректный email — на него придёт ссылка на Оракул.");
        if (emailInput) emailInput.focus();
        return;
      }
      if (!agreeInput || !agreeInput.checked) {
        setMessage(
          checkoutError,
          "Подтвердите согласие с офертой и политикой конфиденциальности."
        );
        if (agreeInput) agreeInput.focus();
        return;
      }

      checkoutSubmit.disabled = true;
      checkoutSubmit.textContent = "Создаём заказ…";

      fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ date: state.date, email: email, agree: true }),
      })
        .then(parseJsonSafe)
        .then(function (data) {
          if (!data.paymentUrl) {
            throw new Error("Не удалось получить ссылку на оплату. Попробуйте ещё раз.");
          }
          try {
            window.sessionStorage.setItem("ok_order_" + data.orderId, data.accessKey);
            window.sessionStorage.setItem(
              "ok_last_order",
              JSON.stringify({ orderId: data.orderId, accessKey: data.accessKey })
            );
          } catch (_) {
            /* sessionStorage может быть недоступен */
          }
          window.location.assign(data.paymentUrl);
        })
        .catch(function (err) {
          checkoutSubmit.disabled = false;
          checkoutSubmit.textContent = initialCheckoutLabel;
          setMessage(checkoutError, err.message);
        });
    });
  }

  var subscribeForm = $("subscribe-form");
  if (subscribeForm) {
    var subscribeEmail = $("subscribe-email");
    var subscribeAgree = $("subscribe-agree");
    var subscribeError = $("subscribe-error");
    var subscribeStatus = $("subscribe-status");
    var subscribeSubmit = $("subscribe-submit");

    subscribeForm.addEventListener("submit", function (event) {
      event.preventDefault();
      setMessage(subscribeError, "");
      setMessage(subscribeStatus, "");
      var email = subscribeEmail ? subscribeEmail.value.trim() : "";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        setMessage(subscribeError, "Укажите корректный email.");
        if (subscribeEmail) subscribeEmail.focus();
        return;
      }
      if (!subscribeAgree || !subscribeAgree.checked) {
        setMessage(subscribeError, "Подтвердите согласие на получение писем.");
        if (subscribeAgree) subscribeAgree.focus();
        return;
      }
      subscribeSubmit.disabled = true;
      subscribeSubmit.textContent = "Отправляем…";
      fetch("/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ email: email, agree: true }),
      })
        .then(parseJsonSafe)
        .then(function (data) {
          setMessage(
            subscribeStatus,
            data.message ||
              "Если адрес указан верно, мы отправили письмо с подтверждением подписки."
          );
          subscribeForm.reset();
        })
        .catch(function (err) {
          setMessage(subscribeError, err.message);
        })
        .finally(function () {
          subscribeSubmit.disabled = false;
          subscribeSubmit.textContent = "Подписаться";
        });
    });
  }
})();
