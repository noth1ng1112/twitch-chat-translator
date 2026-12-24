import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { waitForCode } from '../src/auth-server.js';
import { requireChannel } from '../src/config.js';
import { createTokenStore } from '../src/token-store.js';
import { createTwitchApi } from '../src/twitch-api.js';
import { exchangeCode, SCOPES, TokenManager, validateToken } from '../src/twitch-auth.js';

const SECRET = 'FAKE-SECRET-FOR-TESTS';
const credentials = { clientId: 'fake-id', clientSecret: SECRET };
const HOUR = 3_600_000;

function memoryStore(tokens) {
  return { tokens, saves: 0, load() { return this.tokens; }, save(next) { this.tokens = next; this.saves += 1; } };
}
const tokenReply = (suffix) =>
  Response.json({ access_token: `access-${suffix}`, refresh_token: `refresh-${suffix}`, expires_in: 14400 });

test('換取 token：送出的欄位正確，並算出到期時間', async () => {
  let sent;
  const fetchImpl = async (url, init) => {
    sent = { url, body: Object.fromEntries(init.body) };
    return tokenReply('1');
  };
  const tokens = await exchangeCode({ ...credentials, code: 'abc', fetchImpl, now: () => 1000 });
  assert.deepEqual(tokens, { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: 14_401_000 });
  assert.equal(sent.url, 'https://id.twitch.tv/oauth2/token');
  assert.equal(sent.body.grant_type, 'authorization_code');
  assert.equal(sent.body.redirect_uri, 'http://localhost:3000');
});

for (const [status, message, kind] of [
  [403, 'invalid client secret', 'secret'],
  [400, 'invalid client', 'client'],
  [400, 'Invalid authorization code', 'request'],
  [503, '', 'server'],
]) {
  test(`換取 token 失敗：${status} ${message || '(空)'} 歸類為 ${kind}，且不含機密`, async () => {
    const fetchImpl = async () => Response.json({ message: `${message} ${SECRET}`.trim() }, { status });
    // 訊息裡故意夾帶假機密；「secret」一詞會影響分類，所以分類另外測
    const error = await exchangeCode({ ...credentials, code: 'x', fetchImpl }).catch((e) => e);
    assert.ok(!inspect(error, { showHidden: true, depth: 10 }).includes(SECRET));
    const clean = async () => Response.json({ message }, { status });
    await assert.rejects(exchangeCode({ ...credentials, code: 'x', fetchImpl: clean }), { kind });
  });
}

test('網路錯誤不會外洩機密', async () => {
  const fetchImpl = async () => { throw new TypeError(SECRET); };
  const error = await exchangeCode({ ...credentials, code: 'x', fetchImpl }).catch((e) => e);
  assert.equal(error.kind, 'network');
  assert.ok(!inspect(error, { showHidden: true, depth: 10 }).includes(SECRET));
});

test('TokenManager：快過期時更新一次並存檔，同時呼叫也只更新一次', async () => {
  const store = memoryStore({ accessToken: 'old', refreshToken: 'r0', expiresAt: 1000 });
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls += 1;
    assert.equal(init.body.get('refresh_token'), 'r0');
    return tokenReply('new');
  };
  const manager = new TokenManager({ ...credentials, store, fetchImpl, now: () => 0 });
  const results = await Promise.all([manager.getAccessToken(), manager.getAccessToken()]);
  assert.deepEqual(results, ['access-new', 'access-new']);
  assert.equal(calls, 1);
  assert.equal(store.saves, 1);
  assert.equal(store.tokens.refreshToken, 'refresh-new');
});

test('TokenManager：驗證回 401 時更新一次；仍失敗就要求重新授權', async () => {
  const store = memoryStore({ accessToken: 'old', refreshToken: 'r0', expiresAt: HOUR });
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url.split('/').pop());
    return url.endsWith('/token') ? tokenReply('new') : new Response('{}', { status: 401 });
  };
  const manager = new TokenManager({ ...credentials, store, fetchImpl, now: () => 0 });
  await assert.rejects(manager.validate(), { kind: 'reauthorize' });
  assert.deepEqual(urls, ['validate', 'token', 'validate']);
});

test('TokenManager：權限不足時拒絕；沒有 token 時要求授權', async () => {
  const store = memoryStore({ accessToken: 'a', refreshToken: 'r', expiresAt: HOUR });
  const fetchImpl = async () => Response.json({ user_id: '1', login: 'bot', scopes: [SCOPES[0]] });
  await assert.rejects(new TokenManager({ ...credentials, store, fetchImpl, now: () => 0 }).validate(), { kind: 'scopes' });
  assert.throws(() => new TokenManager({ ...credentials, store: memoryStore(null) }), { kind: 'reauthorize' });
});

test('驗證與查詢使用者：讀出帳號資料', async () => {
  const valid = async () => Response.json({ user_id: '9', login: 'bot', scopes: SCOPES });
  assert.deepEqual(await validateToken({ accessToken: 'a', fetchImpl: valid }), { userId: '9', login: 'bot', scopes: SCOPES });
  const users = (data) => async () => Response.json({ data });
  const tokens = { getAccessToken: async () => 'a' };
  const find = (data) => createTwitchApi({ clientId: 'c', tokens, fetchImpl: users(data) }).findUser('me');
  assert.deepEqual(await find([{ id: '5', login: 'me', email: 'x' }]), { id: '5', login: 'me' });
  assert.equal(await find([]), null);
});

test('token 檔：存取正常、不留暫存檔，檔案壞掉時視為未授權', () => {
  const directory = mkdtempSync(join(tmpdir(), 'bot-test-'));
  try {
    const store = createTokenStore(directory);
    assert.equal(store.load(), null);
    const tokens = { accessToken: 'a', refreshToken: 'b', expiresAt: 5 };
    store.save(tokens);
    store.save(tokens);
    assert.deepEqual(store.load(), tokens);
    assert.deepEqual(readdirSync(directory), ['tokens.json']);
    writeFileSync(join(directory, 'tokens.json'), '{壞掉');
    assert.equal(store.load(), null);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('授權頁：只接受本次授權的回應，且不把授權碼留在網址', async () => {
  const { promise: ready, resolve: onReady } = Promise.withResolvers();
  const pending = waitForCode({ clientId: 'fake-id', port: 0, onReady });
  const base = `http://localhost:${await ready}`;
  const get = (path) => fetch(base + path, { redirect: 'manual' });

  const target = new URL((await get('/start')).headers.get('location'));
  assert.equal(target.origin + target.pathname, 'https://id.twitch.tv/oauth2/authorize');
  assert.equal(target.searchParams.get('scope'), SCOPES.join(' '));
  assert.equal(target.searchParams.get('client_id'), 'fake-id');

  assert.equal((await get('/?code=evil&state=wrong')).status, 400);
  assert.equal((await get('/?code=evil')).status, 400);

  const response = await get(`/?code=good&state=${target.searchParams.get('state')}`);
  assert.equal(response.headers.get('location'), '/done');
  assert.equal(await pending, 'good');
});

test('授權頁：按取消時回報清楚的原因', async () => {
  const { promise: ready, resolve: onReady } = Promise.withResolvers();
  const pending = waitForCode({ clientId: 'fake-id', port: 0, onReady });
  const outcome = assert.rejects(pending, /取消/);
  const base = `http://localhost:${await ready}`;
  const start = await fetch(`${base}/start`, { redirect: 'manual' });
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  await fetch(`${base}/?error=access_denied&state=${state}`, { redirect: 'manual' });
  await outcome;
});

test('設定：頻道必須填登入帳號', () => {
  assert.equal(requireChannel({ channel: ' My_Channel ' }), 'my_channel');
  for (const channel of [undefined, '', '小明實況', 'https://twitch.tv/me']) {
    assert.throws(() => requireChannel({ channel }), /channel/);
  }
});
