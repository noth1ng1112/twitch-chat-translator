import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { translate } from '../src/google.js';
import { TranslateError } from '../src/translate-error.js';

const key = 'FAKE-GOOGLE-KEY';

test('Google：請求格式正確，金鑰只放在標頭', async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return Response.json({ data: { translations: [{ translatedText: "你好 'A'", detectedSourceLanguage: 'en' }] } });
  };
  assert.deepEqual(await translate('hello', { key, fetchImpl }), { text: "你好 'A'", sourceLang: 'EN', billedCharacters: null });
  assert.equal(seen.url, 'https://translation.googleapis.com/language/translate/v2');
  assert.equal(seen.init.headers['X-Goog-Api-Key'], key);
  assert.equal(seen.init.redirect, 'error');
  assert.deepEqual(JSON.parse(seen.init.body), { q: ['hello'], target: 'zh-TW', format: 'text' });
});

test('Google：錯誤分類正確、只呼叫一次、不含對方的原始內容', async () => {
  for (const [status, message, reason, kind] of [
    [400, 'API key not valid. Please pass a valid API key.', 'API_KEY_INVALID', 'auth'],
    [403, 'Permission denied on the service.', 'ACCESS_DENIED', 'auth'],
    [403, 'Cloud Translation API has not been used', 'SERVICE_DISABLED', 'auth'],
    [403, 'Daily Limit Exceeded', 'dailyLimitExceeded', 'quota'],
    [403, 'User Rate Limit Exceeded', 'userRateLimitExceeded', 'rate'],
    [429, 'Resource exhausted', 'x', 'rate'],
    [400, 'Invalid Value', 'invalid', 'request'],
    [503, 'Backend Error', 'backendError', 'server'],
  ]) {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return Response.json({ error: { code: status, message: `${message} ${key}`, details: [{ reason }] } }, { status });
    };
    const error = await translate('hello', { key, fetchImpl }).catch((e) => e);
    assert.ok(error instanceof TranslateError);
    assert.deepEqual([error.kind, error.status, calls], [kind, status, 1], message);
    assert.ok(!inspect(error, { depth: 10, showHidden: true }).includes(key));
  }
});

test('Google：斷線與看不懂的回應', async () => {
  const run = (fetchImpl) => translate('hello', { key, fetchImpl }).catch((e) => e);
  assert.equal((await run(async () => { throw new TypeError(`bad ${key}`); })).kind, 'network');
  assert.equal((await run(async () => new Response('<html>', { status: 502 }))).kind, 'server');
  for (const body of ['not json', '{}', '{"data":{"translations":[]}}']) {
    assert.equal((await run(async () => new Response(body))).kind, 'response', body);
  }
});
