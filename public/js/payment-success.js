(function () {
  "use strict";

  function $(id) {
    return document.getElementById(id);
  }

  var statusEl = $("payment-status");
  var errorEl = $("payment-error");
  var checkBtn = $("check-again");
  var orderCodeEl = $("order-code");
  var iconEl = $("pay-icon");

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text;
  }

  function setError(text) {
    if (!errorEl) return;
    errorEl.textContent = text || "";
    errorEl.hidden = !text;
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
    setStatus("В адресе нет номера заказа. Если вы уже оплатили, откройте ссылку из письма или восстановите доступ по email.");
    if (checkBtn) checkBtn.hidden = true;
    if (orderCodeEl) orderCodeEl.parentNode.hidden = true;
    return;
  }

  var accessKey = readKey(orderId);
  if (orderCodeEl) orderCodeEl.textContent = orderId;
  if (!accessKey) {
    setStatus("В этом браузере не сохранился ключ заказа. Если оплата прошла, постоянная ссылка уже отправлена на ваш email — откройте её из письма или восстановите доступ по email.");
    if (iconEl) iconEl.textContent = "✉";
    if (checkBtn) checkBtn.hidden = true;
    return;
  }

  var pollTimer = null;
  var pollCount = 0;
  var maxPolls = 100; // ~5 минут при интервале 3 секунды
  var finishing = false;
  var halted = false;

  function stopPolling() {
    if (pollTimer) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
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

  function claim() {
    if (finishing) return Promise.resolve();
    finishing = true;
    stopPolling();
    setError("");
    setStatus("Оплата получена! Открываем ваш Оракул…");
    if (iconEl) iconEl.textContent = "✓";
    return postJson("/api/orders/claim", { orderId: orderId, accessKey: accessKey })
      .then(function (data) {
        if (data.paid && data.oracleUrl) {
          window.location.replace(data.oracleUrl);
          return;
        }
        finishing = false;
        setStatus("Платёж ещё не подтверждён. Ожидаем подтверждение от банка…");
        startPolling();
      })
      .catch(function (err) {
        finishing = false;
        setError(err.message || "Не удалось открыть Оракул. Попробуйте нажать кнопку проверки ещё раз.");
        if (!halted) startPolling();
      });
  }

  function checkStatus() {
    return postJson("/api/orders/status", { orderId: orderId, accessKey: accessKey })
      .then(function (data) {
        if (data.paid) {
          claim();
          return;
        }
        if (data.status === "canceled") {
          halted = true;
          stopPolling();
          setStatus("Платёж отменён. Деньги не списаны. Вы можете вернуться на главную и оформить заказ заново.");
          if (iconEl) iconEl.textContent = "×";
          return;
        }
        if (data.status === "failed") {
          halted = true;
          stopPolling();
          setStatus("Платёж не прошёл. Попробуйте оформить заказ ещё раз или напишите в поддержку.");
          if (iconEl) iconEl.textContent = "!";
          return;
        }
        setStatus("Ожидаем подтверждение оплаты. Обычно это занимает несколько секунд. Если вы уже оплатили, нажмите «Я оплатил — проверить ещё раз».");
      })
      .catch(function (err) {
        if (err.status === 404) {
          halted = true;
          stopPolling();
          setStatus("Заказ не найден. Проверьте, что открыта верная страница, или восстановите доступ по email.");
          if (iconEl) iconEl.textContent = "!";
          return;
        }
        setStatus("Не удалось связаться с сервером. Пробуем ещё раз…");
      });
  }

  function startPolling() {
    if (pollTimer || finishing || halted) return;
    pollTimer = window.setInterval(function () {
      pollCount += 1;
      if (pollCount > maxPolls) {
        halted = true;
        stopPolling();
        setStatus("Мы всё ещё не получили подтверждение. Если деньги списаны, откройте ссылку из письма или восстановите доступ по email.");
        return;
      }
      checkStatus();
    }, 3000);
  }

  if (checkBtn) {
    checkBtn.addEventListener("click", function () {
      setError("");
      checkBtn.disabled = true;
      checkBtn.textContent = "Проверяем…";
      postJson("/api/orders/confirm", { orderId: orderId, accessKey: accessKey })
        .then(function (data) {
          if (data.paid) {
            return claim();
          }
          return checkStatus();
        })
        .catch(function (err) {
          setError(
            err.message ||
              "Не удалось проверить платёж. Попробуйте ещё раз через минуту или восстановите доступ по email."
          );
        })
        .finally(function () {
          checkBtn.disabled = false;
          checkBtn.textContent = "Я оплатил — проверить ещё раз";
        });
    });
  }

  checkStatus().then(function () {
    startPolling();
  });
})();
