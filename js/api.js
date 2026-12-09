window.Oracle = window.Oracle || {};

// Уникальный анонимный идентификатор посетителя (постоянный в localStorage).
// Используется сервером, чтобы отличить «уже оплачено у меня» от «оплачено у кого-то».
Oracle.clientId = (function () {
  var KEY = "oracle_client_id";
  try {
    var existing = localStorage.getItem(KEY);
    if (existing) return existing;
    var id =
      "c-" +
      Date.now().toString(36) +
      "-" +
      Math.random().toString(36).slice(2, 10);
    localStorage.setItem(KEY, id);
    return id;
  } catch (e) {
    return "c-" + Math.random().toString(36).slice(2, 12);
  }
})();

Oracle.api = {
  fetchSign: function (date) {
    return fetch(
      "/api/sign?date=" +
        encodeURIComponent(date) +
        "&client=" +
        encodeURIComponent(Oracle.clientId),
    ).then((r) => r.json());
  },
  createPayment: function (email, date) {
    return fetch("/api/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, date, clientId: Oracle.clientId }),
    }).then((r) => r.json());
  },
  resendEmail: function (email, date) {
    return fetch("/api/resend", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, date }),
    }).then((r) => r.json());
  },
};
