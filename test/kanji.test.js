import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as azure from '../src/azure.js';
import * as deepl from '../src/deepl.js';
import { createFilter } from '../src/filter.js';
import * as google from '../src/google.js';
import { isKanjiJapanese } from '../src/kanji.js';
import { createOllama } from '../src/ollama.js';

test('偽中国語：認得出明顯的日文用字', () => {
  for (const text of [
    '貴方遊戯上手', '我今日配信参加成功', '本日配信感謝', '明日仕事也、早寝必要', '偽中国語楽',
    '今日寒、体調注意', '我猫好、犬苦手', '今日の配信最高', '我帰宅完了',
  ]) assert.equal(isKanjiJapanese(text), true, text);
});

test('偽中国語：中文不會誤認成日文', () => {
  for (const text of [
    '今天好強', '好吃の店', '可愛の貓貓', '海鮮拉麵', '初見殺', '美味蟹堡', '大好機會快上', '乙級考試', '感謝',
    '我也是', '今日運勢大吉', '明日方舟', '分配信件', '犬夜叉經典', '今天状态不错', '日本語能力試驗', '何時開台',
  ]) assert.equal(isKanjiJapanese(text), false, text);
});

test('偽中国語：過濾時標示 kanjiOnly，一般日文與英文不標示', () => {
  const filter = createFilter(
    { ignoredBots: [], thirdPartyEmotes: [], minCharsEnglish: 4, minCharsJapanese: 4, maxSourceChars: 200 },
    () => false,
  );
  const check = (text) => filter({ login: 'a', text });
  assert.deepEqual(check('貴方遊戯上手'), { translate: true, language: 'ja', identified: 'ja', text: '貴方遊戯上手', kanjiOnly: true });
  assert.equal(check('今日の配信').kanjiOnly, true);
  assert.equal(check('今日の配信も楽しい').kanjiOnly, false);
  assert.equal(check('hello everyone').kanjiOnly, false);
  assert.equal(check('配信乙').reason, 'short');
  assert.equal(check('今天好強').reason, 'chinese');
});

test('偽中国語：三家雲端都會收到「這是日文」，沒回報語言也算日文', async () => {
  const run = async (service, reply, options) => {
    let seen;
    const fetchImpl = async (url, init) => {
      seen = { url, body: JSON.parse(init.body) };
      return Response.json(reply);
    };
    const result = await service.translate('貴方遊戯上手', { key: 'FAKE', fetchImpl, ...options });
    return { ...seen, sourceLang: result.sourceLang };
  };
  const from = { from: 'ja' };
  const deeplReply = { translations: [{ text: '你很強', detected_source_language: 'ZH' }] };
  const viaDeepL = await run(deepl, deeplReply, from);
  assert.deepEqual([viaDeepL.body.source_lang, viaDeepL.sourceLang], ['JA', 'JA']);
  assert.ok(!('source_lang' in (await run(deepl, deeplReply)).body));

  const viaAzure = await run(azure, [{ translations: [{ text: '你很強' }] }], from);
  assert.match(viaAzure.url, /&from=ja$/);
  assert.equal(viaAzure.sourceLang, 'JA');

  const viaGoogle = await run(google, { data: { translations: [{ translatedText: '你很強' }] } }, from);
  assert.deepEqual([viaGoogle.body.source, viaGoogle.sourceLang], ['ja', 'JA']);
});

test('偽中国語：本地模型只在需要時加上說明，一般日文的指示不變', async () => {
  const bodies = [];
  const fetchImpl = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return Response.json({ message: { content: '你很強' }, done_reason: 'stop' });
  };
  const ollama = createOllama({ url: 'http://x', model: 'qwen3.5:9b', timeoutMs: 1000, fetchImpl });
  await ollama.translate('貴方遊戯上手', 'ja', true);
  await ollama.translate('楽しいです', 'ja', false);
  const [kanji, normal] = bodies.map(({ messages }) => messages);
  assert.match(kanji.at(-1).content, /只用漢字寫的日文/);
  assert.ok(kanji.length > normal.length);
  assert.ok(!JSON.stringify(normal).includes('只用漢字寫的日文'));
});
