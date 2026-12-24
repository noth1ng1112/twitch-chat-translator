// 透過 EventSub WebSocket 接收聊天訊息，斷線會自動重連。
import { TwitchAuthError } from './twitch-auth.js';

const DEFAULT_URL = 'wss://eventsub.wss.twitch.tv/ws';
const WELCOME_TIMEOUT_MS = 15_000;
const KEEPALIVE_GRACE_MS = 5_000;
const MAX_BACKOFF_MS = 60_000;
const STABLE_MS = 60_000;
const REMEMBERED_IDS = 500;

function isTwitchUrl(value) {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url?.protocol === 'wss:' && url.hostname.endsWith('.twitch.tv');
}

// 這類錯誤重連也不會好，必須由使用者處理
const isFatal = (error) =>
  error instanceof TwitchAuthError &&
  ['client', 'secret', 'reauthorize', 'scopes', 'request'].includes(error.kind);

export class ChatConnection {
  #options;
  #active = null; // 正在使用的連線
  #pending = null; // 還沒收到 welcome 的連線
  #attempts = 0;
  #retryTimer = null;
  #seen = new Set();
  #stopped = false;

  // subscribe(sessionId)：訂閱聊天；onMessage(event)；onFatal(error)；log(文字)
  constructor({ subscribe, onMessage, onFatal, log, WebSocketImpl = WebSocket }) {
    this.#options = { subscribe, onMessage, onFatal, log, WebSocketImpl };
  }

  start() {
    this.#open(DEFAULT_URL, false);
  }

  stop() {
    this.#stopped = true;
    clearTimeout(this.#retryTimer);
    this.#drop(this.#pending);
    this.#drop(this.#active);
    this.#pending = null;
    this.#active = null;
  }

  // 停用一條連線：之後它再發生任何事都不理會
  #drop(connection) {
    if (!connection) return;
    connection.dropped = true;
    clearTimeout(connection.watchdog);
    clearTimeout(connection.stableTimer);
    try {
      connection.socket.close();
    } catch {
      // 已經關閉就不用處理
    }
  }

  #open(url, isHandover) {
    this.#drop(this.#pending);
    let socket;
    try {
      socket = new this.#options.WebSocketImpl(url);
    } catch {
      return this.#scheduleRetry();
    }
    const connection = { socket, isHandover, dropped: false, watchdog: null, stableTimer: null, keepaliveMs: 0 };
    this.#pending = connection;
    this.#watch(connection, WELCOME_TIMEOUT_MS);
    socket.addEventListener('message', ({ data }) => {
      if (!connection.dropped) this.#receive(connection, data);
    });
    socket.addEventListener('close', () => this.#lost(connection));
    socket.addEventListener('error', () => this.#lost(connection));
  }

  #watch(connection, timeoutMs) {
    clearTimeout(connection.watchdog);
    connection.watchdog = setTimeout(() => this.#lost(connection), timeoutMs);
  }

  #lost(connection) {
    if (connection.dropped || this.#stopped) return;
    this.#drop(connection);
    if (this.#pending === connection) this.#pending = null;
    if (this.#active === connection) this.#active = null;
    // 換線期間，只要還有一條連線可用或正在建立，就先不重連
    if (!this.#active && !this.#pending) this.#scheduleRetry();
  }

  #scheduleRetry() {
    if (this.#stopped) return;
    const base = Math.min(1000 * 2 ** this.#attempts, MAX_BACKOFF_MS);
    const delay = Math.round(base * (0.8 + Math.random() * 0.4));
    this.#attempts += 1;
    this.#options.log(`[連線] 與聊天室的連線中斷，約 ${Math.ceil(delay / 1000)} 秒後重連。`);
    clearTimeout(this.#retryTimer);
    this.#retryTimer = setTimeout(() => this.#open(DEFAULT_URL, false), delay);
  }

  #receive(connection, data) {
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (connection.keepaliveMs) this.#watch(connection, connection.keepaliveMs);

    const { message_type: type, message_id: id } = message?.metadata ?? {};
    const payload = message?.payload ?? {};
    if (type === 'session_welcome') return void this.#welcome(connection, payload.session);
    if (type === 'session_reconnect') {
      const url = payload.session?.reconnect_url;
      if (isTwitchUrl(url)) this.#open(url, true);
      return;
    }
    if (type === 'revocation') return this.#fail(new TwitchAuthError('reauthorize'));
    if (type === 'notification' && payload.subscription?.type === 'channel.chat.message') {
      // Twitch 可能重送同一則通知
      if (this.#seen.has(id)) return;
      this.#seen.add(id);
      if (this.#seen.size > REMEMBERED_IDS) this.#seen.delete(this.#seen.values().next().value);
      this.#options.onMessage(payload.event);
    }
  }

  async #welcome(connection, session) {
    if (!session?.id) return this.#lost(connection);
    connection.keepaliveMs = (session.keepalive_timeout_seconds ?? 10) * 1000 + KEEPALIVE_GRACE_MS;
    this.#watch(connection, connection.keepaliveMs);
    const previous = this.#active;
    this.#active = connection;
    if (this.#pending === connection) this.#pending = null;
    this.#drop(previous);

    // Twitch 要求換線時，訂閱會自動跟著轉移
    if (!connection.isHandover) {
      try {
        await this.#options.subscribe(session.id);
      } catch (error) {
        if (connection.dropped || this.#stopped) return;
        if (isFatal(error)) return this.#fail(error);
        return this.#lost(connection);
      }
    }
    if (connection.dropped) return;
    // 穩定一分鐘後才重算等待時間，避免「連上就斷」時每秒重連
    connection.stableTimer = setTimeout(() => {
      this.#attempts = 0;
    }, STABLE_MS);
    this.#options.log('[連線] 已連上聊天室。');
  }

  #fail(error) {
    if (this.#stopped) return;
    this.stop();
    this.#options.onFatal(error);
  }
}
