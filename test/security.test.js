// 針對資安檢查發現的問題，確認修正有效且不會再發生。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitForCode } from '../src/auth-server.js';
import { createFilter } from '../src/filter.js';
import { acquireLock } from '../src/lock.js';
import { cleanTranslation } from '../src/output.js';
import { createSender } from '../src/sender.js';
import { BotState, createStateStore } from '../src/state.js';
import { createBlocklist } from '../src/text.js';

const isBlocked = createBlocklist(['kys', 'kill yourself', 'ass', '去死']);
const filter = createFilter(
  { minCharsEnglish: 8, minCharsJapanese: 4, maxSourceChars: 200, ignoredBots: [], thirdPartyEmotes: ['KEKW'] },
  isBlocked,
);
const check = (text) => filter({ login: 'viewer', text });

function withDirectory(run) {
  return async () => {
    const directory = mkdtempSync(join(tmpdir(), 'bot-test-'));
    try {
      await run(directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };
}

test('封鎖詞：用表情、名稱、網址隔開也擋得住', () => {
  for (const middle of ['😀', '@bob', 'KEKW', 'x.com', '😀😀😀😀😀 @bob https://a.com/b']) {
    assert.equal(check(`please kill ${middle} yourself now`).reason, 'blocked', middle);
  }
});

test('封鎖詞：常見變形也擋得住', () => {
  for (const text of ['k y s', 'k.y.s', 'k-y_s', 'k\u034Fys', 'k\u3164ys', 'k\u200Bys', 'kуs', 'ｋｙｓ', 'kýs', 'KYS!!', '去 死', '去*死']) {
    assert.equal(isBlocked(text), true, JSON.stringify(text));
  }
});

test('封鎖詞：不誤擋一般文字', () => {
  for (const text of ['skys are blue', 'first class passenger', 'i was as sad as you', 'assassin build', '他回去，死掉的是王', 'kill your darlings']) {
    assert.equal(isBlocked(text), false, text);
  }
});

test('去識別：少見網址、全形電話與中日文名稱都不送出', () => {
  for (const [text, leaked] of [
    ['look at mysite.de/user/john please', /mysite|john/],
    ['look at evil.tk/abc?token=1 please', /evil|token/],
    ['call me at ０９１２３４５６７８ okay friend', /\d/],
    ['call me at 0912/345/678 okay friend', /\d/],
    ['@田中さん hello there my friend', /田中/],
    ['go to 192.168.1.1:8080/admin right now', /192|admin/],
  ]) {
    const result = check(text);
    assert.equal(result.translate, true, text);
    assert.doesNotMatch(result.text, leaked);
  }
});

test('譯文：各種像網址的寫法都會拆開，一般數字不受影響', () => {
  for (const text of ['例え.jp/abc', 'evil.рф', 'evil．com', 'ｅｖｉｌ．ｃｏｍ', '1.1.1.1/a', 'evil_.com', 'a.b.c.zip']) {
    assert.doesNotMatch(cleanTranslation(`看 ${text} 喔`), /[\p{L}_]\.[\p{L}\p{N}]|\d\.\d+\.\d/u, text);
  }
  assert.equal(cleanTranslation('版本 3.5，很棒！真的？'), '版本 3.5，很棒！真的？');
});

test('文字處理：惡意長字串不會卡住程式', () => {
  const started = performance.now();
  for (const unit of ['a.', '1-', '@a', 'k ', 'a@', '-_', '去 ', '.', 'www.', '1.1.1.']) {
    const text = unit.repeat(Math.ceil(5000 / unit.length));
    check(text);
    cleanTranslation(text);
    isBlocked(text);
  }
  assert.ok(performance.now() - started < 3000);
});

test('暫停：排隊中的訊息輪到時若已暫停就不送出', async () => {
  let paused = false;
  const delivered = [];
  const send = createSender({ gapMs: 1, deliver: async (m) => { delivered.push(m); paused = true; return { sent: true }; } });
  const results = await Promise.all([1, 2, 3].map((m) => send(m, () => paused)));
  assert.deepEqual(delivered, [1]);
  assert.equal(results[2].cancelled, true);
});

test('狀態檔：損壞時先暫停；第一次使用則正常運作', withDirectory((directory) => {
  const create = () => new BotState({ store: createStateStore(directory), limit: 100 });
  assert.deepEqual([create().paused, create().damaged], [false, false]);
  for (const content of ['{"month":"2026-', '{}', 'null', '{"month":"2026-12","used":-5,"paused":false}']) {
    writeFileSync(join(directory, 'state.json'), content);
    const state = create();
    if (content === 'null') continue; // 內容是合法的空值，等同第一次使用
    assert.deepEqual([state.paused, state.damaged], [true, true], content);
  }
  create().setPaused(false);
  assert.deepEqual([create().paused, create().damaged], [false, false]);
}));

const fast = { heartbeatMs: 10, staleMs: 200, pollMs: 10 };

test('重複執行：第二個機器人會被擋下，第一個關閉後才能啟動', withDirectory(async (directory) => {
  const release = await acquireLock({ directory, ...fast });
  await assert.rejects(acquireLock({ directory, ...fast }), /已經有另一個機器人/);
  release();
  assert.equal(existsSync(join(directory, 'bot.lock')), false);
  (await acquireLock({ directory, ...fast }))();
}));

test('重複執行：上次沒正常關閉時，確認後可以接手', withDirectory(async (directory) => {
  writeFileSync(join(directory, 'bot.lock'), 'old 3');
  const release = await acquireLock({ directory, ...fast });
  assert.doesNotMatch(readFileSync(join(directory, 'bot.lock'), 'utf8'), /old/);
  release();
}));

test('重複執行：鎖定檔被別人接手時會停止，也不會刪掉別人的檔案', withDirectory(async (directory) => {
  const lost = Promise.withResolvers();
  const release = await acquireLock({ directory, ...fast, onLost: lost.resolve });
  writeFileSync(join(directory, 'bot.lock'), 'other 1');
  assert.match((await lost.promise).message, /接手/);
  release();
  assert.equal(readFileSync(join(directory, 'bot.lock'), 'utf8'), 'other 1');
}));

test('授權頁：異常網址只會得到錯誤回覆，不會讓工具當掉', async () => {
  const ready = Promise.withResolvers();
  const pending = waitForCode({ clientId: 'fake-id', port: 0, onReady: ready.resolve });
  const port = await ready.promise;
  const status = await new Promise((resolve, reject) => {
    request({ host: 'localhost', port, path: '//', agent: false }, (r) => { r.resume(); resolve(r.statusCode); })
      .on('error', reject).end();
  });
  assert.equal(status, 400);
  const base = `http://localhost:${port}`;
  const start = await fetch(`${base}/start`, { redirect: 'manual' });
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  await fetch(`${base}/?code=ok&state=${state}`, { redirect: 'manual' });
  assert.equal(await pending, 'ok');
});

test('git：機密與常見的備份檔名都會被排除，範本保留', (t) => {
  const ignored = (name) => {
    try {
      execFileSync('git', ['check-ignore', '-q', '--no-index', name], { stdio: 'ignore' });
      return true;
    } catch (error) {
      if (error.status === 1) return false;
      return null; // 這台電腦沒有 git，或不在 git 專案裡
    }
  };
  if (ignored('.env') === null) return t.skip('沒有 git 可用');
  for (const name of ['.env', '.env.txt', '.env - 複製', '.env - Copy', '.env_backup', 'env.txt', '金鑰.txt', 'data/tokens.json', 'data/bot.lock', 'tokens.json.bak', 'data.zip', 'settings/config.jsonc', 'settings/blocklist.txt']) {
    assert.equal(ignored(name), true, name);
  }
  for (const name of ['config.example.jsonc', 'blocklist.example.txt', '.env.example', 'src/token-store.js', 'src/env.js']) assert.equal(ignored(name), false, name);
});
