import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createBot } from '../src/bot.js';
import { parseConfig, parseJsonc, validateConfig } from '../src/config.js';
import { createFilter, createStreamerFilter } from '../src/filter.js';
import { RateLimiter } from '../src/limiter.js';
import { BotState } from '../src/state.js';
import { createBlocklist } from '../src/text.js';
import * as azure from '../src/azure.js';
import * as deepl from '../src/deepl.js';
import * as google from '../src/google.js';

const source = readFileSync(new URL('../config.example.jsonc', import.meta.url), 'utf8');
const base = parseConfig(source);
const isBlocked = createBlocklist(['badword', '壞話']);
const check = (text, changes) => {
  const result = createStreamerFilter({ ...base, ...changes }, isBlocked)({ text });
  return result.translate ? result.text : `略過 ${result.reason}`;
};
const COMMAND = { streamerMode: 'command' };
const ALL = { streamerMode: 'all' };

test('頻道主：預設關閉，舊設定檔不用修改', () => {
  assert.equal(base.streamerMode, 'off');
  assert.equal(check('!t 大家晚安'), '略過 self');
  const old = parseJsonc(source);
  for (const name of ['streamerMode', 'streamerLanguage', 'streamerCommand']) delete old[name];
  // 舊設定已經把 !t 用在別的指令時，仍然要能啟動
  old.commands.pause = '!t';
  assert.equal(validateConfig(old).streamerMode, 'off');
  assert.throws(() => validateConfig({ ...old, streamerMode: 'command' }), /streamerCommand/);
});

test('頻道主：只翻指令開頭的', () => {
  for (const [text, expected] of [
    ['!t 大家晚安', '大家晚安'], ['！ｔ　大家晚安', '大家晚安'], ['!T 大家晚安', '大家晚安'], ['!t大家晚安', '大家晚安'],
    ['!t 好', '好'], ['@Bob !t 謝謝你', '謝謝你'], ['!t @Bob 謝謝你 https://a.com/x', '謝謝你'],
    ['!t 來玩 League of Legends', '來玩 League of Legends'],
    ['大家晚安', '略過 noCommand'], ['!title 大家晚安', '略過 command'], ['!so 某人', '略過 command'], ['!t !so 某人', '略過 command'],
    ['!t', '略過 empty'], ['!t 123 😀', '略過 empty'], ['!t hello everyone', '略過 notChinese'], ['!t こんばんは皆さん', '略過 notChinese'],
    ['!t 這是壞話', '略過 blocked'], ['!t 這是壞@Bob 話', '略過 blocked'], [`!t ${'好'.repeat(201)}`, '略過 long'],
  ]) assert.equal(check(text, COMMAND), expected, text);
  assert.equal(check('!翻 大家晚安', { ...COMMAND, streamerCommand: '!翻' }), '大家晚安');
  assert.equal(check('!翻譯 大家晚安', { ...COMMAND, streamerCommand: '!翻' }), '略過 command');
});

test('頻道主：每句都翻時略過外語、太短與笑聲，指令仍然有效', () => {
  for (const [text, expected] of [
    ['大家晚安', '大家晚安'], ['今天玩 Elden Ring', '今天玩 Elden Ring'], ['!t 好', '好'],
    ['好', '略過 short'], ['哈哈哈哈', '略過 noise'], ['good evening everyone', '略過 notChinese'],
    ['hello 小明 how are you doing today', '略過 notChinese'], ['ありがとう皆さん', '略過 notChinese'], ['!so 某人', '略過 command'],
  ]) assert.equal(check(text, ALL), expected, text);
});

function setup(changes = {}, { answer = (n) => `Translated ${n}`, local = false } = {}) {
  const world = { sent: [], logs: [], calls: [], time: Date.UTC(2026, 11, 26) };
  const now = () => world.time;
  let config = { ...base, dryRun: false, ...COMMAND, ...changes };
  world.state = new BotState({ store: { load: () => null, save() {} }, limit: 100_000, now });
  const reply = (kind, sourceLang) => async (text, to) => {
    world.calls.push([kind, text, ...(kind === '頻道主' ? [to] : [])]);
    return { text: answer(world.calls.length), sourceLang, billedCharacters: null };
  };
  const translator = {
    id: local ? 'local' : 'deepl', name: 'X', limitKey: 'monthlyCharLimit',
    translate: reply('觀眾', 'EN'),
    ...(!local && { translateChinese: reply('頻道主', 'ZH') }),
  };
  world.bot = createBot({
    config, botId: 'BOT', broadcasterId: 'OWNER', isBlocked, state: world.state, now, translator,
    filter: createFilter(config, isBlocked),
    limiter: new RateLimiter({ ...config, now }),
    send: async (message) => { world.sent.push(message); return { sent: true, dropCode: null }; },
    log: (text) => world.logs.push(text),
  });
  world.update = (next) => {
    config = { ...config, ...next };
    world.bot.updateSettings({ config, filter: createFilter(config, isBlocked), isBlocked });
  };
  world.say = (text, user = 'OWNER', rest = {}) => world.bot.handle({
    chatter_user_id: user, chatter_user_name: user === 'OWNER' ? 'Streamer' : 'Viewer', chatter_user_login: 'x',
    badges: [], message: { text, fragments: [{ type: 'text', text }] }, ...rest,
  });
  return world;
}

test('頻道主流程：翻成選的語言並貼出，日誌不含內容', async () => {
  const world = setup({ streamerLanguage: 'ja' });
  await world.say('!t 大家晚安');
  assert.deepEqual(world.calls, [['頻道主', '大家晚安', 'ja']]);
  assert.deepEqual(world.sent, ['[翻譯] @Streamer: Translated 1']);
  assert.match(world.logs.at(-1), /頻道主的話 1 則/);
  assert.ok(!/晚安|Streamer|Translated/.test(world.logs.join()));
});

test('頻道主流程：觀眾、管理員和別台頻道主用指令都沒有反應', async () => {
  const world = setup();
  await world.say('!t 大家晚安', 'u1');
  await world.say('!t 大家晚安', 'm1', { badges: [{ set_id: 'moderator' }] });
  await world.say('!t 大家晚安', 'OWNER', { source_broadcaster_user_id: 'OTHER' });
  assert.equal(world.calls.length, 0);
});

test('頻道主流程：觀眾的翻譯不受影響，也不會被頻道主的話當成重複', async () => {
  const world = setup();
  await world.say('hello everyone here', 'u1');
  await world.say('!t 大家晚安');
  await world.say('nice play my friend', 'u2');
  assert.deepEqual(world.calls.map(([kind]) => kind), ['觀眾', '頻道主', '觀眾']);
});

test('頻道主流程：不受冷卻限制，但算進每分鐘上限', async () => {
  const world = setup({ ...ALL, maxPerMinute: 3 });
  for (const text of ['大家晚安', '今天玩新遊戲', '等我一下喔', '我回來了喔']) await world.say(text);
  assert.equal(world.calls.length, 3);
  await world.say('hello everyone here', 'u1');
  assert.equal(world.calls.length, 3);
});

test('頻道主流程：重複的句子只在用指令或換語言時再翻', async () => {
  const world = setup(ALL);
  await world.say('大家晚安');
  await world.say('大家晚安');
  assert.equal(world.sent.length, 1);
  world.update({ streamerLanguage: 'ko' });
  await world.say('大家晚安');
  await world.say('!t 大家晚安');
  assert.deepEqual(world.calls.map((call) => call[2]), ['en', 'ko', 'ko']);
  assert.equal(world.sent.length, 3);
});

test('頻道主流程：執行中可以開關；暫停與譯文的封鎖詞有效', async () => {
  const world = setup();
  world.update({ streamerMode: 'off' });
  await world.say('!t 大家晚安');
  world.update({ streamerMode: 'command' });
  world.state.setPaused(true);
  await world.say('!t 大家晚安');
  assert.equal(world.calls.length, 0);
  await world.say('!tr resume');
  assert.equal(world.state.paused, false);

  const blocked = setup({}, { answer: () => 'you badword' });
  await blocked.say('!t 大家晚安');
  assert.deepEqual([blocked.calls.length, blocked.sent.length], [1, 0]);
});

test('頻道主流程：本地模型還不支援，不會送出也不會出錯', async () => {
  const world = setup({}, { local: true });
  await world.say('!t 大家晚安');
  assert.deepEqual([world.calls.length, world.sent.length], [0, 0]);
});

test('雲端服務：可以指定來源與目標語言，不指定時照舊翻成繁體中文', async () => {
  let seen;
  const fake = (body) => async (url, options) => {
    seen = { url: String(url), body: JSON.parse(options.body) };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  const text = '大家晚安';
  const d = fake({ translations: [{ text: 'hi', detected_source_language: 'EN' }] });
  await deepl.translate(text, { key: 'k', from: 'zh', to: 'EN-US', fetchImpl: d });
  assert.deepEqual([seen.body.source_lang, seen.body.target_lang], ['ZH', 'EN-US']);
  await deepl.translate(text, { key: 'k', fetchImpl: d });
  assert.equal(seen.body.target_lang, 'ZH-HANT');

  const a = fake([{ translations: [{ text: 'hi' }], detectedLanguage: { language: 'en' } }]);
  await azure.translate(text, { key: 'k', from: 'zh-Hant', to: 'ko', fetchImpl: a });
  let query = new URL(seen.url).searchParams;
  assert.deepEqual([query.get('from'), query.get('to')], ['zh-Hant', 'ko']);
  await azure.translate(text, { key: 'k', fetchImpl: a });
  query = new URL(seen.url).searchParams;
  assert.deepEqual([query.get('from'), query.get('to')], [null, 'zh-Hant']);

  const g = fake({ data: { translations: [{ translatedText: 'hi', detectedSourceLanguage: 'en' }] } });
  await google.translate(text, { key: 'k', from: 'zh-TW', to: 'ja', fetchImpl: g });
  assert.deepEqual([seen.body.source, seen.body.target], ['zh-TW', 'ja']);
  await google.translate(text, { key: 'k', fetchImpl: g });
  assert.equal(seen.body.target, 'zh-TW');
});
