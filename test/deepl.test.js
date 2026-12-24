import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { DeepLError, getUsage, translate } from '../src/deepl.js';
import { requireSecret, SetupError } from '../src/env.js';

const key = 'FAKE-KEY-FOR-TESTS:fx';
const reply = (status, body) => async () => new Response(JSON.stringify(body), { status });

test('翻譯：請求格式正確，金鑰只放在標頭', async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return Response.json({
      translations: [{ text: '你好', detected_source_language: 'EN', billed_characters: 5 }],
    });
  };
  const result = await translate('hello', { key, fetchImpl });
  assert.deepEqual(result, { text: '你好', sourceLang: 'EN', billedCharacters: 5 });
  assert.equal(seen.url, 'https://api-free.deepl.com/v2/translate');
  assert.equal(seen.init.headers.Authorization, `DeepL-Auth-Key ${key}`);
  assert.equal(seen.init.redirect, 'error');
  assert.equal(JSON.parse(seen.init.body).target_lang, 'ZH-HANT');
  assert.ok(!seen.init.body.includes(key));
});

test('用量：讀出已用與上限', async () => {
  const fetchImpl = reply(200, { character_count: 12, character_limit: 500000 });
  assert.deepEqual(await getUsage({ key, fetchImpl }), { used: 12, limit: 500000 });
});

for (const [status, kind] of [[400, 'request'], [403, 'auth'], [429, 'rate'], [456, 'quota'], [503, 'server'], [529, 'rate']]) {
  test(`錯誤代碼 ${status} 歸類為 ${kind}，且只呼叫一次`, async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return new Response('{}', { status });
    };
    await assert.rejects(translate('hello', { key, fetchImpl }), { name: 'DeepLError', kind, status });
    assert.equal(calls, 1);
  });
}

test('網路錯誤的內容即使含有金鑰，也不會外洩', async () => {
  const fetchImpl = async () => {
    throw new TypeError(`bad header ${key}`);
  };
  const error = await translate('hello', { key, fetchImpl }).catch((e) => e);
  assert.ok(error instanceof DeepLError);
  assert.equal(error.kind, 'network');
  assert.ok(!inspect(error, { depth: 10, showHidden: true }).includes(key));
});

test('回應格式不對時回報 response 錯誤', async () => {
  await assert.rejects(translate('hello', { key, fetchImpl: reply(200, {}) }), { kind: 'response' });
  await assert.rejects(getUsage({ key, fetchImpl: reply(200, {}) }), { kind: 'response' });
});

test('金鑰沒填或格式不對時，錯誤訊息不含內容', () => {
  assert.throws(() => requireSecret('DEEPL_API_KEY', {}), SetupError);
  const error = (() => {
    try {
      requireSecret('DEEPL_API_KEY', { DEEPL_API_KEY: 'SECRET 全形' });
    } catch (e) {
      return e;
    }
  })();
  assert.ok(error instanceof SetupError);
  assert.ok(!inspect(error).includes('SECRET 全形'));
  assert.equal(requireSecret('X', { X: ' abc ' }), 'abc');
});
