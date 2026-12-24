import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLocalModel } from '../src/local-model.js';
import { TranslateError } from '../src/translate-error.js';

const settle = () => new Promise((resolve) => setImmediate(resolve));

function setup() {
  const world = { time: 0, calls: [], logs: [], states: [], failure: null, hold: null };
  const step = (name) => async () => {
    world.calls.push(name);
    if (world.hold) await world.hold;
    if (world.failure) throw new TranslateError('壞了。', world.failure);
    return { text: '你好', simplified: [] };
  };
  world.model = createLocalModel({
    log: (text) => world.logs.push(text),
    onState: (value) => world.states.push(value),
    now: () => world.time,
    ollama: { load: step('load'), translate: step('translate'), unload: step('unload') },
  });
  return world;
}

test('本地模型：第一次詢問就開始載入，只載入一次，完成後才可用', async () => {
  const { model, calls } = setup();
  assert.equal(model.ready(), false);
  assert.equal(model.ready(), false);
  await settle();
  assert.equal(model.ready(), true);
  assert.deepEqual(calls, ['load']);
  assert.deepEqual(await model.translate('こんにちは', 'ja'), { text: '你好', simplified: [], sourceLang: 'JA', billedCharacters: null });
});

test('本地模型：載入失敗不會一直重試，過 15 秒才再試', async () => {
  const world = setup();
  world.failure = 'network';
  world.model.ready();
  await settle();
  world.failure = null;
  world.time = 14_999;
  world.model.ready();
  await settle();
  assert.deepEqual(world.calls, ['load']);
  assert.deepEqual(world.states, ['loading', 'idle']);
  world.time = 15_000;
  world.model.ready();
  await settle();
  assert.equal(world.model.ready(), true);
});

test('本地模型：斷線後重新載入，內容不能用則不必', async () => {
  for (const [kind, ready] of [['response', true], ['network', false], ['server', false]]) {
    const world = setup();
    world.model.ready();
    await settle();
    world.failure = kind;
    await assert.rejects(world.model.translate('hello', 'en'), { kind });
    world.failure = null;
    assert.equal(world.model.ready(), ready, kind);
  }
});

test('本地模型：換成別家時釋放；載入到一半就換，載完也會釋放', async () => {
  const world = setup();
  world.model.ready();
  await settle();
  await world.model.stop();
  assert.deepEqual(world.calls, ['load', 'unload']);
  assert.deepEqual(world.states, ['loading', 'ready', 'stopped']);
  assert.equal(world.model.ready(), false);

  const early = setup();
  let release;
  early.hold = new Promise((resolve) => { release = resolve; });
  early.model.ready();
  await early.model.stop();
  release();
  await settle();
  assert.deepEqual(early.calls, ['load', 'unload']);
  assert.ok(!early.logs.some((line) => line.includes('已就緒')));
});
