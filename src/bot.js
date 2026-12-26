// 處理每一則聊天訊息：管理指令、過濾、限速、翻譯、貼出。
import { createStreamerFilter, SKIP_REASONS } from './filter.js';
import { isLocalLanguage } from './languages.js';
import { limitFrom } from './translators.js';
import { cleanTranslation, formatOutput } from './output.js';
import { collapseSpaces, removeInvisible } from './text.js';
import { TranslateError } from './translate-error.js';

const REST_AFTER_ERROR_MS = 60_000;
const REST_AFTER_QUOTA_MS = 3_600_000;
const MODERATOR_BADGES = new Set(['moderator', 'lead_moderator']);
const LANGUAGE_NAMES = { EN: '英文', JA: '日文' };
// 各家對中文的代碼不同，例如 ZH、ZH-HANS、zh-Latn（拼音）、yue（粵語）、lzh（文言文）
const CHINESE = /^(?:ZH|YUE|LZH|WUU|UND)\b/;

const REASONS = {
  ...SKIP_REASONS,
  paused: '翻譯已暫停',
  repeated: '與上一則重複',
  cooldown: '這位觀眾還在冷卻時間內',
  busy: '已達每分鐘上限',
  resting: '翻譯服務剛出過問題，暫停送出一段時間',
  quota: '已達本月用量上限',
  language: '翻譯服務判定不是要翻譯的語言',
  same: '譯文與原文相同',
  loading: '本地模型還沒準備好',
  simplified: '譯文混到簡體字',
  nothing: '清理後沒有內容',
  name: '名稱命中封鎖詞',
};

export function createBot({
  config,
  botId,
  broadcasterId,
  filter,
  isBlocked,
  limiter,
  state,
  translator, // 目前使用的翻譯服務，見 translators.js
  send, // (訊息, 是否取消) => { sent, dropCode, cancelled }，排隊過多時為 null
  log,
  now = Date.now,
}) {
  const readCommands = () =>
    new Map(Object.entries(config.commands).map(([name, text]) => [text.trim().toLowerCase(), name]));
  let commands = readCommands();
  let streamerFilter = createStreamerFilter(config, isBlocked);
  // 每家翻譯服務各自的狀況。quotaExhausted：對方明確回報額度用完
  const conditions = new Map();
  const conditionOf = (id) => {
    if (!conditions.has(id)) conditions.set(id, { restUntil: 0, quotaNoticed: false, quotaExhausted: false });
    return conditions.get(id);
  };
  let lastSource = null;
  let lastTranslation = null;

  // 只有乾跑時才顯示跳過原因；不含訊息內容
  const skip = (reason) => {
    if (config.dryRun) log(`[跳過] ${REASONS[reason]}`);
  };

  const quotaReached = ({ id, name }) => {
    const condition = conditionOf(id);
    if (!condition.quotaNoticed) {
      condition.quotaNoticed = true;
      log(`[用量] ${name} 已達上限（${state.describeUsage(id)}），停止翻譯。`);
    }
    skip('quota');
  };

  async function post(message, isCancelled) {
    const result = await send(message, isCancelled);
    if (result?.cancelled) {
      skip('paused');
      return false;
    }
    if (!result) log('[發言] 等候發言的訊息太多，略過一則。');
    else if (!result.sent) log(`[發言] Twitch 沒有送出訊息（原因：${result.dropCode ?? '未說明'}）。`);
    return result?.sent === true;
  }

  // 權限只看 Twitch 提供的使用者 ID 與徽章，不看名稱
  const canManage = (event) =>
    event.chatter_user_id === broadcasterId ||
    (Array.isArray(event.badges) && event.badges.some((badge) => MODERATOR_BADGES.has(badge.set_id)));

  async function runCommand(name) {
    if (name !== 'status') state.setPaused(name === 'pause');
    const status = state.paused ? '翻譯已暫停' : '翻譯運作中';
    log(`[指令] ${status}`);
    await post(`${config.prefix} ${status}，${translator.name} 本月已用 ${state.describeUsage()}`);
  }

  function handleTranslateError(error, service) {
    const condition = conditionOf(service.id);
    // 查不到帳號用量的服務，不會知道額度何時恢復，所以每小時再試一次
    if (error.kind === 'quota' && !service.getUsage) {
      condition.restUntil = now() + REST_AFTER_QUOTA_MS;
      log(`[${service.name}] ${error.message}一小時後再試。`);
      return;
    }
    if (error.kind === 'quota') {
      condition.quotaExhausted = true;
      return quotaReached(service);
    }
    // 金鑰失效時不會自己好，所以休息到重新啟動為止
    condition.restUntil = error.kind === 'auth' ? Infinity : now() + REST_AFTER_ERROR_MS;
    log(`[${service.name}] ${error.message}${error.kind === 'auth' ? '修正後請重新啟動。' : '先休息一分鐘。'}`);
  }

  async function handle(event) {
    if (event.chatter_user_id === botId) return;
    // 聯合聊天室中來自其他頻道的訊息一律不處理，包含指令
    if (event.source_broadcaster_user_id && event.source_broadcaster_user_id !== broadcasterId) return;

    const original = event.message?.text ?? '';
    const command = commands.get(collapseSpaces(removeInvisible(original)).toLowerCase());
    if (command && canManage(event)) return runCommand(command);
    if (state.paused) return skip('paused');

    // 頻道主打的中文翻成外語，其他人的外語翻成中文
    const isStreamer = event.chatter_user_id === broadcasterId;
    const decision = (isStreamer ? streamerFilter : filter)({
      login: event.chatter_user_login,
      text: original,
      fragments: event.message?.fragments,
    });
    if (!decision.translate) return skip(decision.reason);

    const name = event.chatter_user_name ?? '';
    if (isBlocked(name) || isBlocked(event.chatter_user_login ?? '')) return skip('name');

    const { text } = decision;
    const target = isStreamer ? config.streamerLanguage : 'zh';
    const source = `${target}:${text}`; // 換了語言再打同一句，不算重複
    // 頻道主特地用指令再打一次，代表真的要再翻一次
    if (source === lastSource && !decision.explicit) return skip('repeated');
    const limitedId = isStreamer ? null : event.chatter_user_id;
    const limited = limiter.check(limitedId);
    if (limited) return skip(limited);
    if (isStreamer && !translator.translateChinese) return skip('localStreamer');
    if (!isStreamer && translator.id === 'local' && !isLocalLanguage(decision.identified, config.languages)) return skip('unsupported');
    const service = translator; // 等待翻譯時可能換成別家，所以先記住是誰翻的
    const condition = conditionOf(service.id);
    if (now() < condition.restUntil) return skip('resting');
    if (service.ready && !service.ready()) return skip('loading');
    const length = [...text].length;
    if (condition.quotaExhausted || !state.canSpend(length)) return quotaReached(service);

    // 到這裡都沒有等待，所以同時湧入的訊息也不會繞過限制
    state.spend(length);
    limiter.record(limitedId);
    lastSource = source;

    let result;
    try {
      result = await (isStreamer
        ? service.translateChinese(text, target)
        : service.translate(text, decision.identified, decision.kanjiOnly));
    } catch (error) {
      if (error instanceof TranslateError) return handleTranslateError(error, service);
      throw error;
    }
    if (result.billedCharacters > length) state.spend(result.billedCharacters - length, service.id);

    const translation = cleanTranslation(result.text);
    if (!isStreamer && !isWanted(result.sourceLang)) return skip('language');
    if (state.paused) return skip('paused'); // 等待翻譯時可能被暫停
    if (isBlocked(translation)) return skip('blocked');
    if (result.simplified?.length) return skip('simplified');
    if (translation === text) return skip('same');
    if (translation === lastTranslation && !decision.explicit) return skip('repeated');
    const message = formatOutput(name, translation, config.prefix);
    if (!message) return skip('nothing');
    // 對真正要貼出的內容做最後一次檢查（前綴是你自己設定的，不檢查）
    if (isBlocked(message.slice(config.prefix.length))) return skip('blocked');

    lastTranslation = translation;
    if (await post(message, () => state.paused)) {
      const kind = isStreamer ? '頻道主的話' : (LANGUAGE_NAMES[result.sourceLang] ?? '其他外語');
      log(`[翻譯] ${kind} 1 則，本月已用 ${state.describeUsage()}`);
    }
  }

  // sourceLang 是翻譯服務判定的語言，判定不出來時是 null
  const isWanted = (sourceLang) =>
    config.languages === 'all' ? Boolean(sourceLang) && !CHINESE.test(sourceLang) : Boolean(LANGUAGE_NAMES[sourceLang]);

  const refreshQuotaNotice = (id) => {
    const condition = conditionOf(id);
    if (!condition.quotaExhausted && state.canSpend(1, id)) condition.quotaNoticed = false;
  };

  return {
    handle,
    // 執行中更換設定或翻譯服務；冷卻、用量與暫停狀態都保留
    updateSettings(next) {
      ({ config, filter, isBlocked, translator = translator } = next);
      commands = readCommands();
      streamerFilter = createStreamerFilter(config, isBlocked);
      limiter.update(config);
      state.use(translator.id, limitFrom(config, translator));
      refreshQuotaNotice(translator.id);
    },
    // 翻譯服務回報最新用量後，重新判斷額度是否恢復
    updateUsage(usage, id = translator.id) {
      state.syncRemote(usage, id);
      conditionOf(id).quotaExhausted = usage.used >= usage.limit;
      refreshQuotaNotice(id);
    },
  };
}
