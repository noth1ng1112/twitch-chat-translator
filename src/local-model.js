// 管理本地模型的載入與釋放，讓機器人知道現在能不能翻譯。
import { createOllama } from './ollama.js';
import { TranslateError } from './translate-error.js';

const MODEL = 'qwen3.5:9b';
const TIMEOUT_MS = 10_000;
const RETRY_MS = 15_000;

export function createLocalModel({
  log = () => {},
  onState = () => {}, // 狀態改變時通知，給設定網頁顯示
  now = Date.now,
  ollama = createOllama({
    url: process.env.OLLAMA_URL || 'http://localhost:11434',
    model: MODEL,
    timeoutMs: TIMEOUT_MS,
  }),
} = {}) {
  let state = 'idle'; // idle（還沒載入）、loading、ready、stopped
  let retryAt = 0;
  const setState = (next) => {
    state = next;
    onState(next);
  };

  async function load() {
    setState('loading');
    log('[本地模型] 載入中，完成前的留言不會翻譯。');
    try {
      await ollama.load();
    } catch (error) {
      if (!(error instanceof TranslateError)) throw error;
      if (state === 'stopped') return;
      setState('idle');
      retryAt = now() + RETRY_MS;
      log(`[本地模型] ${error.message}`);
      return;
    }
    // 載入途中已經換成別家，就把剛載入的模型釋放掉
    if (state === 'stopped') return void (await ollama.unload().catch(() => {}));
    setState('ready');
    log('[本地模型] 已就緒。');
  }

  // 還沒載入就開始載入。載入失敗後，過一陣子有新留言時會再試
  function ready() {
    if (state === 'idle' && now() >= retryAt) load();
    return state === 'ready';
  }

  return {
    ready,
    async translate(text, language, kanjiOnly) {
      try {
        const result = await ollama.translate(text, language, kanjiOnly);
        // 模型不回報語言，用本機判斷的結果
        return { ...result, sourceLang: language.toUpperCase(), billedCharacters: null };
      } catch (error) {
        // Ollama 可能重新啟動過，下次要重新載入；內容不能用則和載入無關
        if (error.kind !== 'response' && state === 'ready') setState('idle');
        throw error;
      }
    },
    // 不再使用時釋放顯示卡記憶體
    async stop() {
      const loading = state === 'loading';
      setState('stopped');
      if (!loading) await ollama.unload().catch(() => {});
    },
    // 給檢查指令用：等到載入完成，失敗就丟出錯誤
    load: () => ollama.load(),
  };
}
