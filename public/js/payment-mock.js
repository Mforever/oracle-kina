(function () {
  "use strict";

  function $(id) {
    return document.getElementById(id);
  }

  var statusEl = $("mock-status");
  var errorEl = $("mock-error");
  var payBtn = $("mock-pay");
  var cancelBtn = $("mock-cancel");
  var codeEl = $("mock-order-code");

  function setMessage(el, text) {
    if (!el) return;
    el.textContent = text || "";
    el.hidden = !text;
  }

  function readKey(orderId) {
    try {
      var direct = window.sessionStorage.getItem("ok_order_" + orderId);
      if (direct) return direct;
      var raw = window.sessionStorage.getItem("ok_last_order");
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (parsed && parsed.orderId === orderId && parsed.accessKey) {
        return parsed.accessKey;
      }
    } catch (_) {
      /* ignore */
    }
    return null;
  }

  var params = new URLSearchParams(window.location.search);
  var orderId = params.get("order");
  if (!orderId) {
    setMessage(errorEl, "В адресе нет номера заказа.");
    if (payBtn) payBtn.disabled = true;
    if (cancelBtn) cancelBtn.disabled = true;
    return;
  }
  if (codeEl) codeEl.textContent = orderId;

  var accessKey = readKey(orderId);
  if (!accessKey) {
    setMessage(
      errorEl,
      "В этом браузере не сохранился ключ заказа. Вернитесь на главную и оформите заказ заново."
    );
    if (payBtn) payBtn.disabled = true;
    if (cancelBtn) cancelBtn.disabled = true;
    return;
  }

  function postJson(url, payload) {
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload),
      cache: "no-store",
    }).then(function (response) {
      return response
        .json()
        .catch(function () {
          return null;
        })
        .then(function (data) {
          if (!response.ok || !data || data.ok === false) {
            var error = new Error((data && data.error) || "Сервис временно недоступен.");
            error.status = response.status;
            throw error;
          }
          return data;
        });
    });
  }

  if (payBtn) {
    payBtn.addEventListener("click", function () {
      setMessage(errorEl, "");
      setMessage(statusEl, "");
      payBtn.disabled = true;
      if (cancelBtn) cancelBtn.disabled = true;
      payBtn.textContent = "Подтверждаем…";
      postJson("/api/payments/mock/complete", { orderId: orderId, accessKey: accessKey })
        .then(function (data) {
          setMessage(
            statusEl,
            "Тестовый платёж подтверждён." +
              (data.emailSent
                ? " Письмо с доступом сохранено в outbox."
                : " Письмо не отправлено — проверьте настройки почты.")
          );
          window.setTimeout(function () {
            window.location.assign("/payment/success?order=" + encodeURIComponent(orderId));
          }, 700);
        })
        .catch(function (err) {
          payBtn.disabled = false;
          if (cancelBtn) cancelBtn.disabled = false;
          payBtn.textContent = "Оплатить (тест)";
          setMessage(errorEl, err.message || "Не удалось подтвердить тестовый платёж.");
        });
    });
  }

  if (cancelBtn) {
    cancelBtn.addEventListener("click", function () {
      setMessage(errorEl, "");
      setMessage(statusEl, "");
      cancelBtn.disabled = true;
      if (payBtn) payBtn.disabled = true;
      postJson("/api/payments/mock/cancel", { orderId: orderId, accessKey: accessKey })
        .then(function () {
          setMessage(
            statusEl,
            "Заказ отменён. Реальные деньги не списывались — можно вернуться на главную и оформить новый заказ."
          );
        })
        .catch(function (err) {
          cancelBtn.disabled = false;
          if (payBtn) payBtn.disabled = false;
          setMessage(errorEl, err.message || "Не удалось отменить заказ.");
        });
    });
  }
})();
