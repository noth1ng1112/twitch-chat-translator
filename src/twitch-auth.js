// Twitch 授權：換取、驗證、更新與撤銷 token。
// 所有錯誤都只帶固定說明，不保留 Twitch 的原始回應，避免夾帶機密。
const AUTH_URL = 'https://id.twitch.tv/oauth2';
const TIMEOUT_MS = 10_000;
const REFRESH_EARLY_MS = 5 * 60_000;

export const REDIRECT_URI = 'http://localhost:3000';
// 完成功能所需的最小權限：讀聊天、發聊天
export const SCOPES = ['user:read:chat', 'user:write:chat'];

const MESSAGES = {
  client: 'Twitch 不接受 Client ID。請確認 .env 的 TWITCH_CLIENT_ID 複製完整。',
  secret: 'Twitch 不接受 Client Secret。請確認 .env 的 TWITCH_CLIENT_SECRET，若重新產生過要換成新的。',
  reauthorize: '授權已失效，請重新執行 node src/authorize.js。',
  scopes: '授權的權限不足，請重新執行 node src/authorize.js。',
  request: 'Twitch 不接受這個請求。',
  server: 'Twitch 暫時有問題或請求太頻繁，請稍後再試。',
  network: '連不上 Twitch，請檢查網路。',
  response: 'Twitch 回傳了看不懂的內容。',
};

export class TwitchAuthError extends Error {
  constructor(kind, status = null) {
    super(MESSAGES[kind]);
    this.name = 'TwitchAuthError';
    this.kind = kind;
    this.status = status;
  }
}

async function request(url, init, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new TwitchAuthError('network');
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    // 內容不是 JSON 時維持 null，由下面的檢查處理
  }
  return { status: response.status, ok: response.ok, data };
}

function kindFromFailure({ status, data }, fallback) {
  if (status === 429 || status >= 500) return 'server';
  // 只用來分類，不會把 Twitch 的文字顯示出來
  const text = String(data?.message ?? '').toLowerCase();
  if (text.includes('secret')) return 'secret';
  if (text.includes('client')) return 'client';
  return fallback;
}

async function requestToken(params, { fallback, fetchImpl, now }) {
  const result = await request(
    `${AUTH_URL}/token`,
    { method: 'POST', body: new URLSearchParams(params) },
    fetchImpl,
  );
  if (!result.ok) throw new TwitchAuthError(kindFromFailure(result, fallback), result.status);
  const { access_token: accessToken, refresh_token: refreshToken, expires_in: expiresIn } = result.data ?? {};
  if (!accessToken || !refreshToken || !Number.isFinite(expiresIn)) throw new TwitchAuthError('response');
  return { accessToken, refreshToken, expiresAt: now() + expiresIn * 1000 };
}

export function exchangeCode({ clientId, clientSecret, code, fetchImpl = fetch, now = Date.now }) {
  return requestToken(
    {
      client_id: clientId,
      client_secret: clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: REDIRECT_URI,
    },
    { fallback: 'request', fetchImpl, now },
  );
}

export function refreshTokens({ clientId, clientSecret, refreshToken, fetchImpl = fetch, now = Date.now }) {
  return requestToken(
    {
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    },
    { fallback: 'reauthorize', fetchImpl, now },
  );
}

// 回傳 token 屬於哪個帳號；token 已失效時回傳 null
export async function validateToken({ accessToken, fetchImpl = fetch }) {
  const result = await request(
    `${AUTH_URL}/validate`,
    { headers: { Authorization: `OAuth ${accessToken}` } },
    fetchImpl,
  );
  if (result.status === 401) return null;
  if (!result.ok) throw new TwitchAuthError(kindFromFailure(result, 'request'), result.status);
  const { user_id: userId, login, scopes } = result.data ?? {};
  if (!userId || !login || !Array.isArray(scopes)) throw new TwitchAuthError('response');
  return { userId, login, scopes };
}

export async function revokeToken({ clientId, accessToken, fetchImpl = fetch }) {
  const result = await request(
    `${AUTH_URL}/revoke`,
    { method: 'POST', body: new URLSearchParams({ client_id: clientId, token: accessToken }) },
    fetchImpl,
  );
  return result.ok;
}

export const hasRequiredScopes = (scopes) => SCOPES.every((scope) => scopes.includes(scope));

// 保管目前的 token，快過期時自動更新。更新後會先存檔再使用。
export class TokenManager {
  #credentials;
  #store;
  #options;
  #tokens;
  #refreshing = null;

  constructor({ clientId, clientSecret, store, fetchImpl = fetch, now = Date.now }) {
    this.#credentials = { clientId, clientSecret };
    this.#store = store;
    this.#options = { fetchImpl, now };
    this.#tokens = store.load();
    if (!this.#tokens) throw new TwitchAuthError('reauthorize');
  }

  async getAccessToken() {
    if (this.#tokens.expiresAt - this.#options.now() < REFRESH_EARLY_MS) await this.refresh();
    return this.#tokens.accessToken;
  }

  // 同時有多處要求更新時，只會真的更新一次
  refresh() {
    this.#refreshing ??= this.#doRefresh().finally(() => {
      this.#refreshing = null;
    });
    return this.#refreshing;
  }

  async #doRefresh() {
    const tokens = await refreshTokens({
      ...this.#credentials,
      ...this.#options,
      refreshToken: this.#tokens.refreshToken,
    });
    this.#tokens = tokens;
    this.#store.save(tokens);
  }

  // Twitch 要求啟動時與之後每小時驗證一次
  async validate() {
    const { fetchImpl } = this.#options;
    let info = await validateToken({ accessToken: await this.getAccessToken(), fetchImpl });
    if (!info) {
      await this.refresh();
      info = await validateToken({ accessToken: this.#tokens.accessToken, fetchImpl });
    }
    if (!info) throw new TwitchAuthError('reauthorize');
    if (!hasRequiredScopes(info.scopes)) throw new TwitchAuthError('scopes');
    return info;
  }
}
