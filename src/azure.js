// 與微軟 Azure Translator（v3）溝通。
import { TranslateError } from './translate-error.js';
import { requestJson } from './translate-request.js';

const URL_TRANSLATE =
  'https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&textType=plain';
const QUOTA_CODE = 403001; // 免費額度用完

const MESSAGES = {
  auth: 'Azure 不接受這把金鑰。請確認金鑰複製完整；如果建立資源時選的不是 Global，也要填 AZURE_TRANSLATOR_REGION。',
  quota: 'Azure 本期的免費額度已經用完。',
  rate: 'Azure 表示請求太頻繁，請稍後再試。',
  request: 'Azure 不接受這個請求（可能是不支援的語言或參數）。',
  server: 'Azure 伺服器暫時有問題，請稍後再試。',
  network: '連不上 Azure，請檢查網路。',
  response: 'Azure 回傳了看不懂的內容。',
};

const fail = (kind, status) => new TranslateError(MESSAGES[kind], kind, status);

function kindOf(status, data) {
  if (Number(data?.error?.code) === QUOTA_CODE) return 'quota';
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate';
  if (status >= 500) return 'server';
  return 'request';
}

// 平常不指定來源語言，讓 Azure 自己判定；from 是已經確定的來源語言，to 是要翻成的語言。region 只有非 Global 的資源才需要。
export async function translate(text, { key, region, from, to = 'zh-Hant', fetchImpl }) {
  const { data, headers } = await requestJson(`${URL_TRANSLATE}&to=${to}${from ? `&from=${from}` : ''}`, {
    headers: {
      'Ocp-Apim-Subscription-Key': key,
      ...(region && { 'Ocp-Apim-Subscription-Region': region }),
    },
    body: [{ Text: text }],
    fail,
    kindOf,
    fetchImpl,
  });
  const translated = data?.[0]?.translations?.[0]?.text;
  if (typeof translated !== 'string') throw fail('response');
  const billed = Number(headers.get('X-metered-usage') ?? NaN);
  return {
    text: translated,
    sourceLang: from?.toUpperCase() ?? data[0].detectedLanguage?.language?.toUpperCase() ?? null,
    billedCharacters: Number.isInteger(billed) ? billed : null,
  };
}
