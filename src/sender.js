// 依序發言，每則至少間隔一段時間，避免超過 Twitch 的發言限制。失敗不重試。
const GAP_MS = 1_600; // 約 30 秒 18 則，低於一般帳號 30 秒 20 則的限制
const MAX_WAITING = 5;

export function createSender({ deliver, gapMs = GAP_MS }) {
  let waiting = 0;
  let tail = Promise.resolve();

  // 回傳 deliver 的結果；排隊太多時直接放棄，回傳 null。
  // 輪到它時若 isCancelled() 為 true（例如已暫停）就不送出。
  return (message, isCancelled = () => false) => {
    if (waiting >= MAX_WAITING) return Promise.resolve(null);
    waiting += 1;
    const result = tail.then(() =>
      isCancelled() ? { sent: false, cancelled: true } : deliver(message),
    );
    const settled = result.then(() => {}, () => {});
    settled.then(() => {
      waiting -= 1;
    });
    tail = settled.then(() => new Promise((resolve) => setTimeout(resolve, gapMs)));
    return result;
  };
}
