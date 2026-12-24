// 呼叫 Twitch API。token 過期（401）時更新一次再試，其他失敗一律不重試。
import { TwitchAuthError } from './twitch-auth.js';

const API_URL = 'https://api.twitch.tv/helix';
const TIMEOUT_MS = 10_000;

// tokens: TokenManager
export function createTwitchApi({ clientId, tokens, fetchImpl = fetch }) {
  async function send(path, body) {
    const accessToken = await tokens.getAccessToken();
    try {
      const response = await fetchImpl(API_URL + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Client-Id': clientId,
          ...(body && { 'Content-Type': 'application/json' }),
        },
        body: body && JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return { status: response.status, ok: response.ok, data: await response.json().catch(() => null) };
    } catch {
      throw new TwitchAuthError('network');
    }
  }

  async function call(path, body) {
    let result = await send(path, body);
    if (result.status === 401) {
      await tokens.refresh();
      result = await send(path, body);
    }
    if (result.ok) return result.data;
    if (result.status === 401) throw new TwitchAuthError('reauthorize', 401);
    if (result.status === 429 || result.status >= 500) throw new TwitchAuthError('server', result.status);
    throw new TwitchAuthError('request', result.status);
  }

  return {
    // 用登入帳號查使用者 ID；找不到時回傳 null
    async findUser(login) {
      const result = await call(`/users?${new URLSearchParams({ login })}`);
      if (!Array.isArray(result?.data)) throw new TwitchAuthError('response');
      const user = result.data[0];
      return user ? { id: user.id, login: user.login } : null;
    },

    subscribeToChat({ broadcasterId, botId, sessionId }) {
      return call('/eventsub/subscriptions', {
        type: 'channel.chat.message',
        version: '1',
        condition: { broadcaster_user_id: broadcasterId, user_id: botId },
        transport: { method: 'websocket', session_id: sessionId },
      });
    },

    // 回傳是否送出；沒送出時附上 Twitch 的原因代碼
    async sendChatMessage({ broadcasterId, botId, message }) {
      const result = await call('/chat/messages', {
        broadcaster_id: broadcasterId,
        sender_id: botId,
        message,
      });
      const outcome = result?.data?.[0];
      if (!outcome) throw new TwitchAuthError('response');
      const code = String(outcome.drop_reason?.code ?? '').replace(/[^\w-]/g, '');
      return { sent: outcome.is_sent === true, dropCode: code || null };
    },
  };
}
