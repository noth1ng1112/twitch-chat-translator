// 每位使用者的冷卻時間，以及全頻道每分鐘的上限。
const MINUTE = 60_000;

export class RateLimiter {
  #cooldownMs;
  #maxPerMinute;
  #now;
  #lastByUser = new Map();
  #recent = [];

  constructor({ now = Date.now, ...limits }) {
    this.#now = now;
    this.update(limits);
  }

  // 更換限制，已經累計的紀錄保留
  update({ cooldownSeconds, maxPerMinute }) {
    this.#cooldownMs = cooldownSeconds * 1000;
    this.#maxPerMinute = maxPerMinute;
  }

  // 可以翻譯時回傳 null，否則回傳原因。userId 是 null 時（頻道主）不受冷卻限制，只算每分鐘的則數
  check(userId) {
    const now = this.#now();
    this.#recent = this.#recent.filter((time) => now - time < MINUTE);
    for (const [id, time] of this.#lastByUser) {
      if (now - time >= this.#cooldownMs) this.#lastByUser.delete(id); // 不讓名單無限變長
    }
    if (this.#lastByUser.has(userId)) return 'cooldown';
    if (this.#recent.length >= this.#maxPerMinute) return 'busy';
    return null;
  }

  record(userId) {
    const now = this.#now();
    if (userId !== null) this.#lastByUser.set(userId, now);
    this.#recent.push(now);
  }
}
