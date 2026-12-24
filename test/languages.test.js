import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createBot } from '../src/bot.js';
import { parseConfig } from '../src/config.js';
import { createFilter, detectLanguage } from '../src/filter.js';
import { identifyLanguage } from '../src/identify.js';
import { RateLimiter } from '../src/limiter.js';
import { BotState } from '../src/state.js';

const base = parseConfig(readFileSync(new URL('../config.example.jsonc', import.meta.url), 'utf8'));
const all = { ...base, languages: 'all', dryRun: false };

const check = (text, config) => {
  const result = createFilter(config, () => false)({ login: 'a', text });
  return result.translate ? result.language : result.reason;
};

test('所有外語：各種文字都會翻，預設仍只翻英文和日文', () => {
  assert.equal(base.languages, 'en-ja');
  for (const text of [
    '안녕하세요 반갑습니다', 'Привет всем друзья', 'สวัสดีครับทุกคน', 'مرحبا بالجميع', 'שלום לכולם', 'नमस्ते दोस्तों',
    'Γεια σας παιδιά', 'đẹp quá đi ạ',
  ]) {
    assert.equal(check(text, all), 'other', text);
    assert.equal(check(text, base), 'other', text);
    assert.equal(createFilter(base, () => false)({ login: 'a', text }).translate, false, text);
  }
  for (const text of ['Hola, me encanta tu stream', 'C’est très drôle', 'Das ist wirklich schön', 'mantap banget bang']) {
    assert.equal(check(text, all), 'en', text);
  }
  assert.equal(check('配信楽しいです', all), 'ja');
});

test('所有外語：繁體、簡體中文與粵語仍然不翻', () => {
  for (const text of ['今天好強', '这个游戏真好玩', '你好勁呀', '主播加油冲', '好吃の店']) {
    assert.equal(check(text, all), 'chinese', text);
  }
});

test('所有外語：顏文字、笑聲與太短的內容不翻', () => {
  for (const text of ['ಠ_ಠ ಠ_ಠ', '(´・ω・`)', '( ͡° ͜ʖ ͡°)', 'щ(ﾟДﾟщ)', 'ʕ•ᴥ•ʔ', 'ㅋㅋㅋㅋㅋㅋ', 'ㅠㅠㅠㅠ', 'ㅋㅋㅋㅎㅎㅎㅠㅠ']) {
    assert.ok(['empty', 'chinese', 'short'].includes(check(text, all)), `${text} ${check(text, all)}`);
  }
  for (const text of ['хахахаха', '하하하하하']) assert.equal(check(text, all), 'noise', text);
  assert.equal(check('네 !!!!!!', all), 'empty');
  assert.equal(check('да да ???', { ...all, minCharsJapanese: 5 }), 'short');
});

function setup(config, sourceLang, id = 'deepl') {
  const world = { sent: [], logs: [], requests: 0 };
  const now = () => Date.UTC(2026, 11, 24);
  const isBlocked = () => false;
  const state = new BotState({ store: { load: () => null, save() {} }, limit: 100_000, now });
  const bot = createBot({
    config, botId: 'BOT', broadcasterId: 'OWNER', isBlocked, state, now,
    filter: createFilter(config, isBlocked),
    limiter: new RateLimiter({ ...config, now }),
    translator: {
      id, name: id, limitKey: 'monthlyCharLimit',
      translate: async () => { world.requests += 1; return { text: '譯文', sourceLang, billedCharacters: null }; },
    },
    send: async (message) => { world.sent.push(message); return { sent: true, dropCode: null }; },
    log: (text) => world.logs.push(text),
  });
  world.say = (text) => bot.handle({
    chatter_user_id: 'u', chatter_user_name: 'V', chatter_user_login: 'v', badges: [],
    message: { text, fragments: [{ type: 'text', text }] },
  });
  return world;
}

test('所有外語：韓文夾笑聲時照原樣送出，字形不會被轉壞', () => {
  const filter = createFilter(all, () => false);
  assert.equal(filter({ login: 'a', text: '진짜 재밌다ㅋㅋㅎㅠ Ｈｉ' }).text, '진짜 재밌다ㅋㅋㅎㅠ Hi');
});

test('所有外語：貼出服務判定的外語，判定是中文或不明時不貼', async () => {
  for (const [sourceLang, posted] of [
    ['ES', 1], ['KO', 1], ['EN', 1], ['PT-BR', 1], ['ZU', 1],
    ['ZH', 0], ['ZH-HANS', 0], ['ZH-CN', 0], ['ZH-LATN', 0], ['YUE', 0], ['LZH', 0], ['UND', 0], [null, 0],
  ]) {
    const world = setup(all, sourceLang);
    await world.say('Hola, me encanta tu stream');
    assert.equal(world.sent.length, posted, String(sourceLang));
  }
  const world = setup(all, 'ES');
  await world.say('Hola, me encanta tu stream');
  assert.ok(world.logs.some((line) => line.includes('其他外語 1 則')));

  const narrow = setup({ ...base, dryRun: false }, 'ES');
  await narrow.say('Hola, me encanta tu stream');
  assert.equal(narrow.sent.length, 0);
});

test('所有外語：本地模型只翻支援的語言，而且會告訴它是哪一種', async () => {
  for (const [text, config, requests] of [
    ['안녕하세요 반갑습니다', all, 1], ['Hola, me encanta tu stream', all, 1], ['hello everyone here', all, 1],
    ['שלום לכולם חברים', all, 0], ['hyvää iltaa kaikille', all, 0],
    ['Hola, me encanta tu stream', { ...all, languages: 'en-ja' }, 0], ['hello everyone here', { ...all, languages: 'en-ja' }, 1],
  ]) {
    const world = setup(config, 'EN', 'local');
    await world.say(text);
    assert.equal(world.requests, requests, `${text} ${config.languages}`);
  }
});

test('猜測語言：認得常見的句子，遊戲用語仍當成英文', () => {
  const identify = (text) => identifyLanguage(text, detectLanguage(text));
  for (const [text, expected] of [
    ['bang, main game horor lagi dong', 'id'], ['bang on, great shot', 'en'], ['main character energy', 'en'], ['gg ez', 'en'],
    ['jajaja casi te mueres', 'es'], ['cheguei agora, o que eu perdi?', 'pt'], ['mdr il a encore raté', 'fr'],
    ['Das war knapp!', 'de'], ['che ridere', 'it'], ['chơi hay quá', 'vi'], ['как дела', 'ru'], ['ระวังข้างหลัง', 'th'],
    ['انتبه خلفك', 'ar'], ['오늘 재밌다', 'ko'], ['貴方遊戯上手', 'ja'], ['hyvää iltaa kaikille', null],
  ]) assert.equal(identify(text), expected, text);
});
