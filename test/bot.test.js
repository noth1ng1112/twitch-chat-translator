import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBot } from '../src/bot.js';
import { validateConfig } from '../src/config.js';
import { DeepLError } from '../src/deepl.js';
import { createFilter } from '../src/filter.js';
import { RateLimiter } from '../src/limiter.js';
import { createSender } from '../src/sender.js';
import { BotState } from '../src/state.js';
import { createBlocklist } from '../src/text.js';
import { TranslateError } from '../src/translate-error.js';
import { createTwitchApi } from '../src/twitch-api.js';

const DECEMBER = Date.UTC(2026, 11, 23);

function setup({ config: overrides, saved = null, translate, getUsage = async () => {} } = {}) {
  const config = validateConfig({
    prefix: '[翻譯]',
    dryRun: false,
    cooldownSeconds: 10,
    maxPerMinute: 10,
    monthlyCharLimit: 1000,
    commands: { pause: '!tr pause', resume: '!tr resume', status: '!tr status' },
    minCharsEnglish: 8,
    minCharsJapanese: 4,
    maxSourceChars: 200,
    ignoredBots: ['nightbot'],
    thirdPartyEmotes: [],
    ...overrides,
  });
  const world = { time: DECEMBER, sent: [], logs: [], requests: [], saved };
  const now = () => world.time;
  const store = { load: () => world.saved, save: (value) => { world.saved = structuredClone(value); } };
  world.state = new BotState({ store, limit: config.monthlyCharLimit, now });
  const isBlocked = createBlocklist(['badword', '壞話']);
  world.bot = createBot({
    config,
    botId: 'BOT',
    broadcasterId: 'OWNER',
    filter: createFilter(config, isBlocked),
    isBlocked,
    limiter: new RateLimiter({ ...config, now }),
    state: world.state,
    translator: {
      id: 'deepl',
      name: 'DeepL',
      limitKey: 'monthlyCharLimit',
      getUsage,
      translate: async (text) => {
        world.requests.push(text);
        if (translate) return translate(text);
        return { text: `譯文${world.requests.length}`, sourceLang: 'EN', billedCharacters: null };
      },
    },
    send: async (message) => { world.sent.push(message); return { sent: true, dropCode: null }; },
    log: (text) => world.logs.push(text),
    now,
  });
  world.switchTo = (translator, changes = {}) =>
    world.bot.updateSettings({
      config: { ...config, ...changes }, filter: createFilter(config, isBlocked), isBlocked, translator,
    });
  world.say = (text, { user = 'u1', name = 'Viewer', login = 'viewer', badges = [], ...rest } = {}) =>
    world.bot.handle({
      chatter_user_id: user,
      chatter_user_name: name,
      chatter_user_login: login,
      badges,
      message: { text, fragments: [{ type: 'text', text }] },
      ...rest,
    });
  return world;
}
const MOD = { user: 'm1', badges: [{ set_id: 'moderator', id: '1', info: '' }] };

test('流程：翻譯後以固定格式貼出，日誌不含觀眾名稱與內容', async () => {
  const world = setup();
  await world.say('hello everyone here');
  assert.deepEqual(world.sent, ['[翻譯] @Viewer: 譯文1']);
  assert.ok(!/Viewer|hello|譯文1/.test(world.logs.join('\n')));
});

test('流程：不翻機器人自己、頻道主、其他機器人與別台的訊息', async () => {
  const world = setup();
  await world.say('hello everyone here', { user: 'BOT' });
  await world.say('hello everyone here', { user: 'OWNER' });
  await world.say('hello everyone here', { login: 'nightbot' });
  await world.say('hello everyone here', { source_broadcaster_user_id: 'OTHER' });
  assert.equal(world.requests.length, 0);
  await world.say('hello everyone here', { source_broadcaster_user_id: 'OWNER' });
  assert.equal(world.sent.length, 1);
});

test('指令：只有頻道主與管理員有效，冒用名稱或別台徽章都無效', async () => {
  const world = setup();
  await world.say('!tr pause');
  await world.say('!tr pause', { name: 'OWNER', login: 'owner' });
  await world.say('!tr pause', { badges: [{ set_id: 'vip' }, { set_id: 'subscriber' }] });
  await world.say('!tr pause', { ...MOD, source_broadcaster_user_id: 'OTHER' });
  assert.equal(world.state.paused, false);
  assert.equal(world.sent.length, 0);
  await world.say('!TR  Pause', MOD);
  assert.equal(world.state.paused, true);
  await world.say('hello everyone here');
  assert.equal(world.requests.length, 0);
  await world.say('!tr resume', { user: 'OWNER' });
  assert.equal(world.state.paused, false);
  await world.say('!tr status', MOD);
  assert.equal(world.sent.at(-1), '[翻譯] 翻譯運作中，DeepL 本月已用 0 / 1,000 字元');
});

test('指令：constructor 等特殊字不會被當成指令', async () => {
  const world = setup();
  world.state.setPaused(true);
  for (const text of ['constructor', '__proto__', 'toString']) await world.say(text, MOD);
  assert.equal(world.state.paused, true);
  assert.equal(world.sent.length, 0);
});

test('封鎖詞：觀眾名稱命中時不翻譯；清理後才出現的封鎖詞也不貼出', async () => {
  const named = setup();
  await named.say('hello everyone here', { name: 'xx_BadWord_xx' });
  assert.equal(named.requests.length, 0);
  const world = setup({ translate: async () => ({ text: 'bad evil@.com word 你好', sourceLang: 'EN' }) });
  await world.say('hello everyone here');
  assert.equal(world.sent.length, 0);
});

test('暫停：重開後仍保留；翻譯途中被暫停就不貼出', async () => {
  assert.equal(setup({ saved: { month: '2026-12', used: 5, paused: true } }).state.paused, true);
  const world = setup({
    translate: async () => { world.state.setPaused(true); return { text: '你好', sourceLang: 'EN' }; },
  });
  await world.say('hello everyone here');
  assert.equal(world.sent.length, 0);
});

test('限速：同一人有冷卻時間，時間到才恢復', async () => {
  const world = setup();
  await world.say('first message here');
  await world.say('second message here');
  assert.equal(world.requests.length, 1);
  world.time += 10_000;
  await world.say('third message here');
  assert.equal(world.requests.length, 2);
});

test('限速：大量觀眾同時發言也不超過每分鐘上限', async () => {
  const world = setup();
  await Promise.all(Array.from({ length: 30 }, (_, i) => world.say(`message number ${i} here`, { user: `u${i}` })));
  assert.equal(world.requests.length, 10);
  world.time += 60_000;
  await world.say('one minute later now');
  assert.equal(world.requests.length, 11);
});

test('重複：相同原文不重送，相同譯文不重貼', async () => {
  const world = setup({ translate: async () => ({ text: '你好', sourceLang: 'EN' }) });
  await world.say('hello my friends', { user: 'a' });
  await world.say('hello my friends', { user: 'b' });
  assert.equal(world.requests.length, 1);
  await world.say('hi there my friends', { user: 'c' });
  assert.equal(world.requests.length, 2);
  assert.equal(world.sent.length, 1);
});

test('用量：達上限就停止且只在終端機提示一次，跨月歸零', async () => {
  const world = setup({ saved: { month: '2026-12', used: 990, paused: false } });
  await world.say('this is too long now', { user: 'a' });
  await world.say('this is also too long', { user: 'b' });
  assert.equal(world.requests.length, 0);
  assert.equal(world.sent.length, 0);
  assert.equal(world.logs.filter((line) => line.includes('已達上限')).length, 1);
  world.time = Date.UTC(2026, 11, 31, 16); // 台灣時間 1 月 1 日 0 點
  await world.say('happy new year all', { user: 'c' });
  assert.equal(world.requests.length, 1);
  assert.deepEqual([world.saved.month, world.saved.used], ['2027-01', 18]);
});

test('用量：同時湧入也不會超支；DeepL 回報較高時以它為準', async () => {
  const world = setup({ config: { monthlyCharLimit: 40, maxPerMinute: 20 } });
  await Promise.all(Array.from({ length: 10 }, (_, i) => world.say(`message num ${i} abc`, { user: `u${i}` })));
  assert.equal(world.requests.length, 2);
  const other = setup();
  other.bot.updateUsage({ used: 999, limit: 500000 });
  await other.say('hello everyone here');
  assert.equal(other.requests.length, 0);
  other.bot.updateUsage({ used: 0, limit: 500000 });
  await other.say('hello everyone here');
  assert.equal(other.requests.length, 1);
});

test('用量：無法存檔時不會送出翻譯', async () => {
  const world = setup();
  Object.defineProperty(world, 'saved', { set() { throw new Error('disk full'); }, get: () => null });
  await assert.rejects(world.say('hello everyone here'));
  assert.equal(world.requests.length, 0);
});

test('DeepL 出錯：不重試、不貼文，休息一分鐘後恢復', async () => {
  let failing = true;
  const world = setup({
    translate: async () => {
      if (failing) throw new DeepLError('server', 503);
      return { text: '你好', sourceLang: 'EN' };
    },
  });
  await world.say('first message here', { user: 'a' });
  await world.say('second message here', { user: 'b' });
  assert.equal(world.requests.length, 1);
  failing = false;
  world.time += 60_000;
  await world.say('third message here', { user: 'c' });
  assert.equal(world.sent.length, 1);
});

test('DeepL 額度用完或金鑰失效：停止翻譯', async () => {
  for (const [kind, status] of [['quota', 456], ['auth', 403]]) {
    const world = setup({ translate: async () => { throw new DeepLError(kind, status); } });
    await world.say('first message here', { user: 'a' });
    world.time += 600_000;
    await world.say('second message here', { user: 'b' });
    assert.equal(world.requests.length, 1);
    assert.equal(world.sent.length, 0);
  }
});

const OTHER = {
  id: 'other',
  name: 'Other',
  limitKey: 'otherLimit',
  translate: async () => ({ text: '別家譯文', sourceLang: 'EN', billedCharacters: null }),
};

test('切換服務：用量與上限各自計算，切回來仍保留', async () => {
  const world = setup({ saved: { month: '2026-12', used: 990, paused: false } });
  await world.say('this is too long now', { user: 'a' });
  assert.equal(world.sent.length, 0);
  world.switchTo(OTHER, { otherLimit: 50 });
  assert.deepEqual([world.state.used, world.state.limit], [0, 50]);
  await world.say('hello everyone here', { user: 'b' });
  assert.deepEqual(world.sent, ['[翻譯] @Viewer: 別家譯文']);
  assert.deepEqual([world.saved.used, world.saved.others], [990, { other: 19 }]);
  assert.equal(world.saved.service, 'other');
  world.switchTo(undefined);
  assert.equal(world.state.used, 19); // 沒指定服務時維持目前這家
  assert.equal(world.state.usedBy('deepl'), 990);
});

test('切換服務：一家故障或額度用完，不影響另一家', async () => {
  for (const kind of ['auth', 'quota', 'server']) {
    const world = setup({ translate: async () => { throw new DeepLError(kind); } });
    await world.say('first message here', { user: 'a' });
    world.switchTo(OTHER, { otherLimit: 50 });
    await world.say('second message here', { user: 'b' });
    assert.equal(world.sent.length, 1);
  }
});

test('額度用完：查不到帳號用量的服務每小時再試一次', async () => {
  let failing = true;
  const world = setup({
    getUsage: null,
    translate: async () => {
      if (failing) throw new TranslateError('額度用完。', 'quota', 403);
      return { text: '你好', sourceLang: 'EN' };
    },
  });
  await world.say('first message here', { user: 'a' });
  world.time += 3_599_000;
  await world.say('second message here', { user: 'b' });
  assert.equal(world.requests.length, 1);
  assert.equal(world.logs.at(-1), '[DeepL] 額度用完。一小時後再試。');
  failing = false;
  world.time += 1_000;
  await world.say('third message here', { user: 'c' });
  assert.equal(world.sent.length, 1);
});

test('本地模型：還沒準備好時略過且不記用量，不受上限限制，混到簡體不貼', async () => {
  const world = setup();
  let ready = false;
  let reply = { text: '這個很好玩', simplified: [] };
  const seen = [];
  world.switchTo({
    id: 'local', name: '本地模型', limitKey: null, ready: () => ready,
    translate: async (text, language) => { seen.push(language); return { ...reply, sourceLang: language.toUpperCase(), billedCharacters: null }; },
  });
  await world.say('hello everyone here', { user: 'a' });
  assert.deepEqual([seen.length, world.state.used], [0, 0]);
  ready = true;
  await world.say('hello everyone here', { user: 'a' });
  assert.deepEqual(world.sent, ['[翻譯] @Viewer: 這個很好玩']);
  assert.equal(world.state.canSpend(1e12), true);
  reply = { text: '这个不貼', simplified: ['这', '个'] };
  await world.say('こんにちは、元気ですか', { user: 'b' });
  assert.equal(world.sent.length, 1);
  assert.deepEqual(seen, ['en', 'ja']);
  await world.say('!tr status', MOD);
  assert.equal(world.sent.at(-1), '[翻譯] 翻譯運作中，本地模型 本月已用 30 字元');
});

test('切換服務：等待翻譯時切換，錯誤與用量仍算在原本那家', async () => {
  for (const fail of [true, false]) {
    let finish;
    const world = setup({ translate: () => new Promise((resolve, reject) => { finish = { resolve, reject }; }) });
    const pending = world.say('hello everyone here', { user: 'a' });
    world.switchTo(OTHER, { otherLimit: 50 });
    if (fail) finish.reject(new DeepLError('auth', 403));
    else finish.resolve({ text: '你好', sourceLang: 'EN', billedCharacters: 25 });
    await pending;
    assert.equal(world.state.usedBy('deepl'), fail ? 19 : 25);
    assert.equal(world.state.usedBy('other'), 0);
    await world.say('second message here', { user: 'b' });
    assert.equal(world.sent.at(-1), '[翻譯] @Viewer: 別家譯文');
  }
});

test('用量：別家的用量也會跨月歸零，紀錄損壞時先暫停', () => {
  const world = setup({ saved: { month: '2026-11', used: 5, others: { other: 7 }, paused: false } });
  assert.equal(world.state.usedBy('other'), 0);
  for (const others of [null, [], { other: -1 }, { other: 'x' }]) {
    const broken = setup({ saved: { month: '2026-12', used: 5, others, paused: false } });
    assert.deepEqual([broken.state.damaged, broken.state.paused], [true, true]);
  }
});

test('譯文：其他語言、命中封鎖詞、與原文相同時都不貼出', async () => {
  for (const reply of [
    { text: '你好朋友', sourceLang: 'ES' },
    { text: '這是壞話喔', sourceLang: 'EN' },
    { text: 'hello everyone here', sourceLang: 'EN' },
    { text: 'https://evil.com', sourceLang: 'EN' },
  ]) {
    const world = setup({ translate: async () => reply });
    await world.say('hello everyone here');
    assert.equal(world.requests.length, 1);
    assert.equal(world.sent.length, 0);
  }
});

test('譯文：惡意內容只會變成無害的純文字', async () => {
  const world = setup({ translate: async () => ({ text: '/ban @all @b\n!cmd evil.com', sourceLang: 'EN' }) });
  await world.say('hello everyone here');
  assert.deepEqual(world.sent, ['[翻譯] @Viewer: /ban all b !cmd']);
});

test('發言：依序送出，排隊過多時放棄，失敗不影響下一則', async () => {
  const delivered = [];
  const send = createSender({
    gapMs: 1,
    deliver: async (message) => {
      if (message === 0) throw new Error('fail');
      delivered.push(message);
      return { sent: true };
    },
  });
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => send(i)));
  assert.equal(results[0].status, 'rejected');
  assert.deepEqual(delivered, [1, 2, 3, 4]);
  assert.deepEqual(results.slice(5).map((r) => r.value), [null, null, null]);
});

test('Twitch API：401 只更新並重試一次；其他失敗不重試', async () => {
  const run = async (statuses) => {
    const seen = { calls: 0, refreshes: 0 };
    const tokens = { getAccessToken: async () => 'a', refresh: async () => { seen.refreshes += 1; } };
    const fetchImpl = async (url, init) => {
      seen.calls += 1;
      seen.body = JSON.parse(init.body);
      return Response.json(
        { data: [{ is_sent: false, drop_reason: { code: 'msg_duplicate', message: 'x' } }] },
        { status: statuses.shift() },
      );
    };
    const api = createTwitchApi({ clientId: 'c', tokens, fetchImpl });
    seen.result = await api.sendChatMessage({ broadcasterId: '1', botId: '2', message: 'hi' }).catch((e) => e);
    return seen;
  };
  const recovered = await run([401, 200]);
  assert.deepEqual(recovered.result, { sent: false, dropCode: 'msg_duplicate' });
  assert.deepEqual(recovered.body, { broadcaster_id: '1', sender_id: '2', message: 'hi' });
  const expired = await run([401, 401]);
  assert.deepEqual([expired.result.kind, expired.calls, expired.refreshes], ['reauthorize', 2, 1]);
  const limited = await run([429]);
  assert.deepEqual([limited.result.kind, limited.calls], ['server', 1]);
});
