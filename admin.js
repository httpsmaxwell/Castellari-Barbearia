let {
  checkIsAdmin,
  deletePromotion,
  formatFirebaseError,
  getAllAppointments,
  getAllPlanRequests,
  getAllPromotions,
  loadCatalogFromFirestore,
  logout,
  onAuthChange,
  saveCatalogItem,
  savePromotion,
  saveShopSettings,
  seedCatalogFromLocal,
  updateAppointmentStatus,
  updatePlanRequestStatus,
} = {};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

function escapeHTML(value) {
  return String(value || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function money(val) {
  return Number(val || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function showFeedback(el, message, isError = false) {
  if (!el) return;
  el.textContent = message;
  el.classList.toggle("is-error", isError);
  el.hidden = !message;
}

const STATUS_LABELS = {
  pending: "Aguardando",
  confirmed: "Confirmado",
  completed: "Concluído",
  cancelled: "Cancelado",
};

const PROMOTION_TARGETS = {
  all: "Todos os clientes",
  first_visit: "Primeira visita",
  club: "Assinantes do Clube",
  email: "Cliente específico",
};

let sessionVersion = 0;
let adminUnlocked = false;
let agendaRecords = null;
let agendaUpdating = false;
let agendaView = "today";
let planRequestsUpdating = false;
let listingLoads = new Map();

const sections = {
  agenda: { load: refreshAgenda, feedback: ["#admin-agenda-feedback"], roots: ["#admin-appointments-list"], label: "agendamentos" },
  planRequests: { load: refreshPlanRequests, feedback: ["#admin-plan-requests-feedback"], roots: ["#admin-plan-requests-list"], label: "solicitações do Clube" },
  catalog: { load: refreshCatalog, feedback: ["#services-admin-feedback", "#plans-admin-feedback", "#settings-feedback"], roots: ["#admin-plans-list", "#admin-services-list"], label: "catálogo e dados da unidade" },
  promos: { load: refreshPromos, feedback: ["#promo-feedback"], roots: ["#admin-promos-list"], label: "promoções" },
};

function loadSection(name, successMessage = "") {
  if (!adminUnlocked) return Promise.resolve();
  if (listingLoads.has(name)) return listingLoads.get(name);
  const { load, feedback, roots, label } = sections[name];
  const version = sessionVersion;
  const current = () => version === sessionVersion && adminUnlocked;
  const retries = name === "catalog"
    ? $$('[data-admin-retry="catalog"], [data-admin-retry="profile"]')
    : $$('[data-admin-retry]').filter((btn) => btn.dataset.adminRetry === name);
  retries.forEach((btn) => { btn.hidden = true; });
  feedback.forEach((selector) => showFeedback($(selector), `Carregando ${label}…`));
  roots.forEach((selector) => $(selector).setAttribute("aria-busy", "true"));
  if (name === "catalog") {
    $("#seed-catalog-btn").disabled = true;
    $("#shop-settings-form button[type='submit']").disabled = true;
  }
  if (name === "agenda") $("#admin-status-filter").disabled = true;
  const request = load(current).then(() => {
    if (!current()) return;
    feedback.forEach((selector) => showFeedback($(selector), successMessage));
    if (name === "catalog") {
      $("#seed-catalog-btn").disabled = false;
      $("#shop-settings-form button[type='submit']").disabled = false;
    }
  }).catch((err) => {
    if (!current()) return;
    const loadError = `Não foi possível carregar ${label}. ${formatFirebaseError(err)}`;
    const message = successMessage ? `${successMessage} ${loadError}` : loadError;
    feedback.forEach((selector) => showFeedback($(selector), message, true));
    retries.forEach((btn) => { btn.hidden = false; });
  }).finally(() => {
    if (!current()) return;
    listingLoads.delete(name);
    roots.forEach((selector) => $(selector).removeAttribute("aria-busy"));
    if (name === "agenda") $("#admin-status-filter").disabled = !agendaRecords || agendaUpdating;
  });
  listingLoads.set(name, request);
  return request;
}

async function runAction(buttons, feedback, task, onSuccess) {
  if (!adminUnlocked) return;
  const version = sessionVersion;
  buttons.forEach((btn) => { btn.disabled = true; });
  showFeedback(feedback, "Salvando…");
  try {
    await task();
    if (version === sessionVersion && adminUnlocked) await onSuccess();
  } catch (err) {
    if (version === sessionVersion && adminUnlocked) showFeedback(feedback, formatFirebaseError(err), true);
  } finally {
    buttons.forEach((btn) => { if (btn.isConnected) btn.disabled = false; });
  }
}

function initAdminTabs() {
  $$("[data-admin-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.adminTab;
      $$("[data-admin-tab]").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
      $$("[data-admin-section]").forEach((sec) => {
        sec.hidden = sec.dataset.adminSection !== target;
      });
    });
  });
}

async function refreshAgenda(current) {
  const appointments = await getAllAppointments();
  if (!current()) return;
  agendaRecords = appointments;
  renderAgenda();
}

const manausDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Manaus", year: "numeric", month: "2-digit", day: "2-digit",
});

function selectAgendaView(view) {
  agendaView = view;
  $$("[data-agenda-view]").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.agendaView === view)));
  const filter = $("#admin-status-filter");
  filter.value = "";
  filter.hidden = view === "pending";
  renderAgenda();
}

function renderAgenda() {
  if (!agendaRecords) return;
  const today = manausDate.format(new Date());
  const filter = $("#admin-status-filter").value;
  const views = {
    today: [],
    upcoming: [],
    pending: [],
    history: [],
  };
  const appointments = [...agendaRecords].sort((a, b) =>
    (a.dateIso || "9999").localeCompare(b.dateIso || "9999") || (a.time || "").localeCompare(b.time || "")
  );
  appointments.forEach((record) => {
    const date = record.dateIso || "";
    if (date === today) views.today.push(record);
    if (date > today) views.upcoming.push(record);
    if (record.status === "pending") views.pending.push(record);
    if (date < today) views.history.push(record);
  });
  views.pending.sort((a, b) => Number((a.dateIso || "") < today) - Number((b.dateIso || "") < today));
  $$("[data-agenda-count]").forEach((count) => { count.textContent = views[count.dataset.agendaCount].length; });
  const records = views[agendaView];
  const filtered = filter ? records.filter((a) => a.status === filter) : records;
  const empty = {
    today: "Nenhum agendamento para hoje.",
    upcoming: "Nenhum agendamento nos próximos dias.",
    pending: "Nenhum agendamento aguardando confirmação.",
    history: "Nenhum agendamento anterior a hoje.",
  };

  const apptRoot = $("#admin-appointments-list");
  apptRoot.innerHTML = filtered.length
    ? (agendaView === "history" ? [...filtered].reverse() : filtered).map((a) => `
      <article class="admin-agenda-row">
        <div class="admin-agenda-date">
          <strong>${escapeHTML(a.time || "Sem horário")}</strong>
          <span>${escapeHTML(a.dateFull || (a.dateIso && a.dateIso.split("-").reverse().join("/")) || "Data indisponível")}</span>
        </div>
        <div class="admin-agenda-client">
          <h3>${escapeHTML(a.clientName || "Cliente")}</h3>
          <p>${escapeHTML([a.barberName, (a.serviceNames || []).join(", ")].filter(Boolean).join(" · "))}</p>
          <details>
            <summary>Detalhes</summary>
            <p>${escapeHTML(a.code || a.id.slice(0, 8))} · ${money(a.totalPrice)}</p>
            ${a.clientPhone ? `<p>Contato: ${escapeHTML(a.clientPhone)}</p>` : ""}
          </details>
        </div>
        <div class="admin-agenda-state">
          <span class="status-pill status-${escapeHTML(a.status)}">${escapeHTML(STATUS_LABELS[a.status] || a.status)}</span>
          ${(a.status === "pending" || a.status === "confirmed") ? `
            <div class="record-actions">
              <button type="button" class="button button-small" data-appt-action="${a.status === "pending" ? "confirmed" : "completed"}" data-appt-id="${escapeHTML(a.id)}">${a.status === "pending" ? "Confirmar" : "Concluir"}</button>
              <button type="button" class="button button-small button-outline" data-appt-action="cancelled" data-appt-id="${escapeHTML(a.id)}">Cancelar</button>
            </div>
          ` : ""}
        </div>
      </article>
    `).join("")
    : `<p class="empty-state">${filter ? "Nenhum agendamento com este status nesta visão." : empty[agendaView]}</p>`;

  apptRoot.querySelectorAll("[data-appt-action]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const appt = agendaRecords.find((item) => item.id === btn.dataset.apptId);
      if (!appt || agendaUpdating) return;
      if (btn.dataset.apptAction === "cancelled" && !window.confirm("Cancelar o agendamento e liberar o horário?")) return;
      const version = sessionVersion;
      agendaUpdating = true;
      $("#admin-status-filter").disabled = true;
      try {
        await runAction([...btn.closest(".record-actions").querySelectorAll("button")], $("#admin-agenda-feedback"),
          () => updateAppointmentStatus(appt, btn.dataset.apptAction),
          () => {
            appt.status = btn.dataset.apptAction;
            renderAgenda();
            return loadSection("agenda", "Agendamento atualizado.");
          });
      } finally {
        if (version === sessionVersion) {
          agendaUpdating = false;
          $("#admin-status-filter").disabled = false;
        }
      }
    });
  });
}

async function refreshPlanRequests(current) {
  const planRequests = await getAllPlanRequests();
  if (!current()) return;
  const reqRoot = $("#admin-plan-requests-list");
  reqRoot.innerHTML = planRequests.length
    ? planRequests.map((r) => `
      <article class="record-card">
        <div class="record-head">
          <h3>${escapeHTML(r.clientName)} (${escapeHTML(r.clientPhone)}) — ${escapeHTML(r.planName)}</h3>
          <span class="status-pill status-${escapeHTML(r.status)}">${escapeHTML(r.waitlist && r.status === "pending" ? "Lista de espera" : (STATUS_LABELS[r.status] || r.status))}</span>
        </div>
        <div class="record-actions">
          ${r.status === "pending" ? `<button type="button" class="button button-small" data-req-status="confirmed" data-req-id="${escapeHTML(r.id)}">Marcar atendido</button>` : ""}
          ${r.status !== "cancelled" ? `<button type="button" class="button button-small button-outline" data-req-status="cancelled" data-req-id="${escapeHTML(r.id)}">Arquivar</button>` : ""}
        </div>
      </article>
    `).join("")
    : '<p class="empty-state">Nenhuma solicitação de plano recebida.</p>';

  reqRoot.querySelectorAll("[data-req-status]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const request = planRequests.find((item) => item.id === btn.dataset.reqId);
      if (!request || planRequestsUpdating) return;
      const version = sessionVersion;
      planRequestsUpdating = true;
      try {
        await runAction([...btn.closest(".record-actions").querySelectorAll("button")], $("#admin-plan-requests-feedback"),
          () => updatePlanRequestStatus(request.id, btn.dataset.reqStatus),
          () => loadSection("planRequests", "Solicitação atualizada."));
      } finally {
        if (version === sessionVersion) planRequestsUpdating = false;
      }
    });
  });
}

async function refreshCatalog(current) {
  const catalog = await loadCatalogFromFirestore({ strict: true });
  if (!current()) return;
  const plans = catalog.plans || [];
  const services = (catalog.services || []).map((service) => window.CastellariData.serviceForSite(service) || service);

  const plansRoot = $("#admin-plans-list");
  plansRoot.innerHTML = plans.length
    ? plans.map((p) => `
      <article class="record-card">
        <div class="record-head">
          <h3>${escapeHTML(p.name)}</h3>
          <strong>${money(p.price)} / mês</strong>
        </div>
        <div class="form-grid">
          <label class="field">Vagas disponíveis<input type="number" min="0" step="1" required value="${Number(p.slots ?? 0)}" data-plan-slots></label>
          <label class="field">Valor (R$)<input type="number" min="0" step="0.01" required value="${Number(p.price ?? 0)}" data-plan-price></label>
        </div>
        <div class="record-actions">
          <button type="button" class="button button-small" data-save-plan="${escapeHTML(p.id)}">Salvar plano</button>
        </div>
        <p class="auth-feedback" role="status" hidden></p>
      </article>
    `).join("")
    : '<p class="empty-state">Nenhum plano cadastrado. Use “Importar catálogo inicial” para preencher a lista.</p>';

  plansRoot.querySelectorAll("[data-save-plan]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.savePlan;
      const card = btn.closest(".record-card");
      const slotsInput = card.querySelector("[data-plan-slots]");
      const priceInput = card.querySelector("[data-plan-price]");
      if (!slotsInput.reportValidity() || !priceInput.reportValidity()) return;
      const slots = slotsInput.valueAsNumber;
      const price = priceInput.valueAsNumber;
      const originalPlan = (window.CastellariData?.PLANS || []).find((plan) => plan.id === id);
      const feedback = card.querySelector(".auth-feedback");
      await runAction([btn, slotsInput, priceInput], feedback,
        () => saveCatalogItem("plans", id, {
          slots,
          price,
          badge: slots === 0 ? "Esgotado" : (originalPlan?.badge || null),
        }),
        () => {
          card.querySelector(".record-head strong").textContent = `${money(price)} / mês`;
          showFeedback(feedback, "Plano atualizado.");
        });
    });
  });

  const srvRoot = $("#admin-services-list");
  srvRoot.innerHTML = services.length
    ? services.map((s) => `
      <article class="record-card" data-service-search="${escapeHTML(normalizeSearch([s.name, s.category].filter(Boolean).join(" ")))}">
        <div class="record-head">
          <h3>${escapeHTML(s.name)}</h3>
          <span data-service-summary>${escapeHTML(s.category)} · ${escapeHTML(s.duration)} min</span>
        </div>
        <div class="form-grid">
          <label class="field">Preço (R$)<input type="number" min="0" step="0.01" required value="${Number(s.price ?? 0)}" data-srv-price></label>
          <label class="field">Duração (min)<input type="number" min="5" step="1" required value="${Number(s.duration ?? 30)}" data-srv-dur></label>
        </div>
        <p class="auth-feedback" role="status" hidden></p>
        <div class="record-actions">
          <button type="button" class="button button-small" data-save-srv="${escapeHTML(s.id)}">Salvar serviço</button>
        </div>
      </article>
    `).join("")
    : '<p class="empty-state">Nenhum serviço cadastrado.</p>';
  filterServices();

  srvRoot.querySelectorAll("[data-save-srv]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.saveSrv;
      const card = btn.closest(".record-card");
      const priceInput = card.querySelector("[data-srv-price]");
      const durationInput = card.querySelector("[data-srv-dur]");
      if (!priceInput.reportValidity() || !durationInput.reportValidity()) return;
      const price = priceInput.valueAsNumber;
      const duration = durationInput.valueAsNumber;
      const feedback = card.querySelector(".auth-feedback");
      await runAction([btn, priceInput, durationInput], feedback,
        () => saveCatalogItem("services", id, {
          price, duration,
          ...(window.CastellariData.PROMOTIONAL_COMBOS.includes(id) ? { promoPriceReviewed: true } : {}),
        }),
        () => {
          const service = services.find((item) => item.id === id);
          card.querySelector("[data-service-summary]").textContent = `${service?.category || "Serviço"} · ${duration} min`;
          showFeedback(feedback, "Serviço atualizado.");
        });
    });
  });

  const settings = catalog.settings || {};
  $("#shop-name").value = settings.name || "Barbearia Castellari";
  $("#shop-unit").value = settings.unit || "Planalto · Manaus, AM";
  $("#shop-opening-time").value = settings.openingTime || "09:00";
  $("#shop-closing-time").value = settings.closingTime || "20:00";
  const openDays = Array.isArray(settings.openDays) ? settings.openDays : window.CastellariData.DEFAULT_OPEN_DAYS;
  $$('[name="shop-open-day"]').forEach((input) => { input.checked = openDays.includes(Number(input.value)); });
}

function normalizeSearch(text) {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("pt-BR");
}

function filterServices() {
  const query = normalizeSearch($("#admin-service-search").value.trim());
  const cards = $$("#admin-services-list [data-service-search]");
  cards.forEach((card) => { card.hidden = !card.dataset.serviceSearch.includes(query); });
  $("#admin-services-no-results").hidden = !query || !cards.length || cards.some((card) => !card.hidden);
}

async function refreshPromos(current) {
  const promos = await getAllPromotions();
  if (!current()) return;
  const root = $("#admin-promos-list");
  root.innerHTML = promos.length
    ? promos.map((p) => `
      <article class="record-card">
        <div class="record-head">
          <div>
            <span class="record-code">${escapeHTML(PROMOTION_TARGETS[p.target] || "Todos os clientes")}${p.code ? " · " + escapeHTML(p.code) : ""}</span>
            <h3>${escapeHTML(p.title)}</h3>
          </div>
          <span class="status-pill ${p.active ? "status-confirmed" : "status-cancelled"}">${p.active ? "Ativa" : "Inativa"}</span>
        </div>
        <p class="record-meta">${escapeHTML(p.description)}</p>
        <div class="record-actions">
          <button type="button" class="button button-small button-outline" data-toggle-promo="${escapeHTML(p.id)}" data-active="${String(!p.active)}">${p.active ? "Desativar" : "Ativar"}</button>
          <button type="button" class="button button-small button-outline" data-del-promo="${escapeHTML(p.id)}">Excluir</button>
        </div>
      </article>
    `).join("")
    : '<p class="empty-state">Nenhuma promoção cadastrada.</p>';

  root.querySelectorAll("[data-toggle-promo]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await runAction([...btn.closest(".record-actions").querySelectorAll("button")], $("#promo-feedback"),
        () => savePromotion({ id: btn.dataset.togglePromo, active: btn.dataset.active === "true" }),
        () => loadSection("promos", "Promoção atualizada."));
    });
  });

  root.querySelectorAll("[data-del-promo]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!window.confirm("Excluir esta promoção?")) return;
      await runAction([...btn.closest(".record-actions").querySelectorAll("button")], $("#promo-feedback"),
        () => deletePromotion(btn.dataset.delPromo),
        () => loadSection("promos", "Promoção excluída."));
    });
  });
}

function syncPromotionTarget() {
  const showEmail = $("#promo-target").value === "email";
  $("#promo-email-field").hidden = !showEmail;
  $("#promo-email").required = showEmail;
  $("#promo-email").disabled = !showEmail;
}

async function startAdmin() {
  const title = $("#admin-gate-title");
  const message = $("#admin-gate-msg");
  const reload = $("#admin-reload-page");
  const timeout = setTimeout(() => {
    message.textContent = "A verificação está demorando. Confira a conexão ou recarregue a página.";
    reload.hidden = false;
  }, 9000);
  try {
    ({
      checkIsAdmin, deletePromotion, formatFirebaseError, getAllAppointments,
      getAllPlanRequests, getAllPromotions, loadCatalogFromFirestore, logout,
      onAuthChange, saveCatalogItem, savePromotion, saveShopSettings,
      seedCatalogFromLocal, updateAppointmentStatus, updatePlanRequestStatus,
    } = await import("./castellari-firebase.js?v=12"));
  } catch (_) {
    clearTimeout(timeout);
    title.textContent = "Painel temporariamente indisponível";
    message.textContent = "Confira sua conexão e recarregue a página para tentar novamente.";
    reload.hidden = false;
    return;
  }

  initAdminTabs();
  syncPromotionTarget();
  $("#promo-target").addEventListener("change", syncPromotionTarget);
  $("#admin-service-search").addEventListener("input", filterServices);
  $$("[data-agenda-view]").forEach((button) => {
    button.addEventListener("click", () => selectAgendaView(button.dataset.agendaView));
  });
  $("#admin-status-filter").addEventListener("change", renderAgenda);
  $$("[data-admin-retry]").forEach((btn) => {
    btn.addEventListener("click", () => loadSection(btn.dataset.adminRetry === "profile" ? "catalog" : btn.dataset.adminRetry));
  });

  ["#admin-logout-btn", "#admin-logout-gate"].forEach((selector) => {
    const button = $(selector);
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await logout();
      } catch (error) {
        if (adminUnlocked) showFeedback($("#admin-session-feedback"), formatFirebaseError(error), true);
        else $("#admin-gate-msg").textContent = formatFirebaseError(error);
      } finally {
        button.disabled = false;
      }
    });
  });

  $("#seed-catalog-btn").addEventListener("click", async (event) => {
    if (listingLoads.has("catalog") || !window.confirm("Importar o catálogo padrão pode substituir preços, vagas e horários já configurados. Continuar?")) return;
    const defaults = window.CastellariData;
    if (!defaults?.SERVICES?.length || !defaults?.PLANS?.length || !defaults?.BARBERS?.length) {
      showFeedback($("#settings-feedback"), "O catálogo inicial não carregou. Reabra a página antes de tentar importar.", true);
      return;
    }
    await runAction([event.currentTarget], $("#settings-feedback"),
      () => seedCatalogFromLocal(defaults),
      () => loadSection("catalog", "Catálogo inicial importado."));
  });

  $("#promo-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const title = $("#promo-title").value.trim();
    const description = $("#promo-desc").value.trim();
    if (!title || !description) {
      showFeedback($("#promo-feedback"), "Preencha o título e a descrição da promoção.", true);
      return;
    }
    const target = $("#promo-target").value;
    await runAction([form.querySelector('button[type="submit"]')], $("#promo-feedback"),
      () => savePromotion({
        title,
        description,
        code: $("#promo-code").value.trim().toUpperCase(),
        target,
        targetEmail: target === "email" ? $("#promo-email").value.trim().toLowerCase() : "",
        active: true,
      }),
      () => {
        form.reset();
        syncPromotionTarget();
        return loadSection("promos", "Promoção salva.");
      });
  });

  $("#shop-settings-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const feedback = $("#settings-feedback");
    const name = $("#shop-name").value.trim();
    const unit = $("#shop-unit").value.trim();
    const openDays = $$('[name="shop-open-day"]:checked').map((input) => Number(input.value));
    const openingTime = $("#shop-opening-time").value;
    const closingTime = $("#shop-closing-time").value;
    if (!name || !unit || !openDays.length) {
      showFeedback(feedback, "Preencha o nome, a região e pelo menos um dia de atendimento.", true);
      return;
    }
    if (!openingTime || !closingTime || closingTime <= openingTime) {
      showFeedback(feedback, "O fechamento precisa ser depois da abertura.", true);
      return;
    }
    const weekdayNames = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
    const days = openDays.length === 6 && !openDays.includes(0)
      ? "Segunda a sábado"
      : openDays.map((day) => weekdayNames[day]).join(", ");
    const formatHour = (value) => value.replace(":", "h");
    await runAction([form.querySelector('button[type="submit"]')], feedback,
      () => saveShopSettings({
        name,
        unit,
        days,
        hours: `${formatHour(openingTime)} às ${formatHour(closingTime)}`,
        openingTime,
        closingTime,
        openDays,
      }),
      () => showFeedback(feedback, "Informações salvas. A agenda atualiza nas próximas visitas."));
  });

  let currentUser = null;
  const verifyAccess = async (user) => {
    const version = ++sessionVersion;
    listingLoads = new Map();
    adminUnlocked = false;
    agendaRecords = null;
    agendaUpdating = false;
    planRequestsUpdating = false;
    const gate = $("#admin-gate");
    const panel = $("#admin-panel");
    const gateTitle = $("#admin-gate-title");
    const gateMsg = $("#admin-gate-msg");
    const gateActions = $("#admin-gate-actions");
    const uidBox = $("#admin-uid-box");
    const retry = $("#admin-retry-access");
    gate.hidden = false;
    panel.hidden = true;
    gateActions.hidden = true;
    uidBox.hidden = true;
    retry.hidden = true;
    $("#admin-uid-value").textContent = "";
    $("#admin-identity").textContent = "";
    selectAgendaView("today");
    $$("[data-agenda-count]").forEach((count) => { count.textContent = ""; });
    $("#admin-service-search").value = "";
    $("#admin-services-no-results").hidden = true;
    $("#promo-form").reset();
    syncPromotionTarget();
    Object.values(sections).forEach(({ roots }) => roots.forEach((selector) => {
      $(selector).replaceChildren();
      $(selector).removeAttribute("aria-busy");
    }));
    showFeedback($("#admin-session-feedback"), "");

    if (!user) {
      gateTitle.textContent = "Entre para continuar";
      gateActions.hidden = false;
      gateMsg.textContent = "Use a conta autorizada pela barbearia para acessar o painel.";
      return;
    }

    gateTitle.textContent = "Verificando acesso";
    gateMsg.textContent = "Aguarde enquanto confirmamos sua conta.";
    let adminDoc;
    try {
      adminDoc = await checkIsAdmin(user.uid, { strict: true });
    } catch (error) {
      if (version !== sessionVersion) return;
      gateTitle.textContent = "Não foi possível verificar o acesso";
      gateMsg.textContent = formatFirebaseError(error);
      retry.hidden = false;
      return;
    }

    if (version !== sessionVersion) return;
    if (!adminDoc) {
      gateTitle.textContent = "Acesso ao painel não liberado";
      uidBox.hidden = false;
      gateMsg.textContent = "Esta conta ainda não tem autorização. Se você administra a barbearia, use o código abaixo para pedir acesso.";
      $("#admin-uid-value").textContent = user.uid;
      return;
    }

    gate.hidden = true;
    panel.hidden = false;
    adminUnlocked = true;
    const identity = adminDoc.name || user.displayName || user.email || "Administrador";
    $("#admin-identity").textContent = `Conectado como ${identity}${user.email && user.email !== identity ? ` · ${user.email}` : ""}`;
    await Promise.all(Object.keys(sections).map((name) => loadSection(name)));
  };

  $("#admin-retry-access").addEventListener("click", () => verifyAccess(currentUser));
  onAuthChange((user) => {
    clearTimeout(timeout);
    reload.hidden = true;
    currentUser = user;
    return verifyAccess(user);
  });
}

startAdmin();
