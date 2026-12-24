import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatConnection } from '../src/eventsub.js';
import { TwitchAuthError } from '../src/twitch-auth.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

function setup(t, { subscribe = async () => {} } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const world = { sockets: [], events: [], fatal: [], subscriptions: [] };
  class FakeSocket extends EventTarget {
    constructor(url) {
      super();
      this.url = url;
      this.closed = false;
      world.sockets.push(this);
    }
    close() { this.closed = true; }
    receive(type, payload = {}, id = crypto.randomUUID()) {
      const data = JSON.stringify({ metadata: { message_type: type, message_id: id }, payload });
      this.dispatchEvent(new MessageEvent('message', { data }));
    }
    async welcome(id = 's1') {
      this.receive('session_welcome', { session: { id, keepalive_timeout_seconds: 10 } });
      await flush();
    }
    chat(text, id) {
      this.receive('notification', { subscription: { type: 'channel.chat.message' }, event: text }, id);
    }
  }
  world.connection = new ChatConnection({
    subscribe: async (id) => { world.subscriptions.push(id); return subscribe(id); },
    onMessage: (event) => world.events.push(event),
    onFatal: (error) => world.fatal.push(error.kind),
    log: () => {},
    WebSocketImpl: FakeSocket,
  });
  world.connection.start();
  return world;
}

test('連線：收到歡迎後訂閱，並忽略重複的通知', async (t) => {
  const world = setup(t);
  await world.sockets[0].welcome();
  assert.deepEqual(world.subscriptions, ['s1']);
  world.sockets[0].chat('a', 'id1');
  world.sockets[0].chat('a', 'id1');
  world.sockets[0].chat('b', 'id2');
  assert.deepEqual(world.events, ['a', 'b']);
});

test('連線：斷線後重連，等待時間逐次拉長', async (t) => {
  const world = setup(t);
  world.sockets[0].dispatchEvent(new Event('close'));
  t.mock.timers.tick(1_300);
  assert.equal(world.sockets.length, 2);
  world.sockets[1].dispatchEvent(new Event('close'));
  t.mock.timers.tick(1_300);
  assert.equal(world.sockets.length, 2);
  t.mock.timers.tick(1_300);
  assert.equal(world.sockets.length, 3);
});

test('連線：連上就斷時，等待時間仍會拉長；穩定一分鐘後才重算', async (t) => {
  const world = setup(t);
  for (let i = 0; i < 5; i += 1) {
    const socket = world.sockets.at(-1);
    await socket.welcome();
    socket.dispatchEvent(new Event('close'));
    t.mock.timers.tick(1_300 * 2 ** i);
  }
  assert.equal(world.sockets.length, 6);
  const stable = world.sockets.at(-1);
  await stable.welcome();
  stable.dispatchEvent(new Event('close'));
  t.mock.timers.tick(20_000);
  assert.equal(world.sockets.length, 6); // 第 6 次要等 25 秒以上
  t.mock.timers.tick(20_000);
  assert.equal(world.sockets.length, 7);
  const last = world.sockets.at(-1);
  await last.welcome();
  for (let i = 0; i < 7; i += 1) {
    t.mock.timers.tick(10_000);
    last.receive('session_keepalive');
  }
  last.dispatchEvent(new Event('close'));
  t.mock.timers.tick(1_300);
  assert.equal(world.sockets.length, 8);
});

test('連線：太久沒有任何訊息時視為斷線；有 keepalive 就維持', async (t) => {
  const world = setup(t);
  await world.sockets[0].welcome();
  t.mock.timers.tick(14_000);
  world.sockets[0].receive('session_keepalive');
  t.mock.timers.tick(14_000);
  assert.equal(world.sockets[0].closed, false);
  t.mock.timers.tick(1_000);
  assert.equal(world.sockets[0].closed, true);
  t.mock.timers.tick(1_300);
  assert.equal(world.sockets.length, 2);
});

test('連線：依 Twitch 要求換線時不漏訊息、不重複訂閱', async (t) => {
  const world = setup(t);
  await world.sockets[0].welcome();
  world.sockets[0].receive('session_reconnect', { session: { reconnect_url: 'wss://cell.eventsub.wss.twitch.tv/ws?x=1' } });
  assert.equal(world.sockets[1].url, 'wss://cell.eventsub.wss.twitch.tv/ws?x=1');
  world.sockets[0].chat('換線中');
  await world.sockets[1].welcome('s1');
  assert.equal(world.sockets[0].closed, true);
  world.sockets[1].chat('換線後');
  assert.deepEqual(world.events, ['換線中', '換線後']);
  assert.equal(world.subscriptions.length, 1);
});

test('連線：不接受 Twitch 以外的換線網址', async (t) => {
  const world = setup(t);
  await world.sockets[0].welcome();
  for (const url of ['wss://evil.com/ws', 'ws://eventsub.wss.twitch.tv/ws', 'wss://eviltwitch.tv/ws', null]) {
    world.sockets[0].receive('session_reconnect', { session: { reconnect_url: url } });
  }
  assert.equal(world.sockets.length, 1);
});

test('連線：授權失效時停止，不會無限重連', async (t) => {
  const world = setup(t, { subscribe: async () => { throw new TwitchAuthError('reauthorize'); } });
  await world.sockets[0].welcome();
  t.mock.timers.tick(600_000);
  assert.deepEqual(world.fatal, ['reauthorize']);
  assert.equal(world.sockets.length, 1);
});

test('連線：授權被撤銷時停止', async (t) => {
  const world = setup(t);
  await world.sockets[0].welcome();
  world.sockets[0].receive('revocation', { subscription: { status: 'authorization_revoked' } });
  t.mock.timers.tick(600_000);
  assert.deepEqual(world.fatal, ['reauthorize']);
  assert.equal(world.sockets.length, 1);
});

test('連線：訂閱遇到暫時性問題時會重連', async (t) => {
  const world = setup(t, { subscribe: async () => { throw new TwitchAuthError('server', 503); } });
  await world.sockets[0].welcome();
  t.mock.timers.tick(1_300);
  assert.equal(world.sockets.length, 2);
  assert.deepEqual(world.fatal, []);
});
