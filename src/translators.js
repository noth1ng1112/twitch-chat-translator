// 可以使用的翻譯服務。要增加一家，在 SERVICES 加一項，並在 config.js 加上它的用量上限。
import * as azure from './azure.js';
import * as deepl from './deepl.js';
import { readRegion, requireSecret, SetupError } from './env.js';
import * as google from './google.js';
import { createLocalModel } from './local-model.js';

// 雲端服務平常自己判定語言，只用漢字寫的日文才需要告訴它
const fromOf = (kanjiOnly) => (kanjiOnly ? 'ja' : undefined);
// DeepL 翻成英文時要指定是美式或英式
const DEEPL_TARGETS = { en: 'EN-US', ja: 'JA', ko: 'KO' };

// limitKey：config.jsonc 裡，這一家的每月用量上限是哪一項；null 代表不限
const SERVICES = {
  deepl: {
    name: 'DeepL',
    limitKey: 'monthlyCharLimit',
    connect() {
      const key = requireSecret('DEEPL_API_KEY');
      return {
        translate: (text, language, kanjiOnly) => deepl.translate(text, { key, from: fromOf(kanjiOnly) }),
        translateChinese: (text, to) => deepl.translate(text, { key, from: 'zh', to: DEEPL_TARGETS[to] }),
        getUsage: () => deepl.getUsage({ key }),
      };
    },
  },
  azure: {
    name: 'Azure',
    limitKey: 'azureMonthlyCharLimit',
    connect() {
      const key = requireSecret('AZURE_TRANSLATOR_KEY');
      const region = readRegion('AZURE_TRANSLATOR_REGION');
      return {
        translate: (text, language, kanjiOnly) => azure.translate(text, { key, region, from: fromOf(kanjiOnly) }),
        translateChinese: (text, to) => azure.translate(text, { key, region, from: 'zh-Hant', to }),
      };
    },
  },
  google: {
    name: 'Google',
    limitKey: 'googleMonthlyCharLimit',
    connect() {
      const key = requireSecret('GOOGLE_TRANSLATE_KEY');
      return {
        translate: (text, language, kanjiOnly) => google.translate(text, { key, from: fromOf(kanjiOnly) }),
        translateChinese: (text, to) => google.translate(text, { key, from: 'zh-TW', to }),
      };
    },
  },
  local: {
    name: '本地模型',
    limitKey: null,
    connect: createLocalModel,
  },
};

export const SERVICE_IDS = Object.keys(SERVICES);

// translate：(文字, 猜測的語言代碼（只有本地模型會用）, 是不是只用漢字寫的日文) => { text, sourceLang, billedCharacters }，sourceLang 英文是 EN、日文是 JA
// translateChinese：(頻道主打的中文, 'en'、'ja' 或 'ko') => 同上；還不支援的服務沒有這一項
// getUsage：() => { used, limit }，查不到帳號總用量的服務沒有這一項，只能靠本機紀錄
// simplified：譯文裡的簡體字，只有本地模型會檢查
// hooks：{ log, onState }，只有本地模型會用到
// ready、stop：需要先載入的服務才有。ready() 回傳現在能不能翻譯，stop() 釋放資源
export function createTranslator(id, hooks = {}) {
  const { name, limitKey, connect } = SERVICES[id];
  return { id, name, limitKey, ...connect(hooks) };
}

export const limitFrom = (config, { limitKey }) => (limitKey ? config[limitKey] : Infinity);

// 執行中換服務。換不成就沿用原本那家，並用 problem 說明原因，其他設定仍可套用。
export function switchTranslator(current, id, create = createTranslator) {
  if (id === current.id) return { translator: current, problem: null };
  try {
    return { translator: create(id), problem: null };
  } catch (error) {
    if (!(error instanceof SetupError)) throw error;
    return { translator: current, problem: error.message };
  }
}
