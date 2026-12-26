// 決定一則訊息要不要翻譯。全部在本機判斷，不連網，目的是節省 DeepL 額度。
import { identifyLanguage } from './identify.js';
import { isKanjiJapanese } from './kanji.js';
import {
  collapseSpaces,
  removeEmoji,
  removeInvisible,
  removeLinks,
  removeMentions,
  removePhones,
} from './text.js';

export const SKIP_REASONS = {
  bot: '其他機器人的訊息',
  command: '! 開頭的指令',
  blocked: '命中封鎖詞',
  empty: '只有表情、網址、@名稱或符號',
  chinese: '中文訊息',
  other: '不是英文或日文',
  unsupported: '本地模型不支援，或看不出是哪一種語言',
  noise: '重複的笑聲或字母',
  short: '字數太少',
  long: '字數太多',
  self: '頻道主自己的訊息',
  noCommand: '頻道主的話沒有用翻譯指令開頭',
  notChinese: '頻道主打的不是中文',
  localStreamer: '本地模型還不能翻譯頻道主的話',
};

const count = (text, pattern) => (text.match(pattern) ?? []).length;

// 這些假名常單獨出現在中文（好吃の店）或顏文字裡，不足以證明是日文。
const WEAK_KANA = /[のノツッシヮへヘヽヾ]/g;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu;

const ADJACENT_LETTERS = /\p{L}\p{M}*\p{L}/u;

// 回傳 'zh'、'ja'、'en' 或 'other'。'en' 其實是「使用英文字母」，西班牙文、法文等也會算在裡面，
// 要由翻譯服務進一步判定。
export function detectLanguage(text) {
  const normalized = text.normalize('NFKC');
  if (hasStrongKana(normalized)) return 'ja';

  const han = count(normalized, /\p{Script=Han}/gu);
  const latin = count(normalized, /[a-z]/gi);
  const letters = count(normalized, /\p{L}/gu);
  // 一個漢字的份量約等於一個英文單字，所以比「漢字數」與「英文單字數」。
  const words = count(normalized, /[a-z]+(?:['’][a-z]+)*/gi);
  if (han > 0 && han >= words) return isKanjiJapanese(normalized) ? 'ja' : 'zh';
  if (latin > 0 && latin >= (letters - han) / 2) return 'en';
  return 'other';
}

function hasStrongKana(text) {
  return count(text.replace(WEAK_KANA, ''), KANA) > 0;
}

// 韓文、俄文、泰文等文字的字數。顏文字會借用這些字母（例：ಠ_ಠ、(´・ω・`)），
// 所以沒有任何兩個字母相連時不算文字。單獨的韓文字母（ㅋㅋ、ㅠㅠ）是笑聲或哭聲，也不算。
function countForeignLetters(text) {
  const letters = text.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Lm}\u3131-\u318E]/gu, ' ');
  return ADJACENT_LETTERS.test(letters) ? count(letters, /\p{L}/gu) : 0;
}

// 統一全形、半形等寫法。韓文的 ㅋㅋ、ㅠㅠ 要跳過，否則會被轉成別的字
const unifyWidth = (text) => text.replace(/[^\u3131-\u318E]+/g, (part) => part.normalize('NFKC'));

// Twitch 會把訊息拆成片段並標示種類；只留下真正的文字。
function textFromFragments(message) {
  if (!Array.isArray(message.fragments) || message.fragments.length === 0) return message.text;
  return message.fragments.map((part) => (part.type === 'text' ? part.text : ' ')).join('');
}

const skip = (reason) => ({ translate: false, reason });

// 去識別：移除網址、郵件、電話與 @名稱，再送去翻譯；表情也一併移除
function createCleaner(config) {
  const emotes = new Set(config.thirdPartyEmotes.map((name) => name.trim()));
  return (message) => {
    const text = removeLinks(removeInvisible(unifyWidth(textFromFragments(message))));
    return collapseSpaces(removeEmoji(removeMentions(removePhones(text))))
      .split(' ')
      .filter((word) => !emotes.has(word))
      .join(' ');
  };
}

export function createFilter(config, isBlocked) {
  const bots = new Set(config.ignoredBots.map((name) => name.trim().toLowerCase()));
  const clean = createCleaner(config);
  const allLanguages = config.languages === 'all';

  // message: { login, text, fragments }
  return (message) => {
    if (bots.has((message.login ?? '').toLowerCase())) return skip('bot');
    if (removeInvisible(message.text).trimStart().startsWith('!')) return skip('command');
    if (isBlocked(message.text)) return skip('blocked');

    const text = clean(message);
    if (text.startsWith('!')) return skip('command'); // 例如「@某人 !指令」
    // 清理後再查一次，避免用表情、@名稱或網址把封鎖詞隔開
    if (isBlocked(text)) return skip('blocked');
    // 沒有任何兩個字母相連，就是符號或顏文字，例如 (っ´ω`c)
    if (!ADJACENT_LETTERS.test(text)) return skip('empty');

    const language = detectLanguage(text);
    if (language === 'zh') return skip('chinese');
    if (language === 'other' && !allLanguages) return skip('other');

    const length = [...text].length;
    if (length > config.maxSourceChars) return skip('long');
    // 韓文、俄文等和日文共用最少字數，但只算文字，不算符號
    const letters = language === 'other' ? countForeignLetters(text) : length;
    if (letters === 0) return skip('empty');
    if (letters < (language === 'en' ? config.minCharsEnglish : config.minCharsJapanese)) {
      return skip('short');
    }
    // hahaha、wwww、ㅋㅋㅋㅋ 這類只用到一兩種字母的訊息，翻了也沒有意義
    const alphabet = { en: /[a-z]/g, other: /\p{L}/gu }[language];
    if (alphabet && new Set(text.toLowerCase().match(alphabet)).size <= 2) {
      return skip('noise');
    }
    // kanjiOnly：只用漢字寫的日文。翻譯服務自己猜會猜成中文，所以要明確告訴它
    // identified：猜測是哪一種語言，只有本地模型會用到
    return {
      translate: true,
      language,
      identified: identifyLanguage(text, language),
      text,
      kanjiOnly: language === 'ja' && !hasStrongKana(text),
    };
  };
}

// 決定頻道主打的中文要不要翻成外語。explicit：有用指令開頭，代表是特地要翻的，所以條件比較寬
export function createStreamerFilter(config, isBlocked) {
  const clean = createCleaner(config);
  const command = config.streamerCommand.normalize('NFKC').toLowerCase();
  // 「!t大家好」也算；但英文字母、數字結尾的指令後面不能再接英數，否則 !title 也會被當成 !t
  const boundary = /\w$/.test(command) ? /^(?!\w)/ : /^(?:\s|$)/;

  return (message) => {
    if (config.streamerMode === 'off') return skip('self');
    if (isBlocked(message.text)) return skip('blocked');

    // 清理時會把全形的「！」換成半形，用中文輸入法打指令也認得
    let text = clean(message);
    const explicit = text.toLowerCase().startsWith(command) && boundary.test(text.slice(command.length));
    if (explicit) text = text.slice(command.length).trim();
    if (text.startsWith('!')) return skip('command');
    if (!explicit && config.streamerMode === 'command') return skip('noCommand');
    if (isBlocked(text)) return skip('blocked');
    if (!/\p{L}/u.test(text)) return skip('empty');

    const han = text.match(/\p{Script=Han}/gu) ?? [];
    if (han.length === 0 || hasStrongKana(text)) return skip('notChinese');
    const length = [...text].length;
    if (length > config.maxSourceChars) return skip('long');
    if (!explicit) {
      if (han.length < count(text, /[a-z]+(?:['’][a-z]+)*/gi)) return skip('notChinese');
      if (han.length < 2) return skip('short');
      if (new Set(text.match(/\p{L}/gu)).size === 1) return skip('noise'); // 哈哈哈哈
    }
    return { translate: true, explicit, text };
  };
}
