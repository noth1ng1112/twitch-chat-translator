import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOllama } from '../src/ollama.js';
import { findSimplified } from '../src/simplified.js';

function setup(reply, model = 'translategemma:4b') {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, body: init.body && JSON.parse(init.body) });
    return reply();
  };
  return { seen, ollama: createOllama({ url: 'http://ollama:11434', model, timeoutMs: 1000, fetchImpl }) };
}
const answer = (content, done_reason = 'stop') => () => Response.json({ message: { content }, done_reason });

test('本地模型：TranslateGemma 使用規定的格式，其他模型關閉思考', async () => {
  const gemma = setup(answer(' 你好 \n'));
  assert.deepEqual(await gemma.ollama.translate('hello', 'en'), { text: '你好', simplified: [] });
  const [{ url, body }] = gemma.seen;
  assert.equal(url, 'http://ollama:11434/api/chat');
  assert.equal(body.stream, false);
  assert.match(body.messages[0].content, /English \(en\) to Traditional Chinese \(zh-TW\).*:\n\n\nhello$/s);
  assert.ok(!('think' in body));

  const general = setup(answer('你好'), 'qwen3.5:9b');
  await general.ollama.translate('こんにちは', 'ja');
  assert.equal(general.seen[0].body.think, false);
  const { messages } = general.seen[0].body;
  assert.deepEqual([messages[0].role, messages.at(-1).role], ['system', 'user']);
  assert.match(messages.at(-1).content, /只輸出譯文：\nこんにちは$/);
});

test('本地模型：其他語言會寫明是哪一種並附上示範，英文和日文的指示不變', async () => {
  const { seen, ollama } = setup(answer('你好'), 'qwen3.5:9b');
  for (const language of ['es', 'en', 'ja']) await ollama.translate('Hola', language);
  const [es, en, ja] = seen.map(({ body }) => JSON.stringify(body.messages));
  assert.match(es, /這則西班牙文留言.*¿puedes/s);
  assert.match(es, /其他語言的補充/);
  for (const messages of [en, ja]) assert.ok(!/¿puedes|其他語言的補充|西班牙文/.test(messages));
});

test('本地模型：沒說完、空白或看不懂的回應都不採用', async () => {
  for (const reply of [answer('你好', 'length'), answer('  '), () => Response.json({}), () => new Response('x')]) {
    await assert.rejects(setup(reply).ollama.translate('hello', 'en'), { kind: 'response' });
  }
});

test('本地模型：錯誤分類', async () => {
  for (const [status, kind] of [[404, 'request'], [500, 'server'], [503, 'rate']]) {
    const { ollama } = setup(() => Response.json({ error: 'x' }, { status }));
    await assert.rejects(ollama.translate('hello', 'en'), { kind, status });
  }
  await assert.rejects(setup(() => { throw new TypeError(); }).ollama.translate('hello', 'en'), { kind: 'network' });
});

test('本地模型：計算放在顯示卡的比例', async () => {
  const share = (models) => setup(() => Response.json({ models })).ollama.gpuShare();
  assert.equal(await share([{ name: 'translategemma:4b', size: 100, size_vram: 75 }]), 0.75);
  assert.equal(await share([]), null);
});

test('簡體字：找得出來，而且不誤判繁體', () => {
  assert.deepEqual(findSimplified('这个很好玩'), ['这', '个']);
  assert.deepEqual(findSimplified('皇后在台灣的公里數只有一面，這個遊戲很好玩，謝謝大家，歡迎來看直播！'), []);
});
