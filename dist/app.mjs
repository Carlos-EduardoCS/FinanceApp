import * as M from "./model.mjs";
import { FinanceClient, parseAccessToken } from "./client.mjs";
import { icon, hydrateIcons } from "./icons.mjs";
import { createTransitionController, waitForSummaryLoader } from "./motion.mjs";
import { enhanceFields } from "./fields.mjs";
import { IdleLockController, IDLE_TIMEOUT_MS } from "./idle.mjs";

const $ = (id) => document.getElementById(id);
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const money = (cents) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const dateLabel = (iso) =>
  new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" }).format(
    new Date(iso + "T12:00:00"),
  );

const fold = (s) =>
  String(s)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR");
const client = new FinanceClient();
const isStaticPreview =
  ["127.0.0.1", "localhost"].includes(location.hostname) &&
  location.pathname.endsWith("/dist/index.html");
const routeNames = {
  resumo: "Resumo",
  movimentacoes: "Movimentações",
  categorias: "Categorias",
  recorrentes: "Contas recorrentes",
  perfil: "Meu perfil",
};

const view = {
  page: new URLSearchParams(location.search).get("aba") || "resumo",
  month: today().slice(0, 7),
  search: "",
  type: "all",
  category: "all",
  status: "all",
  categorySearch: "",
  categoryType: "all",
  recurringSearch: "",
  recurringStatus: "all",
  pagination: 1,
};

if (!routeNames[view.page]) view.page = "resumo";
function resetProfileView() {
  Object.assign(view, {
    month: today().slice(0, 7),
    search: "",
    type: "all",
    category: "all",
    status: "all",
    categorySearch: "",
    categoryType: "all",
    recurringSearch: "",
    recurringStatus: "all",
    pagination: 1,
  });
  profileDirty = false;
  pendingAvatar = null;
  lastAutoDate = today();
}

let modalOperation = null,
  pendingAvatar = null,
  profileDirty = false,
  lastAutoDate = today();
let authMode = "signin",
  welcomeStep = "intro",
  legacyProfiles = [],
  initializing = true,
  authEpoch = 0;
const main = $("main-content"),
  modal = $("modal");
const pageMotion = createTransitionController(),
  welcomeMotion = createTransitionController();
let lockAccount = null,
  activityChannel = null;
const idleLock = new IdleLockController({
  touch: () => client.recordActivity(),
  onLock: () => lockApp(),
  broadcast: (message) => activityChannel?.postMessage(message),
});

try {
  activityChannel = new BroadcastChannel("finance-session-activity");
  activityChannel.onmessage = (event) => idleLock.receive(event.data);
} catch {
  /* Per-tab locking remains available without BroadcastChannel. */
}

let pendingPage = null,
  pageRequest = 0;
hydrateIcons();
enhanceFields();

function toast(message, type = "success") {
  if (lockAccount) return;
  const div = document.createElement("div");
  div.className = `toast ${type}`;
  div.setAttribute("role", type === "error" ? "alert" : "status");
  div.textContent = message;
  $("toast-container").append(div);
  setTimeout(() => div.remove(), 6000);
}
function greeting() {
  const h = new Date().getHours();
  return `${h >= 5 && h < 12 ? "Bom dia" : h >= 12 && h < 18 ? "Boa tarde" : "Boa noite"}, ${client.profile.displayName}!`;
}
function empty(title, subtitle, action = null) {
  return `<div class="empty-state"><span class="empty-icon">${icon("wallet")}</span><h3>${esc(title)}</h3><p>${esc(subtitle)}</p>${action ? `<button class="secondary-button" data-action="${esc(action)}">${icon("plus")} Começar agora</button>` : ""}</div>`;
}
function actionButton(action, label, id = null, symbol = "edit", extra = "") {
  return `<button class="icon-button ${extra}" data-action="${action}"${id ? ` data-id="${esc(id)}"` : ""} aria-label="${esc(label)}" title="${esc(label)}">${icon(symbol)}</button>`;
}
function category(id) {
  return client.profile.categories.find((c) => c.id === id);
}
function avatar(profile, extra = "") {
  return `<span class="avatar ${extra}">${
    profile.avatar
      ? `<img src="${esc(profile.avatar)}" alt="" width="48" height="48">`
      : esc(
          profile.displayName
            .split(" ")
            .slice(0, 2)
            .map((s) => s[0])
            .join("")
            .toUpperCase(),
        )
  }</span>`;
}
function categoryName(id) {
  return category(id)?.name || "Sem categoria";
}
function monthLabel() {
  return new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" }).format(
    new Date(view.month + "-15T12:00:00"),
  );
}
function monthPicker() {
  return `<label class="month-picker">${icon("calendar")}<span class="sr-only">Mês selecionado</span><input id="month-select" type="month" min="1900-01" max="9999-12" value="${esc(view.month)}" aria-label="Mês selecionado"></label>`;
}
function header(title, subtitle, action, label) {
  return `<header class="page-header"><div><h1 class="page-title" id="page-title" tabindex="-1">${esc(title)}</h1><p class="page-subtitle">${esc(subtitle)}</p></div><div class="header-actions">${view.page !== "perfil" ? monthPicker() : ""}${action ? `<button class="${view.page === "perfil" ? "secondary-button" : "primary-button"}" data-action="${action}">${icon(view.page === "perfil" ? "download" : "plus")}${esc(label)}</button>` : ""}</div></header>`;
}
function stats(items) {
  return `<div class="summary-grid">${items.map((item) => `<article class="stat-card"><span class="stat-icon ${item.color}">${icon(item.icon)}</span><div class="stat-copy"><p class="stat-label">${esc(item.label)}</p><p class="stat-value ${item.color}">${item.raw ? esc(item.value) : esc(money(item.value))}</p>${item.note ? `<small>${esc(item.note)}</small>` : ""}</div></article>`).join("")}</div>`;
}
function monthlyStats() {
  const s = M.getMonthSummary(client.profile, view.month);
  return stats([
    {
      label: "Entradas recebidas",
      value: s.income,
      color: "income",
      icon: "up",
      note: "Salário + outras entradas",
    },
    {
      label: "Despesas pagas",
      value: s.expense,
      color: "expense",
      icon: "down",
      note: "Gastos já pagos",
    },
    {
      label: "Saldo do mês",
      value: s.balance,
      color: s.balance < 0 ? "expense" : "gold",
      icon: "wallet",
      note: "Entradas menos despesas",
    },
  ]);
}
function statusPill(tx) {
  return `<span class="status-pill ${tx.status}">${tx.status === "pending" ? "Pendente" : tx.type === "income" ? "Recebido" : "Pago"}</span>`;
}
function transactionRows(rows, actions = true) {
  return rows
    .map(
      (tx) =>
        `<tr><td><strong>${esc(tx.description)}</strong>${tx.recurrenceId ? "<small>Recorrente</small>" : ""}</td><td><span class="color-dot" style="--category-color:${category(tx.categoryId)?.color || "#969BA1"}"></span>${esc(categoryName(tx.categoryId))}</td><td><time datetime="${esc(tx.date)}">${dateLabel(tx.date)}</time></td><td class="${tx.type === "income" ? "income" : "expense"}">${tx.type === "income" ? "+" : "−"} ${money(tx.amount)}</td><td>${statusPill(tx)}</td>${actions ? `<td><div class="table-actions">${tx.status === "pending" ? actionButton("pay", tx.type === "income" ? "Marcar como recebido" : "Marcar como pago", tx.id, "check") : ""}${actionButton("edit-transaction", "Editar " + tx.description, tx.id)}${actionButton("delete-transaction", "Excluir " + tx.description, tx.id, "trash", "danger")}</div></td>` : ""}</tr>`,
    )
    .join("");
}
function transactionTable(rows, actions = true) {
  return `<div class="table-scroll"><table class="data-table"><caption class="sr-only">Movimentações de ${esc(monthLabel())}</caption><thead><tr><th>Descrição</th><th>Categoria</th><th>Data</th><th>Valor</th><th>Status</th>${actions ? "<th>Ações</th>" : ""}</tr></thead><tbody>${transactionRows(rows, actions)}</tbody></table></div>`;
}
function sortedTransactions() {
  return client.profile.transactions
    .map((tx, index) => ({ ...tx, index }))
    .filter((tx) => tx.date.slice(0, 7) === view.month)
    .sort((a, b) => b.date.localeCompare(a.date) || b.index - a.index);
}
function chart() {
  const categories = M.getCategoryTotals(client.profile, view.month);
  if (!categories.length)
    return empty("Seu gráfico começa aqui", "Os gastos pagos aparecerão por categoria.");
  const total = categories.reduce((s, c) => s + c.amount, 0);
  let cursor = 0;
  const stops = categories
    .map((c) => {
      const start = cursor;
      cursor += (c.amount / total) * 100;
      return `${c.color} ${start}% ${cursor}%`;
    })
    .join(",");
  return `<div class="category-chart"><div class="donut" role="img" aria-label="Gastos pagos por categoria: ${esc(money(total))}" style="background:conic-gradient(${stops})"><div class="donut-center"><strong>${money(total)}</strong><span>Total de gastos</span></div></div><div class="chart-legend">${categories.map((c) => `<div class="legend-row"><span class="color-dot" style="--category-color:${c.color}"></span><span>${esc(c.name)}</span><strong>${money(c.amount)}</strong></div>`).join("")}</div></div>`;
}
function dashboard() {
  const all = sortedTransactions(),
    pending = all
      .filter((tx) => tx.type === "expense" && tx.status === "pending")
      .sort((a, b) => a.date.localeCompare(b.date));
  return (
    header(
      greeting(),
      "Suas entradas e despesas, com as contas feitas automaticamente.",
      "new-transaction",
      "Adicionar movimentação",
    ) +
    monthlyStats() +
    `<div class="dashboard-grid"><section class="card"><div class="card-header"><h2 class="card-title">${icon("chart")} Gastos por categoria</h2></div>${chart()}</section><section class="card"><div class="card-header"><h2 class="card-title">${icon("clock")} Próximas contas</h2>${pending.length ? `<span class="status-pill pending">${pending.length} pendente${pending.length === 1 ? "" : "s"}</span>` : ""}</div>${
      pending.length
        ? `<div class="upcoming-list">${pending
            .slice(0, 4)
            .map(
              (tx) =>
                `<div class="upcoming-item"><span class="stat-icon gold">${icon("calendar")}</span><div><strong>${esc(tx.description)}</strong><small class="${tx.date < today() ? "expense" : ""}">${dateLabel(tx.date)}${tx.date < today() ? " · Vencida" : ""}</small></div><span class="expense">${money(tx.amount)}</span>${actionButton("pay", "Marcar " + tx.description + " como paga", tx.id, "check")}</div>`,
            )
            .join(
              "",
            )}</div><button class="text-button" data-action="view-pending">Ver contas pendentes ${icon("arrow")}</button>`
        : empty("Tudo em dia", "Suas contas pendentes aparecerão aqui.")
    }</section></div><section class="card table-card"><div class="card-header"><h2 class="card-title">${icon("list")} Últimas movimentações</h2><button class="text-button" data-page="movimentacoes">Ver todas ${icon("arrow")}</button></div>${all.length ? transactionTable(all.slice(0, 5), false) : empty("Comece pelas suas entradas", "Use Adicionar movimentação para registrar suas entradas e despesas.")}</section>`
  );
}
function option(value, label, current) {
  return `<option value="${esc(value)}"${value === current ? " selected" : ""}>${esc(label)}</option>`;
}
function searchField(id, value, placeholder) {
  return `<label class="search-field">${icon("search")}<span class="sr-only">${esc(placeholder)}</span><input type="search" id="${id}" value="${esc(value)}" placeholder="${esc(placeholder)}" autocomplete="off"></label>`;
}
function movements() {
  const filtered = sortedTransactions().filter(
    (tx) =>
      (view.type === "all" || tx.type === view.type) &&
      (view.category === "all" || tx.categoryId === view.category) &&
      (view.status === "all" || tx.status === view.status) &&
      fold(tx.description + " " + categoryName(tx.categoryId)).includes(fold(view.search)),
  );
  const pages = Math.max(1, Math.ceil(filtered.length / 10));
  view.pagination = Math.min(view.pagination, pages);
  const rows = filtered.slice((view.pagination - 1) * 10, view.pagination * 10);
  return (
    header(
      "Movimentações",
      "Veja e organize suas receitas e despesas.",
      "new-transaction",
      "Adicionar movimentação",
    ) +
    monthlyStats() +
    `<div class="toolbar">${searchField("movement-search", view.search, "Buscar movimentação")}<label class="filter-field"><span class="sr-only">Tipo</span><select id="movement-type">${option("all", "Tipo: Todos", view.type)}${option("income", "Receitas", view.type)}${option("expense", "Despesas", view.type)}</select></label><label class="filter-field"><span class="sr-only">Categoria</span><select id="movement-category">${option("all", "Categoria: Todas", view.category)}${client.profile.categories.map((c) => option(c.id, c.name, view.category)).join("")}</select></label><label class="filter-field"><span class="sr-only">Status</span><select id="movement-status">${option("all", "Status: Todos", view.status)}${option("paid", "Pagos / recebidos", view.status)}${option("pending", "Pendentes", view.status)}</select></label></div><section class="card table-card"><div class="card-header"><h2 class="card-title">${icon("list")} Histórico do mês</h2><button class="text-button" data-action="export-csv">${icon("download")} Exportar CSV</button></div>${rows.length ? transactionTable(rows) : empty(filtered.length ? "Sem resultados" : "Nenhuma movimentação encontrada", "Adicione um lançamento ou ajuste os filtros.", "new-transaction")}<div class="table-footer"><span>${filtered.length} ${filtered.length === 1 ? "movimentação" : "movimentações"}</span><div class="table-actions"><button class="icon-button" data-action="previous-page" aria-label="Página anterior"${view.pagination === 1 ? " disabled" : ""}>‹</button><span>Página ${view.pagination} de ${pages}</span><button class="icon-button" data-action="next-page" aria-label="Próxima página"${view.pagination === pages ? " disabled" : ""}>›</button></div></div></section>`
  );
}

function categoryIcon(c) {
  const n = fold(c.name);
  return n.includes("morad")
    ? "home"
    : n.includes("alimenta")
      ? "bag"
      : n.includes("transporte")
        ? "bus"
        : n.includes("lazer")
          ? "game"
          : c.type === "income"
            ? "wallet"
            : "tag";
}
function categoriesPage() {
  const rows = client.profile.categories.filter(
    (c) =>
      (view.categoryType === "all" || c.type === view.categoryType) &&
      fold(c.name).includes(fold(view.categorySearch)),
  );
  return (
    header(
      "Categorias",
      "Organize seus gastos e receitas do seu jeito.",
      "new-category",
      "Nova categoria",
    ) +
    `<div class="toolbar">${searchField("category-search", view.categorySearch, "Buscar categoria")}<div class="segmented" role="group" aria-label="Tipos de categoria">${[
      ["all", "Todas"],
      ["expense", "Despesas"],
      ["income", "Receitas"],
    ]
      .map(
        ([key, label]) =>
          `<button class="segment ${view.categoryType === key ? "active" : ""}" data-action="category-type" data-value="${key}" aria-pressed="${view.categoryType === key}">${label}</button>`,
      )
      .join("")}</div><span>${rows.length} categoria${rows.length === 1 ? "" : "s"}</span></div>${
      rows.length
        ? `<div class="category-grid">${rows
            .map((c) => {
              const tx = client.profile.transactions.filter(
                  (t) =>
                    t.categoryId === c.id &&
                    t.date.slice(0, 7) === view.month &&
                    t.status === "paid",
                ),
                amount = tx.reduce((s, t) => s + t.amount, 0);
              return `<article class="card category-card"><div class="category-top"><span class="category-icon" style="--category-color:${c.color}">${icon(categoryIcon(c))}</span><h2>${esc(c.name)}</h2><span class="type-badge ${c.type}">${c.type === "income" ? "Receita" : "Despesa"}</span></div><p>${c.type === "income" ? "Recebido" : "Gasto"} no mês</p><strong class="category-amount ${c.type === "income" ? "income" : ""}">${money(amount)}</strong><p class="category-count">${tx.length} ${tx.length === 1 ? "movimentação" : "movimentações"}</p><div class="category-card-actions"><button class="text-button" data-action="edit-category" data-id="${c.id}">${icon("edit")} Editar</button>${actionButton("delete-category", "Excluir categoria " + c.name, c.id, "trash", "danger")}</div></article>`;
            })
            .join("")}</div>`
        : empty(
            "Nenhuma categoria encontrada",
            "Crie uma categoria ou ajuste a busca.",
            "new-category",
          )
    }<p class="notice">${icon("info")} Você pode criar categorias com nomes e cores personalizados.</p>`
  );
}
function nextDue(r) {
  if (!r.active) return null;
  const pending = client.profile.transactions
    .filter((tx) => tx.recurrenceId === r.id && tx.status === "pending")
    .sort((a, b) => a.date.localeCompare(b.date));
  if (pending.length) return pending[0].date;
  let month = today().slice(0, 7);
  for (let n = 0; n < 24; n++) {
    const [year, m] = month.split("-").map(Number),
      day = Math.min(r.day, new Date(year, m, 0).getDate()),
      date = `${month}-${String(day).padStart(2, "0")}`;
    if (
      month >= r.startMonth &&
      !r.skipMonths.includes(month) &&
      date >= today() &&
      !client.profile.transactions.some((tx) => tx.recurrenceId === r.id && tx.occurrence === month)
    )
      return date;
    const next = new Date(year, m, 15);
    month = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}`;
  }
  return null;
}
function recurringPage() {
  const p = client.profile,
    active = p.recurrences.filter((r) => r.active),
    planned = active
      .filter(
        (r) =>
          r.type === "expense" && r.startMonth <= view.month && !r.skipMonths.includes(view.month),
      )
      .reduce((s, r) => s + r.amount, 0),
    pending = p.transactions
      .filter(
        (tx) =>
          tx.type === "expense" &&
          tx.recurrenceId &&
          tx.status === "pending" &&
          tx.date.slice(0, 7) === view.month,
      )
      .reduce((s, tx) => s + tx.amount, 0);
  const rows = p.recurrences.filter(
    (r) =>
      fold(r.description + " " + categoryName(r.categoryId)).includes(fold(view.recurringSearch)) &&
      (view.recurringStatus === "all" ||
        (view.recurringStatus === "active" ? r.active : !r.active)),
  );
  return (
    header(
      "Contas recorrentes",
      "Organize as receitas e despesas que se repetem todo mês.",
      "new-recurrence",
      "Nova conta",
    ) +
    stats([
      { label: "Contas ativas", value: active.length, color: "gold", icon: "calendar", raw: true },
      { label: "Despesas previstas no mês", value: planned, color: "expense", icon: "wallet" },
      { label: "Despesas pendentes no mês", value: pending, color: "gold", icon: "clock" },
    ]) +
    `<div class="toolbar">${searchField("recurring-search", view.recurringSearch, "Buscar conta")}<label class="filter-field"><span class="sr-only">Status das recorrências</span><select id="recurring-status">${option("all", "Status: Todas", view.recurringStatus)}${option("active", "Ativas", view.recurringStatus)}${option("paused", "Pausadas", view.recurringStatus)}</select></label></div><section class="card table-card"><div class="card-header"><h2 class="card-title">${icon("calendar")} Minhas recorrências</h2></div>${
      rows.length
        ? `<div class="table-scroll"><table class="data-table"><caption class="sr-only">Contas recorrentes do seu perfil</caption><thead><tr><th>Descrição</th><th>Categoria</th><th>Valor</th><th>Frequência</th><th>Próximo vencimento</th><th>Status</th><th>Ações</th></tr></thead><tbody>${rows
            .map((r) => {
              const due = nextDue(r);
              return `<tr><td><strong>${esc(r.description)}</strong><small>${r.type === "income" ? "Receita" : "Despesa"}</small></td><td><span class="color-dot" style="--category-color:${category(r.categoryId)?.color || "#969BA1"}"></span>${esc(categoryName(r.categoryId))}</td><td class="${r.type === "income" ? "income" : "expense"}">${money(r.amount)}</td><td>Mensal · dia ${r.day}</td><td class="${due && due < today() ? "expense" : ""}">${due ? dateLabel(due) : "—"}</td><td><span class="status-pill ${r.active ? "paid" : "pending"}">${r.active ? "Ativa" : "Pausada"}</span></td><td><div class="table-actions">${actionButton("edit-recurrence", "Editar " + r.description, r.id)}${actionButton("toggle-recurrence", r.active ? "Pausar " + r.description : "Retomar " + r.description, r.id, r.active ? "pause" : "play")}${actionButton("delete-recurrence", "Excluir recorrência " + r.description, r.id, "trash", "danger")}</div></td></tr>`;
            })
            .join(
              "",
            )}</tbody></table></div><div class="table-footer">${rows.length} conta${rows.length === 1 ? "" : "s"} recorrente${rows.length === 1 ? "" : "s"}</div>`
        : empty(
            "Simplifique os próximos meses",
            "Cadastre uma conta que se repete todo mês.",
            "new-recurrence",
          )
    }</section><p class="notice recurring-note">${icon("clock")} Os lançamentos ficam previstos até você confirmar o pagamento ou o recebimento. Em meses mais curtos, usamos o último dia disponível.</p>`
  );
}
function profilePage() {
  const p = client.profile;
  pendingAvatar = p.avatar;
  profileDirty = false;
  return (
    header(
      "Meu perfil",
      "Personalize sua conta e suas preferências.",
      "export-backup",
      "Exportar backup",
    ) +
    `<div class="profile-grid"><section class="card profile-card"><div class="card-header"><h2 class="card-title">${icon("person")} Dados pessoais</h2></div><div class="profile-intro"><span id="profile-avatar-preview">${avatar(p, "preview-avatar")}</span><div><strong>${esc(p.name)}</strong><p>Perfil pessoal</p><button class="secondary-button" data-action="choose-avatar">Alterar foto</button><button class="text-button" data-action="remove-avatar">Remover foto</button></div></div><form id="profile-form" class="profile-fields" data-salary="${M.getDefaultSalary(p)}"><label class="field">Nome completo<input name="name" id="profile-name" value="${esc(p.name)}" maxlength="80" autocomplete="name" required></label><label class="field">Nome para a saudação<input name="displayName" id="profile-display-name" value="${esc(p.displayName)}" maxlength="80" required><small class="input-help">É assim que seu nome aparecerá no início.</small></label><label class="field">Salário padrão (R$)<input name="salary" id="profile-salary" type="text" inputmode="decimal" maxlength="18" autocomplete="off" value="${(M.getDefaultSalary(p) / 100).toFixed(2).replace(".", ",")}" aria-describedby="profile-salary-help" required><small id="profile-salary-help" class="input-help">Corrige o salário deste mês sem duplicar entradas. Meses anteriores permanecem iguais. Use 0 se não houver salário.</small></label><label class="field">E-mail da conta<input type="email" value="${esc(client.user?.email || "")}" autocomplete="off" readonly aria-readonly="true"><small class="input-help">Use este e-mail e sua senha para acessar em qualquer aparelho.</small></label><label class="field">Aparência<select name="theme" id="profile-theme">${option("dark", "Escuro · preto e dourado", p.theme)}${option("light", "Claro · branco e dourado", p.theme)}</select></label><p class="error-message" id="profile-error" role="alert" hidden></p><div class="form-actions"><button class="primary-button" type="submit">${icon("check")} Salvar alterações</button></div></form></section><section class="card preferences"><div class="card-header"><h2 class="card-title">${icon("sun")} Preferências</h2></div><label class="field">Moeda<input value="Real brasileiro (R$)" readonly aria-readonly="true"></label><label class="field">Idioma<input value="Português (Brasil)" readonly aria-readonly="true"></label><div class="notice">${icon("clock")} <div><strong>Saudação automática</strong><p>Bom dia, boa tarde ou boa noite, conforme o horário do seu dispositivo.</p></div></div><div class="account-session"><p class="input-help">Suas informações ficam salvas na sua conta. Ao voltar, você vai direto para o resumo.</p><button class="secondary-button" data-action="leave">${icon("exit")} Sair da conta</button></div></section><section class="card sync-card full-width"><div class="card-header"><h2 class="card-title">${icon("download")} Seus dados</h2></div><p>Suas alterações são sincronizadas automaticamente. Você também pode guardar uma cópia das suas finanças.</p><div class="backup-actions"><button class="secondary-button" data-action="export-backup">${icon("download")} Exportar backup</button><button class="secondary-button" data-action="import-backup">${icon("upload")} Restaurar backup</button><button class="text-button" data-action="refresh">${icon("refresh")} Atualizar agora</button></div><small class="input-help">O backup guarda movimentações, categorias e contas recorrentes. Restaurar um arquivo substitui esses dados na sua conta após sua confirmação.</small></section></div><input id="avatar-file" class="file-input-hidden" type="file" accept="image/png,image/jpeg,image/webp" aria-label="Escolher foto do perfil" hidden>`
  );
}
function renderRoute() {
  if (!client.profile) return;
  if (view.category !== "all" && !category(view.category)) view.category = "all";
  const current = document.activeElement,
    focusId = main.contains(current) ? current.id : null;
  let selection = null;
  try {
    selection = [current.selectionStart, current.selectionEnd];
  } catch {}
  main.innerHTML = {
    resumo: dashboard,
    movimentacoes: movements,
    categorias: categoriesPage,
    recorrentes: recurringPage,
    perfil: profilePage,
  }[view.page]();
  enhanceFields(main);
  if (focusId) {
    const next = $(focusId);
    if (next) {
      next.focus({ preventScroll: true });
      if (selection && typeof next.setSelectionRange === "function") {
        try {
          next.setSelectionRange(...selection);
        } catch {}
      }
    }
  }
}
function updateShell(force = false) {
  if (!client.profile || $("app-shell").hidden) return;
  document.body.dataset.theme = client.profile.theme;
  $("profile-pill").innerHTML =
    avatar(client.profile) +
    `<span class="profile-caption"><strong>${esc(client.profile.displayName)}</strong><small>Meu perfil</small></span>`;
  for (const b of document.querySelectorAll("[data-page]")) {
    if (b.classList.contains("nav-button")) {
      b.classList.toggle("active", b.dataset.page === view.page);
      b.setAttribute("aria-current", b.dataset.page === view.page ? "page" : "false");
    }
  }
  if (force || view.page !== "perfil" || !profileDirty) renderRoute();
}
function applyPage(page) {
  view.page = page;
  view.pagination = 1;
  profileDirty = false;
  const url = new URL(location.href);
  url.searchParams.set("aba", page);
  history.replaceState(null, "", url.pathname + url.search + url.hash);
  updateShell(true);
}
function syncMainInteraction() {
  main.inert = $("sidebar").classList.contains("open") || pageMotion.active;
}
function setPage(page, animate = true) {
  if (!routeNames[page] || !client.profile) return Promise.resolve();
  closeSidebar();
  if (!animate) {
    pageRequest++;
    pageMotion.cancel();
    pendingPage = null;
    applyPage(page);
    syncMainInteraction();
    return Promise.resolve();
  }
  if (page === view.page && !pendingPage) return Promise.resolve();
  const request = ++pageRequest;
  pendingPage = page;
  return pageMotion
    .run(
      main,
      () => applyPage(page),
      () => main,
    )
    .then((completed) => {
      if (request !== pageRequest) return;
      syncMainInteraction();
      if (completed) {
        pendingPage = null;
        if (!$("sidebar").classList.contains("open"))
          $("page-title")?.focus({ preventScroll: true });
      }
    })
    .catch((error) => {
      if (request !== pageRequest) return;
      pendingPage = null;
      syncMainInteraction();
      toast(error.message || "Não foi possível abrir a aba.", "error");
    });
}
function closeSidebar() {
  const wasOpen = $("sidebar").classList.contains("open");
  $("sidebar").classList.remove("open");
  $("sidebar-backdrop").hidden = true;
  $("mobile-menu").setAttribute("aria-expanded", "false");
  document.body.classList.remove("sidebar-open");
  syncMainInteraction();
  if (wasOpen) $("mobile-menu").focus({ preventScroll: true });
}
function syncStatus(status) {
  const labels = {
    idle: "Pronto para começar",
    saving: "Salvando…",
    saved: "Sincronizado",
    error: "Sem sincronização",
  };
  const node = $("sync-status");
  node.className = `sync-status ${status}`;
  node.textContent = labels[status] || labels.idle;
}
client.addEventListener("change", () => updateShell());
client.addEventListener("status", (e) => syncStatus(e.detail));

function showModal(title, body, footer = "") {
  if (!client.profile || lockAccount) return;
  modal.innerHTML = `<div class="modal-header"><h2 id="modal-title">${esc(title)}</h2><button type="button" class="icon-button modal-close" data-close-modal aria-label="Fechar janela">${icon("close")}</button></div><div class="modal-body">${body}</div>${footer ? `<div class="modal-footer">${footer}</div>` : ""}`;
  enhanceFields(modal);
  modal.showModal();
  modal.querySelector("input:not([type=hidden]),select")?.focus();
}
function formFooter(label = "Salvar") {
  return `<p id="modal-error" class="error-message full-width" role="alert" hidden></p><div class="form-actions full-width"><button type="button" class="secondary-button" data-close-modal>Cancelar</button><button class="primary-button" type="submit">${icon("check")} ${label}</button></div>`;
}
const incomePresets = {
  salary: { name: "Salário", color: "#78A78D" },
  other: { name: "Outras entradas", color: "#8595AA" },
};
function incomeCategory(key) {
  const preset = incomePresets[key];
  return (
    client.profile.categories.find((c) => c.type === "income" && fold(c.name) === fold(preset.name))
      ?.id || "new-income:" + key
  );
}
function categoryOptions(type, selected, allowIncomeCreation = false) {
  let options = client.profile.categories
    .filter((c) => c.type === type)
    .map((c) => option(c.id, c.name, selected))
    .join("");
  if (type === "income" && allowIncomeCreation) {
    for (const [key, preset] of Object.entries(incomePresets)) {
      const value = incomeCategory(key);
      if (value.startsWith("new-income:")) options += option(value, preset.name, selected);
    }
  }
  return options;
}
function typeField(type) {
  return `<label class="field">Tipo<select name="type" id="entry-type">${option("expense", "Despesa", type)}${option("income", "Receita", type)}</select></label>`;
}
function valueField(amount) {
  return `<label class="field">Valor (R$)<input name="amount" id="entry-amount" inputmode="decimal" placeholder="0,00" value="${amount ? (amount / 100).toFixed(2).replace(".", ",") : ""}" required autocomplete="off" maxlength="18"></label>`;
}
function parseMoney(raw, allowZero = false) {
  const value = String(raw).replace(/R\$|\s/g, "");
  const clean = value.includes(",") ? value.replace(/\./g, "").replace(",", ".") : value;
  if (!/^\d+(?:\.\d{1,2})?$/.test(clean))
    throw new Error("Informe um valor como 150,00, sem sinal negativo.");
  const [whole, decimal = ""] = clean.split(".");
  const cents = Number(whole) * 100 + Number(decimal.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents < 0 || (!allowZero && cents === 0))
    throw new Error(
      allowZero
        ? "Informe um salário válido, a partir de zero."
        : "O valor deve ser maior que zero.",
    );
  return cents;
}
function transactionModal(id = null, preset = null) {
  const tx = id ? client.profile.transactions.find((t) => t.id === id) : null;
  if (id && !tx) return;
  const type = tx?.type || preset?.type || "expense",
    selected =
      tx?.categoryId || (preset?.incomeCategory ? incomeCategory(preset.incomeCategory) : null);
  const fallbackDate = view.month === today().slice(0, 7) ? today() : view.month + "-01";
  showModal(
    tx ? "Editar movimentação" : preset?.title || "Adicionar movimentação",
    `<form id="transaction-form" data-id="${esc(id || "")}" class="form-grid"><label class="field full-width">Descrição<input name="description" id="entry-description" value="${esc(tx?.description || preset?.description || "")}" placeholder="${type === "income" ? "Ex.: trabalho extra ou venda" : "Ex.: supermercado"}" maxlength="120" required></label>${typeField(type)}${valueField(tx?.amount)}<label class="field">Data<input name="date" id="entry-date" type="date" min="1900-01-01" max="9999-12-31" value="${tx?.date || fallbackDate}" required></label><label class="field">Categoria<select name="categoryId" id="entry-category" required>${categoryOptions(type, selected, true)}</select></label><label class="field full-width">Status<select name="status" id="entry-status">${option("paid", type === "income" ? "Recebido" : "Pago", tx?.status || "paid")}${option("pending", "Pendente", tx?.status || "paid")}</select></label><p class="input-help full-width">O saldo é atualizado automaticamente ao salvar. Valores pendentes entram no saldo após a confirmação.</p>${tx?.recurrenceId ? '<p class="input-help full-width">Este lançamento pertence a uma recorrência e deve permanecer no mês de origem.</p>' : ""}${formFooter()}</form>`,
  );
}
const colors = [
  "#BAA56A",
  "#809C8F",
  "#8595AA",
  "#AD90B2",
  "#969BA1",
  "#78A78D",
  "#C58A78",
  "#D5B779",
];
function categoryModal(id = null) {
  const c = id ? category(id) : null;
  if (id && !c) return;
  showModal(
    c ? "Editar categoria" : "Nova categoria",
    `<form id="category-form" data-id="${esc(id || "")}" class="form-grid"><label class="field full-width">Nome da categoria<input name="name" id="category-name" maxlength="50" value="${esc(c?.name || "")}" required placeholder="Ex.: saúde"></label>${typeField(c?.type || "expense")}<label class="field">Cor<input type="color" name="color" id="category-color" value="${c?.color || colors[0]}"></label><div class="color-options full-width" role="group" aria-label="Cores sugeridas">${colors.map((color) => `<button type="button" class="color-option" data-action="choose-color" data-color="${color}" style="--category-color:${color}" aria-label="Usar cor ${color}"></button>`).join("")}</div><p class="input-help full-width">Uma categoria em uso pode mudar de nome e cor. Para mudar o tipo ou excluí-la, remova primeiro os vínculos.</p>${formFooter()}</form>`,
  );
}
function recurrenceModal(id = null) {
  const r = id ? client.profile.recurrences.find((r) => r.id === id) : null;
  if (id && !r) return;
  showModal(
    r ? "Editar conta recorrente" : "Nova conta recorrente",
    `<form id="recurrence-form" data-id="${esc(id || "")}" class="form-grid"><label class="field full-width">Descrição<input name="description" id="entry-description" value="${esc(r?.description || "")}" maxlength="120" required placeholder="Ex.: internet"></label>${typeField(r?.type || "expense")}${valueField(r?.amount)}<label class="field">Categoria<select name="categoryId" id="entry-category" required>${categoryOptions(r?.type || "expense", r?.categoryId)}</select></label><label class="field">Dia do mês<input type="number" name="day" min="1" max="31" value="${r?.day || new Date().getDate()}" required></label><label class="field">A partir de<input type="month" name="startMonth" min="1900-01" max="9999-12" value="${r?.startMonth || view.month}" required></label><label class="field">Situação<select name="active">${option("true", "Ativa", String(r?.active ?? true))}${option("false", "Pausada", String(r?.active ?? true))}</select></label><p class="input-help full-width">A frequência é mensal. Os lançamentos são criados como pendentes. Alterações na conta valem para os próximos lançamentos; os já criados são mantidos.</p>${formFooter()}</form>`,
  );
}
function confirmModal(title, description, operation, label = "Excluir") {
  modalOperation = operation;
  showModal(
    title,
    `<form id="confirm-form" class="confirm-dialog"><p>${esc(description)}</p>${formFooter(label)}</form>`,
  );
  if (label === "Excluir")
    modal.querySelector("button[type=submit]").classList.add("danger-button");
}
async function busyForm(form, action, errorId = "modal-error") {
  const buttons = [...form.querySelectorAll("button")],
    close = modal.querySelector("[data-close-modal]");
  buttons.forEach((b) => (b.disabled = true));
  if (modal.open) {
    modal.dataset.busy = "true";
    if (close) close.disabled = true;
  }
  const error = $(errorId);
  if (error) error.hidden = true;
  try {
    return await action();
  } catch (e) {
    if (error) {
      error.textContent = e.message || "Não foi possível salvar.";
      error.hidden = false;
    } else toast(e.message || "Não foi possível salvar.", "error");
    throw e;
  } finally {
    buttons.forEach((b) => (b.disabled = false));
    if (close) close.disabled = false;
    delete modal.dataset.busy;
  }
}
modal.addEventListener("cancel", (event) => {
  if (modal.dataset.busy) event.preventDefault();
});
modal.addEventListener("click", (event) => {
  const b = event.target.closest("button");
  if (!b) return;
  if (b.hasAttribute("data-close-modal") && !modal.dataset.busy) modal.close();
  if (b.dataset.action === "choose-color") {
    $("category-color").value = b.dataset.color;
    for (const n of modal.querySelectorAll(".color-option"))
      n.classList.toggle("selected", n === b);
  }
});
modal.addEventListener("change", (event) => {
  if (event.target.id === "entry-type" && $("entry-category")) {
    $("entry-category").innerHTML = categoryOptions(
      event.target.value,
      null,
      !!$("transaction-form"),
    );
    const paid = $("entry-status")?.querySelector("option[value=paid]");
    if (paid) paid.textContent = event.target.value === "income" ? "Recebido" : "Pago";
  }
});
modal.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  if (!["transaction-form", "category-form", "recurrence-form", "confirm-form"].includes(form.id))
    return;
  const data = Object.fromEntries(new FormData(form));
  try {
    await busyForm(form, async () => {
      const id = form.dataset.id;
      if (form.id === "transaction-form") {
        const payload = { ...data, amount: parseMoney(data.amount) };
        await client.mutate((p) => {
          const key = payload.categoryId?.replace("new-income:", "");
          if (
            payload.type === "income" &&
            payload.categoryId?.startsWith("new-income:") &&
            incomePresets[key]
          ) {
            const preset = incomePresets[key];
            payload.categoryId =
              p.categories.find((c) => c.type === "income" && fold(c.name) === fold(preset.name))
                ?.id || M.addCategory(p, { ...preset, type: "income" }).id;
          }
          return id ? M.updateTransaction(p, id, payload) : M.addTransaction(p, payload);
        });
        toast("Movimentação salva.");
      } else if (form.id === "category-form") {
        await client.mutate((p) => (id ? M.updateCategory(p, id, data) : M.addCategory(p, data)));
        toast("Categoria salva.");
      } else if (form.id === "recurrence-form") {
        const payload = {
          ...data,
          amount: parseMoney(data.amount),
          day: Number(data.day),
          active: data.active === "true",
        };
        await client.mutate((p) =>
          id ? M.updateRecurrence(p, id, payload) : M.addRecurrence(p, payload),
        );
        toast("Conta recorrente salva.");
      } else {
        await modalOperation();
        toast("Alteração concluída.");
      }
      modal.close();
      updateShell(true);
    });
  } catch {}
});

function download(text, name, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
function exportBackup() {
  download(
    M.exportProfile(client.profile),
    `financas-${client.profile.displayName.replace(/[^a-zA-Z0-9_-]/g, "-")}-${today()}.json`,
    "application/json",
  );
}
function exportCsv() {
  const rows = [
    ["Descrição", "Tipo", "Categoria", "Data", "Valor (R$)", "Status"],
    ...sortedTransactions().map((tx) => [
      tx.description,
      tx.type === "income" ? "Receita" : "Despesa",
      categoryName(tx.categoryId),
      tx.date,
      (tx.amount / 100).toFixed(2).replace(".", ","),
      tx.status === "pending" ? "Pendente" : tx.type === "income" ? "Recebido" : "Pago",
    ]),
  ];
  const escapeCsv = (value) => {
    let s = String(value);
    if (/^[=+@\-\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  download(
    "\uFEFF" + rows.map((row) => row.map(escapeCsv).join(";")).join("\r\n"),
    `movimentacoes-${view.month}.csv`,
    "text/csv;charset=utf-8",
  );
}
async function chooseAvatar(file) {
  if (!file || !client.profile) return;
  const epoch = authEpoch,
    accountId = client.user?.id;
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 8 * 1024 * 1024)
    throw new Error("Escolha uma imagem PNG, JPG ou WebP de até 8 MB.");
  const bitmap = await createImageBitmap(file);
  if (epoch !== authEpoch || accountId !== client.user?.id || !client.profile || lockAccount) {
    bitmap.close();
    return;
  }
  const canvas = document.createElement("canvas");
  const ratio = Math.min(1, 384 / Math.max(bitmap.width, bitmap.height));
  canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
  canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  pendingAvatar = canvas.toDataURL("image/webp", 0.85);
  profileDirty = true;
  $("profile-avatar-preview").innerHTML = avatar(
    { ...client.profile, avatar: pendingAvatar },
    "preview-avatar",
  );
}
function showSignedOut() {
  idleLock.stop();
  $("lock-form").reset();
  $("lock-error").hidden = true;
  $("lock-account").textContent = "";
  $("toast-container").replaceChildren();
  $("import-file").value = "";
  authEpoch++;
  pageRequest++;
  pageMotion.cancel();
  pendingPage = null;
  welcomeMotion.cancel();
  resetProfileView();
  modal.close();
  modal.replaceChildren();
  modalOperation = null;
  closeSidebar();
  main.replaceChildren();
  $("profile-pill").replaceChildren();
  $("legacy-profiles").replaceChildren();
  document.body.dataset.theme = "dark";
  $("app-shell").hidden = true;
  $("welcome-transition").hidden = true;
  $("welcome-screen").hidden = false;
  $("auth-form").reset();
  $("welcome-form").reset();
  $("welcome-error").hidden = true;
  $("auth-error").hidden = true;
  $("legacy-error").hidden = true;
  setAuthMode("signin");
  showWelcomeStep("auth", false);
}
async function leaveProfile() {
  lockAccount = null;
  const pending = client.signOut();
  showSignedOut();
  await pending;
}
function lockApp(user = client.user) {
  if (lockAccount || !user) return;
  lockAccount = { id: user.id, email: user.email };
  // signOut clears the client and invalidates queued changes synchronously, even offline.
  const pending = client.signOut();
  showSignedOut();
  $("lock-account").textContent = lockAccount.email;
  $("lock-email").value = lockAccount.email;
  showWelcomeStep("locked", false);
  $("lock-password").focus({ preventScroll: true });
  pending.catch(() => {});
}
async function doAction(button) {
  const { action, id, value } = button.dataset;
  switch (action) {
    case "new-salary":
      transactionModal(null, {
        type: "income",
        description: "Salário",
        incomeCategory: "salary",
        title: "Adicionar salário",
      });
      break;
    case "new-income":
      transactionModal(null, {
        type: "income",
        incomeCategory: "other",
        title: "Adicionar outra entrada",
      });
      break;
    case "new-expense":
      transactionModal(null, { type: "expense", title: "Adicionar despesa" });
      break;
    case "new-transaction":
      transactionModal();
      break;
    case "edit-transaction":
      transactionModal(id);
      break;
    case "delete-transaction": {
      const tx = client.profile.transactions.find((t) => t.id === id);
      if (tx)
        confirmModal(
          "Excluir movimentação?",
          `Excluir “${tx.description}”?${tx.recurrenceId ? " Esta ocorrência não será recriada; os próximos meses continuam na recorrência." : ""}`,
          () => client.mutate((p) => M.deleteTransaction(p, id)),
        );
      break;
    }
    case "pay": {
      const tx = client.profile.transactions.find((t) => t.id === id);
      if (tx) {
        button.disabled = true;
        await client.mutate((p) => M.updateTransaction(p, id, { status: "paid" }));
        toast(tx.type === "income" ? "Recebimento confirmado." : "Pagamento confirmado.");
      }
      break;
    }
    case "view-pending":
      view.status = "pending";
      setPage("movimentacoes");
      break;
    case "previous-page":
      view.pagination--;
      renderRoute();
      break;
    case "next-page":
      view.pagination++;
      renderRoute();
      break;
    case "new-category":
      categoryModal();
      break;
    case "edit-category":
      categoryModal(id);
      break;
    case "delete-category": {
      const c = category(id);
      if (c)
        confirmModal(
          "Excluir categoria?",
          `Excluir “${c.name}”? Categorias vinculadas a lançamentos ou recorrências precisam ser desvinculadas primeiro.`,
          () => client.mutate((p) => M.deleteCategory(p, id)),
        );
      break;
    }
    case "category-type":
      view.categoryType = value;
      renderRoute();
      break;
    case "new-recurrence":
      recurrenceModal();
      break;
    case "edit-recurrence":
      recurrenceModal(id);
      break;
    case "toggle-recurrence":
      button.disabled = true;
      await client.mutate((p) => M.toggleRecurrence(p, id));
      toast("Situação da recorrência atualizada.");
      break;
    case "delete-recurrence": {
      const r = client.profile.recurrences.find((r) => r.id === id);
      if (r)
        confirmModal(
          "Excluir conta recorrente?",
          `Excluir “${r.description}”? Os lançamentos já criados serão mantidos, e os próximos deixarão de ser gerados.`,
          () => client.mutate((p) => M.deleteRecurrence(p, id)),
        );
      break;
    }
    case "export-csv":
      exportCsv();
      break;
    case "export-backup":
      exportBackup();
      break;
    case "import-backup":
      $("import-file").click();
      break;
    case "refresh":
      await client.refresh();
      updateShell();
      toast("Perfil atualizado.");
      break;
    case "choose-avatar":
      $("avatar-file").click();
      break;
    case "remove-avatar":
      pendingAvatar = null;
      profileDirty = true;
      $("profile-avatar-preview").innerHTML = avatar(
        { ...client.profile, avatar: null },
        "preview-avatar",
      );
      break;
    case "leave":
      button.disabled = true;
      try {
        await leaveProfile();
      } finally {
        button.disabled = false;
      }
      break;
  }
}
document.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.page && client.profile) {
    setPage(button.dataset.page);
    return;
  }
  if (button.dataset.action && !modal.contains(button)) {
    doAction(button).catch((error) => {
      toast(error.message || "Não foi possível concluir.", "error");
      button.disabled = false;
    });
  }
});
const fields = {
  "movement-search": "search",
  "movement-type": "type",
  "movement-category": "category",
  "movement-status": "status",
  "category-search": "categorySearch",
  "recurring-search": "recurringSearch",
  "recurring-status": "recurringStatus",
};
main.addEventListener("input", (event) => {
  if (["movement-search", "category-search", "recurring-search"].includes(event.target.id)) {
    view[fields[event.target.id]] = event.target.value;
    view.pagination = 1;
    renderRoute();
  }
  if (event.target.closest("#profile-form")) profileDirty = true;
});
main.addEventListener("change", (event) => {
  if (event.target.id === "month-select" && /^\d{4}-(0[1-9]|1[0-2])$/.test(event.target.value)) {
    view.month = event.target.value;
    view.pagination = 1;
    renderRoute();
  } else if (fields[event.target.id]) {
    view[fields[event.target.id]] = event.target.value;
    view.pagination = 1;
    renderRoute();
  }
  if (event.target.id === "profile-theme") {
    document.body.dataset.theme = event.target.value;
    profileDirty = true;
  }
  if (event.target.id === "avatar-file")
    chooseAvatar(event.target.files[0]).catch((error) => toast(error.message, "error"));
});
main.addEventListener("submit", async (event) => {
  if (event.target.id !== "profile-form") return;
  event.preventDefault();
  const form = event.target,
    data = Object.fromEntries(new FormData(form));
  try {
    await busyForm(
      form,
      async () => {
        const photo = pendingAvatar,
          salary = parseMoney(data.salary, true),
          salaryChanged = salary !== Number(form.dataset.salary);
        await client.mutate((p) => {
          if (salaryChanged) M.setDefaultSalary(p, salary, today());
          p.name = M.normalizeName(data.name);
          p.displayName = M.normalizeName(data.displayName);
          p.theme = data.theme;
          p.avatar = photo;
        });
        profileDirty = false;
        updateShell(true);
        toast("Perfil atualizado.");
      },
      "profile-error",
    );
  } catch {}
});
$("import-file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file || !client.profile) return;
  const epoch = authEpoch,
    accountId = client.user?.id;
  try {
    if (file.size > 12 * 1024 * 1024) throw new Error("O backup deve ter até 12 MB.");
    const content = await file.text();
    if (epoch !== authEpoch || accountId !== client.user?.id || !client.profile || lockAccount)
      return;
    const imported = M.importProfileIntoState({ profiles: [] }, content);
    const replacement = {
      ...client.profile,
      categories: imported.categories,
      transactions: imported.transactions,
      recurrences: imported.recurrences,
    };
    if (imported.salary) replacement.salary = structuredClone(imported.salary);
    else delete replacement.salary;
    client.validateProfileSize(replacement);
    confirmModal(
      "Restaurar suas finanças?",
      `As movimentações, categorias e contas recorrentes atuais serão substituídas pelo backup, com ${imported.transactions.length} movimentações. Seu nome e seu acesso à conta serão mantidos. Exporte um backup atual antes de continuar, se quiser guardá-lo.`,
      async () => {
        await client.mutate((p) => {
          p.categories = structuredClone(imported.categories);
          p.transactions = structuredClone(imported.transactions);
          p.recurrences = structuredClone(imported.recurrences);
          if (imported.salary) p.salary = structuredClone(imported.salary);
          else delete p.salary;
        });
        resetProfileView();
        view.page = "resumo";
        updateShell(true);
      },
      "Restaurar backup",
    );
  } catch (error) {
    toast(error.message, "error");
  }
});
$("mobile-menu").addEventListener("click", () => {
  if ($("sidebar").classList.contains("open")) {
    closeSidebar();
    return;
  }
  $("sidebar").classList.add("open");
  $("sidebar-backdrop").hidden = false;
  $("mobile-menu").setAttribute("aria-expanded", "true");
  document.body.classList.add("sidebar-open");
  main.inert = true;
  $("sidebar").querySelector(".nav-button.active")?.focus();
});
$("sidebar-backdrop").addEventListener("click", closeSidebar);
document.addEventListener("keydown", (event) => {
  if (!$("sidebar").classList.contains("open")) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closeSidebar();
  } else if (event.key === "Tab") {
    const nodes = [
      ...$("sidebar").querySelectorAll("button:not([disabled])"),
      $("sidebar-backdrop"),
    ];
    const current = nodes.indexOf(document.activeElement);
    event.preventDefault();
    nodes[(current + (event.shiftKey ? -1 : 1) + nodes.length) % nodes.length].focus();
  }
});
matchMedia("(max-width: 760px)").addEventListener("change", (event) => {
  if (!event.matches) closeSidebar();
});
function showWelcomeError(message, id = "welcome-error") {
  const node = $(id);
  node.textContent = message;
  node.hidden = false;
}
function showWelcomeStep(step, animate = true) {
  const screens = {
      intro: "welcome-intro",
      auth: "welcome-auth",
      details: "welcome-details",
      legacy: "welcome-legacy",
      locked: "welcome-locked",
    },
    titles = {
      intro: "welcome-title",
      auth: "auth-title",
      details: "details-title",
      legacy: "legacy-title",
      locked: "lock-title",
    };
  const target = $(screens[step]),
    outgoing = $(screens[welcomeStep]);
  const commit = () => {
    welcomeStep = step;
    for (const [key, id] of Object.entries(screens)) $(id).hidden = key !== step;
    $("welcome-screen").setAttribute("aria-labelledby", titles[step]);
    document.querySelector(".welcome-card").setAttribute("aria-labelledby", titles[step]);
    $("welcome-error").hidden = true;
  };
  const focus = () => {
    (step === "intro" ? $("welcome-start") : $(titles[step])).focus({ preventScroll: true });
  };
  if (!animate) {
    welcomeMotion.cancel();
    commit();
    focus();
    return Promise.resolve();
  }
  return welcomeMotion
    .run(outgoing, commit, () => target, { direction: step === "intro" ? -1 : 1 })
    .then((completed) => {
      if (completed) focus();
    });
}
function setAuthMode(mode) {
  authMode = mode;
  const signup = mode === "signup";
  $("auth-password").type = "password";
  $("auth-show-password").textContent = "Mostrar";
  $("auth-show-password").setAttribute("aria-pressed", "false");
  $("auth-show-password").setAttribute("aria-label", "Mostrar senha");
  $("auth-title").textContent = signup ? "Crie sua conta" : "Entre na sua conta";
  $("auth-subtitle").textContent = signup
    ? "Um acesso só seu para cuidar das suas finanças."
    : "Suas finanças, em qualquer aparelho.";
  for (const button of document.querySelectorAll("[data-auth-mode]")) {
    const active = button.dataset.authMode === mode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  }
  $("auth-password").autocomplete = signup ? "new-password" : "current-password";
  $("auth-password").minLength = signup ? 8 : 1;
  $("auth-password").placeholder = signup ? "Crie uma senha" : "Sua senha";
  $("auth-password-help").hidden = !signup;
  $("auth-confirm-field").hidden = !signup;
  $("auth-confirm").disabled = !signup;
  $("auth-confirm").required = signup;
  $("auth-confirm").value = "";
  $("auth-error").hidden = true;
  $("auth-submit").innerHTML = (signup ? "Criar minha conta" : "Entrar") + " " + icon("arrow");
  $("auth-context").textContent = legacyProfiles.length
    ? "Você poderá vincular seu histórico anterior depois de entrar."
    : "Entre com o mesmo e-mail e senha no celular ou no computador.";
}
function prepareSetup() {
  $("welcome-name").value = "";
  $("welcome-salary").value = "";
  $("welcome-error").hidden = true;
  return showWelcomeStep("details");
}

function renderLegacyProfiles() {
  $("legacy-profiles").innerHTML = legacyProfiles
    .map(
      (profile, index) =>
        `<button class="secondary-button legacy-profile" type="button" data-legacy-index="${index}">${icon("person")}<span><strong>${esc(profile.name || "Meu perfil anterior")}</strong><small>Vincular à minha conta</small></span>${icon("arrow")}</button>`,
    )
    .join("");
  $("legacy-error").hidden = true;
}
async function prepareAccountProfile() {
  const profile = client.profile;
  if (!profile) return false;
  resetProfileView();
  view.page = "resumo";
  const candidate = structuredClone(profile);
  if (M.syncRecurrences(candidate, today()).length) {
    try {
      await client.mutate(() => {});
    } catch (error) {
      if (client.profile)
        toast(error.message || "As contas recorrentes serão atualizadas ao sincronizar.", "error");
    }
  }
  return client.profile?.id === profile.id;
}

async function openSummary() {
  const epoch = authEpoch;
  if (!(await prepareAccountProfile()) || epoch !== authEpoch) return;
  const completed = await welcomeMotion.run(
    $("welcome-screen"),
    () => {
      $("welcome-screen").hidden = true;
      $("welcome-transition").hidden = true;
      $("app-shell").hidden = false;
      syncStatus(client.status);
      setPage("resumo", false);
    },
    () => $("app-shell"),
  );
  if (!completed || epoch !== authEpoch) return;
  $("auth-password").value = "";
  $("auth-confirm").value = "";
  $("page-title")?.focus({ preventScroll: true });
}

async function openSummaryWithLoader() {
  const epoch = authEpoch;
  if (!(await prepareAccountProfile()) || epoch !== authEpoch) return;
  const screen = $("welcome-transition");
  let loaderFinished;
  const started = await welcomeMotion.run(
    $("welcome-screen"),
    () => {
      $("welcome-screen").hidden = true;
      document.body.dataset.theme = client.profile.theme;
      screen.hidden = false;
      loaderFinished = waitForSummaryLoader();
    },
    () => screen,
  );
  if (!started || epoch !== authEpoch) return;
  $("loader-status").focus({ preventScroll: true });
  await loaderFinished;
  if (epoch !== authEpoch || !client.profile) return;
  const completed = await welcomeMotion.run(
    null,
    () => {
      screen.hidden = true;
      $("app-shell").hidden = false;
      syncStatus(client.status);
      setPage("resumo", false);
    },
    () => $("app-shell"),
  );
  if (completed && epoch === authEpoch) $("page-title")?.focus({ preventScroll: true });
}

async function continueAccount() {
  if (!client.user) {
    await showWelcomeStep("auth");
    return;
  }
  lockAccount = null;
  idleLock.start(client.user.id, client.idleRemainingMs ?? IDLE_TIMEOUT_MS);
  if (!idleLock.check()) return;
  if (client.profile) {
    await openSummary();
    return;
  }
  if (legacyProfiles.length) {
    renderLegacyProfiles();
    await showWelcomeStep("legacy");
    return;
  }
  await prepareSetup();
}

$("welcome-start").addEventListener("click", () => {
  if (!initializing) showWelcomeStep("auth");
});
$("auth-back").addEventListener("click", () => showWelcomeStep("intro"));
for (const button of document.querySelectorAll("[data-auth-mode]"))
  button.addEventListener("click", () => {
    setAuthMode(button.dataset.authMode);
    $("auth-email").focus();
  });
$("auth-show-password").addEventListener("click", () => {
  const showing = $("auth-password").type === "password";
  $("auth-password").type = showing ? "text" : "password";
  $("auth-show-password").textContent = showing ? "Ocultar" : "Mostrar";
  $("auth-show-password").setAttribute("aria-pressed", String(showing));
  $("auth-show-password").setAttribute("aria-label", showing ? "Ocultar senha" : "Mostrar senha");
});
$("auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (initializing) return;
  if (isStaticPreview) {
    $("server-help").hidden = false;
    return;
  }
  const email = $("auth-email").value.trim(),
    password = $("auth-password").value;
  $("auth-error").hidden = true;
  if (authMode === "signup" && password !== $("auth-confirm").value) {
    showWelcomeError("As senhas precisam ser iguais.", "auth-error");
    $("auth-confirm").focus();
    return;
  }
  const controls = [...$("welcome-auth").querySelectorAll("button,input")];
  const mode = authMode;
  controls.forEach((control) => (control.disabled = true));
  $("auth-form").setAttribute("aria-busy", "true");
  try {
    if (mode === "signup")
      await client.signUp({
        name: email.split("@")[0].slice(0, 80) || "Minha conta",
        email,
        password,
      });
    else await client.signIn({ email, password });
    $("auth-password").value = "";
    $("auth-confirm").value = "";
    await continueAccount();
  } catch (error) {
    showWelcomeError(error.message || "Não foi possível acessar sua conta.", "auth-error");
  } finally {
    controls.forEach((control) => (control.disabled = false));
    $("auth-confirm").disabled = authMode !== "signup";
    $("auth-form").removeAttribute("aria-busy");
  }
});
async function signOutFromWelcome() {
  const controls = [...$("welcome-screen").querySelectorAll("button")];
  controls.forEach((control) => (control.disabled = true));
  try {
    await leaveProfile();
  } catch (error) {
    showWelcomeError(error.message || "Não foi possível sair da conta.");
  } finally {
    controls.forEach((control) => (control.disabled = false));
  }
}
$("welcome-back").addEventListener("click", signOutFromWelcome);
$("legacy-signout").addEventListener("click", signOutFromWelcome);
$("legacy-new").addEventListener("click", () => prepareSetup());
$("legacy-profiles").addEventListener("click", async (event) => {
  if (!client.user || client.profile) return;
  const button = event.target.closest("[data-legacy-index]");
  if (!button) return;
  const selected = legacyProfiles[Number(button.dataset.legacyIndex)];
  if (!selected) return;
  const controls = [...$("welcome-legacy").querySelectorAll("button")];
  controls.forEach((control) => (control.disabled = true));
  $("legacy-error").hidden = true;
  $("legacy-profiles").setAttribute("aria-busy", "true");
  try {
    await client.claimLegacy(selected.token);
    if (parseAccessToken(location.hash) === selected.token)
      history.replaceState(null, "", location.pathname + location.search);
    legacyProfiles = legacyProfiles.filter((profile) => profile.token !== selected.token);
    await openSummary();
    toast("Seu histórico agora está vinculado à sua conta.");
  } catch (error) {
    showWelcomeError(
      error.message || "Não foi possível vincular seu histórico. Tente novamente.",
      "legacy-error",
    );
  } finally {
    controls.forEach((control) => (control.disabled = false));
    $("legacy-profiles").removeAttribute("aria-busy");
  }
});
$("welcome-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (isStaticPreview) {
    $("server-help").hidden = false;
    $("server-help-link").focus();
    return;
  }
  const controls = [...$("welcome-form").querySelectorAll("button,input")];
  $("welcome-error").hidden = true;
  try {
    const name = M.normalizeName($("welcome-name").value),
      salary = { amount: parseMoney($("welcome-salary").value, true), date: today() };
    controls.forEach((control) => (control.disabled = true));
    $("welcome-form").setAttribute("aria-busy", "true");
    await client.completeSetup(name, salary);
    await openSummaryWithLoader();
  } catch (error) {
    showWelcomeError(error.message || "Não foi possível salvar suas informações.");
  } finally {
    controls.forEach((control) => (control.disabled = false));
    $("welcome-form").removeAttribute("aria-busy");
  }
});
client.addEventListener("session-expired", (event) => {
  if (event.detail?.user) lockApp(event.detail.user);
  else {
    showSignedOut();
    showWelcomeError("Sua sessão terminou. Entre novamente para continuar.", "auth-error");
  }
});
$("lock-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!lockAccount) return;
  const account = lockAccount,
    password = $("lock-password").value,
    controls = [...$("lock-form").querySelectorAll("button,input")];
  $("lock-password").value = "";
  $("lock-error").hidden = true;
  controls.forEach((control) => (control.disabled = true));
  $("lock-form").setAttribute("aria-busy", "true");
  try {
    await client.signIn({ email: account.email, password });
    if (lockAccount !== account || client.user?.id !== account.id) {
      await client.signOut();
      return;
    }
    await continueAccount();
  } catch (error) {
    if (lockAccount === account)
      showWelcomeError(
        error.message || "Não foi possível desbloquear. Tente novamente.",
        "lock-error",
      );
  } finally {
    controls.forEach((control) => (control.disabled = false));
    $("lock-form").removeAttribute("aria-busy");
    if (lockAccount) $("lock-password").focus();
  }
});
$("lock-other").addEventListener("click", () => {
  lockAccount = null;
  showSignedOut();
  $("auth-email").focus();
});
// Capture before form/navigation handlers: an interaction after the deadline cannot save a draft.
for (const type of ["pointerdown", "pointermove", "keydown", "input", "wheel", "click", "submit"])
  document.addEventListener(
    type,
    (event) => {
      if (!event.isTrusted || !idleLock.accountId || document.hidden) return;
      if (!idleLock.activity()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    { capture: true, passive: false },
  );
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) idleLock.check();
});
window.addEventListener("pageshow", () => idleLock.check());
window.addEventListener("focus", () => idleLock.check());
async function initialize() {
  $("welcome-screen").setAttribute("aria-busy", "true");
  try {
    legacyProfiles = client.getLegacyProfiles();
    const hadAccessLink = location.hash.includes("perfil"),
      token = parseAccessToken(location.hash);
    if (location.hash && !token)
      history.replaceState(null, "", location.pathname + location.search);
    if (token && !legacyProfiles.some((profile) => profile.token === token))
      legacyProfiles.unshift({ id: "legacy-link", name: "Meu perfil anterior", token });
    setAuthMode("signin");
    if (isStaticPreview) {
      $("server-help").hidden = false;
      return;
    }
    const session = await client.restoreSession();
    if (session) {
      await continueAccount();
      return;
    }
    if (hadAccessLink && !token)
      showWelcomeError(
        "O acesso anterior está incompleto. Abra o endereço original para vincular seu histórico.",
      );
    if (legacyProfiles.length) {
      $("welcome-intro-context").hidden = false;
      $("welcome-intro-context").textContent =
        "Crie seu acesso com e-mail e senha para continuar com seu histórico.";
    }
  } catch (error) {
    showWelcomeError(
      error.message || "Não foi possível verificar sua conta. Tente entrar novamente.",
    );
  } finally {
    initializing = false;
    $("welcome-start").disabled = false;
    $("welcome-screen").removeAttribute("aria-busy");
  }
}
initialize().catch((error) => toast(error.message, "error"));
setInterval(async () => {
  if (
    !client.profile ||
    document.hidden ||
    modal.open ||
    profileDirty ||
    pageMotion.active ||
    welcomeMotion.active ||
    !$("welcome-transition").hidden
  )
    return;
  try {
    await client.refresh();
    if (lastAutoDate !== today()) {
      const date = today(),
        candidate = structuredClone(client.profile);
      if (M.syncRecurrences(candidate, date).length) await client.mutate(() => {});
      lastAutoDate = date;
    }
    if (view.page === "resumo" && $("page-title")) $("page-title").textContent = greeting();
  } catch {}
}, 15000);
window.addEventListener("online", () => {
  if (client.profile) client.refresh().catch(() => {});
});
