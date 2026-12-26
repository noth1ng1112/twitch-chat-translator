// 讀寫 settings 資料夾裡的 config.jsonc 與 blocklist.txt。
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULTS, describeReadFailure, parseConfig, parseJsonc, requireChannel, validateConfig } from '../src/config.js';
import { SetupError } from '../src/env.js';
import { collapseSpaces } from '../src/text.js';
import { updateJsonc } from './jsonc-edit.js';

const BOM = '\uFEFF';
const FIELDS = [
  'channel', 'provider', 'languages', 'dryRun', 'cooldownSeconds', 'maxPerMinute',
  'monthlyCharLimit', 'azureMonthlyCharLimit', 'googleMonthlyCharLimit', 'commands', 'prefix',
  'minCharsEnglish', 'minCharsJapanese', 'maxSourceChars', 'ignoredBots', 'thirdPartyEmotes',
  'streamerMode', 'streamerLanguage', 'streamerCommand',
];

// 舊的設定檔可能沒有這些項目，第一次存檔時會連同說明補上
const ADDABLE = {
  provider: '使用哪一家翻譯服務："deepl"、"azure"、"google" 或 "local"（自己電腦上的模型，不用金鑰）',
  languages: '要翻譯的語言："en-ja" 只翻英文和日文，"all" 翻中文以外的所有語言（本地模型只支援其中一部分）',
  azureMonthlyCharLimit: 'Azure 每月最多用幾個字元。免費方案是每月 2000000，請留一些空間',
  googleMonthlyCharLimit: 'Google 每月最多用幾個字元。每月前 500000 免費，超過會直接收費，請不要設超過',
  streamerMode: '頻道主打的中文要不要翻成外語："off" 不翻，"command" 只翻指令開頭的，"all" 每句都翻',
  streamerLanguage: '頻道主的話要翻成："en" 英文、"ja" 日文、"ko" 韓文',
  streamerCommand: '頻道主的翻譯指令，以 ! 開頭，中間不能有空格',
};

// field：出錯的欄位名稱；status：要回給瀏覽器的 HTTP 代碼
export class RequestError extends Error {
  constructor(message, { status = 400, field = null } = {}) {
    super(message);
    this.status = status;
    this.field = field;
  }
}

function toRequestError(error) {
  if (!(error instanceof SetupError)) throw error;
  const field = FIELDS.find((name) => error.message.includes(name)) ?? null;
  // 訊息會顯示在欄位旁邊，所以不用再寫出英文的欄位名稱
  return new RequestError(error.message.replace(new RegExp(`\\s*config\\.jsonc 的 ${field}\\s*`), '這一項'), { field });
}

const versionOf = (text) => createHash('sha256').update(text).digest('hex');

// 只留下認得的欄位，並整理聊天指令的空格（機器人比對時也會合併空格）
function pickValues(input) {
  if (input === null || typeof input !== 'object') throw new RequestError('送出的內容格式不正確。');
  const values = Object.fromEntries(FIELDS.map((name) => [name, input[name] ?? null]));
  const { commands, streamerCommand } = values;
  // 用中文輸入法打的全形「！」也接受
  if (typeof streamerCommand === 'string') values.streamerCommand = streamerCommand.normalize('NFKC').trim();
  values.commands = Object.fromEntries(
    ['pause', 'resume', 'status'].map((name) => {
      const text = commands?.[name];
      return [name, typeof text === 'string' ? collapseSpaces(text) : null];
    }),
  );
  return values;
}

export function checkValues(input, { needsChannel = true } = {}) {
  const values = pickValues(input);
  try {
    validateConfig(values);
    if (needsChannel) values.channel = requireChannel(values);
  } catch (error) {
    throw toRequestError(error);
  }
  return values;
}

export function createSettingsFiles(directory) {
  const read = (name) => {
    try {
      return readFileSync(join(directory, name), 'utf8');
    } catch (error) {
      throw new RequestError(describeReadFailure(name, error), { status: 500 });
    }
  };

  const readCurrent = (name, version) => {
    const text = read(name);
    if (versionOf(text) !== version) {
      throw new RequestError(`${name} 在你編輯期間被別處修改過，為了不蓋掉那次修改，這次沒有存檔。`, { status: 409 });
    }
    return text;
  };

  // 直接寫進原檔而不換名取代，否則 Docker 裡的機器人會一直看到舊檔案
  const write = (name, before, after) => {
    if (before === after) return { changed: false, version: versionOf(before) };
    const file = join(directory, name);
    try {
      copyFileSync(file, `${file}.bak`);
    } catch {
      throw new RequestError(`無法建立備份 ${name}.bak，所以沒有存檔。請確認 settings 資料夾的權限。`, { status: 500 });
    }
    try {
      writeFileSync(file, after);
    } catch {
      throw new RequestError(`寫入 ${name} 失敗。請檢查內容，必要時用 ${name}.bak 還原。`, { status: 500 });
    }
    return { changed: true, version: versionOf(after) };
  };

  return {
    readConfig() {
      const text = read('config.jsonc');
      const source = text.replace(BOM, '');
      let values;
      try {
        values = parseJsonc(source);
      } catch {
        values = null;
      }
      if (values === null || typeof values !== 'object' || Array.isArray(values)) {
        throw new RequestError(
          'config.jsonc 的格式有誤，網頁無法修改。請用文字編輯器修正，或用 config.jsonc.bak 還原。',
          { status: 500 },
        );
      }
      let problem = null;
      try {
        parseConfig(source);
        requireChannel(values);
      } catch (error) {
        if (!(error instanceof SetupError)) throw error;
        problem = error.message;
      }
      return {
        version: versionOf(text),
        values: Object.fromEntries(FIELDS.map((name) => [name, values[name] ?? DEFAULTS[name] ?? null])),
        problem,
      };
    },

    saveConfig({ version, values: input }) {
      const values = checkValues(input);
      const text = readCurrent('config.jsonc', version);
      const bom = text.startsWith(BOM) ? BOM : '';
      let after;
      try {
        after = bom + updateJsonc(text.slice(bom.length), values, ADDABLE);
      } catch {
        throw new RequestError('config.jsonc 少了某些項目或格式有誤，沒有存檔。請先用文字編輯器補上。', { status: 500 });
      }
      return { ...write('config.jsonc', text, after), values };
    },

    readBlocklist() {
      const text = read('blocklist.txt');
      return { version: versionOf(text), text: text.replace(BOM, '').replaceAll('\r\n', '\n') };
    },

    saveBlocklist({ version, text: input }) {
      if (typeof input !== 'string') throw new RequestError('送出的內容格式不正確。');
      const text = readCurrent('blocklist.txt', version);
      const bom = text.startsWith(BOM) ? BOM : '';
      const newline = text.includes('\r\n') ? '\r\n' : '\n';
      return write('blocklist.txt', text, bom + input.replace(/\r\n?|\n/g, newline));
    },
  };
}
