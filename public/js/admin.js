(function () {
  "use strict";

  var state = {
    csrf: null,
    paymentsProvider: "",
    tab: "overview",
    editingSignId: null,
    updateBootId: null,
  };

  var ordersState = { limit: 50, offset: 0, q: "", status: "", receipt: "" };
  var subsState = { limit: 50, offset: 0, q: "" };
  var signsState = { q: "" };

  function $(id) {
    return document.getElementById(id);
  }

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function show(el, visible) {
    if (el) el.hidden = !visible;
  }

  function setMessage(el, text, isError) {
    if (!el) return;
    el.textContent = text || "";
    el.hidden = !text;
    if (isError === true) {
      el.classList.add("form-error");
      el.classList.remove("form-success");
    } else if (isError === false) {
      el.classList.add("form-success");
      el.classList.remove("form-error");
    }
  }

  function showStatus(message, isError) {
    var el = $("admin-status");
    if (!el) return;
    el.textContent = message || "";
    el.hidden = !message;
    el.classList.toggle("is-error", Boolean(isError));
    if (window.__adminStatusTimer) window.clearTimeout(window.__adminStatusTimer);
    if (message) {
      window.__adminStatusTimer = window.setTimeout(function () {
        el.hidden = true;
      }, isError ? 10000 : 5000);
    }
  }

  function fmtDate(iso) {
    if (!iso) return "—";
    var date = new Date(iso);
    if (isNaN(date.getTime())) return String(iso);
    return new Intl.DateTimeFormat("ru-RU", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  }

  function fmtRub(cents) {
    var rub = Math.round(Number(cents || 0) / 100);
    return rub.toLocaleString("ru-RU") + " ₽";
  }

  function truncate(text, max) {
    var value = String(text || "");
    return value.length > max ? value.slice(0, max - 1) + "…" : value;
  }

  var STATUS_LABELS = {
    paid: "Оплачен",
    pending: "Ожидает",
    canceled: "Отменён",
    failed: "Ошибка",
    published: "Опубликован",
    draft: "Черновик",
  };

  function badge(status) {
    return make("span", "badge badge-" + status, STATUS_LABELS[status] || status);
  }

  function handleUnauthorized(message) {
    state.csrf = null;
    show($("app-view"), false);
    show($("login-view"), true);
    if (message) setMessage($("login-error"), message, true);
    var password = $("login-password");
    if (password) password.focus();
  }

  function api(path, options) {
    options = options || {};
    var method = options.method || "GET";
    var headers = { Accept: "application/json" };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (method !== "GET" && state.csrf) headers["X-CSRF-Token"] = state.csrf;
    return fetch(path, {
      method: method,
      headers: headers,
      credentials: "same-origin",
      cache: "no-store",
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    }).then(function (response) {
      return response
        .json()
        .catch(function () {
          return null;
        })
        .then(function (data) {
          if (response.status === 401) {
            handleUnauthorized("Сессия истекла — войдите снова.");
          }
          if (!response.ok || !data || data.ok === false) {
            var error = new Error((data && data.error) || "Ошибка запроса (" + response.status + ")");
            error.status = response.status;
            throw error;
          }
          return data;
        });
    });
  }

  function downloadCsv(path, filename) {
    fetch(path, {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "text/csv" },
      cache: "no-store",
    })
      .then(function (response) {
        if (response.status === 401) {
          handleUnauthorized("Сессия истекла — войдите снова.");
          throw new Error("Сессия истекла");
        }
        if (!response.ok) {
          return response
            .json()
            .catch(function () {
              return null;
            })
            .then(function (data) {
              throw new Error((data && data.error) || "Не удалось скачать файл");
            });
        }
        return response.blob();
      })
      .then(function (blob) {
        var url = window.URL.createObjectURL(blob);
        var link = document.createElement("a");
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(function () {
          window.URL.revokeObjectURL(url);
        }, 1500);
        showStatus("Файл экспорта скачан");
      })
      .catch(function (err) {
        showStatus(err.message || "Не удалось скачать файл", true);
      });
  }

  // ===== Сессия и вход =====
  function loadSession() {
    fetch("/api/admin/me", {
      method: "GET",
      credentials: "same-origin",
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
            if (!response.ok || !data || !data.authenticated) {
              show($("login-view"), true);
              show($("app-view"), false);
              return null;
            }
            return data;
          });
      })
      .then(function (me) {
        if (me) enterApp(me);
      })
      .catch(function () {
        show($("login-view"), true);
        show($("app-view"), false);
      });
  }

  function enterApp(me) {
    state.csrf = me.csrf;
    state.paymentsProvider = me.paymentsProvider || "";
    setMessage($("login-error"), "", true);
    show($("login-view"), false);
    show($("app-view"), true);
    var meta = $("admin-meta");
    if (meta) {
      meta.textContent =
        "Издание " +
        me.editionYear +
        " · платежи: " +
        (me.paymentsProvider === "mock" ? "mock (тест)" : "ЮKassa") +
        " · почта: " +
        (me.mailMode === "outbox" ? "outbox (файлы)" : "SMTP");
    }
    switchTab("overview");
  }

  var loginForm = $("login-form");
  if (loginForm) {
    loginForm.addEventListener("submit", function (event) {
      event.preventDefault();
      var input = $("login-password");
      var submit = $("login-submit");
      var errorEl = $("login-error");
      var password = input ? input.value : "";
      setMessage(errorEl, "", true);
      if (!password) {
        setMessage(errorEl, "Введите пароль", true);
        if (input) input.focus();
        return;
      }
      submit.disabled = true;
      submit.textContent = "Проверяем…";
      fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify({ password: password }),
      })
        .then(function (response) {
          return response
            .json()
            .catch(function () {
              return null;
            })
            .then(function (data) {
              if (!response.ok || !data || data.ok === false) {
                throw new Error((data && data.error) || "Не удалось войти");
              }
              return data;
            });
        })
        .then(function () {
          if (input) input.value = "";
          return fetch("/api/admin/me", {
            credentials: "same-origin",
            headers: { Accept: "application/json" },
            cache: "no-store",
          })
            .then(function (r) {
              return r.json();
            })
            .then(function (me) {
              if (me && me.authenticated) enterApp(me);
            });
        })
        .catch(function (err) {
          setMessage(errorEl, err.message || "Не удалось войти", true);
        })
        .finally(function () {
          submit.disabled = false;
          submit.textContent = "Войти";
        });
    });
  }

  var logoutBtn = $("logout-btn");
  if (logoutBtn) {
    logoutBtn.addEventListener("click", function () {
      logoutBtn.disabled = true;
      api("/api/admin/logout", { method: "POST" })
        .catch(function () {
          /* даже при ошибке показываем форму входа */
        })
        .finally(function () {
          logoutBtn.disabled = false;
          resetAdminUI();
          handleUnauthorized();
        });
    });
  }

  function resetAdminUI() {
    clear($("stats-grid"));
    clear($("orders-body"));
    clear($("subscribers-body"));
    clear($("signs-body"));
    clear($("audit-body"));
    ["orders-summary", "subscribers-summary", "signs-summary", "overview-note"].forEach(function (id) {
      var el = $(id);
      if (el) el.textContent = "";
    });
    show($("sign-editor-card"), false);
    state.editingSignId = null;
    var loginError = $("login-error");
    if (loginError) {
      loginError.textContent = "";
      loginError.hidden = true;
    }
    var status = $("admin-status");
    if (status) status.hidden = true;
  }

  // ===== Вкладки =====
  function switchTab(tab) {
    state.tab = tab;
    var tabs = document.querySelectorAll(".admin-tab");
    Array.prototype.forEach.call(tabs, function (button) {
      var active = button.getAttribute("data-tab") === tab;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
    var panels = ["overview", "orders", "subscribers", "signs", "settings", "audit"];
    panels.forEach(function (name) {
      var panel = $("tab-" + name);
      if (panel) panel.hidden = name !== tab;
    });
    if (tab === "overview") loadOverview();
    if (tab === "orders") loadOrders();
    if (tab === "subscribers") loadSubscribers();
    if (tab === "signs") loadSigns();
    if (tab === "settings") {
      loadSettings();
      loadUpdateInfo();
    }
    if (tab === "audit") loadAudit();
  }

  Array.prototype.forEach.call(document.querySelectorAll(".admin-tab"), function (button) {
    button.addEventListener("click", function () {
      switchTab(button.getAttribute("data-tab"));
    });
  });

  // ===== Обзор =====
  function statCard(label, value, note) {
    var card = make("div", "stat-card");
    card.appendChild(make("p", "stat-label", label));
    card.appendChild(make("p", "stat-value", value));
    card.appendChild(make("p", "stat-note", note || ""));
    return card;
  }

  function loadOverview() {
    api("/api/admin/stats")
      .then(function (stats) {
        var grid = $("stats-grid");
        if (!grid) return;
        clear(grid);
        grid.appendChild(
          statCard("Оплаченные заказы", String(stats.orders.paid), "всего заказов: " + stats.orders.total)
        );
        grid.appendChild(
          statCard(
            "Оплачено без чека НПД",
            String(stats.orders.paidWithoutReceipt || 0),
            "чеки отмечены: " + (stats.orders.paidWithReceipt || 0)
          )
        );
        grid.appendChild(statCard("Выручка", fmtRub(stats.revenueCents), "по статусу «оплачен»"));
        grid.appendChild(
          statCard("Ожидают оплаты", String(stats.orders.pending), "отменено: " + stats.orders.canceled + " · ошибок: " + stats.orders.failed)
        );
        grid.appendChild(
          statCard("Активные подписчики", String(stats.subscribers.active), "всего в базе: " + stats.subscribers.total)
        );
        var note = $("overview-note");
        if (note) {
          note.textContent =
            "Платёжный провайдер: " +
            (stats.paymentsProvider === "mock" ? "mock (локальный тест, реальные платежи отключены)" : "ЮKassa") +
            ". Проверяйте оплаты через «Сверить» в заказах, если вебхук задержался.";
        }
        state.paymentsProvider = stats.paymentsProvider || state.paymentsProvider;
      })
      .catch(function (err) {
        showStatus(err.message, true);
      });
  }

  var refreshOverview = $("refresh-overview");
  if (refreshOverview) refreshOverview.addEventListener("click", loadOverview);

  // ===== Заказы =====
  function cell(row, child, className) {
    var td = make("td", className || "");
    if (typeof child === "string") td.textContent = child;
    else if (child) td.appendChild(child);
    row.appendChild(td);
  }

  function emptyRow(body, colSpan, text) {
    var row = make("tr");
    var td = make("td", "muted", text);
    td.colSpan = colSpan;
    row.appendChild(td);
    body.appendChild(row);
  }

  function ordersQuery() {
    var params = new URLSearchParams();
    params.set("limit", String(ordersState.limit));
    params.set("offset", String(ordersState.offset));
    if (ordersState.q) params.set("q", ordersState.q);
    if (ordersState.status) params.set("status", ordersState.status);
    if (ordersState.receipt) params.set("receipt", ordersState.receipt);
    return params.toString();
  }

  function loadOrders() {
    api("/api/admin/orders?" + ordersQuery())
      .then(renderOrders)
      .catch(function (err) {
        showStatus(err.message, true);
      });
  }

  function renderOrders(data) {
    var body = $("orders-body");
    if (!body) return;
    clear(body);
    var items = data.items || [];
    if (!items.length) emptyRow(body, 9, "Заказов не найдено");
    items.forEach(function (order) {
      var row = make("tr");
      cell(row, fmtDate(order.created_at), "nowrap");
      cell(row, make("span", "order-code", order.public_id));
      cell(row, make("span", "email-cell", order.email));
      cell(
        row,
        (order.sign_glyph || "") + " " + (order.sign_name || "") + " · Кин " + order.sign_id
      );
      cell(row, fmtRub(order.amount_cents), "nowrap");
      cell(row, badge(order.status));
      var paid = make("div");
      paid.appendChild(make("div", "", order.paid_at ? fmtDate(order.paid_at) : "—"));
      paid.appendChild(
        make(
          "div",
          "muted",
          order.email_sent_at ? "письмо: " + fmtDate(order.email_sent_at) : "письмо не отправлено"
        )
      );
      cell(row, paid);

      var receipt = make("div");
      if (order.status !== "paid") {
        receipt.appendChild(make("span", "muted", "—"));
      } else if (order.npd_receipt_at) {
        receipt.appendChild(make("span", "receipt-marked", "✓ сформирован"));
        receipt.appendChild(make("div", "muted", fmtDate(order.npd_receipt_at)));
        receipt.appendChild(receiptButton("Снять отметку", order.public_id, false));
      } else {
        receipt.appendChild(make("span", "receipt-missing", "не отмечен"));
        receipt.appendChild(receiptButton("Отметить чек", order.public_id, true));
      }
      cell(row, receipt, "receipt-cell");

      var actions = make("div");
      if (order.status === "pending") {
        actions.appendChild(
          actionButton("Отменить", "cancel", order.public_id, true)
        );
      }
      if (
        state.paymentsProvider === "yookassa" &&
        order.status !== "paid" &&
        order.status !== "canceled"
      ) {
        actions.appendChild(
          actionButton("Сверить", "reconcile", order.public_id, false)
        );
      }
      if (order.status === "paid") {
        actions.appendChild(
          actionButton("Отправить письмо", "resend", order.public_id, false)
        );
      }
      if (!actions.childNodes.length) actions.appendChild(make("span", "muted", "—"));
      cell(row, actions, "actions-cell");
      body.appendChild(row);
    });

    var total = Number(data.total || 0);
    var from = total ? ordersState.offset + 1 : 0;
    var to = Math.min(ordersState.offset + ordersState.limit, total);
    var summary = $("orders-summary");
    if (summary) summary.textContent = "Показано " + from + "–" + to + " из " + total + " заказов.";
    var pageEl = $("orders-page");
    var pages = Math.max(1, Math.ceil(total / ordersState.limit));
    if (pageEl) pageEl.textContent = "Страница " + (Math.floor(ordersState.offset / ordersState.limit) + 1) + " из " + pages;
    var prev = $("orders-prev");
    var next = $("orders-next");
    if (prev) prev.disabled = ordersState.offset <= 0;
    if (next) next.disabled = ordersState.offset + ordersState.limit >= total;
  }

  function receiptButton(label, orderId, formed) {
    var button = make("button", "btn-mini", label);
    button.type = "button";
    button.addEventListener("click", function () {
      if (!formed) {
        if (!window.confirm("Снять отметку «Чек НПД сформирован» с заказа " + orderId + "?")) {
          return;
        }
      }
      button.disabled = true;
      api("/api/admin/orders/" + orderId + "/npd-receipt", {
        method: "POST",
        body: { formed: formed },
      })
        .then(function (result) {
          showStatus(
            result.marked
              ? "Отметка «Чек НПД сформирован» поставлена."
              : "Отметка «Чек НПД сформирован» снята."
          );
          loadOrders();
        })
        .catch(function (err) {
          showStatus(err.message, true);
          button.disabled = false;
        });
    });
    return button;
  }

  function actionButton(label, action, orderId, danger) {
    var button = make("button", "btn-mini" + (danger ? " is-danger" : ""), label);
    button.type = "button";
    button.addEventListener("click", function () {
      if (action === "cancel") {
        if (!window.confirm("Отменить ожидающий заказ " + orderId + "? Оплата по нему ещё не подтверждена.")) {
          return;
        }
      }
      if (action === "resend") {
        if (!window.confirm("Отправить письмо с новой ссылкой на " + orderId + "?")) {
          return;
        }
      }
      button.disabled = true;
      api("/api/admin/orders/" + orderId + "/" + action, { method: "POST" })
        .then(function (result) {
          if (action === "reconcile") {
            showStatus(
              result.paid
                ? "Платёж подтверждён, заказ переведён в «Оплачен»."
                : "Платёж пока не подтверждён. Текущий статус: " + (result.status || "без изменений") + "."
            );
          } else if (action === "resend") {
            showStatus(
              result.delivered
                ? "Письмо со ссылкой отправлено (режим: " + (result.mode || "—") + ")."
                : "Письмо не доставлено — проверьте настройки почты."
            );
          } else {
            showStatus("Заказ отменён.");
          }
          loadOrders();
        })
        .catch(function (err) {
          showStatus(err.message, true);
          button.disabled = false;
        });
    });
    return button;
  }

  var ordersFilter = $("orders-filter");
  if (ordersFilter) {
    ordersFilter.addEventListener("submit", function (event) {
      event.preventDefault();
      ordersState.q = ($("orders-q") || {}).value ? $("orders-q").value.trim() : "";
      ordersState.status = ($("orders-status") || {}).value || "";
      ordersState.receipt = ($("orders-receipt") || {}).value || "";
      ordersState.offset = 0;
      loadOrders();
    });
  }
  var ordersReset = $("orders-reset");
  if (ordersReset) {
    ordersReset.addEventListener("click", function () {
      if ($("orders-q")) $("orders-q").value = "";
      if ($("orders-status")) $("orders-status").value = "";
      if ($("orders-receipt")) $("orders-receipt").value = "";
      ordersState.q = "";
      ordersState.status = "";
      ordersState.receipt = "";
      ordersState.offset = 0;
      loadOrders();
    });
  }
  var ordersPrev = $("orders-prev");
  if (ordersPrev) {
    ordersPrev.addEventListener("click", function () {
      ordersState.offset = Math.max(0, ordersState.offset - ordersState.limit);
      loadOrders();
    });
  }
  var ordersNext = $("orders-next");
  if (ordersNext) {
    ordersNext.addEventListener("click", function () {
      ordersState.offset += ordersState.limit;
      loadOrders();
    });
  }
  var ordersExport = $("orders-export");
  if (ordersExport) {
    ordersExport.addEventListener("click", function () {
      downloadCsv("/api/admin/export/orders.csv", "orders-" + new Date().toISOString().slice(0, 10) + ".csv");
    });
  }

  // ===== Подписчики =====
  function subscribersQuery() {
    var params = new URLSearchParams();
    params.set("limit", String(subsState.limit));
    params.set("offset", String(subsState.offset));
    if (subsState.q) params.set("q", subsState.q);
    return params.toString();
  }

  function loadSubscribers() {
    api("/api/admin/subscribers?" + subscribersQuery())
      .then(renderSubscribers)
      .catch(function (err) {
        showStatus(err.message, true);
      });
  }

  function renderSubscribers(data) {
    var body = $("subscribers-body");
    if (!body) return;
    clear(body);
    var items = data.items || [];
    if (!items.length) emptyRow(body, 7, "Подписчиков не найдено");
    items.forEach(function (sub) {
      var row = make("tr");
      cell(row, String(sub.id));
      cell(row, make("span", "email-cell", sub.email));
      cell(row, sub.consent && !sub.unsubscribed_at ? "Да" : "Нет");
      cell(row, sub.source || "—");
      cell(row, fmtDate(sub.created_at), "nowrap");
      cell(row, sub.unsubscribed_at ? fmtDate(sub.unsubscribed_at) : "—", "nowrap");
      var actions = make("div");
      var del = make("button", "btn-mini is-danger", "Удалить");
      del.type = "button";
      del.addEventListener("click", function () {
        if (
          !window.confirm(
            "Удалить подписчика " + sub.email + "? Данные будут стёрты без возможности восстановления."
          )
        ) {
          return;
        }
        del.disabled = true;
        api("/api/admin/subscribers/" + sub.id, { method: "DELETE" })
          .then(function () {
            showStatus("Подписчик удалён.");
            loadSubscribers();
          })
          .catch(function (err) {
            showStatus(err.message, true);
            del.disabled = false;
          });
      });
      actions.appendChild(del);
      cell(row, actions, "actions-cell");
      body.appendChild(row);
    });

    var total = Number(data.total || 0);
    var from = total ? subsState.offset + 1 : 0;
    var to = Math.min(subsState.offset + subsState.limit, total);
    var summary = $("subscribers-summary");
    if (summary) summary.textContent = "Показано " + from + "–" + to + " из " + total + " подписчиков.";
    var pageEl = $("subscribers-page");
    var pages = Math.max(1, Math.ceil(total / subsState.limit));
    if (pageEl) pageEl.textContent = "Страница " + (Math.floor(subsState.offset / subsState.limit) + 1) + " из " + pages;
    var prev = $("subscribers-prev");
    var next = $("subscribers-next");
    if (prev) prev.disabled = subsState.offset <= 0;
    if (next) next.disabled = subsState.offset + subsState.limit >= total;
  }

  var subsFilter = $("subscribers-filter");
  if (subsFilter) {
    subsFilter.addEventListener("submit", function (event) {
      event.preventDefault();
      subsState.q = ($("subscribers-q") || {}).value ? $("subscribers-q").value.trim() : "";
      subsState.offset = 0;
      loadSubscribers();
    });
  }
  var subsReset = $("subscribers-reset");
  if (subsReset) {
    subsReset.addEventListener("click", function () {
      if ($("subscribers-q")) $("subscribers-q").value = "";
      subsState.q = "";
      subsState.offset = 0;
      loadSubscribers();
    });
  }
  var subsPrev = $("subscribers-prev");
  if (subsPrev) {
    subsPrev.addEventListener("click", function () {
      subsState.offset = Math.max(0, subsState.offset - subsState.limit);
      loadSubscribers();
    });
  }
  var subsNext = $("subscribers-next");
  if (subsNext) {
    subsNext.addEventListener("click", function () {
      subsState.offset += subsState.limit;
      loadSubscribers();
    });
  }
  var subsExport = $("subscribers-export");
  if (subsExport) {
    subsExport.addEventListener("click", function () {
      downloadCsv(
        "/api/admin/export/subscribers.csv",
        "subscribers-" + new Date().toISOString().slice(0, 10) + ".csv"
      );
    });
  }

  // ===== Знаки =====
  function loadSigns() {
    var params = new URLSearchParams();
    if (signsState.q) params.set("q", signsState.q);
    api("/api/admin/signs?" + params.toString())
      .then(renderSigns)
      .catch(function (err) {
        showStatus(err.message, true);
      });
  }

  function renderSigns(data) {
    var body = $("signs-body");
    if (!body) return;
    clear(body);
    var items = data.items || [];
    if (!items.length) emptyRow(body, 6, "Знаки не найдены");
    items.forEach(function (sign) {
      var row = make("tr");
      cell(row, "Кин " + sign.id, "nowrap");
      var nameWrap = make("div");
      var nameBtn = make("button", "sign-select-btn", (sign.glyph_emoji || "") + " " + sign.name_ru);
      nameBtn.type = "button";
      nameBtn.addEventListener("click", function () {
        openSignEditor(sign.id);
      });
      nameWrap.appendChild(nameBtn);
      nameWrap.appendChild(make("div", "muted", sign.name_original));
      cell(row, nameWrap);
      var tone = make("div");
      tone.appendChild(make("div", "", "Тон " + sign.tone_id + " · " + sign.tone_name_ru));
      tone.appendChild(make("div", "muted", "Печать · " + sign.seal_name_ru));
      cell(row, tone);
      cell(row, badge(sign.status));
      cell(row, fmtDate(sign.updated_at), "nowrap");
      var actions = make("div");
      var editBtn = make("button", "btn-mini", "Редактировать");
      editBtn.type = "button";
      editBtn.addEventListener("click", function () {
        openSignEditor(sign.id);
      });
      actions.appendChild(editBtn);
      cell(row, actions, "actions-cell");
      body.appendChild(row);
    });
    var summary = $("signs-summary");
    if (summary) summary.textContent = "Найдено знаков: " + items.length + " из 260.";
  }

  var signsFilter = $("signs-filter");
  if (signsFilter) {
    signsFilter.addEventListener("submit", function (event) {
      event.preventDefault();
      signsState.q = ($("signs-q") || {}).value ? $("signs-q").value.trim() : "";
      loadSigns();
    });
  }
  var signsReset = $("signs-reset");
  if (signsReset) {
    signsReset.addEventListener("click", function () {
      if ($("signs-q")) $("signs-q").value = "";
      signsState.q = "";
      loadSigns();
    });
  }

  function openSignEditor(id) {
    api("/api/admin/signs/" + id)
      .then(function (data) {
        var sign = data.sign;
        state.editingSignId = sign.id;
        var card = $("sign-editor-card");
        show(card, true);
        var title = $("sign-editor-title");
        if (title) title.textContent = (sign.glyph_emoji || "") + " " + sign.name_ru + " · Кин " + sign.id + " (" + sign.slug + ")";
        if ($("sign-short")) $("sign-short").value = sign.short_text || "";
        if ($("sign-full")) $("sign-full").value = sign.full_text || "";
        if ($("sign-status")) $("sign-status").value = sign.status || "published";
        setMessage($("sign-editor-error"), "", true);
        if (card && card.scrollIntoView) {
          card.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      })
      .catch(function (err) {
        showStatus(err.message, true);
      });
  }

  var signEditorForm = $("sign-editor-form");
  if (signEditorForm) {
    signEditorForm.addEventListener("submit", function (event) {
      event.preventDefault();
      if (!state.editingSignId) return;
      var shortText = ($("sign-short") || {}).value ? $("sign-short").value.trim() : "";
      var fullText = ($("sign-full") || {}).value ? $("sign-full").value.trim() : "";
      var status = ($("sign-status") || {}).value || "published";
      var errorEl = $("sign-editor-error");
      setMessage(errorEl, "", true);
      if (shortText.length < 20 || shortText.length > 2000) {
        setMessage(errorEl, "Краткое описание должно быть от 20 до 2000 символов.", true);
        return;
      }
      if (fullText.length < 100 || fullText.length > 20000) {
        setMessage(errorEl, "Полный текст должен быть от 100 до 20000 символов.", true);
        return;
      }
      var saveBtn = $("sign-save");
      saveBtn.disabled = true;
      saveBtn.textContent = "Сохраняем…";
      api("/api/admin/signs/" + state.editingSignId, {
        method: "PATCH",
        body: { short_text: shortText, full_text: fullText, status: status },
      })
        .then(function () {
          showStatus("Знак сохранён. Изменения уже на сайте (обновите публичную страницу).");
          loadSigns();
        })
        .catch(function (err) {
          setMessage(errorEl, err.message, true);
        })
        .finally(function () {
          saveBtn.disabled = false;
          saveBtn.textContent = "Сохранить";
        });
    });
  }
  var signCancel = $("sign-cancel");
  if (signCancel) {
    signCancel.addEventListener("click", function () {
      state.editingSignId = null;
      show($("sign-editor-card"), false);
    });
  }

  // ===== Настройки =====
  function fillSettings(settings) {
    if (!settings) return;
    if ($("set-price")) $("set-price").value = String(Math.round(Number(settings.price_cents || 0) / 100));
    if ($("set-site-name")) $("set-site-name").value = settings.site_name || "";
    if ($("set-email")) $("set-email").value = settings.contact_email || "";
    if ($("set-telegram")) $("set-telegram").value = settings.contact_telegram || "";
    if ($("set-legal-name")) $("set-legal-name").value = settings.legal_name || "";
    if ($("set-legal-inn")) $("set-legal-inn").value = settings.legal_inn || "";
  }

  function loadSettings() {
    setMessage($("settings-error"), "", true);
    setMessage($("settings-status"), "", false);
    api("/api/admin/settings")
      .then(function (data) {
        fillSettings(data.settings);
      })
      .catch(function (err) {
        setMessage($("settings-error"), err.message, true);
      });
  }

  var settingsForm = $("settings-form");
  if (settingsForm) {
    settingsForm.addEventListener("submit", function (event) {
      event.preventDefault();
      var errorEl = $("settings-error");
      var statusEl = $("settings-status");
      setMessage(errorEl, "", true);
      setMessage(statusEl, "", false);
      var rub = Number(($("set-price") || {}).value);
      if (!Number.isInteger(rub) || rub < 1 || rub > 5000) {
        setMessage(errorEl, "Цена должна быть целым числом рублей от 1 до 5000.", true);
        return;
      }
      var payload = {
        price_cents: rub * 100,
        site_name: (($("set-site-name") || {}).value || "").trim(),
        contact_email: (($("set-email") || {}).value || "").trim(),
        contact_telegram: (($("set-telegram") || {}).value || "").trim(),
        legal_name: (($("set-legal-name") || {}).value || "").trim(),
        legal_inn: (($("set-legal-inn") || {}).value || "").trim(),
      };
      var saveBtn = $("settings-save");
      saveBtn.disabled = true;
      saveBtn.textContent = "Сохраняем…";
      api("/api/admin/settings", { method: "PATCH", body: payload })
        .then(function (data) {
          fillSettings(data.settings);
          setMessage(statusEl, "Настройки сохранены. Цена и реквизиты обновлены в шаблонах и новых заказах.", false);
          showStatus("Настройки сохранены.");
          loadOverview();
        })
        .catch(function (err) {
          setMessage(errorEl, err.message, true);
        })
        .finally(function () {
          saveBtn.disabled = false;
          saveBtn.textContent = "Сохранить настройки";
        });
    });
  }
  var settingsReload = $("settings-reload");
  if (settingsReload) settingsReload.addEventListener("click", loadSettings);

  // ===== Обновление с Git =====
  function setUpdateButton(enabled, text) {
    var btn = $("update-run");
    if (!btn) return;
    btn.disabled = !enabled;
    btn.textContent = text || "Обновить с Git";
  }

  function loadUpdateInfo() {
    return api("/api/admin/update")
      .then(function (data) {
        var info = data.update || {};
        if (info.bootId) state.updateBootId = info.bootId;
        var branchEl = $("update-branch");
        if (branchEl) branchEl.textContent = info.configuredBranch || info.branch || "main";
        var infoEl = $("update-info");
        if (infoEl) {
          if (!info.enabled) {
            infoEl.textContent = "Автообновление отключено (UPDATE_ENABLED=false).";
          } else if (!info.isGitRepo) {
            infoEl.textContent =
              "Каталог приложения не является git-репозиторием — автообновление недоступно.";
          } else {
            var parts = [];
            parts.push(
              "Ветка: " +
                (info.branch || "—") +
                (info.configuredBranch && info.branch !== info.configuredBranch
                  ? " (ожидается " + info.configuredBranch + ")"
                  : "")
            );
            if (info.revision) parts.push("Текущая версия: " + info.revision);
            if (info.subject) parts.push(info.subject);
            if (info.committedAt) parts.push(fmtDate(info.committedAt));
            if (info.dirty) parts.push("есть локальные изменения отслеживаемых файлов");
            if (info.updating) parts.push("обновление уже выполняется");
            infoEl.textContent = parts.join(" · ");
          }
        }
        var canUpdate = Boolean(
          info.enabled &&
            info.isGitRepo &&
            !info.updating &&
            info.branch === info.configuredBranch &&
            !info.dirty
        );
        setUpdateButton(canUpdate);
      })
      .catch(function (err) {
        var infoEl = $("update-info");
        if (infoEl) infoEl.textContent = "Не удалось получить сведения об обновлении.";
        setMessage($("update-error"), err.message, true);
        setUpdateButton(false);
      });
  }

  function waitForRestart(oldBootId, expectedRevision) {
    var started = Date.now();
    function poll() {
      api("/api/admin/update")
        .then(function (data) {
          var info = data.update || {};
          if (oldBootId && info.bootId === oldBootId) {
            throw new Error("Старый процесс ещё работает");
          }
          if (expectedRevision && info.revision && info.revision !== expectedRevision) {
            throw new Error("Новая версия ещё не запущена");
          }
          window.setTimeout(function () {
            window.location.reload();
          }, 400);
        })
        .catch(function () {
          if (Date.now() - started > 90000) {
            setMessage(
              $("update-error"),
              "Сервер не ответил после перезапуска. Обновите страницу вручную или проверьте логи приложения.",
              true
            );
            setUpdateButton(true);
            return;
          }
          window.setTimeout(poll, 1000);
        });
    }
    window.setTimeout(poll, 1200);
  }

  var updateRun = $("update-run");
  if (updateRun) {
    updateRun.addEventListener("click", function () {
      var errorEl = $("update-error");
      var statusEl = $("update-status");
      setMessage(errorEl, "", true);
      setMessage(statusEl, "", false);
      if (
        !window.confirm(
          "Обновить приложение с GitHub и перезапустить его? Сайт будет недоступен несколько секунд."
        )
      ) {
        return;
      }
      var oldBootId = state.updateBootId;
      setUpdateButton(false, "Обновляем…");
      api("/api/admin/update", { method: "POST", body: {} })
        .then(function (data) {
          if (!data.updated) {
            setMessage(
              statusEl,
              "Уже установлена последняя версия (" + (data.newRevision || "—") + ").",
              false
            );
            setUpdateButton(true);
            return loadUpdateInfo();
          }
          setMessage(
            statusEl,
            "Обновление загружено: " +
              (data.oldRevision || "?") +
              " → " +
              (data.newRevision || "?") +
              (data.summary ? " · " + data.summary : "") +
              ".",
            false
          );
          if (data.restarting) {
            setUpdateButton(false, "Перезапуск…");
            waitForRestart(oldBootId, data.newRevision);
          } else {
            setUpdateButton(true);
            loadUpdateInfo();
          }
        })
        .catch(function (err) {
          setMessage(errorEl, err.message, true);
          setUpdateButton(true);
          loadUpdateInfo();
        });
    });
  }
  var updateRefresh = $("update-refresh");
  if (updateRefresh) {
    updateRefresh.addEventListener("click", function () {
      setMessage($("update-error"), "", true);
      setMessage($("update-status"), "", false);
      loadUpdateInfo();
    });
  }

  // ===== Аудит =====
  function loadAudit() {
    api("/api/admin/audit?limit=100")
      .then(function (data) {
        var body = $("audit-body");
        if (!body) return;
        clear(body);
        var items = data.items || [];
        if (!items.length) emptyRow(body, 5, "Записей пока нет");
        items.forEach(function (entry) {
          var row = make("tr");
          cell(row, fmtDate(entry.created_at), "nowrap");
          cell(row, entry.actor || "—", "nowrap");
          cell(row, entry.action || "—", "nowrap");
          cell(row, (entry.entity || "—") + (entry.entity_id ? " #" + entry.entity_id : ""), "nowrap");
          cell(row, truncate(entry.details || "—", 180), "muted");
          body.appendChild(row);
        });
      })
      .catch(function (err) {
        showStatus(err.message, true);
      });
  }
  var refreshAudit = $("refresh-audit");
  if (refreshAudit) refreshAudit.addEventListener("click", loadAudit);

  loadSession();
})();
