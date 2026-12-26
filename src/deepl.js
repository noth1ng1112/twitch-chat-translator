// 與 DeepL API Free 溝通。這裡不會自動重試：失敗就回報，由呼叫的人決定。
import { TranslateError } from './translate-error.js';
import { requestJson } from './translate-request.js';

const BASE_URL = 'https://api-free.deepl.com';

const MESSAGES = {
  auth: 'DeepL 不接受這把金鑰。請確認複製完整，而且是「API」金鑰。',
  quota: 'DeepL 本期的免費額度已經用完。',
  rate: 'DeepL 表示請求太頻繁，請稍後再試。',
  request: 'DeepL 不接受這個請求（可能是不支援的語言或參數）。',
  server: 'DeepL 伺服器暫時有問題，請稍後再試。',
  network: '連不上 DeepL，請檢查網路。',
  response: 'DeepL 回傳了看不懂的內容。',
};

export class DeepLError extends TranslateError {
  constructor(kind, status) {
    super(MESSAGES[kind], kind, status);
    this.name = 'DeepLError';
  }
}

function kindFromStatus(status) {
  if (status === 401 || status === 403) return 'auth';
  if (status === 456) return 'quota';
  if (status === 429 || status === 529) return 'rate';
  if (status >= 500) return 'server';
  return 'request';
}

async function call(path, { key, body, fetchImpl }) {
  const { data } = await requestJson(BASE_URL + path, {
    headers: { Authorization: `DeepL-Auth-Key ${key}` },
    body,
    fail: (kind, status) => new DeepLError(kind, status),
    kindOf: kindFromStatus,
    fetchImpl,
  });
  return data;
}

// 平常不指定來源語言，讓 DeepL 自己判定，之後才能濾掉不是英文或日文的訊息。
// from：已經確定的來源語言（例：'ja'），只有 DeepL 容易猜錯時才指定。to：要翻成的語言。
export async function translate(text, { from, to = 'ZH-HANT', ...options }) {
  const data = await call('/v2/translate', {
    ...options,
    body: {
      text: [text],
      target_lang: to,
      show_billed_characters: true,
      ...(from && { source_lang: from.toUpperCase() }),
    },
  });
  const result = data?.translations?.[0];
  if (typeof result?.text !== 'string') throw new DeepLError('response');
  return {
    text: result.text,
    sourceLang: from?.toUpperCase() ?? result.detected_source_language ?? null,
    billedCharacters: result.billed_characters ?? null,
  };
}

export async function getUsage(options) {
  const data = await call('/v2/usage', options);
  if (!Number.isFinite(data?.character_count) || !Number.isFinite(data?.character_limit)) {
    throw new DeepLError('response');
  }
  return { used: data.character_count, limit: data.character_limit };
}
