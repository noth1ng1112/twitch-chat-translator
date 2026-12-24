// 授權工具：讓「機器人帳號」同意本程式讀寫聊天室，並把 token 存在本機。
import { waitForCode } from './auth-server.js';
import { loadConfig, requireChannel } from './config.js';
import { loadEnv, requireSecret, SetupError } from './env.js';
import { createTokenStore } from './token-store.js';
import {
  exchangeCode,
  hasRequiredScopes,
  revokeToken,
  TwitchAuthError,
  validateToken,
} from './twitch-auth.js';

try {
  loadEnv();
  const channel = requireChannel(loadConfig());
  const clientId = requireSecret('TWITCH_CLIENT_ID');
  const clientSecret = requireSecret('TWITCH_CLIENT_SECRET');

  const code = await waitForCode({
    clientId,
    onReady: () => {
      console.log('[等待授權] 請用無痕視窗開啟下面的網址，並登入「機器人帳號」：');
      console.log('    http://localhost:3000/start');
      console.log('10 分鐘內有效。要取消請按 Ctrl+C。');
    },
  });

  const tokens = await exchangeCode({ clientId, clientSecret, code });
  const account = await validateToken(tokens);
  if (!account) throw new TwitchAuthError('reauthorize');

  if (account.login.toLowerCase() === channel) {
    await revokeToken({ clientId, accessToken: tokens.accessToken }).catch(() => {});
    throw new SetupError('你登入的是實況主帳號，不是機器人帳號。這次授權沒有儲存，請用無痕視窗重來。');
  }
  if (!hasRequiredScopes(account.scopes)) throw new TwitchAuthError('scopes');

  createTokenStore().save(tokens);
  console.log(`[完成] 已授權的機器人帳號：${account.login}`);
  console.log(`[權限] ${account.scopes.join('、')}`);
} catch (error) {
  const known = error instanceof SetupError || error instanceof TwitchAuthError;
  console.error(`[失敗] ${known ? error.message : '發生未預期的錯誤。'}`);
  process.exitCode = 1;
}
