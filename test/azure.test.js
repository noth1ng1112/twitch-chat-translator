import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { translate } from '../src/azure.js';
import { parseConfig } from '../src/config.js';
import { readRegion, SetupError } from '../src/env.js';
import { TranslateError } from '../src/translate-error.js';
import { switchTranslator } from '../src/translators.js';

const key = 'FAKE-AZURE-KEY';
const CONFIG = readFileSync(new URL('../config.example.jsonc', import.meta.url), 'utf8');

test('Azure：請求格式正確，金鑰只放在標頭，讀出計費字元', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    return Response.json(
      [{ detectedLanguage: { language: 'ja', score: 1 }, translations: [{ text: '你好', to: 'zh-Hant' }] }],
      { headers: { 'X-metered-usage': '5' } },
    );
  };
  assert.deepEqual(await translate('hello', { key, fetchImpl }), { text: '你好', sourceLang: 'JA', billedCharacters: 5 });
  await translate('hello', { key, region: 'eastasia', fetchImpl });
  const [{ url, init }, regional] = seen;
  assert.match(url, /^https:\/\/api\.cognitive\.microsofttranslator\.com\/translate\?.*to=zh-Hant/);
  assert.ok(!url.includes(key) && !init.body.includes(key));
  assert.equal(init.headers['Ocp-Apim-Subscription-Key'], key);
  assert.ok(!('Ocp-Apim-Subscription-Region' in init.headers));
  assert.equal(regional.init.headers['Ocp-Apim-Subscription-Region'], 'eastasia');
  assert.equal(init.redirect, 'error');
  assert.deepEqual(JSON.parse(init.body), [{ Text: 'hello' }]);
});

test('Azure：錯誤分類正確、只呼叫一次、不含對方的原始內容', async () => {
  for (const [status, code, kind] of [
    [401, 401000, 'auth'], [403, 403000, 'auth'], [403, 403001, 'quota'],
    [429, 429000, 'rate'], [400, 400050, 'request'], [503, 503000, 'server'],
  ]) {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return Response.json({ error: { code, message: `leak ${key}` } }, { status });
    };
    const error = await translate('hello', { key, fetchImpl }).catch((e) => e);
    assert.ok(error instanceof TranslateError);
    assert.deepEqual([error.kind, error.status, calls], [kind, status, 1]);
    assert.ok(!inspect(error, { depth: 10, showHidden: true }).includes(key));
  }
});

test('Azure：斷線與看不懂的回應', async () => {
  const run = (fetchImpl) => translate('hello', { key, fetchImpl }).catch((e) => e);
  const offline = await run(async () => { throw new TypeError(`bad ${key}`); });
  assert.equal(offline.kind, 'network');
  assert.ok(!inspect(offline, { depth: 10, showHidden: true }).includes(key));
  for (const body of ['not json', '[]', '{}', '[{"translations":[]}]']) {
    assert.equal((await run(async () => new Response(body))).kind, 'response', body);
  }
  const plain = await run(async () => Response.json([{ translations: [{ text: '你好' }] }]));
  assert.deepEqual(plain, { text: '你好', sourceLang: null, billedCharacters: null });
});

test('地區：接受網頁上的寫法，Global 與空白都視為不用填', () => {
  const read = (R) => readRegion('R', { R });
  assert.deepEqual(['East Asia', 'eastasia', 'Global', '', undefined].map(read), ['eastasia', 'eastasia', '', '', '']);
  assert.throws(() => read('東亞'), SetupError);
});

test('設定：舊檔案沒有新項目時使用 DeepL，填錯服務名稱會說明', () => {
  const old = CONFIG.replace(/^\s*"(provider|azureMonthlyCharLimit|googleMonthlyCharLimit)".*$/gm, '');
  assert.ok(!old.includes('"provider"'));
  const config = parseConfig(old);
  assert.deepEqual([config.provider, config.monthlyCharLimit, config.azureMonthlyCharLimit], ['deepl', 400000, 1800000]);
  assert.equal(config.googleMonthlyCharLimit, 400000);
  assert.equal(parseConfig(CONFIG.replace('"provider": "deepl"', '"provider": "azure"')).provider, 'azure');
  for (const wrong of ['"Azure"', '"constructor"', 'null']) {
    assert.throws(() => parseConfig(CONFIG.replace('"provider": "deepl"', `"provider": ${wrong}`)), /provider/);
  }
});

test('切換：沒填金鑰時沿用原本的服務並說明原因', () => {
  const current = { id: 'deepl' };
  const other = { id: 'azure' };
  assert.deepEqual(switchTranslator(current, 'azure', () => other), { translator: other, problem: null });
  assert.equal(switchTranslator(current, 'deepl', () => assert.fail()).translator, current);
  const failed = switchTranslator(current, 'azure', () => { throw new SetupError('還沒有填。'); });
  assert.equal(failed.translator, current);
  assert.equal(failed.problem, '還沒有填。');
  assert.throws(() => switchTranslator(current, 'azure', () => { throw new TypeError('bug'); }), TypeError);
});
