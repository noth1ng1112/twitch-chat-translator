// 機器人主程式。啟動：node src/index.js　停止：Ctrl+C
import { createBot } from './bot.js';
import { parseBlocklist, parseConfig, readSources, requireChannel } from './config.js';
import { loadEnv, requireSecret, SetupError } from './env.js';
import { ChatConnection } from './eventsub.js';
import { createFilter } from './filter.js';
import { RateLimiter } from './limiter.js';
import { acquireLock } from './lock.js';
import { createReloader, RELOAD_MS } from './reload.js';
import { createSender } from './sender.js';
import { BotState, createStateStore } from './state.js';
import { createBlocklist } from './text.js';
import { createTokenStore } from './token-store.js';
import { TranslateError } from './translate-error.js';
import { createTranslator, limitFrom, switchTranslator } from './translators.js';
import { createTwitchApi } from './twitch-api.js';
import { TokenManager, TwitchAuthError } from './twitch-auth.js';

const HOUR_MS = 3_600_000;
const STARTUP_RETRY_MS = 30_000;

const log = (text) => {
  const time = new Date().toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' });
  console.log(`${time} ${text}`);
};

// 只顯示自己寫的說明。未預期的錯誤只給類型與程式位置，不給內容，以免夾帶機密。
function describe(error) {
  if ([SetupError, TwitchAuthError, TranslateError].some((type) => error instanceof type)) {
    return error.message + (error.status ? `（代碼 ${error.status}）` : '');
  }
  const location = String(error?.stack ?? '').match(/src[\\/][\w-]+\.js:\d+/)?.[0] ?? '位置不明';
  return `發生未預期的錯誤（${error?.name ?? '未知'}，${location}）。`;
}

let releaseLock = () => {};
process.on('exit', () => releaseLock());

function exitWith(error) {
  log(`[停止] ${describe(error)}`);
  process.exit(1);
}

const isTemporary = (error) =>
  (error instanceof TwitchAuthError || error instanceof TranslateError) &&
  ['network', 'server', 'rate', 'response'].includes(error.kind);

// 開機時網路可能還沒好：暫時性的問題每 30 秒再試，其他問題直接停止
async function untilReady(task) {
  for (;;) {
    try {
      return await task();
    } catch (error) {
      if (!isTemporary(error)) throw error;
      log(`[啟動] ${describe(error)}30 秒後再試。`);
      await new Promise((resolve) => setTimeout(resolve, STARTUP_RETRY_MS));
    }
  }
}

async function main() {
  loadEnv();
  const sources = readSources();
  let config = parseConfig(sources.config); // 執行中可能被 createReloader 換成新的設定
  const channel = requireChannel(config);
  const isBlocked = createBlocklist(parseBlocklist(sources.blocklist));
  const hooks = { log, onState: (value) => state.setLocalModel(value) };
  let translator = createTranslator(config.provider, hooks); // 執行中可能換成別家
  const clientId = requireSecret('TWITCH_CLIENT_ID');
  let connection = null;
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      connection?.stop();
      log('[停止] 機器人已關閉。');
      // 本地模型要先釋放顯示卡，但最多等兩秒
      setTimeout(() => process.exit(0), 2_000);
      Promise.resolve(translator.stop?.()).finally(() => process.exit(0));
    });
  }

  releaseLock = await acquireLock({ log, onLost: exitWith });
  const tokens = new TokenManager({
    clientId,
    clientSecret: requireSecret('TWITCH_CLIENT_SECRET'),
    store: createTokenStore(),
  });
  const api = createTwitchApi({ clientId, tokens });
  const state = new BotState({
    store: createStateStore(),
    service: translator.id,
    limit: limitFrom(config, translator),
  });

  const account = await untilReady(() => tokens.validate());
  const broadcaster = await untilReady(() => api.findUser(channel));
  if (!broadcaster) throw new SetupError('找不到 config.jsonc 裡 channel 填的頻道，請確認拼字。');
  const ids = { broadcasterId: broadcaster.id, botId: account.userId };
  if (ids.broadcasterId === ids.botId) {
    throw new SetupError('機器人帳號與頻道是同一個帳號，請重新執行 node src/authorize.js。');
  }

  // 每次發言時才判斷，執行中切換乾跑也會立刻生效
  const deliver = async (message) => {
    if (!config.dryRun) return api.sendChatMessage({ ...ids, message });
    log(`[乾跑，未發言] ${message}`);
    return { sent: true, dropCode: null };
  };
  const logMode = () =>
    log(
      config.dryRun
        ? '[模式] 乾跑：只顯示、不發言。畫面會出現觀眾名稱與譯文，請勿讓直播拍到。'
        : '[模式] 正式：會在聊天室發言。',
    );

  const bot = createBot({
    config,
    ...ids,
    filter: createFilter(config, isBlocked),
    isBlocked,
    limiter: new RateLimiter(config),
    state,
    translator,
    send: createSender({ deliver }),
    log,
  });

  // 只有查得到帳號總用量的服務才需要核對，其他的以本機紀錄為準
  const syncUsage = async () => {
    const service = translator;
    if (service.getUsage) bot.updateUsage(await service.getUsage(), service.id);
  };
  await untilReady(syncUsage);

  const checkSettings = createReloader({
    initial: sources,
    read: readSources,
    apply: ({ config: next, words }) => {
      const nextBlocked = createBlocklist(words);
      const modeChanged = next.dryRun !== config.dryRun;
      const previous = translator;
      const switched = switchTranslator(translator, next.provider, (id) => createTranslator(id, hooks));
      translator = switched.translator;
      bot.updateSettings({
        config: next,
        filter: createFilter(next, nextBlocked),
        isBlocked: nextBlocked,
        translator,
      });
      config = next;
      if (modeChanged) logMode();
      if (switched.problem) {
        log(`[翻譯服務] ${switched.problem}填好後請重新啟動；目前繼續使用 ${translator.name}。`);
      }
      if (translator !== previous) {
        log(`[翻譯服務] 已換成 ${translator.name}。`);
        previous.stop?.();
        translator.ready?.(); // 立刻開始載入，不等第一則留言
        syncUsage().catch((error) => log(`[用量] ${describe(error)}`));
      }
    },
    log,
  });
  setInterval(checkSettings, RELOAD_MS);

  connection = new ChatConnection({
    subscribe: (sessionId) => api.subscribeToChat({ ...ids, sessionId }),
    onMessage: (event) => {
      bot.handle(event).catch((error) => {
        if (error instanceof TwitchAuthError && !isTemporary(error) && error.kind !== 'request') exitWith(error);
        log(`[錯誤] ${describe(error)}`);
      });
    },
    onFatal: exitWith,
    log,
  });

  // Twitch 要求每小時驗證一次授權；同時向翻譯服務核對用量
  setInterval(async () => {
    try {
      await tokens.validate();
    } catch (error) {
      if (!isTemporary(error)) exitWith(error);
      log(`[授權] ${describe(error)}`);
    }
    try {
      await syncUsage();
    } catch (error) {
      log(`[用量] ${describe(error)}`);
    }
  }, HOUR_MS);

  log(`[啟動] 機器人 ${account.login}，頻道 ${broadcaster.login}`);
  logMode();
  log(`[用量] ${translator.name} 本月已用 ${state.describeUsage()}`);
  if (state.damaged) log('[狀態] data/state.json 損壞，為了安全先暫停翻譯。本機的用量紀錄已歸零。');
  if (state.paused) log(`[狀態] 目前是暫停狀態，在聊天室輸入 ${config.commands.resume} 可恢復。`);
  translator.ready?.();
  connection.start();
}

process.on('uncaughtException', exitWith);
process.on('unhandledRejection', exitWith);
main().catch(exitWith);
