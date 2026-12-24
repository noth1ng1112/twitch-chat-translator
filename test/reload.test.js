import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createBot } from '../src/bot.js';
import { parseConfig } from '../src/config.js';
import { createFilter } from '../src/filter.js';
import { RateLimiter } from '../src/limiter.js';
import { createReloader } from '../src/reload.js';
import { BotState } from '../src/state.js';
import { createBlocklist } from '../src/text.js';

const CONFIG = readFileSync(new URL('../config.example.jsonc', import.meta.url), 'utf8').replace(/"channel": "[^"]*"/, '"channel": "tester"').replace('"dryRun": true', '"dryRun": false');

function setup() {
  const world = { sources: { config: CONFIG, blocklist: 'badword' }, applied: [], logs: [] };
  world.check = createReloader({
    initial: world.sources,
    read: () => {
      if (world.sources instanceof Error) throw world.sources;
      return world.sources;
    },
    apply: (settings) => world.applied.push(settings),
    log: (text) => world.logs.push(text),
  });
  world.change = (from, to) => { world.sources = { ...world.sources, config: CONFIG.replace(from, to) }; };
  return world;
}

test('自動套用：沒有修改時不動作，修改穩定後只套用一次', () => {
  const world = setup();
  world.check();
  world.check();
  assert.equal(world.applied.length, 0);
  world.change('"[翻譯]"', '"[新]"');
  world.check();
  assert.equal(world.applied.length, 0);
  world.check();
  world.check();
  world.check();
  assert.equal(world.applied.length, 1);
  assert.equal(world.applied[0].config.prefix, '[新]');
  assert.deepEqual(world.logs, ['[設定] 已套用新的設定。']);
});

test('自動套用：寫到一半的內容不會被套用', () => {
  const world = setup();
  world.sources = { config: CONFIG, blocklist: '' };
  world.check();
  world.sources = { config: CONFIG, blocklist: 'badword\nother' };
  world.check();
  world.check();
  assert.deepEqual(world.applied.map(({ words }) => words), [['badword', 'other']]);
});

test('自動套用：設定有錯或讀不到時沿用舊設定，只提示一次，修好後會套用', () => {
  const world = setup();
  world.change('"maxPerMinute": 10', '"maxPerMinute": 99');
  for (let i = 0; i < 5; i += 1) world.check();
  assert.equal(world.applied.length, 0);
  assert.equal(world.logs.length, 1);
  assert.match(world.logs[0], /maxPerMinute.*繼續使用原本的設定/);

  world.sources = new Error('secret detail');
  for (let i = 0; i < 3; i += 1) world.check();
  assert.equal(world.logs.length, 2);
  assert.doesNotMatch(world.logs[1], /secret/);

  world.sources = { config: CONFIG.replace('"maxPerMinute": 10', '"maxPerMinute": 5'), blocklist: 'badword' };
  world.check();
  world.check();
  assert.equal(world.applied[0].config.maxPerMinute, 5);
});

test('自動套用：更換頻道時提示要重新啟動', () => {
  const world = setup();
  world.change('"tester"', '"another"');
  world.check();
  world.check();
  assert.match(world.logs.at(-1), /重新啟動/);
});

test('機器人：執行中更換設定，保留冷卻、用量與暫停狀態', async () => {
  const config = { ...parseConfig(CONFIG), monthlyCharLimit: 40, cooldownSeconds: 10 };
  let time = Date.UTC(2026, 11, 24);
  const now = () => time;
  const sent = [];
  const state = new BotState({ store: { load: () => null, save() {} }, limit: 40, now });
  const none = createBlocklist([]);
  const bot = createBot({
    config, botId: 'BOT', broadcasterId: 'OWNER', filter: createFilter(config, none), isBlocked: none,
    limiter: new RateLimiter({ ...config, now }), state, now, log() {},
    translator: {
      id: 'deepl', name: 'DeepL', limitKey: 'monthlyCharLimit',
      translate: async (text) => ({ text: `譯文${text.length}`, sourceLang: 'EN', billedCharacters: text.length }),
    },
    send: async (message) => { sent.push(message); return { sent: true, dropCode: null }; },
  });
  const say = (text, id = 'A') =>
    bot.handle({ chatter_user_id: id, chatter_user_login: 'viewer', chatter_user_name: 'Viewer', message: { text }, badges: [] });

  await say('hello my dear friends');
  assert.match(sent.at(-1), /^\[翻譯\]/);
  const used = state.used;

  const isBlocked = createBlocklist(['forbidden']);
  const next = {
    ...config, prefix: '[新]', monthlyCharLimit: 1000,
    commands: { pause: '!stop', resume: '!go', status: '!how' },
  };
  bot.updateSettings({ config: next, filter: createFilter(next, isBlocked), isBlocked });
  assert.deepEqual([state.used, state.limit], [used, 1000]);

  await say('this is another message');
  assert.equal(sent.length, 1); // 還在冷卻
  time += 11_000;
  await say('this is forbidden text');
  assert.equal(sent.length, 1);
  await say('this is another message');
  assert.match(sent.at(-1), /^\[新\]/);

  await say('!tr pause', 'OWNER');
  assert.equal(state.paused, false);
  await say('!stop', 'OWNER');
  assert.equal(state.paused, true);
  bot.updateSettings({ config, filter: createFilter(config, none), isBlocked: none });
  assert.equal(state.paused, true);
});
