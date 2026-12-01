import { normalizeName, syncRecurrences, validateProfile } from "./model.mjs";
import { IDLE_TIMEOUT_MS } from "./idle.mjs";

const LEGACY_STORAGE_KEY = "minhasfinancas.sessions.v1";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;

export class ApiError extends Error {
  constructor(message, { status = 0, current = null } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.current = current;
  }
}

/** Old private links are accepted only for the one-time migration to an account. */
export function parseAccessToken(hash) {
  if (typeof hash !== "string") return null;
  const match = /^#perfil=([A-Za-z0-9_-]{43})$/.exec(hash);
  return match?.[1] ?? null;
}

function validateToken(token) {
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token))
    throw new ApiError("O link antigo deste perfil é inválido.", { status: 400 });
  return token;
}
function localToday() {
  const today = new Date();
  return `${today.getFullYear()}-${(today.getMonth() + 1).toString().padStart(2, "0")}-${today.getDate().toString().padStart(2, "0")}`;
}
function eventWithDetail(type, detail) {
  if (typeof globalThis.CustomEvent === "function") return new CustomEvent(type, { detail });
  const event = new Event(type);
  Object.defineProperty(event, "detail", { value: detail });
  return event;
}
function cleanLegacySessions(value) {
  if (!value || typeof value !== "object" || !Array.isArray(value.sessions))
    return { sessions: [], lastId: null };
  const sessions = [];
  for (const entry of value.sessions.slice(-100)) {
    if (
      !entry ||
      typeof entry.id !== "string" ||
      !ID_PATTERN.test(entry.id) ||
      typeof entry.token !== "string" ||
      !TOKEN_PATTERN.test(entry.token)
    )
      continue;
    try {
      const clean = { id: entry.id, name: normalizeName(entry.name), token: entry.token };
      if (!sessions.some((item) => item.id === clean.id || item.token === clean.token))
        sessions.push(clean);
    } catch {
      /* Ignore malformed old metadata rather than activate a profile from it. */
    }
  }
  return {
    sessions,
    lastId: sessions.some((entry) => entry.id === value.lastId) ? value.lastId : null,
  };
}
function readProfileResponse(value) {
  try {
    if (
      !value ||
      typeof value !== "object" ||
      !Number.isSafeInteger(value.revision) ||
      value.revision < 1
    )
      throw new Error();
    return { profile: validateProfile(value.profile), revision: value.revision };
  } catch {
    throw new ApiError("O servidor retornou dados inválidos. Tente novamente.", { status: 502 });
  }
}
function readUser(value) {
  const user = value?.user;
  if (
    !user ||
    typeof user.id !== "string" ||
    !/^[^\u0000-\u001f\u007f]{1,256}$/.test(user.id) ||
    typeof user.email !== "string" ||
    !user.email.includes("@") ||
    user.email.length > 320 ||
    typeof user.name !== "string" ||
    user.name.length > 256
  ) {
    throw new ApiError("Não foi possível confirmar sua conta. Tente entrar novamente.", {
      status: 502,
    });
  }
  return { id: user.id, email: user.email, name: user.name };
}
function emailInput(email) {
  const cleanEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (
    !/^[^\s@\u0000-\u001f\u007f]+@[^\s@\u0000-\u001f\u007f]+\.[^\s@\u0000-\u001f\u007f]+$/.test(
      cleanEmail,
    ) ||
    cleanEmail.length > 254
  )
    throw new ApiError("Informe um e-mail válido.", { status: 400 });
  return cleanEmail;
}
function accountInput({ name, email, password } = {}, signingUp = false) {
  const cleanEmail = emailInput(email);
  if (typeof password !== "string" || password.length < 8 || password.length > 128)
    throw new ApiError("A senha deve ter entre 8 e 128 caracteres.", { status: 400 });
  if (!signingUp) return { email: cleanEmail, password };
  return { name: normalizeName(name), email: cleanEmail, password };
}
function authenticationError(result, status) {
  const code = result?.code ?? result?.error?.code;
  if (status === 429) return "Muitas tentativas. Aguarde um pouco antes de tentar novamente.";
  if (status === 503 || code === "RESET_PASSWORD_DISABLED")
    return "A recuperação de senha está temporariamente indisponível. Tente novamente mais tarde.";
  if (code === "INVALID_TOKEN") return "Este link é inválido, expirou ou já foi usado. Solicite um novo link.";
  if (
    [
      "USER_ALREADY_EXISTS",
      "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL",
      "EMAIL_ALREADY_EXIST",
      "EMAIL_ALREADY_EXISTS",
    ].includes(code)
  )
    return "Já existe uma conta com este e-mail. Use a opção Entrar.";
  if (
    status === 401 ||
    ["INVALID_EMAIL_OR_PASSWORD", "INVALID_PASSWORD", "USER_NOT_FOUND"].includes(code)
  )
    return "E-mail ou senha incorretos. Confira seus dados e tente novamente.";
  if (code === "INVALID_EMAIL") return "Informe um e-mail válido.";
  if (["PASSWORD_TOO_SHORT", "PASSWORD_TOO_LONG"].includes(code))
    return "A senha deve ter entre 8 e 128 caracteres.";
  return "Não foi possível concluir o acesso à sua conta. Tente novamente.";
}

/** Reset links use a fragment so the token never enters navigation or referrer URLs. */
export function parseResetToken(hash) {
  const parameters = new URLSearchParams(String(hash ?? "").replace(/^#/, ""));
  const token = parameters.get("redefinir");
  return parameters.size === 1 && typeof token === "string" && /^[A-Za-z0-9_-]{24,128}$/.test(token) ? token : null;
}

/** Sessions use HttpOnly cookies; credentials and financial records are never written to browser storage. */
export class FinanceClient extends EventTarget {
  constructor(options = {}) {
    super();
    this.user = null;
    this.profile = null;
    this.revision = null;
    this.status = "idle";
    this.idleRemainingMs = null;
    this._fetch = options.fetchImpl ?? globalThis.fetch?.bind(globalThis);
    this._apiBase = (options.apiBase ?? "/api").replace(/\/$/, "");
    this._today = options.today ?? localToday;
    this._now = options.now ?? Date.now;
    this.maxBodyBytes = options.maxBodyBytes ?? 12_500_000;
    this._storage = null;
    try {
      this._storage = Object.hasOwn(options, "storage") ? options.storage : globalThis.localStorage;
    } catch {
      /* Account access works even when localStorage is unavailable. */
    }
    this._queue = Promise.resolve();
    this._authQueue = Promise.resolve();
    this._pendingMutations = 0;
    this._epoch = 0;
    this._entering = false;
  }

  _setStatus(status) {
    this.status = status;
    this.dispatchEvent(eventWithDetail("status", status));
  }
  _emitChange() {
    this.dispatchEvent(eventWithDetail("change", this.profile));
  }
  _clearActive() {
    this.user = null;
    this.profile = null;
    this.revision = null;
    this.idleRemainingMs = null;
    this._emitChange();
  }
  _assertSession(epoch, userId = null) {
    if (epoch !== this._epoch || (userId !== null && userId !== this.user?.id))
      throw new ApiError("O perfil selecionado mudou. Entre novamente na conta desejada.");
  }
  _expireSession(error, epoch, userId) {
    if (
      error instanceof ApiError &&
      error.status === 401 &&
      epoch === this._epoch &&
      userId === this.user?.id
    ) {
      const user = this.user;
      this._epoch += 1;
      this._entering = false;
      this._clearActive();
      this._setStatus("error");
      this.dispatchEvent(eventWithDetail("session-expired", { user }));
      return true;
    }
    return false;
  }
  _readLegacySessions() {
    try {
      const raw = this._storage?.getItem(LEGACY_STORAGE_KEY);
      return raw ? cleanLegacySessions(JSON.parse(raw)) : { sessions: [], lastId: null };
    } catch {
      return { sessions: [], lastId: null };
    }
  }
  getLegacyProfiles() {
    return this._readLegacySessions().sessions.map((entry) => ({ ...entry }));
  }
  _forgetClaimedLegacy(token) {
    const saved = this._readLegacySessions();
    if (!saved.sessions.some((entry) => entry.token === token)) return;
    const sessions = saved.sessions.filter((entry) => entry.token !== token);
    const lastId = sessions.some((entry) => entry.id === saved.lastId) ? saved.lastId : null;
    try {
      if (!sessions.length && typeof this._storage?.removeItem === "function")
        this._storage.removeItem(LEGACY_STORAGE_KEY);
      else this._storage?.setItem(LEGACY_STORAGE_KEY, JSON.stringify({ sessions, lastId }));
    } catch {
      /* Claiming succeeds even if the browser refuses cleanup of old metadata. */
    }
  }

  async _request(route, { method = "GET", body = undefined, accountId = this.user?.id } = {}) {
    const headers = { Accept: "application/json" };
    if (
      ["/profile", "/profiles", "/profile/claim", "/session/activity"].includes(route) &&
      accountId !== undefined &&
      accountId !== null
    ) {
      if (typeof accountId !== "string" || !/^[^\u0000-\u001f\u007f]{1,256}$/.test(accountId))
        throw new ApiError("Não foi possível confirmar sua conta. Entre novamente.", {
          status: 401,
        });
      // This is a session precondition, never an authentication credential.
      headers["X-Finance-Account"] = accountId;
    }
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const encodedBody = body === undefined ? undefined : JSON.stringify(body);
    if (
      encodedBody !== undefined &&
      new TextEncoder().encode(encodedBody).length > this.maxBodyBytes - 1_024
    ) {
      throw new ApiError(
        "Este perfil ultrapassa o tamanho permitido para sincronização. Exporte um backup antes de reduzir os registros.",
        { status: 413 },
      );
    }
    let response;
    try {
      if (!this._fetch) throw new Error();
      response = await this._fetch(`${this._apiBase}${route}`, {
        method,
        headers,
        cache: "no-store",
        credentials: "same-origin",
        ...(encodedBody === undefined ? {} : { body: encodedBody }),
      });
    } catch {
      const offline = globalThis.navigator?.onLine === false;
      throw new ApiError(
        offline
          ? "Você está sem conexão. Reconecte-se para acessar e salvar seu perfil."
          : "Não foi possível acessar o servidor. Verifique a conexão e tente novamente.",
      );
    }
    const responseType = response.headers?.get?.("content-type") ?? "";
    if (response.status === 413) {
      throw new ApiError(
        "Este perfil ultrapassa o tamanho permitido para sincronização. Exporte um backup antes de reduzir os registros.",
        { status: 413 },
      );
    }
    const wrongServerMessage =
      "Este endereço não está conectado ao servidor do app. Inicie o projeto com iniciar.cmd e abra o endereço informado na janela.";
    if (/^text\/html(?:\s*;|\s*$)/i.test(responseType))
      throw new ApiError(wrongServerMessage, { status: 502 });
    let result;
    try {
      result = await response.json();
    } catch {
      if ([404, 405, 501].includes(response.status))
        throw new ApiError(wrongServerMessage, { status: 502 });
      throw new ApiError("Não foi possível ler a resposta do servidor. Tente novamente.", {
        status: response.status || 502,
      });
    }
    const maximum = result?.limits?.maxBodyBytes;
    if (Number.isSafeInteger(maximum) && maximum >= 1_024 && maximum <= 12_500_000)
      this.maxBodyBytes = maximum;
    if (!response.ok) {
      const authRoute = route.startsWith("/auth/");
      let current = null;
      if (!authRoute && response.status === 409 && result?.profile)
        current = readProfileResponse(result);
      const message = authRoute
        ? authenticationError(result, response.status)
        : current
          ? "Seu perfil foi atualizado em outro aparelho. A versão atual foi carregada; confira os dados e tente novamente."
          : response.status === 401
            ? "Sua sessão expirou. Entre novamente para continuar."
            : typeof result?.error === "string" && result.error.length <= 500
              ? result.error
              : "Não foi possível concluir esta ação. Tente novamente.";
      throw new ApiError(message, { status: response.status, current });
    }
    return result;
  }

  _sessionTask(operation, { alwaysRun = false } = {}) {
    const epoch = ++this._epoch;
    this._entering = true;
    this._clearActive();
    this._setStatus("saving");
    const task = this._authQueue.then(async () => {
      if (!alwaysRun) this._assertSession(epoch);
      try {
        const result = await operation(epoch);
        if (!alwaysRun) this._assertSession(epoch);
        return result;
      } catch (error) {
        if (epoch === this._epoch) this._setStatus("error");
        throw error;
      } finally {
        if (epoch === this._epoch) this._entering = false;
      }
    });
    this._authQueue = task.catch(() => {});
    return task;
  }
  async _loadAccount(user, epoch) {
    let current = null;
    try {
      current = readProfileResponse(await this._request("/profile", { accountId: user.id }));
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
    }
    this._assertSession(epoch);
    this.user = user;
    this.profile = current?.profile ?? null;
    this.revision = current?.revision ?? null;
    this._emitChange();
    this._setStatus(current ? "saved" : "idle");
    return { user: this.user, profile: this.profile };
  }
  async signUp(input) {
    const body = accountInput(input, true);
    return this._sessionTask(async (epoch) => {
      const requestedAt = this._now();
      const result = await this._request("/auth/sign-up/email", { method: "POST", body });
      this._assertSession(epoch);
      const user = readUser(result?.user ? result : await this._request("/auth/get-session"));
      const account = await this._loadAccount(user, epoch);
      this.idleRemainingMs = Math.max(0, IDLE_TIMEOUT_MS - (this._now() - requestedAt));
      return account;
    });
  }
  async requestPasswordReset(email) {
    const result = await this._request("/auth/request-password-reset", {
      method: "POST", body: { email: emailInput(email) },
    });
    if (result?.status !== true) throw new ApiError("Não foi possível solicitar a recuperação. Tente novamente.", { status: 502 });
  }
  async resetPassword(token, newPassword) {
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{24,128}$/.test(token))
      throw new ApiError("Este link é inválido. Solicite um novo link.", { status: 400 });
    if (typeof newPassword !== "string" || newPassword.length < 8 || newPassword.length > 128)
      throw new ApiError("A senha deve ter entre 8 e 128 caracteres.", { status: 400 });
    return this._sessionTask(async epoch => {
      const result = await this._request("/auth/reset-password", { method: "POST", body: { token, newPassword } });
      this._assertSession(epoch);
      if (result?.status !== true) throw new ApiError("Não foi possível redefinir a senha. Tente novamente.", { status: 502 });
      this._setStatus("idle");
    });
  }
  async signIn(input) {
    const body = accountInput(input);
    return this._sessionTask(async (epoch) => {
      const requestedAt = this._now();
      const result = await this._request("/auth/sign-in/email", { method: "POST", body });
      this._assertSession(epoch);
      const user = readUser(result?.user ? result : await this._request("/auth/get-session"));
      const account = await this._loadAccount(user, epoch);
      this.idleRemainingMs = Math.max(0, IDLE_TIMEOUT_MS - (this._now() - requestedAt));
      return account;
    });
  }
  restoreSession() {
    return this._sessionTask(async (epoch) => {
      const requestedAt = this._now();
      let result;
      try {
        result = await this._request("/auth/get-session");
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) result = null;
        else throw error;
      }
      this._assertSession(epoch);
      if (result === null) {
        this._setStatus("idle");
        return null;
      }
      const account = await this._loadAccount(readUser(result), epoch);
      this.idleRemainingMs = Number.isFinite(result.idleRemainingMs)
        ? Math.max(0, result.idleRemainingMs - (this._now() - requestedAt))
        : null;
      return account;
    });
  }
  signOut() {
    return this._sessionTask(
      async (epoch) => {
        await this._request("/auth/sign-out", { method: "POST", body: {} });
        if (epoch === this._epoch) this._setStatus("idle");
      },
      { alwaysRun: true },
    );
  }

  async recordActivity() {
    if (!this.user) throw new ApiError("Entre novamente para continuar.", { status: 401 });
    const epoch = this._epoch,
      userId = this.user.id;
    try {
      const result = await this._request("/session/activity", { method: "POST", body: {} });
      this._assertSession(epoch, userId);
      return result;
    } catch (error) {
      this._expireSession(error, epoch, userId);
      throw error;
    }
  }

  async completeSetup(name, initialSalary = null) {
    if (!this.user) throw new ApiError("Entre na sua conta antes de informar seus dados.");
    if (this._entering || this._pendingMutations > 0)
      throw new ApiError("Aguarde o carregamento do perfil.");
    if (this.profile) return this.profile;
    const epoch = this._epoch;
    const userId = this.user.id;
    this._entering = true;
    this._setStatus("saving");
    try {
      const body = { name: normalizeName(name) };
      if (initialSalary !== null) body.initialSalary = initialSalary;
      const current = readProfileResponse(
        await this._request("/profiles", { method: "POST", body }),
      );
      this._assertSession(epoch, userId);
      this.profile = current.profile;
      this.revision = current.revision;
      this._emitChange();
      this._setStatus("saved");
      return this.profile;
    } catch (error) {
      if (!this._expireSession(error, epoch, userId) && epoch === this._epoch)
        this._setStatus("error");
      throw error;
    } finally {
      if (epoch === this._epoch) this._entering = false;
    }
  }
  async claimLegacy(token) {
    validateToken(token);
    if (!this.user) throw new ApiError("Entre na sua conta para vincular seu perfil antigo.");
    if (this._entering || this._pendingMutations > 0)
      throw new ApiError("Aguarde o carregamento do perfil.");
    const epoch = this._epoch;
    const userId = this.user.id;
    this._entering = true;
    this._setStatus("saving");
    try {
      const current = readProfileResponse(
        await this._request("/profile/claim", { method: "POST", body: { legacyToken: token } }),
      );
      this._forgetClaimedLegacy(token);
      this._assertSession(epoch, userId);
      this.profile = current.profile;
      this.revision = current.revision;
      this._emitChange();
      this._setStatus("saved");
      return this.profile;
    } catch (error) {
      if (!this._expireSession(error, epoch, userId) && epoch === this._epoch)
        this._setStatus("error");
      throw error;
    } finally {
      if (epoch === this._epoch) this._entering = false;
    }
  }
  async peek() {
    if (!this.user) throw new ApiError("Entre na sua conta para acessar seu perfil.");
    return readProfileResponse(await this._request("/profile"));
  }
  validateProfileSize(profile) {
    const bytes = new TextEncoder().encode(
      JSON.stringify({ profile, revision: this.revision ?? 1 }),
    ).length;
    if (bytes > this.maxBodyBytes - 1_024)
      throw new ApiError(
        "Este backup ultrapassa o tamanho permitido para sincronização neste servidor.",
        { status: 413 },
      );
  }

  mutate(operation) {
    if (!this.profile || !this.user)
      return Promise.reject(new ApiError("Abra seu perfil antes de alterar os dados."));
    if (this._entering) return Promise.reject(new ApiError("Aguarde o carregamento do perfil."));
    if (typeof operation !== "function")
      return Promise.reject(new ApiError("A alteração solicitada é inválida."));
    const epoch = this._epoch;
    const userId = this.user.id;
    this._pendingMutations += 1;
    const task = this._queue
      .then(async () => {
        this._assertSession(epoch, userId);
        this._setStatus("saving");
        try {
          const candidate = structuredClone(this.profile);
          await operation(candidate);
          this._assertSession(epoch, userId);
          if (!this.profile)
            throw new ApiError("O perfil selecionado mudou. Entre novamente na conta desejada.");
          syncRecurrences(candidate, this._today());
          const profile = validateProfile(candidate);
          if (profile.id !== this.profile.id)
            throw new ApiError("Esta alteração não pode mudar a identidade do perfil.");
          const current = readProfileResponse(
            await this._request("/profile", {
              method: "PUT",
              body: { profile, revision: this.revision },
            }),
          );
          this._assertSession(epoch, userId);
          if (current.profile.id !== this.profile.id)
            throw new ApiError("O servidor retornou um perfil diferente do selecionado.", {
              status: 502,
            });
          this.profile = current.profile;
          this.revision = current.revision;
          this._emitChange();
          this._setStatus("saved");
          return this.profile;
        } catch (error) {
          if (
            !this._expireSession(error, epoch, userId) &&
            epoch === this._epoch &&
            userId === this.user?.id
          ) {
            if (
              error instanceof ApiError &&
              error.status === 409 &&
              error.current?.profile.id === this.profile?.id
            ) {
              this.profile = error.current.profile;
              this.revision = error.current.revision;
              // Queued edits from before a conflict must be reviewed against the newly loaded data.
              this._epoch += 1;
              this._emitChange();
            }
            this._setStatus("error");
          }
          throw error;
        }
      })
      .finally(() => {
        this._pendingMutations -= 1;
      });
    this._queue = task.catch(() => {});
    return task;
  }
  async refresh() {
    if (!this.profile || !this.user || this._pendingMutations > 0 || this._entering)
      return this.profile;
    const epoch = this._epoch;
    const userId = this.user.id;
    try {
      const current = await this.peek();
      if (
        epoch !== this._epoch ||
        userId !== this.user?.id ||
        this._pendingMutations > 0 ||
        this._entering
      )
        return this.profile;
      if (current.profile.id !== this.profile.id)
        throw new ApiError("O servidor retornou um perfil diferente do selecionado.", {
          status: 502,
        });
      if (current.revision > this.revision) {
        this.profile = current.profile;
        this.revision = current.revision;
        this._emitChange();
      }
      this._setStatus("saved");
      return this.profile;
    } catch (error) {
      if (
        !this._expireSession(error, epoch, userId) &&
        epoch === this._epoch &&
        userId === this.user?.id &&
        this._pendingMutations === 0
      )
        this._setStatus("error");
      throw error;
    }
  }
  replaceProfile(imported) {
    return this.mutate((candidate) => {
      const source = validateProfile(imported);
      const activeId = candidate.id;
      for (const key of Object.keys(candidate)) delete candidate[key];
      Object.assign(candidate, source, { id: activeId });
    });
  }
}
