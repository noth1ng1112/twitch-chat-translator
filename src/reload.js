// 執行中自動套用 config.jsonc 與 blocklist.txt 的修改。
// 定時比對內容而不用檔案通知，因為 Docker 掛載的檔案不一定收得到通知。
import { parseBlocklist, parseConfig, requireChannel } from './config.js';
import { SetupError } from './env.js';

export const RELOAD_MS = 2_000;

const keyOf = ({ config, blocklist }) => JSON.stringify([config, blocklist]);

// read: () => { config, blocklist }，兩個檔案的原始文字
// apply: ({ config, words }) => void
// 回傳檢查函式，由呼叫的人定時執行
export function createReloader({ initial, read, apply, log }) {
  const startChannel = requireChannel(parseConfig(initial.config));
  let applied = keyOf(initial);
  let pending = null; // 上一次看到、還沒套用的內容
  let reported = null; // 已經提示過的錯誤，避免每兩秒重複一次

  const reject = (id, message) => {
    if (reported === id) return;
    reported = id;
    log(`[設定] ${message}繼續使用原本的設定。`);
  };

  return function check() {
    let sources;
    try {
      sources = read();
    } catch (error) {
      pending = null;
      return reject('read', error instanceof SetupError ? error.message : '讀不到設定檔。');
    }

    const key = keyOf(sources);
    if (key === applied) {
      pending = null;
      reported = null;
      return;
    }
    // 連續兩次內容相同才套用，避免讀到寫一半的檔案
    if (key !== pending) {
      pending = key;
      return;
    }
    if (key === reported) return;

    let config;
    let channel;
    try {
      config = parseConfig(sources.config);
      channel = requireChannel(config);
      apply({ config, words: parseBlocklist(sources.blocklist) });
    } catch (error) {
      return reject(key, error instanceof SetupError ? error.message : '新設定無法套用。');
    }
    applied = key;
    pending = null;
    reported = null;
    log('[設定] 已套用新的設定。');
    if (channel !== startChannel) log('[設定] 頻道要重新啟動機器人才會更換，目前仍在原本的頻道。');
  };
}
