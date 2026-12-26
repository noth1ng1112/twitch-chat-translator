// 與 Google Cloud Translation Basic（v2）溝通。超過免費額度會直接收費，所以要靠用量上限擋住。
import { TranslateError } from './translate-error.js';
import { requestJson } from './translate-request.js';

const URL_TRANSLATE = 'https://translation.googleapis.com/language/translate/v2';

const MESSAGES = {
  auth: 'Google 不接受這次使用。請確認金鑰複製完整、已啟用 Cloud Translation API，而且專案已連結帳單帳戶。',
  quota: '已達你在 Google 後台設定的每日用量上限。',
  rate: 'Google 表示請求太頻繁，請稍後再試。',
  request: 'Google 不接受這個請求（可能是不支援的語言或參數）。',
  server: 'Google 伺服器暫時有問題，請稍後再試。',
  network: '連不上 Google，請檢查網路。',
  response: 'Google 回傳了看不懂的內容。',
};

const fail = (kind, status) => new TranslateError(MESSAGES[kind], kind, status);

// 金鑰錯誤是 400，用量超過是 403，所以不能只看代碼。內容只用來分類，不會顯示。
function kindOf(status, data) {
  const { message, errors, details } = data?.error ?? {};
  const clues = JSON.stringify([message, errors, details]);
  if (/daily ?limit/i.test(clues)) return 'quota';
  if (status === 429 || /rate ?limit/i.test(clues)) return 'rate';
  if (status === 401 || status === 403 || clues.includes('API_KEY_INVALID')) return 'auth';
  if (status >= 500) return 'server';
  return 'request';
}

// 平常不指定來源語言，讓 Google 自己判定；from 是已經確定的來源語言，to 是要翻成的語言。format 用 text，否則譯文的符號會變成 &#39; 之類的代碼。
export async function translate(text, { key, from, to = 'zh-TW', fetchImpl }) {
  const { data } = await requestJson(URL_TRANSLATE, {
    headers: { 'X-Goog-Api-Key': key },
    body: { q: [text], target: to, format: 'text', ...(from && { source: from }) },
    fail,
    kindOf,
    fetchImpl,
  });
  const result = data.data?.translations?.[0];
  if (typeof result?.translatedText !== 'string') throw fail('response');
  return {
    text: result.translatedText,
    sourceLang: from?.toUpperCase() ?? result.detectedSourceLanguage?.toUpperCase() ?? null,
    billedCharacters: null, // Google 不回報，但計費方式與本機相同，都是算字元數
  };
}
