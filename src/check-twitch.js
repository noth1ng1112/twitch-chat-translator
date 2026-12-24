// 檢查 Twitch 授權是否有效、能否自動更新，以及頻道名稱是否正確。不會在聊天室發言。
import { loadConfig, requireChannel } from './config.js';
import { loadEnv, requireSecret, SetupError } from './env.js';
import { createTokenStore } from './token-store.js';
import { TokenManager, TwitchAuthError } from './twitch-auth.js';
import { createTwitchApi } from './twitch-api.js';

try {
  loadEnv();
  const channel = requireChannel(loadConfig());
  const clientId = requireSecret('TWITCH_CLIENT_ID');
  const tokens = new TokenManager({
    clientId,
    clientSecret: requireSecret('TWITCH_CLIENT_SECRET'),
    store: createTokenStore(),
  });

  await tokens.refresh();
  console.log('[通過] token 可以自動更新');
  const account = await tokens.validate();
  console.log(`[通過] 機器人帳號：${account.login}`);
  console.log(`[權限] ${account.scopes.join('、')}`);

  const user = await createTwitchApi({ clientId, tokens }).findUser(channel);
  if (!user) throw new SetupError('找不到 config.jsonc 裡 channel 填的頻道，請確認拼字。');
  if (user.id === account.userId) {
    throw new SetupError('機器人帳號與頻道是同一個帳號，請重新執行 node src/authorize.js。');
  }
  console.log(`[通過] 目標頻道：${user.login}`);
} catch (error) {
  const known = error instanceof SetupError || error instanceof TwitchAuthError;
  console.error(`[失敗] ${known ? error.message : '發生未預期的錯誤。'}`);
  process.exitCode = 1;
}
