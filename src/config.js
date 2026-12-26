// 讀取並檢查 settings 資料夾裡的 config.jsonc 與 blocklist.txt。設定有錯就停止啟動，並指出是哪一項。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SetupError } from './env.js';
import { SERVICE_IDS } from './translators.js';

// 這個資料夾不進 git，每台電腦各有自己的設定
export const SETTINGS_DIR = fileURLToPath(new URL('../settings/', import.meta.url));

// 要翻譯哪些語言：只有英文和日文，或中文以外的所有語言
const LANGUAGE_SCOPES = ['en-ja', 'all'];

// 頻道主自己打的中文：不翻、只翻指令開頭的、每句都翻；以及要翻成哪種語言
const STREAMER_MODES = ['off', 'command', 'all'];
const STREAMER_LANGUAGES = ['en', 'ja', 'ko'];

// 後來才增加的項目。舊的設定檔沒有寫時使用這些值，所以舊檔案不用修改。
export const DEFAULTS = {
  provider: 'deepl',
  languages: 'en-ja',
  azureMonthlyCharLimit: 1_800_000,
  googleMonthlyCharLimit: 400_000,
  streamerMode: 'off',
  streamerLanguage: 'en',
  streamerCommand: '!t',
};

const EXAMPLES = { 'config.jsonc': 'config.example.jsonc', 'blocklist.txt': 'blocklist.example.txt' };

export function describeReadFailure(name, error) {
  return error.code === 'ENOENT'
    ? `找不到 settings/${name}，請把 ${EXAMPLES[name]} 複製成 settings/${name}。`
    : `讀不到 settings/${name}，請確認檔案權限，以及沒有被其他程式鎖住。`;
}

function readText(name, directory = SETTINGS_DIR) {
  try {
    return readFileSync(join(directory, name), 'utf8').replace(/^\uFEFF/, '');
  } catch (error) {
    throw new SetupError(describeReadFailure(name, error));
  }
}

// 去掉註解與多餘的逗號；引號裡面的文字保持原樣。
export function parseJsonc(source) {
  const keepStrings = (match) => (match.startsWith('"') ? match : '');
  const cleaned = source
    .replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, keepStrings)
    .replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, keepStrings);
  return JSON.parse(cleaned);
}

function requireInteger(config, name, min, max) {
  const value = config[name];
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new SetupError(`config.jsonc 的 ${name} 必須是 ${min} 到 ${max} 之間的整數。`);
  }
}

function requireNames(config, name) {
  const value = config[name];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new SetupError(`config.jsonc 的 ${name} 必須是文字清單，例如 ["a", "b"]。`);
  }
}

export function validateConfig(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new SetupError('config.jsonc 的內容必須包在 { } 裡面。');
  }
  const config = { ...DEFAULTS, ...input };
  const { prefix } = config;
  if (
    typeof prefix !== 'string' ||
    !/^[^\s\/.!@]/u.test(prefix) ||
    /[\p{Cc}\p{Cf}]/u.test(prefix) ||
    [...prefix].length > 20
  ) {
    throw new SetupError('config.jsonc 的 prefix 必須是 1 到 20 個字，而且不能以空格或 / . ! @ 開頭。');
  }
  requireInteger(config, 'minCharsEnglish', 1, 500);
  requireInteger(config, 'minCharsJapanese', 1, 500);
  requireInteger(config, 'maxSourceChars', 1, 500);
  if (typeof config.dryRun !== 'boolean') {
    throw new SetupError('config.jsonc 的 dryRun 只能填 true 或 false，不要加引號。');
  }
  requireInteger(config, 'cooldownSeconds', 0, 3600);
  requireInteger(config, 'maxPerMinute', 1, 20);
  if (!SERVICE_IDS.includes(config.provider)) {
    throw new SetupError(`config.jsonc 的 provider 只能填 ${SERVICE_IDS.map((id) => `"${id}"`).join('、')}。`);
  }
  if (!LANGUAGE_SCOPES.includes(config.languages)) {
    throw new SetupError('config.jsonc 的 languages 只能填 "en-ja" 或 "all"。');
  }
  requireInteger(config, 'monthlyCharLimit', 0, 1_000_000_000);
  requireInteger(config, 'azureMonthlyCharLimit', 0, 1_000_000_000);
  requireInteger(config, 'googleMonthlyCharLimit', 0, 1_000_000_000);
  const commands = ['pause', 'resume', 'status'].map((name) => config.commands?.[name]);
  if (
    commands.some((command) => typeof command !== 'string' || !/^!\S/.test(command)) ||
    new Set(commands.map((command) => command.trim().toLowerCase())).size !== 3
  ) {
    throw new SetupError('config.jsonc 的 commands 要有 pause、resume、status，都以 ! 開頭且不能重複。');
  }
  if (!STREAMER_MODES.includes(config.streamerMode)) {
    throw new SetupError('config.jsonc 的 streamerMode 只能填 "off"、"command" 或 "all"。');
  }
  if (!STREAMER_LANGUAGES.includes(config.streamerLanguage)) {
    throw new SetupError('config.jsonc 的 streamerLanguage 只能填 "en"、"ja" 或 "ko"。');
  }
  const { streamerCommand } = config;
  if (typeof streamerCommand !== 'string' || !/^![^\s!]{1,19}$/u.test(streamerCommand)) {
    throw new SetupError('config.jsonc 的 streamerCommand 必須以 ! 開頭，中間沒有空格，最多 20 個字。');
  }
  // 沒有開啟時不檢查，否則已經把 !t 用在別的指令的舊設定檔會無法啟動
  if (
    config.streamerMode !== 'off' &&
    commands.some((command) => command.trim().toLowerCase() === streamerCommand.toLowerCase())
  ) {
    throw new SetupError('config.jsonc 的 streamerCommand 不能和暫停、恢復、查看狀態的指令相同。');
  }
  requireNames(config, 'ignoredBots');
  requireNames(config, 'thirdPartyEmotes');
  return config;
}

// 需要連線 Twitch 的程式才會檢查頻道；離線試打時可以先不填。
export function requireChannel(config) {
  const channel = typeof config.channel === 'string' ? config.channel.trim().toLowerCase() : '';
  if (!/^[a-z0-9_]{1,25}$/.test(channel)) {
    throw new SetupError('請在 config.jsonc 的 channel 填入頻道網址 twitch.tv/ 後面的英文帳號。');
  }
  return channel;
}

export function parseConfig(source) {
  let config;
  try {
    config = parseJsonc(source);
  } catch {
    throw new SetupError('config.jsonc 的格式有誤，請檢查是否少了雙引號、逗號或括號。');
  }
  return validateConfig(config);
}

export function parseBlocklist(source) {
  return source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

// 兩個設定檔的原始文字
export const readSources = (directory) => ({
  config: readText('config.jsonc', directory),
  blocklist: readText('blocklist.txt', directory),
});

export const loadConfig = () => parseConfig(readText('config.jsonc'));
export const loadBlocklist = () => parseBlocklist(readText('blocklist.txt'));
