import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseBlocklist, parseConfig, parseJsonc, readSources, validateConfig } from '../src/config.js';
import { createFilter } from '../src/filter.js';
import { cleanTranslation, formatOutput, MAX_MESSAGE_LENGTH } from '../src/output.js';
import { createBlocklist } from '../src/text.js';

const config = {
  prefix: '[翻譯]',
  minCharsEnglish: 8,
  minCharsJapanese: 4,
  maxSourceChars: 200,
  ignoredBots: ['Nightbot'],
  thirdPartyEmotes: ['KEKW'],
  dryRun: true,
  cooldownSeconds: 10,
  maxPerMinute: 10,
  monthlyCharLimit: 400000,
  commands: { pause: '!a', resume: '!b', status: '!c' },
};
const filter = createFilter(config, createBlocklist(['badword', 'evil*', '死ね']));
const check = (text, extra = {}) => filter({ login: 'viewer', text, ...extra });

const cases = [
  // [說明, 訊息, 預期結果：語言代表會翻譯，否則為跳過原因]
  ['純中文', '今天的實況真的很好看', 'chinese'],
  ['純漢字、沒有假名', '最高到達点更新', 'chinese'],
  ['純英文', 'That was an amazing play!', 'en'],
  ['日文', '今日の配信も楽しかったです', 'ja'],
  ['短日文', 'ありがとう', 'ja'],
  ['半形片假名', 'ｽｺﾞｲﾃﾞｽﾈ', 'ja'],
  ['中英夾雜，中文為主', '我覺得這個 Elden Ring 的 boss 超難', 'chinese'],
  ['中英夾雜，英文為主', '哈哈 nice play bro that was insane', 'en'],
  ['中文夾一個の', '這間好吃の店推薦給大家', 'chinese'],
  ['日文夾英文', 'このgameは本当にfunですね', 'ja'],
  ['英文夾顏文字', '¯\\_(ツ)_/¯ i have no idea', 'en'],
  ['只有顏文字', 'ヽ(´ー`)ノ', 'empty'],
  ['顏文字借用平假名', '(っ´ω`c)', 'empty'],
  ['中文加顏文字', '好耶ヽ(´ー`)ノ', 'chinese'],
  ['英文加顏文字', 'nice play ヽ(´ー`)ノ', 'en'],
  ['日文加顏文字', 'ありがとうヽ(´ー`)ノ', 'ja'],
  ['韓文', '안녕하세요 반갑습니다', 'other'],
  ['俄文', 'Привет всем друзья', 'other'],
  ['只有表情符號', '😂😂👍🏽🇯🇵❤️', 'empty'],
  ['只有第三方表情', 'KEKW KEKW KEKW', 'empty'],
  ['只有標點', '？？......', 'empty'],
  ['只有網址', 'https://example.com/a?b=c', 'empty'],
  ['只有沒寫 https 的網址', 'example.com/path twitch.tv/abc', 'empty'],
  ['! 指令', '!song please play this', 'command'],
  ['藏了隱形字元的 ! 指令', '\u200b!song please play this', 'command'],
  ['標記別人後接 ! 指令', '@someone !song please play', 'command'],
  ['很短的英文', 'nice', 'short'],
  ['很短的日文', 'はい', 'short'],
  ['剛好 200 字', 'ab cd '.repeat(33) + 'ab', 'en'],
  ['超過 200 字', 'hello world '.repeat(20), 'long'],
  ['以 / 開頭', '/ban everyone in this chat', 'en'],
  ['笑聲', 'wwwwwwwwwww', 'noise'],
  ['封鎖詞', 'you are a BadWord my friend', 'blocked'],
  ['封鎖詞用全形字閃避', 'you are a ｂａｄｗｏｒｄ', 'blocked'],
  ['封鎖詞夾隱形字元', 'you are a bad\u200bword', 'blocked'],
  ['封鎖詞加 * 的開頭比對', 'such an evilness here', 'blocked'],
  ['封鎖詞不誤擋較長的單字', 'badwording is a fine word', 'en'],
];

for (const [name, text, expected] of cases) {
  test(`過濾：${name}`, () => {
    const result = check(text);
    assert.equal(result.translate ? result.language : result.reason, expected);
  });
}

test('過濾：含大量 @ 時，送出的內容沒有任何名稱', () => {
  assert.equal(check('@a1 @b2 @c3 @d4 hello my friends').text, 'hello my friends');
  assert.equal(check('@a1 @b2 @c3 @d4').reason, 'empty');
});

test('過濾：去識別會移除網址、郵件與電話', () => {
  const { text } = check('contact me at foo.bar@mail.com or +886 912-345-678 or https://x.com/me okay');
  assert.equal(text, 'contact me at or or okay');
  assert.equal(check('これ見てhttps://example.com/aすごいよ').text, 'これ見て すごいよ');
});

test('過濾：只採用 Twitch 標示為文字的片段', () => {
  const fragments = [
    { type: 'mention', text: '@山田太郎' },
    { type: 'text', text: ' hello there friend ' },
    { type: 'emote', text: 'Kappa' },
  ];
  assert.equal(check('@山田太郎 hello there friend Kappa', { fragments }).text, 'hello there friend');
});

test('過濾：略過其他機器人，不分大小寫', () => {
  assert.equal(check('Welcome to the stream!', { login: 'NIGHTBOT' }).reason, 'bot');
});

test('輸出：格式正確，且原文以 / 開頭也不會變成指令', () => {
  assert.equal(formatOutput('Bob', '你好', '[翻譯]'), '[翻譯] @Bob: 你好');
  assert.equal(formatOutput('Bob', '/ban 所有人', '[翻譯]'), '[翻譯] @Bob: /ban 所有人');
  assert.equal(formatOutput('Bob', '你好', '/ban'), null);
  assert.equal(formatOutput('Bob', '你好', '.ban'), null);
});

test('輸出：移除連結、@ 與換行', () => {
  assert.equal(cleanTranslation('@a @b ＠c 看這裡 https://evil.com/x\n/ban a'), 'a b c 看這裡 /ban a');
  assert.ok(!/[a-z0-9]\.[a-z]{2,}/i.test(cleanTranslation('去 evil.zip 看看')));
  assert.equal(formatOutput('Bob', 'https://evil.com', '[翻譯]'), null);
});

test('輸出：超過上限會切斷，且不會切壞字元', () => {
  const message = formatOutput('Bob', '😀'.repeat(600), '[翻譯]');
  assert.ok(message.length <= MAX_MESSAGE_LENGTH);
  assert.ok(message.endsWith('…'));
  assert.ok(message.isWellFormed());
});

test('設定：能讀懂註解與多餘的逗號，引號內的內容不受影響', () => {
  assert.deepEqual(parseJsonc('{ // 註解\n "a": "x // y ,]", /* b */ "c": [1, 2,], }'), {
    a: 'x // y ,]',
    c: [1, 2],
  });
});

test('設定：拒絕危險或錯誤的值', () => {
  for (const prefix of ['/me', '.x', '!x', '@x', ' x', '', '\u200b/me', 'x'.repeat(21)]) {
    assert.throws(() => validateConfig({ ...config, prefix }), /prefix/);
  }
  assert.throws(() => validateConfig({ ...config, maxSourceChars: '200' }), /maxSourceChars/);
  assert.throws(() => validateConfig({ ...config, ignoredBots: 'nightbot' }), /ignoredBots/);
  assert.throws(() => validateConfig({ ...config, dryRun: 'true' }), /dryRun/);
  assert.throws(() => validateConfig({ ...config, maxPerMinute: 21 }), /maxPerMinute/);
  assert.throws(() => validateConfig({ ...config, commands: { pause: '!a', resume: '!A', status: '!c' } }), /commands/);
});

test('設定：缺少檔案時說明怎麼從範本建立，照做後可以正常讀取', () => {
  const directory = mkdtempSync(join(tmpdir(), 'settings-'));
  const copy = (from, to) =>
    copyFileSync(fileURLToPath(new URL(`../${from}`, import.meta.url)), join(directory, to));
  try {
    assert.throws(() => readSources(directory), /config\.example\.jsonc 複製成 settings\/config\.jsonc/);
    copy('config.example.jsonc', 'config.jsonc');
    assert.throws(() => readSources(directory), /blocklist\.example\.txt 複製成 settings\/blocklist\.txt/);
    copy('blocklist.example.txt', 'blocklist.txt');
    const sources = readSources(directory);
    assert.ok(parseConfig(sources.config).prefix.length > 0);
    assert.ok(parseBlocklist(sources.blocklist).length > 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
