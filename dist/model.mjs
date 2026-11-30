const VERSION = 1;
const MAX_AMOUNT = 1_000_000_000_000;
const MAX_HISTORY_MONTHS = 24;
const MAX_TRANSACTIONS = 20_000;
const DEFAULT_CATEGORIES = [
  ["Moradia", "expense", "#BAA56A"],
  ["Alimentação", "expense", "#809C8F"],
  ["Transporte", "expense", "#8595AA"],
  ["Lazer", "expense", "#AD90B2"],
  ["Outros", "expense", "#969BA1"],
  ["Salário", "income", "#78A78D"],
];

function fail(message) {
  throw new Error(message);
}
function id(prefix) {
  const random =
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}_${random}`;
}
function now() {
  return new Date().toISOString();
}
function localTodayISO() {
  const today = new Date();
  return `${today.getFullYear()}-${(today.getMonth() + 1).toString().padStart(2, "0")}-${today.getDate().toString().padStart(2, "0")}`;
}
function canonicalName(value) {
  return normalizeName(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR");
}
function shape(value, fields, label, optional = []) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${label} inválido.`);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) fail(`${label} inválido.`);
  const keys = Object.keys(value);
  if (keys.some((key) => !fields.includes(key))) fail(`${label} contém campos não permitidos.`);
  if (fields.some((key) => !optional.includes(key) && !Object.hasOwn(value, key)))
    fail(`${label} está incompleto.`);
}
function textField(value, label, maximum = 120) {
  if (typeof value !== "string") fail(`${label} deve ser um texto.`);
  const clean = value.trim().replace(/\s+/g, " ");
  if (!clean || clean.length > maximum || /[\u0000-\u001f\u007f]/.test(value))
    fail(`${label} deve ter entre 1 e ${maximum} caracteres.`);
  return clean;
}
function identifier(value, label = "Identificador") {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(value))
    fail(`${label} inválido.`);
  return value;
}
function typeField(value) {
  if (value !== "income" && value !== "expense") fail("Selecione receita ou despesa.");
  return value;
}
function statusField(value) {
  if (value !== "paid" && value !== "pending") fail("Selecione pago/recebido ou pendente.");
  return value;
}
function amountField(value) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_AMOUNT)
    fail("Informe um valor positivo válido em centavos.");
  return value;
}
function colorField(value) {
  if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value))
    fail("Escolha uma cor válida.");
  return value.toUpperCase();
}
function monthField(value) {
  if (typeof value !== "string" || !/^(?:19|[2-9]\d)\d{2}-(?:0[1-9]|1[0-2])$/.test(value))
    fail("Informe um mês válido.");
  return value;
}
function dateField(value) {
  if (
    typeof value !== "string" ||
    !/^(?:19|[2-9]\d)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/.test(value)
  )
    fail("Informe uma data válida.");
  const parsed = new Date(`${value}T12:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value)
    fail("Informe uma data válida.");
  return value;
}
function timestampField(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    fail("Data de criação inválida.");
  const expected = value.includes(".") ? value : value.replace("Z", ".000Z");
  if (new Date(value).toISOString() !== expected) fail("Data de criação inválida.");
  return value;
}
function listField(value, label, maximum) {
  if (!Array.isArray(value) || value.length > maximum || Object.keys(value).length !== value.length)
    fail(`${label} inválida ou acima do limite permitido.`);
  return value;
}
function uniqueIds(items, label) {
  const seen = new Set();
  for (const item of items) {
    if (seen.has(item.id)) fail(`${label} contém identificadores repetidos.`);
    seen.add(item.id);
  }
}
function categoryFor(profile, categoryId, type) {
  const category = profile.categories.find((item) => item.id === categoryId);
  if (!category) fail("A categoria selecionada não existe.");
  if (category.type !== type) fail("A categoria deve corresponder ao tipo da movimentação.");
  return category;
}
function itemById(items, itemId, label) {
  const item = items.find((entry) => entry.id === itemId);
  if (!item) fail(`${label} não encontrado(a).`);
  return item;
}
function removeItem(items, itemId, label) {
  const index = items.findIndex((entry) => entry.id === itemId);
  if (index < 0) fail(`${label} não encontrado(a).`);
  return items.splice(index, 1)[0];
}
function categoryPayload(payload) {
  if (!payload || typeof payload !== "object") fail("Categoria inválida.");
  return {
    name: textField(payload.name, "Nome da categoria", 50),
    type: typeField(payload.type),
    color: colorField(payload.color),
  };
}
function transactionPayload(profile, payload) {
  if (!payload || typeof payload !== "object") fail("Movimentação inválida.");
  const type = typeField(payload.type);
  const categoryId = identifier(payload.categoryId, "Categoria");
  categoryFor(profile, categoryId, type);
  return {
    description: textField(payload.description, "Descrição"),
    type,
    amount: amountField(payload.amount),
    date: dateField(payload.date),
    categoryId,
    status: statusField(payload.status),
  };
}
function recurrencePayload(profile, payload) {
  if (!payload || typeof payload !== "object") fail("Conta recorrente inválida.");
  const type = typeField(payload.type);
  const categoryId = identifier(payload.categoryId, "Categoria");
  categoryFor(profile, categoryId, type);
  if (!Number.isInteger(payload.day) || payload.day < 1 || payload.day > 31)
    fail("O dia deve estar entre 1 e 31.");
  if (typeof payload.active !== "boolean") fail("Situação da conta recorrente inválida.");
  const skipMonths = listField(payload.skipMonths, "Lista de meses excluídos", 1200).map(
    monthField,
  );
  if (new Set(skipMonths).size !== skipMonths.length)
    fail("A lista de meses excluídos contém meses repetidos.");
  const pausedFromMonth =
    payload.pausedFromMonth === null ? null : monthField(payload.pausedFromMonth);
  if (payload.active && pausedFromMonth !== null)
    fail("Uma conta recorrente ativa não pode manter um período de pausa.");
  return {
    description: textField(payload.description, "Descrição"),
    type,
    amount: amountField(payload.amount),
    categoryId,
    day: payload.day,
    startMonth: monthField(payload.startMonth),
    active: payload.active,
    skipMonths,
    pausedFromMonth,
  };
}
function assertCategoryName(profile, category, excludingId = null) {
  if (
    profile.categories.some(
      (item) =>
        item.id !== excludingId &&
        item.type === category.type &&
        canonicalName(item.name) === canonicalName(category.name),
    )
  )
    fail("Já existe uma categoria com esse nome e tipo.");
}
function safeSum(values) {
  let total = 0;
  for (const value of values) {
    total += value;
    if (!Number.isSafeInteger(total)) fail("O total ultrapassa o limite numérico permitido.");
  }
  return total;
}

function goalPayload(payload) {
  return {
    name: textField(payload.name, "Nome da meta", 80),
    targetAmount: amountField(payload.targetAmount),
    targetDate: payload.targetDate == null ? null : dateField(payload.targetDate),
  };
}
function validateGoal(input) {
  shape(input, ["id", "name", "targetAmount", "targetDate", "createdAt", "contributions"], "Meta");
  const goal = {
    id: identifier(input.id, "Meta"),
    ...goalPayload(input),
    createdAt: timestampField(input.createdAt),
    contributions: listField(input.contributions, "Lista de aportes", 1000).map((entry) => {
      shape(entry, ["id", "amount", "date"], "Aporte");
      return { id: identifier(entry.id, "Aporte"), amount: amountField(entry.amount), date: dateField(entry.date) };
    }),
  };
  uniqueIds(goal.contributions, "Lista de aportes");
  if (safeSum(goal.contributions.map((entry) => entry.amount)) > MAX_AMOUNT)
    fail("O valor guardado ultrapassa o limite permitido por meta.");
  return goal;
}

/** Goals track manual reservations; they never create or alter cash-flow transactions. */
export function addGoal(profile, payload) {
  const clean = goalPayload(payload);
  if ((profile.goals?.length ?? 0) >= 100) fail("O limite de 100 metas foi atingido.");
  const goal = { id: id("goal"), ...clean, createdAt: now(), contributions: [] };
  (profile.goals ??= []).push(goal);
  return goal;
}
export function updateGoal(profile, goalId, changes) {
  const goal = itemById(profile.goals ?? [], goalId, "Meta");
  const clean = goalPayload({ ...goal, ...changes });
  Object.assign(goal, clean);
  return goal;
}
export function deleteGoal(profile, goalId) {
  return removeItem(profile.goals ?? [], goalId, "Meta");
}
export function addGoalContribution(profile, goalId, payload) {
  const goal = itemById(profile.goals ?? [], goalId, "Meta");
  const clean = { id: id("contribution"), amount: amountField(payload.amount), date: dateField(payload.date) };
  if (goal.contributions.length >= 1000) fail("O limite de 1.000 aportes por meta foi atingido.");
  if (safeSum([...goal.contributions.map((entry) => entry.amount), clean.amount]) > MAX_AMOUNT)
    fail("O valor guardado ultrapassa o limite permitido por meta.");
  goal.contributions.push(clean);
  return clean;
}
export function deleteGoalContribution(profile, goalId, contributionId) {
  const goal = itemById(profile.goals ?? [], goalId, "Meta");
  return removeItem(goal.contributions, contributionId, "Aporte");
}
export function getGoalSummary(goal, atDate = localTodayISO()) {
  dateField(atDate);
  const saved = safeSum(goal.contributions.map((entry) => entry.amount));
  const remaining = Math.max(0, goal.targetAmount - saved);
  const completed = remaining === 0;
  const overdue = !completed && goal.targetDate !== null && goal.targetDate < atDate;
  const months = goal.targetDate === null || overdue ? null
    : monthIndex(goal.targetDate.slice(0, 7)) - monthIndex(atDate.slice(0, 7)) + 1;
  return {
    saved, remaining, completed, overdue,
    percentage: completed ? 100 : Math.floor(saved / goal.targetAmount * 1000) / 10,
    monthlySuggestion: months === null ? null : Math.ceil(remaining / months),
  };
}
function assertTransactionTotal(profile, transaction, excludingId = null) {
  const month = transaction.date.slice(0, 7);
  let total = transaction.amount;
  for (const existing of profile.transactions) {
    if (
      existing.id !== excludingId &&
      existing.date.slice(0, 7) === month &&
      existing.type === transaction.type &&
      existing.status === transaction.status
    ) {
      total += existing.amount;
      if (!Number.isSafeInteger(total))
        fail("O total deste mês ultrapassa o limite numérico permitido.");
    }
  }
}
function assertMonthlyTotals(transactions) {
  const totals = new Map();
  for (const transaction of transactions) {
    const key = `${transaction.date.slice(0, 7)}:${transaction.type}:${transaction.status}`;
    const total = (totals.get(key) ?? 0) + transaction.amount;
    if (!Number.isSafeInteger(total))
      fail("O total deste mês ultrapassa o limite numérico permitido.");
    totals.set(key, total);
  }
}
function monthIndex(value) {
  const [year, month] = value.split("-").map(Number);
  return year * 12 + month - 1;
}
function monthFromIndex(value) {
  return `${Math.floor(value / 12)
    .toString()
    .padStart(4, "0")}-${((value % 12) + 1).toString().padStart(2, "0")}`;
}
function recurrenceDate(month, day) {
  const [year, monthNumber] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return `${month}-${Math.min(day, lastDay).toString().padStart(2, "0")}`;
}
function recurrencePause(profile, previous, next, todayISO) {
  const month = dateField(todayISO).slice(0, 7);
  if (!next.active)
    return {
      pausedFromMonth: previous.active
        ? month
        : (previous.pausedFromMonth ?? previous.createdAt.slice(0, 7)),
      skipMonths: next.skipMonths,
    };
  if (previous.active) return { pausedFromMonth: null, skipMonths: next.skipMonths };
  const excluded = new Set(next.skipMonths);
  const end = monthIndex(month);
  // Older months cannot be generated by synchronization; recording the relevant window keeps pauses bounded.
  const start = Math.max(
    monthIndex(previous.pausedFromMonth ?? previous.createdAt.slice(0, 7)),
    monthIndex(next.startMonth),
    end - MAX_HISTORY_MONTHS + 1,
  );
  const existing = new Set(
    profile.transactions
      .filter((transaction) => transaction.recurrenceId === previous.id)
      .map((transaction) => transaction.occurrence),
  );
  for (let index = start; index < end; index += 1) {
    const occurrence = monthFromIndex(index);
    if (!existing.has(occurrence)) excluded.add(occurrence);
  }
  if (excluded.size > 1200)
    fail("O limite de meses excluídos desta conta recorrente foi atingido.");
  return { pausedFromMonth: null, skipMonths: [...excluded].sort() };
}

export function normalizeName(name) {
  return textField(name, "Nome", 80);
}
export function createEmptyState() {
  return { version: VERSION, profiles: [], lastProfileId: null };
}

/** Creates/selects a name within a local state; a server must identify owners by a private access token. */
export function findOrCreateProfile(state, name) {
  const clean = normalizeName(name);
  const existing = state.profiles.find(
    (profile) => canonicalName(profile.name) === canonicalName(clean),
  );
  if (existing) {
    state.lastProfileId = existing.id;
    return existing;
  }
  if (state.profiles.length >= 100) fail("O limite de perfis foi atingido.");
  const profile = {
    id: id("profile"),
    name: clean,
    displayName: clean,
    avatar: null,
    theme: "dark",
    createdAt: now(),
    categories: DEFAULT_CATEGORIES.map(([categoryName, type, color]) => ({
      id: id("category"),
      name: categoryName,
      type,
      color: color.toUpperCase(),
    })),
    transactions: [],
    recurrences: [],
  };
  state.profiles.push(profile);
  state.lastProfileId = profile.id;
  return profile;
}
export function getProfile(state, profileId) {
  return state.profiles.find((profile) => profile.id === profileId) ?? null;
}

function salaryAmountField(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_AMOUNT)
    fail("Informe um salário válido em centavos; use zero se não houver salário.");
  return value;
}
function isSalaryTransaction(profile, transaction) {
  return (
    transaction.type === "income" &&
    (transaction.description
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim()
      .toLocaleLowerCase("pt-BR") === "salario" ||
      profile.categories.some(
        (category) =>
          category.id === transaction.categoryId && canonicalName(category.name) === "salario",
      ))
  );
}
export function getDefaultSalary(profile) {
  if (profile.salary) return profile.salary.amount;
  const candidates = profile.transactions.filter(
    (transaction) => !transaction.recurrenceId && isSalaryTransaction(profile, transaction),
  );
  candidates.sort((a, b) => b.date.localeCompare(a.date));
  return candidates[0]?.amount ?? 0;
}
/** Correct one salary in the supplied month; previous months and other income stay intact. */
export function setDefaultSalary(profile, amount, todayISO = localTodayISO()) {
  salaryAmountField(amount);
  const month = dateField(todayISO).slice(0, 7);
  const candidate = structuredClone(profile);
  let transaction = candidate.transactions.find(
    (item) => item.id === candidate.salary?.transactionId && item.date.slice(0, 7) === month,
  );
  if (!transaction) {
    const matches = candidate.transactions.filter(
      (item) => item.date.slice(0, 7) === month && isSalaryTransaction(candidate, item),
    );
    if (matches.length > 1)
      fail("Há mais de um salário neste mês. Corrija o lançamento desejado em Movimentações.");
    transaction = matches[0];
  }
  if (transaction?.recurrenceId)
    fail("Este salário vem de uma conta recorrente. Edite o valor em Contas recorrentes.");
  if (transaction && amount > 0) updateTransaction(candidate, transaction.id, { amount });
  else if (transaction) {
    deleteTransaction(candidate, transaction.id);
    transaction = null;
  } else if (amount > 0) {
    let category = candidate.categories.find(
      (item) => item.type === "income" && canonicalName(item.name) === "salario",
    );
    if (!category)
      category = addCategory(candidate, { name: "Salário", type: "income", color: "#78A78D" });
    transaction = addTransaction(candidate, {
      description: "Salário",
      type: "income",
      amount,
      date: todayISO,
      categoryId: category.id,
      status: "paid",
    });
  }
  candidate.salary = { amount, transactionId: transaction?.id ?? null };
  // Commit only after all limits and references have passed validation.
  const validated = validateProfile(candidate);
  profile.categories = validated.categories;
  profile.transactions = validated.transactions;
  profile.salary = validated.salary;
  return profile.salary;
}

export function addCategory(profile, payload) {
  if (profile.categories.length >= 100) fail("O limite de categorias foi atingido.");
  const category = { id: id("category"), ...categoryPayload(payload) };
  assertCategoryName(profile, category);
  profile.categories.push(category);
  return category;
}
export function updateCategory(profile, categoryId, payload) {
  const category = itemById(profile.categories, categoryId, "Categoria");
  const next = categoryPayload({ ...category, ...payload });
  assertCategoryName(profile, next, categoryId);
  if (
    next.type !== category.type &&
    (profile.transactions.some((item) => item.categoryId === categoryId) ||
      profile.recurrences.some((item) => item.categoryId === categoryId))
  )
    fail("Não é possível mudar o tipo de uma categoria em uso.");
  Object.assign(category, next);
  return category;
}
export function deleteCategory(profile, categoryId) {
  if (
    profile.transactions.some((item) => item.categoryId === categoryId) ||
    profile.recurrences.some((item) => item.categoryId === categoryId)
  )
    fail(
      "Esta categoria está em uso. Altere as movimentações e contas recorrentes antes de excluí-la.",
    );
  return removeItem(profile.categories, categoryId, "Categoria");
}
export function addTransaction(profile, payload) {
  if (profile.transactions.length >= MAX_TRANSACTIONS)
    fail("O limite de movimentações foi atingido.");
  const transaction = {
    id: id("transaction"),
    ...transactionPayload(profile, payload),
    recurrenceId: null,
    occurrence: null,
  };
  assertTransactionTotal(profile, transaction);
  profile.transactions.push(transaction);
  return transaction;
}
export function updateTransaction(profile, transactionId, payload) {
  const transaction = itemById(profile.transactions, transactionId, "Movimentação");
  const next = transactionPayload(profile, { ...transaction, ...payload });
  // Keep an occurrence tied to its original month, preventing a later synchronization from duplicating it.
  if (transaction.recurrenceId && next.date.slice(0, 7) !== transaction.occurrence)
    fail("Uma movimentação recorrente deve permanecer no mês de origem.");
  assertTransactionTotal(profile, next, transactionId);
  Object.assign(transaction, next);
  if (profile.salary?.transactionId === transactionId) {
    if (transaction.type === "income") profile.salary.amount = transaction.amount;
    else profile.salary.transactionId = null;
  }
  return transaction;
}
export function deleteTransaction(profile, transactionId) {
  const transaction = itemById(profile.transactions, transactionId, "Movimentação");
  if (transaction.recurrenceId) {
    const recurrence = itemById(profile.recurrences, transaction.recurrenceId, "Conta recorrente");
    if (!recurrence.skipMonths.includes(transaction.occurrence)) {
      if (recurrence.skipMonths.length >= 1200)
        fail("O limite de meses excluídos desta conta recorrente foi atingido.");
      recurrence.skipMonths.push(transaction.occurrence);
    }
  }
  const removed = removeItem(profile.transactions, transactionId, "Movimentação");
  if (profile.salary?.transactionId === transactionId) profile.salary.transactionId = null;
  return removed;
}
export function addRecurrence(profile, payload, todayISO = localTodayISO()) {
  if (profile.recurrences.length >= 300) fail("O limite de contas recorrentes foi atingido.");
  const fields = { active: true, skipMonths: [], pausedFromMonth: null, ...payload };
  fields.pausedFromMonth = fields.active ? null : dateField(todayISO).slice(0, 7);
  const recurrence = {
    id: id("recurrence"),
    ...recurrencePayload(profile, fields),
    createdAt: now(),
  };
  profile.recurrences.push(recurrence);
  return recurrence;
}
export function updateRecurrence(profile, recurrenceId, payload, todayISO = localTodayISO()) {
  const recurrence = itemById(profile.recurrences, recurrenceId, "Conta recorrente");
  const base = recurrencePayload(profile, { ...recurrence, ...payload, pausedFromMonth: null });
  const next = { ...base, ...recurrencePause(profile, recurrence, base, todayISO) };
  if (
    profile.transactions.some(
      (transaction) =>
        transaction.recurrenceId === recurrenceId &&
        next.skipMonths.includes(transaction.occurrence),
    )
  )
    fail("Exclua a movimentação antes de excluir seu mês da conta recorrente.");
  // Previously generated movements are historical records and remain untouched, including paid entries.
  Object.assign(recurrence, next);
  return recurrence;
}
export function toggleRecurrence(profile, recurrenceId, todayISO = localTodayISO()) {
  const recurrence = itemById(profile.recurrences, recurrenceId, "Conta recorrente");
  return updateRecurrence(profile, recurrenceId, { active: !recurrence.active }, todayISO);
}
export function deleteRecurrence(profile, recurrenceId) {
  const recurrence = removeItem(profile.recurrences, recurrenceId, "Conta recorrente");
  // Preserve financial history when its generating rule is removed.
  for (const transaction of profile.transactions) {
    if (transaction.recurrenceId === recurrenceId) {
      transaction.recurrenceId = null;
      transaction.occurrence = null;
    }
  }
  return recurrence;
}
export function syncRecurrences(profile, todayISO) {
  dateField(todayISO);
  const end = monthIndex(todayISO.slice(0, 7));
  const occupied = new Set(
    profile.transactions
      .filter((item) => item.recurrenceId)
      .map((item) => `${item.recurrenceId}:${item.occurrence}`),
  );
  const pending = [];
  for (const recurrence of profile.recurrences) {
    if (!recurrence.active) continue;
    const start = Math.max(monthIndex(recurrence.startMonth), end - MAX_HISTORY_MONTHS + 1);
    for (let index = start; index <= end; index += 1) {
      const occurrence = monthFromIndex(index);
      const key = `${recurrence.id}:${occurrence}`;
      if (occupied.has(key) || recurrence.skipMonths.includes(occurrence)) continue;
      pending.push({
        id: id("transaction"),
        description: recurrence.description,
        type: recurrence.type,
        amount: recurrence.amount,
        date: recurrenceDate(occurrence, recurrence.day),
        categoryId: recurrence.categoryId,
        status: "pending",
        recurrenceId: recurrence.id,
        occurrence,
      });
      occupied.add(key);
    }
  }
  if (profile.transactions.length + pending.length > MAX_TRANSACTIONS)
    fail("O limite de movimentações foi atingido. Exporte e revise seu histórico.");
  assertMonthlyTotals([...profile.transactions, ...pending]);
  profile.transactions.push(...pending);
  return pending;
}
export function getMonthSummary(profile, month) {
  monthField(month);
  const transactions = profile.transactions.filter((item) => item.date.slice(0, 7) === month);
  const total = (type, status) =>
    safeSum(
      transactions
        .filter((item) => item.type === type && item.status === status)
        .map((item) => item.amount),
    );
  const income = total("income", "paid");
  const expense = total("expense", "paid");
  return {
    income,
    expense,
    balance: income - expense,
    pendingIncome: total("income", "pending"),
    pendingExpense: total("expense", "pending"),
    count: transactions.length,
  };
}
/** Daily paid cash flow; pending transactions never change the realized balance. */
export function getDailyCashFlow(profile, month) {
  monthField(month);
  const [year, monthNumber] = month.split("-").map(Number);
  const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const series = Array.from({ length: days }, (_, index) => ({
    date: `${month}-${String(index + 1).padStart(2, "0")}`,
    income: 0,
    expense: 0,
    balance: 0,
  }));
  for (const transaction of profile.transactions) {
    if (transaction.status !== "paid" || transaction.date.slice(0, 7) !== month) continue;
    const day = series[Number(transaction.date.slice(8, 10)) - 1];
    day[transaction.type] = safeSum([day[transaction.type], transaction.amount]);
  }
  let balance = 0;
  for (const day of series) {
    balance += day.income - day.expense;
    day.balance = balance;
  }
  return series;
}

export function getCategoryTotals(profile, month) {
  monthField(month);
  return profile.categories
    .filter((category) => category.type === "expense")
    .map((category) => ({
      categoryId: category.id,
      name: category.name,
      color: category.color,
      amount: safeSum(
        profile.transactions
          .filter(
            (item) =>
              item.date.slice(0, 7) === month &&
              item.categoryId === category.id &&
              item.type === "expense" &&
              item.status === "paid",
          )
          .map((item) => item.amount),
      ),
    }))
    .filter((category) => category.amount > 0)
    .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name, "pt-BR"));
}

export function validateProfile(input) {
  shape(
    input,
    [
      "id",
      "name",
      "displayName",
      "avatar",
      "theme",
      "createdAt",
      "categories",
      "transactions",
      "recurrences",
      "salary",
      "goals",
    ],
    "Perfil",
    ["salary", "goals"],
  );
  if (input.theme !== "dark" && input.theme !== "light") fail("Tema inválido.");
  if (
    input.avatar !== null &&
    (typeof input.avatar !== "string" ||
      input.avatar.length > 2_000_000 ||
      !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(input.avatar))
  )
    fail("Foto de perfil inválida ou muito grande.");
  const profile = {
    id: identifier(input.id, "Perfil"),
    name: normalizeName(input.name),
    displayName: normalizeName(input.displayName),
    avatar: input.avatar,
    theme: input.theme,
    createdAt: timestampField(input.createdAt),
    categories: listField(input.categories, "Lista de categorias", 100).map((category) => {
      shape(category, ["id", "name", "type", "color"], "Categoria");
      return { id: identifier(category.id, "Categoria"), ...categoryPayload(category) };
    }),
    transactions: [],
    recurrences: [],
  };
  uniqueIds(profile.categories, "Lista de categorias");
  const categoryNames = new Set();
  for (const category of profile.categories) {
    const key = `${category.type}:${canonicalName(category.name)}`;
    if (categoryNames.has(key)) fail("A lista contém categorias repetidas.");
    categoryNames.add(key);
  }
  profile.recurrences = listField(input.recurrences, "Lista de contas recorrentes", 300).map(
    (recurrence) => {
      shape(
        recurrence,
        [
          "id",
          "description",
          "type",
          "amount",
          "categoryId",
          "day",
          "startMonth",
          "active",
          "skipMonths",
          "pausedFromMonth",
          "createdAt",
        ],
        "Conta recorrente",
        ["pausedFromMonth"],
      );
      const createdAt = timestampField(recurrence.createdAt);
      const pausedFromMonth =
        recurrence.pausedFromMonth ?? (recurrence.active ? null : createdAt.slice(0, 7));
      return {
        id: identifier(recurrence.id, "Conta recorrente"),
        ...recurrencePayload(profile, { ...recurrence, pausedFromMonth }),
        createdAt,
      };
    },
  );
  uniqueIds(profile.recurrences, "Lista de contas recorrentes");
  const recurrenceIds = new Map(profile.recurrences.map((item) => [item.id, item]));
  const occurrences = new Set();
  profile.transactions = listField(
    input.transactions,
    "Lista de movimentações",
    MAX_TRANSACTIONS,
  ).map((transaction) => {
    shape(
      transaction,
      [
        "id",
        "description",
        "type",
        "amount",
        "date",
        "categoryId",
        "status",
        "recurrenceId",
        "occurrence",
      ],
      "Movimentação",
    );
    const clean = {
      id: identifier(transaction.id, "Movimentação"),
      ...transactionPayload(profile, transaction),
      recurrenceId: null,
      occurrence: null,
    };
    if (transaction.recurrenceId === null && transaction.occurrence === null) return clean;
    clean.recurrenceId = identifier(transaction.recurrenceId, "Conta recorrente");
    clean.occurrence = monthField(transaction.occurrence);
    if (!recurrenceIds.has(clean.recurrenceId))
      fail("A movimentação referencia uma conta recorrente inexistente.");
    if (clean.date.slice(0, 7) !== clean.occurrence)
      fail("O mês de origem da movimentação recorrente é inválido.");
    if (recurrenceIds.get(clean.recurrenceId).skipMonths.includes(clean.occurrence))
      fail("A movimentação corresponde a um mês excluído da conta recorrente.");
    const key = `${clean.recurrenceId}:${clean.occurrence}`;
    if (occurrences.has(key))
      fail("Há movimentações duplicadas para uma conta recorrente no mesmo mês.");
    occurrences.add(key);
    return clean;
  });
  uniqueIds(profile.transactions, "Lista de movimentações");
  assertMonthlyTotals(profile.transactions);
  if (Object.hasOwn(input, "salary")) {
    shape(input.salary, ["amount", "transactionId"], "Salário padrão");
    const transactionId =
      input.salary.transactionId === null
        ? null
        : identifier(input.salary.transactionId, "Lançamento do salário");
    if (
      transactionId !== null &&
      !profile.transactions.some(
        (item) => item.id === transactionId && item.type === "income" && !item.recurrenceId,
      )
    )
      fail("O salário padrão referencia um lançamento inválido.");
    profile.salary = { amount: salaryAmountField(input.salary.amount), transactionId };
  }
  if (Object.hasOwn(input, "goals")) {
    profile.goals = listField(input.goals, "Lista de metas", 100).map(validateGoal);
    uniqueIds(profile.goals, "Lista de metas");
  }
  return profile;
}
export function validateState(input) {
  shape(input, ["version", "profiles", "lastProfileId"], "Arquivo de dados");
  if (input.version !== VERSION) fail("Esta versão do arquivo não é compatível.");
  const profiles = listField(input.profiles, "Lista de perfis", 100).map(validateProfile);
  uniqueIds(profiles, "Lista de perfis");
  if (input.lastProfileId !== null) {
    identifier(input.lastProfileId, "Último perfil");
    if (!profiles.some((profile) => profile.id === input.lastProfileId))
      fail("O último perfil selecionado não existe.");
  }
  return { version: VERSION, profiles, lastProfileId: input.lastProfileId };
}
export function exportProfile(profile) {
  return JSON.stringify({ version: VERSION, profile: validateProfile(profile) }, null, 2);
}
export function importProfileIntoState(state, json) {
  if (typeof json !== "string" || json.length > 12_000_000)
    fail("Selecione um arquivo de backup válido de até 12 MB.");
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    fail("Não foi possível ler o arquivo de backup.");
  }
  let source;
  if (parsed && Object.hasOwn(parsed, "profile")) {
    shape(parsed, ["version", "profile"], "Backup");
    if (parsed.version !== VERSION) fail("Esta versão do backup não é compatível.");
    source = validateProfile(parsed.profile);
  } else if (parsed && Object.hasOwn(parsed, "profiles")) {
    const backup = validateState(parsed);
    if (backup.profiles.length !== 1) fail("Importe um backup contendo apenas um perfil.");
    source = backup.profiles[0];
  } else {
    source = validateProfile(parsed);
  }
  if (state.profiles.length >= 100) fail("O limite de perfis foi atingido.");
  const baseName = source.name;
  let importedName = baseName;
  let index = 1;
  while (
    state.profiles.some((profile) => canonicalName(profile.name) === canonicalName(importedName))
  ) {
    const suffix = index === 1 ? " (importado)" : ` (importado ${index})`;
    importedName = `${baseName.slice(0, 80 - suffix.length)}${suffix}`;
    index += 1;
  }
  const categoryIds = new Map(source.categories.map((category) => [category.id, id("category")]));
  const recurrenceIds = new Map(
    source.recurrences.map((recurrence) => [recurrence.id, id("recurrence")]),
  );
  const transactionIds = new Map(
    source.transactions.map((transaction) => [transaction.id, id("transaction")]),
  );
  const imported = {
    ...source,
    id: id("profile"),
    name: importedName,
    createdAt: now(),
    categories: source.categories.map((category) => ({
      ...category,
      id: categoryIds.get(category.id),
    })),
    recurrences: source.recurrences.map((recurrence) => ({
      ...recurrence,
      id: recurrenceIds.get(recurrence.id),
      categoryId: categoryIds.get(recurrence.categoryId),
    })),
    transactions: source.transactions.map((transaction) => ({
      ...transaction,
      id: transactionIds.get(transaction.id),
      categoryId: categoryIds.get(transaction.categoryId),
      recurrenceId: transaction.recurrenceId ? recurrenceIds.get(transaction.recurrenceId) : null,
    })),
  };
  if (source.salary)
    imported.salary = {
      ...source.salary,
      transactionId: source.salary.transactionId
        ? transactionIds.get(source.salary.transactionId)
        : null,
    };
  if (source.goals)
    imported.goals = source.goals.map((goal) => ({
      ...goal,
      id: id("goal"),
      contributions: goal.contributions.map((entry) => ({ ...entry, id: id("contribution") })),
    }));
  // Validate completely before mutating the destination; a malformed backup cannot partially overwrite data.
  const clean = validateProfile(imported);
  state.profiles.push(clean);
  state.lastProfileId = clean.id;
  return clean;
}
