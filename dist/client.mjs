import { normalizeName, syncRecurrences, validateProfile } from './model.mjs';

const STORAGE_KEY = 'minhasfinancas.sessions.v1';
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
let memorySessions = { sessions: [], lastId: null };

export class ApiError extends Error {
  constructor(message, { status = 0, current = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.current = current;
  }
}

/** The private key is accepted only as a complete fragment, never as a query parameter. */
export function parseAccessToken(hash) {
  if (typeof hash !== 'string') return null;
  const match = /^#perfil=([A-Za-z0-9_-]{43})$/.exec(hash);
  return match?.[1] ?? null;
}

function validateToken(token) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) throw new ApiError('O link de acesso ao perfil é inválido.', { status: 400 });
  return token;
}
function localToday() {
  const today = new Date();
  return `${today.getFullYear()}-${(today.getMonth() + 1).toString().padStart(2, '0')}-${today.getDate().toString().padStart(2, '0')}`;
}
function eventWithDetail(type, detail) {
  if (typeof globalThis.CustomEvent === 'function') return new CustomEvent(type, { detail });
  const event = new Event(type);
  Object.defineProperty(event, 'detail', { value: detail });
  return event;
}
function cleanSession(value) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !ID_PATTERN.test(value.id) || typeof value.token !== 'string' || !TOKEN_PATTERN.test(value.token)) return null;
  try { return { id: value.id, name: normalizeName(value.name), token: value.token }; }
  catch { return null; }
}
function cleanSessions(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.sessions)) return { sessions: [], lastId: null };
  const sessions = [];
  for (const entry of value.sessions.slice(-100)) {
    const clean = cleanSession(entry);
    if (clean && !sessions.some(item => item.id === clean.id || item.token === clean.token)) sessions.push(clean);
  }
  const lastId = sessions.some(entry => entry.id === value.lastId) ? value.lastId : null;
  return { sessions, lastId };
}
function readProfileResponse(value) {
  try {
    if (!value || typeof value !== 'object' || !Number.isSafeInteger(value.revision) || value.revision < 1) throw new Error();
    return { profile: validateProfile(value.profile), revision: value.revision };
  } catch {
    throw new ApiError('O servidor retornou dados inválidos. Tente novamente.', { status: 502 });
  }
}

/** Financial records remain on the server and in this active in-memory session only. */
export class FinanceClient extends EventTarget {
  constructor(options = {}) {
    super();
    this.profile = null;
    this.revision = null;
    this.token = null;
    this.status = 'idle';
    this._fetch = options.fetchImpl ?? globalThis.fetch?.bind(globalThis);
    this._location = options.location ?? globalThis.location ?? null;
    this._apiBase = (options.apiBase ?? '/api').replace(/\/$/, '');
    this._today = options.today ?? localToday;
    this.maxBodyBytes = options.maxBodyBytes ?? 12_500_000;
    this._storage = null;
    try { this._storage = Object.hasOwn(options, 'storage') ? options.storage : globalThis.localStorage; }
    catch { /* Some private browsing contexts deny access to storage entirely. */ }
    this._queue = Promise.resolve();
    this._pendingMutations = 0;
    this._epoch = 0;
    this._entering = false;
  }

  _setStatus(status) {
    this.status = status;
    this.dispatchEvent(eventWithDetail('status', status));
  }
  _emitChange() { this.dispatchEvent(eventWithDetail('change', this.profile)); }
  _readSessions() {
    if (!this._storage) return cleanSessions(memorySessions);
    try {
      const raw = this._storage.getItem(STORAGE_KEY);
      if (!raw) return { sessions: [], lastId: null };
      const clean = cleanSessions(JSON.parse(raw));
      memorySessions = clean;
      return clean;
    } catch (error) {
      if (!(error instanceof SyntaxError)) this._storage = null;
      return this._storage ? { sessions: [], lastId: null } : cleanSessions(memorySessions);
    }
  }
  _writeSessions(value) {
    const clean = cleanSessions(value);
    memorySessions = clean;
    if (this._storage) {
      try { this._storage.setItem(STORAGE_KEY, JSON.stringify(clean)); }
      catch { this._storage = null; }
    }
  }
  _remember() {
    if (!this.profile || !this.token) return;
    const saved = this._readSessions();
    const entry = { id: this.profile.id, name: this.profile.name, token: this.token };
    const sessions = saved.sessions.filter(item => item.id !== entry.id && item.token !== entry.token);
    sessions.push(entry);
    this._writeSessions({ sessions: sessions.slice(-100), lastId: entry.id });
  }
  getSavedProfiles() { return this._readSessions().sessions.map(entry => ({ ...entry })); }
  getLastSession() {
    const saved = this._readSessions();
    const entry = saved.sessions.find(item => item.id === saved.lastId);
    return entry ? { ...entry } : null;
  }
  forgetSession(profileId) {
    const saved = this._readSessions();
    this._writeSessions({ sessions: saved.sessions.filter(entry => entry.id !== profileId), lastId: saved.lastId === profileId ? null : saved.lastId });
  }

  async _request(route, { method = 'GET', token = null, body = undefined } = {}) {
    const headers = { Accept: 'application/json' };
    if (token !== null) headers.Authorization = `Bearer ${validateToken(token)}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const encodedBody = body === undefined ? undefined : JSON.stringify(body);
    if (encodedBody !== undefined && new TextEncoder().encode(encodedBody).length > this.maxBodyBytes - 1_024) {
      throw new ApiError('Este perfil ultrapassa o tamanho permitido para sincronização. Exporte um backup antes de reduzir os registros.', { status: 413 });
    }
    let response;
    try {
      if (!this._fetch) throw new Error();
      response = await this._fetch(`${this._apiBase}${route}`, {
        method, headers, cache: 'no-store', credentials: 'same-origin',
        ...(encodedBody === undefined ? {} : { body: encodedBody }),
      });
    } catch {
      const offline = globalThis.navigator?.onLine === false;
      throw new ApiError(offline
        ? 'Você está sem conexão. Reconecte-se para acessar e salvar seu perfil.'
        : 'Não foi possível acessar o servidor. Verifique a conexão e tente novamente.');
    }
    const responseType = response.headers?.get?.('content-type') ?? '';
    if (response.status === 413) {
      throw new ApiError('Este perfil ultrapassa o tamanho permitido para sincronização. Exporte um backup antes de reduzir os registros.', { status: 413 });
    }
    const wrongServerMessage = 'Este endereço não está conectado ao servidor do app. Inicie o projeto com iniciar.cmd e abra o endereço informado na janela.';
    if (/^text\/html(?:\s*;|\s*$)/i.test(responseType)) {
      throw new ApiError(wrongServerMessage, { status: 502 });
    }
    let result;
    try { result = await response.json(); }
    catch {
      if ([404, 405, 501].includes(response.status)) throw new ApiError(wrongServerMessage, { status: 502 });
      throw new ApiError('Não foi possível ler a resposta do servidor. Tente novamente.', { status: response.status || 502 });
    }
    const maximum = result?.limits?.maxBodyBytes;
    if (Number.isSafeInteger(maximum) && maximum >= 1_024 && maximum <= 12_500_000) this.maxBodyBytes = maximum;
    if (!response.ok) {
      let current = null;
      if (response.status === 409) current = readProfileResponse(result);
      const message = response.status === 409
        ? 'Seu perfil foi atualizado em outro aparelho. A versão atual foi carregada; confira os dados e tente novamente.'
        : (typeof result?.error === 'string' && result.error.length <= 500 ? result.error : 'Não foi possível concluir esta ação. Tente novamente.');
      throw new ApiError(message, { status: response.status, current });
    }
    return result;
  }

  async peek(token) {
    const result = await this._request('/profile', { token: validateToken(token) });
    return readProfileResponse(result);
  }

  validateProfileSize(profile) {
    const bytes = new TextEncoder().encode(JSON.stringify({ profile, revision: this.revision ?? 1 })).length;
    if (bytes > this.maxBodyBytes - 1_024) {
      throw new ApiError('Este backup ultrapassa o tamanho permitido para sincronização neste servidor.', { status: 413 });
    }
  }

  async enter(name, token = null, initialSalary = null) {
    const epoch = ++this._epoch;
    this._entering = true;
    this._setStatus('saving');
    try {
      let result;
      let activeToken;
      if (token !== null) {
        activeToken = validateToken(token);
        result = await this._request('/profile', { token: activeToken });
      } else {
        const body = { name: normalizeName(name) };
        if (initialSalary !== null) body.initialSalary = initialSalary;
        result = await this._request('/profiles', { method: 'POST', body });
        activeToken = validateToken(result?.accessToken);
      }
      const current = readProfileResponse(result);
      if (epoch !== this._epoch) throw new ApiError('O perfil selecionado mudou. Abra novamente o perfil desejado.');
      this.profile = current.profile;
      this.revision = current.revision;
      this.token = activeToken;
      this._remember();
      this._emitChange();
      this._setStatus('saved');
      return this.profile;
    } catch (error) {
      if (epoch === this._epoch) this._setStatus('error');
      throw error;
    } finally {
      if (epoch === this._epoch) this._entering = false;
    }
  }

  mutate(operation) {
    if (!this.profile || !this.token) return Promise.reject(new ApiError('Abra seu perfil antes de alterar os dados.'));
    if (this._entering) return Promise.reject(new ApiError('Aguarde o carregamento do perfil.'));
    if (typeof operation !== 'function') return Promise.reject(new ApiError('A alteração solicitada é inválida.'));
    const epoch = this._epoch;
    const token = this.token;
    this._pendingMutations += 1;
    const task = this._queue.then(async () => {
      if (epoch !== this._epoch || token !== this.token) throw new ApiError('O perfil selecionado mudou. Tente novamente no perfil atual.');
      this._setStatus('saving');
      try {
        const candidate = structuredClone(this.profile);
        await operation(candidate);
        if (epoch !== this._epoch || token !== this.token || !this.profile) throw new ApiError('O perfil selecionado mudou. Tente novamente no perfil atual.');
        syncRecurrences(candidate, this._today());
        const profile = validateProfile(candidate);
        if (profile.id !== this.profile.id) throw new ApiError('Esta alteração não pode mudar a identidade do perfil.');
        const result = await this._request('/profile', { method: 'PUT', token, body: { profile, revision: this.revision } });
        const current = readProfileResponse(result);
        if (epoch !== this._epoch || token !== this.token) throw new ApiError('O perfil selecionado mudou. Abra novamente o perfil para conferir a alteração.');
        if (current.profile.id !== this.profile.id) throw new ApiError('O servidor retornou um perfil diferente do selecionado.', { status: 502 });
        this.profile = current.profile;
        this.revision = current.revision;
        this._remember();
        this._emitChange();
        this._setStatus('saved');
        return this.profile;
      } catch (error) {
        if (epoch === this._epoch && token === this.token) {
          if (error instanceof ApiError && error.status === 409 && error.current?.profile.id === this.profile.id) {
            this.profile = error.current.profile;
            this.revision = error.current.revision;
            // Pending edits from before this conflict must also be reviewed against the newly loaded data.
            this._epoch += 1;
            this._remember();
            this._emitChange();
          }
          this._setStatus('error');
        }
        throw error;
      }
    }).finally(() => { this._pendingMutations -= 1; });
    this._queue = task.catch(() => {});
    return task;
  }

  async refresh() {
    if (!this.profile || !this.token || this._pendingMutations > 0 || this._entering) return this.profile;
    const epoch = this._epoch;
    const token = this.token;
    try {
      const current = await this.peek(token);
      if (epoch !== this._epoch || token !== this.token || this._pendingMutations > 0 || this._entering) return this.profile;
      if (current.profile.id !== this.profile.id) throw new ApiError('O servidor retornou um perfil diferente do selecionado.', { status: 502 });
      if (current.revision > this.revision) {
        this.profile = current.profile;
        this.revision = current.revision;
        this._remember();
        this._emitChange();
      }
      this._setStatus('saved');
      return this.profile;
    } catch (error) {
      if (epoch === this._epoch && token === this.token && this._pendingMutations === 0) this._setStatus('error');
      throw error;
    }
  }

  replaceProfile(imported) {
    return this.mutate(candidate => {
      const source = validateProfile(imported);
      const activeId = candidate.id;
      for (const key of Object.keys(candidate)) delete candidate[key];
      Object.assign(candidate, source, { id: activeId });
    });
  }

  leave() {
    this._epoch += 1;
    this._entering = false;
    this.profile = null;
    this.revision = null;
    this.token = null;
    this._emitChange();
    this._setStatus('idle');
  }

  personalLink() {
    if (!this.profile || !this.token) throw new ApiError('Abra seu perfil para copiar seu link pessoal.');
    validateToken(this.token);
    let origin = this._location?.origin;
    let pathname = this._location?.pathname;
    if ((!origin || !pathname) && this._location?.href) {
      const url = new URL(this._location.href);
      origin = url.origin;
      pathname = url.pathname;
    }
    if (typeof origin !== 'string' || !/^https?:\/\//.test(origin) || typeof pathname !== 'string') throw new ApiError('Não foi possível criar o link pessoal neste endereço.');
    return `${origin}${pathname}#perfil=${this.token}`;
  }
}
