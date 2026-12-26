import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { updateJsonc } from '../gui/jsonc-edit.js';
import { createGuiServer } from '../gui/server.js';
import { parseJsonc } from '../src/config.js';
import { monthOf } from '../src/state.js';

const CONFIG = readFileSync(new URL('../config.example.jsonc', import.meta.url), 'utf8').replace(/\r\n/g, '\n').replace(/"channel": "[^"]*"/, '"channel": "tester"').replace('"dryRun": true', '"dryRun": false');

function withServer(run, { config = CONFIG, blocklist = '# 說明\nbadword\n' } = {}) {
  return async () => {
    const directory = mkdtempSync(join(tmpdir(), 'gui-'));
    writeFileSync(join(directory, 'config.jsonc'), config);
    writeFileSync(join(directory, 'blocklist.txt'), blocklist);
    const server = createGuiServer({ directory, dataDirectory: directory });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = async (path) => (await fetch(base + path)).json();
    const post = async (path, body, headers = {}) => {
      const response = await fetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base, ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      });
      return { status: response.status, ...(await response.json()) };
    };
    const file = (name) => readFileSync(join(directory, name), 'utf8');
    try {
      await run({ directory, base, port: server.address().port, get, post, file });
    } finally {
      server.close();
      server.closeAllConnections();
      rmSync(directory, { recursive: true, force: true });
    }
  };
}

test('修改 JSONC：只換掉指定的值，註解與其他內容不變', () => {
  const after = updateJsonc(CONFIG, { prefix: '[A"\\$&]', commands: { pause: '!p' }, dryRun: true });
  assert.equal(
    after,
    CONFIG.replace('"[翻譯]"', () => '"[A\\"\\\\$&]"').replace('"!tr pause"', '"!p"').replace('"dryRun": false', '"dryRun": true'),
  );
  assert.equal(updateJsonc(CONFIG, parseJsonc(CONFIG)), CONFIG);
});

test('修改 JSONC：清單、換行格式、多餘逗號與註解裡的假設定', () => {
  const source = '{\r\n  // "a": ["x"], {\r\n  "a": ["x", /* ] */ "y",], // 後面\r\n  "b": 1,\r\n}';
  assert.equal(
    updateJsonc(source, { a: ['1', '2'], b: 2 }),
    '{\r\n  // "a": ["x"], {\r\n  "a": [\r\n    "1",\r\n    "2"\r\n  ], // 後面\r\n  "b": 2,\r\n}',
  );
  assert.equal(updateJsonc('{"a": ["x"]}', { a: [] }), '{"a": []}');
  assert.throws(() => updateJsonc('{"a": 1}', { missing: 1 }));
  assert.throws(() => updateJsonc('{"a": 1}', { missing: 1 }, { other: '說明' }));
  assert.equal(
    updateJsonc('// 開頭 {\r\n{\r\n  "a": 1\r\n}', { a: 2, b: 'x' }, { b: '說明' }),
    '// 開頭 {\r\n{\r\n  // 說明\r\n  "b": "x",\r\n\r\n  "a": 2\r\n}',
  );
});

test('網頁：存檔、備份，沒有改動時不寫檔', withServer(async ({ directory, get, post, file }) => {
  const { version, values, problem } = await get('/api/config');
  assert.equal(problem, null);
  const same = await post('/api/config', { version, values });
  assert.deepEqual([same.status, same.changed], [200, false]);
  assert.equal(existsSync(join(directory, 'config.jsonc.bak')), false);

  const result = await post('/api/config', { version, values: { ...values, cooldownSeconds: 0, commands: { ...values.commands, pause: ' !tr   stop ' } } });
  assert.equal(result.changed, true);
  assert.equal(result.values.commands.pause, '!tr stop');
  assert.equal(file('config.jsonc'), CONFIG.replace('"cooldownSeconds": 10', '"cooldownSeconds": 0').replace('!tr pause', '!tr stop'));
  assert.equal(file('config.jsonc.bak'), CONFIG);
}));

test('網頁：設定有錯時指出欄位，而且不寫檔', withServer(async ({ get, post, file }) => {
  const { version, values } = await get('/api/config');
  for (const [field, value] of [
    ['cooldownSeconds', null], ['maxPerMinute', 21], ['minCharsEnglish', 1.5], ['minCharsJapanese', '4'],
    ['maxSourceChars', 0], ['monthlyCharLimit', -1], ['azureMonthlyCharLimit', null], ['googleMonthlyCharLimit', 1.5], ['provider', 'x'], ['provider', null], ['languages', 'x'], ['languages', null], ['streamerMode', 'x'], ['streamerLanguage', 'zh'], ['streamerCommand', 't'], ['streamerCommand', '!a b'], ['prefix', '/ban'], ['prefix', 'a\nb'], ['channel', '中文'],
    ['dryRun', 'false'], ['ignoredBots', 'x'], ['thirdPartyEmotes', ['']], ['commands', { pause: '!a', resume: '!A', status: '!b' }],
  ]) {
    const result = await post('/api/config', { version, values: { ...values, [field]: value } });
    assert.deepEqual([result.status, result.field], [400, field], field);
  }
  assert.equal(file('config.jsonc'), CONFIG);
}));

const OLD_CONFIG = CONFIG.replace(/^\s*"(provider|languages|azureMonthlyCharLimit|googleMonthlyCharLimit)".*\n/gm, '');

test('網頁：舊設定檔沒有翻譯服務的項目時，讀出預設值，存檔時補上', withServer(async ({ get, post, file }) => {
  assert.ok(!OLD_CONFIG.includes('"provider"'));
  const { version, values, problem } = await get('/api/config');
  assert.equal(problem, null);
  assert.deepEqual([values.provider, values.languages, values.azureMonthlyCharLimit, values.googleMonthlyCharLimit], ['deepl', 'en-ja', 1800000, 400000]);
  const result = await post('/api/config', { version, values: { ...values, provider: 'azure' } });
  assert.equal(result.status, 200);
  assert.deepEqual(parseJsonc(file('config.jsonc')), { ...parseJsonc(CONFIG), provider: 'azure' });
  assert.ok(file('config.jsonc').endsWith(OLD_CONFIG.slice(OLD_CONFIG.indexOf('{') + 1)));
}, { config: OLD_CONFIG }));

test('網頁：檔案在別處被改過時拒絕覆蓋', withServer(async ({ directory, get, post, file }) => {
  const config = await get('/api/config');
  const blocklist = await get('/api/blocklist');
  writeFileSync(join(directory, 'config.jsonc'), `${CONFIG}\n`);
  writeFileSync(join(directory, 'blocklist.txt'), 'other');
  assert.equal((await post('/api/config', { ...config, values: { ...config.values, dryRun: true } })).status, 409);
  assert.equal((await post('/api/blocklist', { ...blocklist, text: 'x' })).status, 409);
  assert.equal(file('blocklist.txt'), 'other');
}));

test('網頁：封鎖詞保留說明與原本的換行格式', withServer(async ({ get, post, file }) => {
  const { version, text } = await get('/api/blocklist');
  assert.equal(text, '# 說明\nbadword\n');
  assert.equal((await post('/api/blocklist', { version, text: `${text}新詞\n` })).status, 200);
  assert.equal(file('blocklist.txt'), '# 說明\r\nbadword\r\n新詞\r\n');
}, { blocklist: '# 說明\r\nbadword\r\n' }));

test('網頁：試打使用尚未儲存的設定與封鎖詞', withServer(async ({ get, post, file }) => {
  const { values } = await get('/api/config');
  const attempt = (text, changes = {}, blocklist = null) =>
    post('/api/try', { values: { ...values, ...changes }, blocklist, text });
  assert.equal((await attempt('hello my friend')).translate, true);
  assert.equal((await attempt('hello my friend', { minCharsEnglish: 100 })).reason, '字數太少');
  assert.equal((await attempt('안녕하세요 반갑습니다')).reason, '不是英文或日文');
  assert.equal((await attempt('안녕하세요 반갑습니다', { languages: 'all' })).language, 'other');
  assert.equal((await attempt('안녕하세요 반갑습니다', { languages: 'all', provider: 'local' })).translate, true);
  assert.match((await attempt('שלום לכולם חברים', { languages: 'all', provider: 'local' })).reason, /本地模型不支援/);
  assert.match((await attempt('hola, me encanta tu stream', { provider: 'local' })).reason, /本地模型不支援/);
  assert.equal((await attempt('hello badword friend')).reason, '命中封鎖詞');
  assert.equal((await attempt('hello badword friend', {}, '')).translate, true);
  assert.equal((await attempt('  ')).status, 400);
  assert.equal(file('config.jsonc'), CONFIG);
}));

test('網頁：用量狀態', withServer(async ({ directory, get }) => {
  assert.deepEqual(await get('/api/status'), { state: 'none' });
  writeFileSync(join(directory, 'state.json'), '{"month":"2000-01","used":5,"paused":true}');
  assert.deepEqual(await get('/api/status'), { state: 'ok', paused: true, service: 'deepl', used: {} });
  const month = monthOf(Date.now());
  writeFileSync(join(directory, 'state.json'), JSON.stringify({ month, used: 5, others: { azure: 7 }, paused: false, service: 'azure' }));
  assert.deepEqual(await get('/api/status'), { state: 'ok', paused: false, service: 'azure', used: { deepl: 5, azure: 7 } });
  writeFileSync(join(directory, 'state.json'), JSON.stringify({ month, used: 5, others: { local: 9 }, paused: false, service: 'local', localModel: 'loading' }));
  assert.deepEqual(await get('/api/status'), { state: 'ok', paused: false, service: 'local', localModel: 'loading', used: { deepl: 5, local: 9 } });
  writeFileSync(join(directory, 'state.json'), '{"mon');
  assert.deepEqual(await get('/api/status'), { state: 'unreadable' });
}));

test('網頁：設定檔格式壞掉時說明原因，不會當掉', withServer(async ({ get }) => {
  assert.match((await get('/api/config')).error, /格式有誤/);
}, { config: '{ "channel": ' }));

test('網頁安全：拒絕其他網站的操作、偽造的主機名稱與其他檔案', withServer(async ({ base, port, get, post, file }) => {
  const { version, values } = await get('/api/config');
  const body = { version, values: { ...values, dryRun: true } };
  assert.equal((await post('/api/config', body, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/api/config', body, { 'Content-Type': 'text/plain' })).status, 403);
  assert.equal(file('config.jsonc'), CONFIG);
  assert.equal((await post('/api/config', 'null')).status, 400);
  assert.equal((await post('/api/config', `"${'x'.repeat(1_100_000)}"`).catch(() => ({ status: 413 }))).status, 413);

  const raw = (options) => new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, agent: false, ...options }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject).end();
  });
  assert.equal(await raw({ path: '/api/config', headers: { Host: 'evil.example' } }), 403);
  for (const path of ['/.env', '/../.env', '/config.jsonc', '/data/tokens.json', '//', '/constructor']) {
    assert.equal(await raw({ path }), 404, path);
  }
  const page = await fetch(base);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
}));

test('網頁：頻道主的話可以試打與存檔，全形的指令會換成半形', withServer(async ({ get, post, file }) => {
  const { version, values } = await get('/api/config');
  assert.equal(values.streamerMode, 'off');
  const on = { ...values, streamerMode: 'command', streamerLanguage: 'ja', streamerCommand: '！翻' };
  const attempt = async (changes, text) => {
    const { status, ...result } = await post('/api/try', { values: { ...on, ...changes }, text, speaker: 'streamer' });
    return result;
  };
  assert.deepEqual(await attempt({}, '!翻 大家晚安'), { translate: true, target: 'ja', text: '大家晚安' });
  assert.equal((await attempt({}, '大家晚安')).translate, false);
  assert.match((await attempt({ provider: 'local' }, '!翻 大家晚安')).reason, /本地模型/);
  const saved = await post('/api/config', { version, values: on });
  assert.equal(saved.values.streamerCommand, '!翻');
  assert.match(file('config.jsonc'), /"streamerCommand": "!翻"/);
  const clash = await post('/api/config', { version: saved.version, values: { ...on, commands: { ...on.commands, status: '!翻' } } });
  assert.deepEqual([clash.status, clash.field], [400, 'streamerCommand']);
}));
