// 讀寫 data 資料夾裡的 JSON 檔。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SetupError } from './env.js';

export const DATA_DIR = fileURLToPath(new URL('../data/', import.meta.url));

// 檔案不存在時回傳 null，內容壞掉時回傳 undefined
export function readJson(directory, name) {
  let source;
  try {
    source = readFileSync(join(directory, name), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new SetupError(`讀不到 data/${name}，請確認檔案沒有被其他程式鎖住。`);
  }
  try {
    return JSON.parse(source);
  } catch {
    return undefined;
  }
}

// 先寫暫存檔再換名，避免寫到一半斷電而弄壞原檔
export function writeJson(directory, name, value) {
  const temporary = join(directory, name.replace(/\.json$/, '.tmp.json'));
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
    renameSync(temporary, join(directory, name));
  } catch {
    throw new SetupError('無法寫入 data 資料夾，請確認磁碟空間與資料夾權限。');
  }
}
