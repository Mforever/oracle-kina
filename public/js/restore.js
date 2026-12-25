(function () {
  "use strict";

  var form = document.getElementById("restore-form");
  if (!form) return;
  var emailInput = document.getElementById("restore-email");
  var submit = document.getElementById("restore-submit");
  var errorEl = document.getElementById("restore-error");
  var statusEl = document.getElementById("restore-status");

  function setMessage(el, text) {
    if (!el) return;
    el.textContent = text || "";
    el.hidden = !text;
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    setMessage(errorEl, "");
    setMessage(statusEl, "");
    var email = emailInput ? emailInput.value.trim() : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      setMessage(errorEl, "Укажите корректный email.");
      if (emailInput) emailInput.focus();
      return;
    }
    submit.disabled = true;
    submit.textContent = "Отправляем…";
    fetch("/api/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ email: email }),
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
                (data && data.error) || "Не удалось отправить запрос. Попробуйте позже."
              );
              error.status = response.status;
              throw error;
            }
            return data;
          });
      })
      .then(function (data) {
        setMessage(
          statusEl,
          data.message ||
            "Если оплаченный заказ с таким email найден, мы отправили на него письмо со ссылкой на Оракул."
        );
        form.reset();
      })
      .catch(function (err) {
        setMessage(errorEl, err.message || "Не удалось отправить запрос. Попробуйте позже.");
      })
      .finally(function () {
        submit.disabled = false;
        submit.textContent = "Отправить ссылку";
      });
  });
})();
