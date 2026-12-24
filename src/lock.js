// 防止同時執行兩個機器人（例如本機和 Docker 各開一個）。
// 執行中的程式會每 10 秒更新一次 data/bot.lock。新啟動的程式若看到內容有變動，
// 就知道已經有一個在執行；一直沒變動則代表上次沒有正常關閉，可以接手。
// 只比對內容、不比對時間或程式編號，因為本機與 Docker 的這些資訊不能互通。
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SetupError } from './env.js';
import { DATA_DIR } from './json-file.js';

const HEARTBEAT_MS = 10_000;
const STALE_MS = 25_000;
const POLL_MS = 1_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function read(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    return error.code === 'ENOENT' ? null : '';
  }
}

export async function acquireLock({
  directory = DATA_DIR,
  log = () => {},
  onLost = () => {},
  heartbeatMs = HEARTBEAT_MS,
  staleMs = STALE_MS,
  pollMs = POLL_MS,
} = {}) {
  const file = join(directory, 'bot.lock');
  const id = randomUUID();
  let beat = 0;

  const tryCreate = () => {
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      writeFileSync(file, `${id} ${beat}`, { flag: 'wx', mode: 0o600 });
      return true;
    } catch (error) {
      if (error.code === 'EEXIST') return false;
      throw new SetupError('無法寫入 data 資料夾，請確認磁碟空間與資料夾權限。');
    }
  };

  while (!tryCreate()) {
    const before = read(file);
    log(`[啟動] 上次可能沒有正常關閉，正在確認是否有另一個機器人在執行（最多 ${Math.ceil(staleMs / 1000)} 秒）。`);
    let current = before;
    for (let waited = 0; waited < staleMs && current === before; waited += pollMs) {
      await sleep(pollMs);
      current = read(file);
    }
    if (current === before) rmSync(file, { force: true });
    else if (current !== null) {
      throw new SetupError('已經有另一個機器人在執行（本機或 Docker），請先停止它。');
    }
  }

  const timer = setInterval(() => {
    if (!read(file)?.startsWith(id)) {
      clearInterval(timer);
      return onLost(new SetupError('偵測到另一個機器人接手執行，這一個先停止。'));
    }
    beat += 1;
    try {
      writeFileSync(file, `${id} ${beat}`);
    } catch {
      // 暫時寫不進去就等下一次
    }
  }, heartbeatMs);

  return function release() {
    clearInterval(timer);
    if (read(file)?.startsWith(id)) rmSync(file, { force: true });
  };
}
