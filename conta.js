
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const STATUS_LABELS = {
  pending: "Aguardando confirmação",
  confirmed: "Confirmado",
  completed: "Concluído",
  cancelled: "Cancelado",
};
const ANONYMOUS_LEAD = "Veja seus horários, acompanhe pedidos do clube e atualize seus dados.";
const offline = () => navigator.onLine === false;

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function money(val) {
  const number = Number(val);
  return val == null || !Number.isFinite(number)
    ? "Valor não informado"
    : number.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function showFeedback(el, message, isError = false) {
  el.hidden = !message;
  el.classList.toggle("is-error", isError);
  el.textContent = message;
}

function statusPill(item) {
  const status = Object.hasOwn(STATUS_LABELS, item.status) ? item.status : "pending";
  return '<span class="status-pill status-' + status + '">' +
    escapeHTML(item.waitlist && status === "pending" ? "Lista de espera" : STATUS_LABELS[status]) + '</span>';
}

function renderAppointments(items, cancel) {
  const container = $("#client-appointments-list");
  if (!items.length) {
    container.innerHTML = '<p class="empty-state">Você ainda não tem agendamentos.</p>';
    return;
  }

  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Manaus" }).format(new Date());
  const isUpcoming = (item) => item.dateIso >= today && ["pending", "confirmed"].includes(item.status);
  const dates = (item) => String(item.dateIso || "") + "T" + String(item.time || "");
  const ordered = items.slice().sort((a, b) =>
    Number(isUpcoming(b)) - Number(isUpcoming(a)) ||
    (isUpcoming(a) ? dates(a).localeCompare(dates(b)) : dates(b).localeCompare(dates(a)))
  );

  container.innerHTML = ordered.map((item) => {
    const params = new URLSearchParams();
    if (item.serviceIds?.[0]) params.set("service", item.serviceIds[0]);
    if (item.barberId) params.set("barber", item.barberId);
    const repeatUrl = params.toString() ? "agendar.html?" + params.toString() : "agendar.html";
    const serviceNames = Array.isArray(item.serviceNames) ? item.serviceNames.join(", ") : "";
    const slot = item.time ? " às " + item.time : "";
    const canCancel = ["pending", "confirmed"].includes(item.status);
    return '<article class="record-card">' +
      '<div class="record-head"><div><span class="record-code">' + escapeHTML(item.code || String(item.id).slice(0, 8).toUpperCase()) +
      '</span><h3>' + escapeHTML(serviceNames || "Atendimento") + '</h3></div>' + statusPill(item) + '</div>' +
      '<p class="record-meta">' + escapeHTML(String(item.dateFull || item.dateIso || "Data não informada") + slot) +
      ' · ' + escapeHTML(item.barberName || "Sem preferência") + ' · <strong>' + escapeHTML(money(item.totalPrice)) + '</strong></p>' +
      '<div class="record-actions"><a class="button button-small button-outline" href="' + escapeHTML(repeatUrl) + '">Agendar novamente</a>' +
      (canCancel ? '<button type="button" class="button button-small button-outline" data-cancel-appt="' + escapeHTML(item.id) +
      '">Cancelar horário</button>' : "") + '</div></article>';
  }).join("");

  container.querySelectorAll("[data-cancel-appt]").forEach((button) => {
    const item = items.find((entry) => entry.id === button.dataset.cancelAppt);
    button.addEventListener("click", () => cancel(item, button));
  });
}

function renderPromotions(promos) {
  $("#client-promotions-list").innerHTML = promos.length ? promos.map((p) =>
    '<article class="record-card"><div class="record-head"><h3>' + escapeHTML(p.title) + '</h3>' +
    (p.code ? '<span class="record-code">' + escapeHTML(p.code) + '</span>' : "") + '</div>' +
    '<p class="record-meta">' + escapeHTML(p.description) + '</p></article>'
  ).join("") : '<p class="empty-state">Nenhuma promoção disponível para seu perfil no momento.</p>';
}

function renderPlanRequests(items) {
  $("#client-plan-requests").innerHTML = items.length ? items.map((r) =>
    '<article class="record-card"><div class="record-head"><h3>' + escapeHTML(r.planName) + '</h3>' +
    statusPill(r) + '</div><p class="record-meta">' + escapeHTML(money(r.planPrice)) + ' / mês</p></article>'
  ).join("") : '<p class="empty-state">Você ainda não solicitou um plano.</p>';
}

function showSectionState(container, message, retry) {
  const text = document.createElement("p");
  text.className = "empty-state";
  text.textContent = message;
  container.replaceChildren(text);
  if (retry) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button button-small button-outline";
    button.textContent = "Tentar novamente";
    button.addEventListener("click", retry);
    container.append(button);
  }
}

function validName(input) {
  input.setCustomValidity(input.value.trim() ? "" : "Digite seu nome.");
  return input.reportValidity();
}

function validPhone(input) {
  let digits = input.value.replace(/\D/g, "");
  if (digits.startsWith("55") && digits.length > 11) digits = digits.slice(2);
  const valid = (!input.required && !digits) || (digits.length >= 10 && digits.length <= 11);
  input.setCustomValidity(valid ? "" : "Informe o WhatsApp com DDD.");
  return input.reportValidity();
}

async function startAccount() {
  const startup = $("#account-startup");
  const startupStatus = $("#account-startup-status");
  const reload = $("#account-reload");
  const network = $("#account-connection");
  const updateNetwork = () => { network.hidden = !offline(); };
  window.addEventListener("offline", updateNetwork);
  window.addEventListener("online", updateNetwork);
  updateNetwork();
  const startupTimer = setTimeout(() => {
    startupStatus.textContent = "O acesso está demorando. Confira a conexão ou recarregue a página.";
    reload.hidden = false;
  }, 9000);

  try {
    const api = await import("./castellari-firebase.js?v=10");
    initAccount(api, () => {
      clearTimeout(startupTimer);
      startup.hidden = true;
    });
  } catch (_) {
    clearTimeout(startupTimer);
    startupStatus.textContent = "Não foi possível conectar à conta. Confira a conexão e recarregue a página.";
    reload.hidden = false;
  }
}

function initAccount(api, ready) {
  const authView = $("#account-auth-view");
  const dashboard = $("#account-dashboard");
  const adminBanner = $("#admin-shortcut-banner");
  const authFeedback = $("#auth-feedback");
  const profileFeedback = $("#profile-feedback");
  const appointmentFeedback = $("#appointments-feedback");
  const profileSave = $("#profile-save");
  const profileRetry = $("#profile-retry");
  const loginForm = $("#login-form");
  const registerForm = $("#register-form");
  const authButtons = [...authView.querySelectorAll("button")];
  const profileName = $("#profile-name");
  const profilePhone = $("#profile-phone");
  let activeUser = null;
  let activeProfile = null;
  let sessionVersion = 0;
  let authBusy = false;
  let delayedAuthUser;

  function profileState(loading) {
    profileName.readOnly = loading;
    profilePhone.readOnly = loading;
    profileSave.disabled = loading;
  }

  function showTitle(user, profile = null) {
    const name = (profile?.name || user?.displayName || "").trim().split(/\s+/)[0];
    $("#account-hero-title").textContent = name ? "Olá, " + name : "Sua conta Castellari";
    $("#account-hero-lead").textContent = user ? "Veja seus horários, dados e vantagens na unidade Planalto." : ANONYMOUS_LEAD;
  }

  function updateProfileStats(profile) {
    const visits = Number(profile.visitsCount) || 0;
    const club = profile.clubPlan ? " · Clube: " + profile.clubPlan : "";
    $("#profile-stats").textContent = visits + (visits === 1 ? " atendimento concluído" : " atendimentos concluídos") + club;
  }

  function loadSection(selector, label, fetchItems, render, version) {
    const element = $(selector);
    const retry = async () => {
      if (sessionVersion !== version) return;
      showSectionState(element, "Carregando " + label + "…");
      element.setAttribute("aria-busy", "true");
      try {
        const items = await fetchItems();
        if (sessionVersion === version) render(items);
      } catch (error) {
        if (sessionVersion === version) showSectionState(element,
          "Não foi possível carregar " + label + ". " + api.formatFirebaseError(error), retry);
      } finally {
        if (sessionVersion === version) element.removeAttribute("aria-busy");
      }
    };
    return retry();
  }

  function loadAppointments(user, version) {
    return loadSection("#client-appointments-list", "seus agendamentos", () => api.getUserAppointments(user.uid),
      (items) => renderAppointments(items, (item, button) => cancelAppointment(user, version, item, button)), version);
  }

  function loadPromos(user, version) {
    return loadSection("#client-promotions-list", "as promoções",
      () => api.getEligiblePromotions(user, activeProfile), renderPromotions, version);
  }

  async function loadProfile(user, version) {
    profileSave.disabled = true;
    profileRetry.hidden = true;
    $("#profile-stats").textContent = "Carregando seu perfil…";
    try {
      const profile = await api.ensureUserProfile(user);
      if (sessionVersion !== version) return;
      activeProfile = profile;
      profileName.value = profile.name || user.displayName || "";
      profilePhone.value = profile.phone || "";
      showTitle(user, profile);
      updateProfileStats(profile);
      profileState(false);
    } catch (error) {
      if (sessionVersion !== version) return;
      $("#profile-stats").textContent = "Não foi possível carregar seus dados.";
      profileRetry.hidden = false;
      showFeedback(profileFeedback, api.formatFirebaseError(error), true);
      const promos = $("#client-promotions-list");
      showSectionState(promos, "Carregue seu perfil para ver as promoções.");
      promos.removeAttribute("aria-busy");
      return;
    }
    loadPromos(user, version);
  }

  function activate(user) {
    ready();
    activeUser = user;
    activeProfile = null;
    const version = ++sessionVersion;
    authView.hidden = !!user;
    dashboard.hidden = !user;
    adminBanner.hidden = true;
    showTitle(user);
    showFeedback(profileFeedback, "");
    showFeedback(appointmentFeedback, "");
    profileName.value = "";
    profilePhone.value = "";
    $("#profile-email").value = user?.email || "";
    $("#login-password").value = "";
    $("#reg-password").value = "";
    profileRetry.hidden = true;
    profileState(true);
    if (!user) {
      for (const [selector, message] of [
        ["#client-appointments-list", "Carregando seus agendamentos…"],
        ["#client-plan-requests", "Carregando suas solicitações…"],
        ["#client-promotions-list", "Carregando as promoções…"],
      ]) {
        $(selector).removeAttribute("aria-busy");
        showSectionState($(selector), message);
      }
      return;
    }

    showFeedback(authFeedback, "");
    showSectionState($("#client-promotions-list"), "Carregando as promoções…");
    loadProfile(user, version);
    loadAppointments(user, version);
    loadSection("#client-plan-requests", "suas solicitações de plano",
      () => api.getUserPlanRequests(user.uid), renderPlanRequests, version);
    api.checkIsAdmin(user.uid).then((admin) => {
      if (sessionVersion === version) adminBanner.hidden = !admin;
    });
  }

  async function cancelAppointment(user, version, item, button) {
    if (!item || sessionVersion !== version || button.disabled) return;
    if (offline()) {
      showFeedback(appointmentFeedback, "Reconecte-se para cancelar o horário.", true);
      return;
    }
    if (!window.confirm("Cancelar este agendamento? O horário será liberado.")) return;
    button.disabled = true;
    button.textContent = "Cancelando…";
    showFeedback(appointmentFeedback, "");
    try {
      await api.cancelClientAppointment(item.id, item.slotId);
    } catch (error) {
      if (sessionVersion !== version) return;
      button.disabled = false;
      button.textContent = "Cancelar horário";
      showFeedback(appointmentFeedback, api.formatFirebaseError(error), true);
      return;
    }
    if (sessionVersion !== version) return;
    showFeedback(appointmentFeedback, "Horário cancelado.");
    loadAppointments(user, version);
  }

  async function authAction(message, action, success = "") {
    if (authBusy) return;
    if (offline()) {
      showFeedback(authFeedback, "Reconecte-se para continuar.", true);
      return;
    }
    authBusy = true;
    authButtons.forEach((button) => { button.disabled = true; });
    showFeedback(authFeedback, message);
    let failure;
    try {
      await action();
      showFeedback(authFeedback, success);
    } catch (error) {
      failure = error;
      showFeedback(authFeedback, api.formatFirebaseError(error), true);
    } finally {
      authBusy = false;
      authButtons.forEach((button) => { button.disabled = false; });
      if (delayedAuthUser !== undefined) {
        const user = delayedAuthUser;
        delayedAuthUser = undefined;
        activate(user);
        if (user && failure) showFeedback(profileFeedback, "Você entrou na conta. Confira se seus dados foram salvos.", true);
      }
    }
  }

  $$("[data-auth-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      $$("[data-auth-tab]").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
      loginForm.hidden = btn.dataset.authTab !== "login";
      registerForm.hidden = btn.dataset.authTab !== "register";
      showFeedback(authFeedback, "");
    });
  });
  $("#google-login-btn").addEventListener("click", () => authAction("Conectando com Google…", () => api.signInWithGoogle({ syncProfile: false })));
  loginForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!authBusy) authAction("Entrando…", () => api.signInWithEmail($("#login-email").value, $("#login-password").value, { syncProfile: false }));
  });
  registerForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (authBusy || !validName($("#reg-name")) || !validPhone($("#reg-phone"))) return;
    authAction("Criando sua conta…", () => api.registerWithEmail({
      name: $("#reg-name").value.trim(),
      phone: $("#reg-phone").value.trim(),
      email: $("#reg-email").value,
      password: $("#reg-password").value,
    }));
  });
  $("#forgot-password-btn").addEventListener("click", () => {
    const email = $("#login-email");
    if (!email.reportValidity()) return;
    authAction("Solicitando a recuperação…", () => api.resetPassword(email.value),
      "Se o e-mail estiver cadastrado, você receberá um link para criar outra senha.");
  });
  [profileName, profilePhone, $("#reg-name"), $("#reg-phone")].forEach((input) => {
    input.addEventListener("input", () => input.setCustomValidity(""));
  });

  $("#profile-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!activeUser || !activeProfile || profileSave.disabled || !validName(profileName) || !validPhone(profilePhone)) return;
    if (offline()) {
      showFeedback(profileFeedback, "Reconecte-se para salvar seus dados.", true);
      return;
    }
    const version = sessionVersion;
    const details = { name: profileName.value.trim(), phone: profilePhone.value.trim() };
    profileState(true);
    showFeedback(profileFeedback, "Salvando seus dados…");
    try {
      await api.updateOwnProfile(activeUser.uid, details);
      if (sessionVersion !== version) return;
      activeProfile = { ...activeProfile, ...details };
      showTitle(activeUser, activeProfile);
      showFeedback(profileFeedback, "Dados atualizados.");
    } catch (error) {
      if (sessionVersion === version) showFeedback(profileFeedback, api.formatFirebaseError(error), true);
    } finally {
      if (sessionVersion === version) profileState(false);
    }
  });
  profileRetry.addEventListener("click", () => {
    if (!activeUser) return;
    showFeedback(profileFeedback, "");
    loadProfile(activeUser, sessionVersion);
  });
  const logoutButton = $("#logout-btn");
  logoutButton.addEventListener("click", async () => {
    logoutButton.disabled = true;
    try {
      await api.logout();
    } catch (error) {
      showFeedback(profileFeedback, api.formatFirebaseError(error), true);
    } finally {
      logoutButton.disabled = false;
    }
  });

  api.onAuthChange((user) => {
    if (authBusy) delayedAuthUser = user;
    else activate(user);
  });
}

startAccount();
