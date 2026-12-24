// 讀取金鑰。錯誤訊息只會提到「欄位名稱」，絕對不會包含欄位的內容。
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);

export class SetupError extends Error {}

// 讀取 .env（Docker 會把它以唯讀檔案掛載進來）。沒有 .env 時，改用已設定的環境變數。
export function loadEnv() {
  const envPath = fileURLToPath(new URL('.env', root));
  if (!existsSync(envPath)) return;
  try {
    process.loadEnvFile(envPath);
  } catch {
    throw new SetupError('讀不到 .env，請確認檔案沒有被其他程式鎖住。');
  }
}

// 資源所在地區，可以不填。Azure 網頁顯示 East Asia、程式要用 eastasia，兩種寫法都接受。
export function readRegion(name, env = process.env) {
  const value = (env[name] ?? '').replace(/\s/g, '').toLowerCase();
  if (!/^[a-z0-9]*$/.test(value)) throw new SetupError(`${name} 只能填英文地區代碼，例如 eastasia。`);
  return value === 'global' ? '' : value;
}

export function requireSecret(name, env = process.env) {
  const value = (env[name] ?? '').trim();
  if (!value) {
    const wrongName = existsSync(new URL('.env.txt', root));
    throw new SetupError(
      wrongName
        ? '找到的檔名是 .env.txt，請改名為 .env（去掉 .txt）。'
        : `${name} 還沒有填。請在 .env 的 ${name}= 後面貼上金鑰並存檔。`,
    );
  }
  // 金鑰只會有一般英數字與符號；混進空白或全形字通常是複製時多選到了。
  if (!/^[\x21-\x7e]+$/.test(value)) {
    throw new SetupError(`${name} 裡有空格或全形字，請重新複製貼上一次。`);
  }
  return value;
}
