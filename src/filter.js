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

export function createFilter(config, isBlocked) {
  const bots = new Set(config.ignoredBots.map((name) => name.trim().toLowerCase()));
  const emotes = new Set(config.thirdPartyEmotes.map((name) => name.trim()));
  const allLanguages = config.languages === 'all';
  const skip = (reason) => ({ translate: false, reason });

  // message: { login, text, fragments }
  return (message) => {
    if (bots.has((message.login ?? '').toLowerCase())) return skip('bot');
    if (removeInvisible(message.text).trimStart().startsWith('!')) return skip('command');
    if (isBlocked(message.text)) return skip('blocked');

    // 去識別：移除網址、郵件、電話與 @名稱，再送去翻譯
    let text = removeLinks(removeInvisible(unifyWidth(textFromFragments(message))));
    text = removeEmoji(removeMentions(removePhones(text)));
    text = collapseSpaces(text)
      .split(' ')
      .filter((word) => !emotes.has(word))
      .join(' ');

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
