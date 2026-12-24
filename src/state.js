// 記錄每家翻譯服務的本月用量與暫停狀態，存在 data/state.json，重開後仍保留。
// 檔案裡的 used 是 DeepL 的用量，其他服務放在 others；這樣舊檔案能直接沿用，退回舊版程式也讀得懂。
import { DATA_DIR, readJson, writeJson } from './json-file.js';

const FILE = 'state.json';

export function createStateStore(directory = DATA_DIR) {
  return {
    load: () => readJson(directory, FILE),
    save: (value) => writeJson(directory, FILE, value),
  };
}

// 以台灣時間（UTC+8）判斷月份，例如 "2026-12"
export const monthOf = (time) => new Date(time + 8 * 3_600_000).toISOString().slice(0, 7);

const isCount = (value) => Number.isInteger(value) && value >= 0;
const isCounts = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every(isCount);

export class BotState {
  #store;
  #service; // 目前使用的翻譯服務
  #limits = new Map();
  #now;
  #data;
  #remotes = new Map(); // 各家回報的用量，以及那之後本機又用掉的字元

  constructor({ store, limit, service = 'deepl', now = Date.now }) {
    this.#store = store;
    this.#now = now;
    const saved = store.load();
    const isValid =
      typeof saved?.month === 'string' &&
      isCount(saved.used) &&
      (saved.others === undefined || isCounts(saved.others)) &&
      typeof saved.paused === 'boolean';
    // 檔案存在但讀不懂時，不確定原本是否暫停，所以先暫停，由你決定要不要恢復
    this.damaged = saved !== null && !isValid;
    this.#data = isValid
      ? { month: saved.month, used: saved.used, others: { ...saved.others }, paused: saved.paused, service: saved.service }
      : { month: monthOf(now()), used: 0, others: {}, paused: this.damaged };
    this.use(service, limit);
  }

  #rollOver() {
    const month = monthOf(this.#now());
    if (month !== this.#data.month) this.#data = { ...this.#data, month, used: 0, others: {} };
  }

  get paused() {
    return this.#data.paused;
  }

  setPaused(paused) {
    this.#data.paused = paused;
    this.#store.save(this.#data);
  }

  // 切換使用的服務與它的上限；各家的用量都保留
  use(service, limit) {
    this.#service = service;
    this.#limits.set(service, limit);
    this.#rollOver();
    this.#saveForDisplay('service', service);
  }

  // 本地模型的狀態：loading、ready、idle（連不上或載入失敗）、stopped
  setLocalModel(value) {
    this.#saveForDisplay('localModel', value);
  }

  // 只給設定網頁顯示用，存不進去也不影響翻譯
  #saveForDisplay(name, value) {
    if (this.#data[name] === value || this.damaged) return;
    this.#data[name] = value;
    try {
      this.#store.save(this.#data);
    } catch {}
  }

  // 本機紀錄與服務回報，取較大的那個
  usedBy(service) {
    this.#rollOver();
    const local = service === 'deepl' ? this.#data.used : (this.#data.others[service] ?? 0);
    const remote = this.#remotes.get(service);
    return Math.max(local, remote ? remote.used + remote.since : 0);
  }

  limitOf(service) {
    return Math.min(this.#limits.get(service) ?? 0, this.#remotes.get(service)?.limit ?? Infinity);
  }

  get used() {
    return this.usedBy(this.#service);
  }

  get limit() {
    return this.limitOf(this.#service);
  }

  // 例如「20 / 400,000 字元」；沒有上限時只寫用量
  describeUsage(service = this.#service) {
    const format = (number) => number.toLocaleString('en-US');
    const limit = this.limitOf(service);
    return `${format(this.usedBy(service))}${limit === Infinity ? '' : ` / ${format(limit)}`} 字元`;
  }

  canSpend(characters, service = this.#service) {
    return this.usedBy(service) + characters <= this.limitOf(service);
  }

  // 送出翻譯之前就先記帳並存檔；存檔失敗會丟出錯誤，翻譯也就不會送出
  spend(characters, service = this.#service) {
    this.#rollOver();
    if (service === 'deepl') this.#data.used += characters;
    else this.#data.others[service] = (this.#data.others[service] ?? 0) + characters;
    const remote = this.#remotes.get(service);
    if (remote) remote.since += characters;
    this.#store.save(this.#data);
  }

  syncRemote({ used, limit }, service = this.#service) {
    this.#remotes.set(service, { used, limit, since: 0 });
  }
}
