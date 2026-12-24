// 決定一則訊息要不要翻譯。全部在本機判斷，不連網，目的是節省 DeepL 額度。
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
  noise: '重複的笑聲或字母',
  short: '字數太少',
  long: '字數太多',
};

const count = (text, pattern) => (text.match(pattern) ?? []).length;

// 這些假名常單獨出現在中文（好吃の店）或顏文字裡，不足以證明是日文。
const WEAK_KANA = /[のノツッシヮへヘ]/g;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu;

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

// Twitch 會把訊息拆成片段並標示種類；只留下真正的文字。
function textFromFragments(message) {
  if (!Array.isArray(message.fragments) || message.fragments.length === 0) return message.text;
  return message.fragments.map((part) => (part.type === 'text' ? part.text : ' ')).join('');
}

export function createFilter(config, isBlocked) {
  const bots = new Set(config.ignoredBots.map((name) => name.trim().toLowerCase()));
  const emotes = new Set(config.thirdPartyEmotes.map((name) => name.trim()));
  const skip = (reason) => ({ translate: false, reason });

  // message: { login, text, fragments }
  return (message) => {
    if (bots.has((message.login ?? '').toLowerCase())) return skip('bot');
    if (removeInvisible(message.text).trimStart().startsWith('!')) return skip('command');
    if (isBlocked(message.text)) return skip('blocked');

    // 去識別：移除網址、郵件、電話與 @名稱，再送去翻譯
    let text = removeLinks(removeInvisible(textFromFragments(message).normalize('NFKC')));
    text = removeEmoji(removeMentions(removePhones(text)));
    text = collapseSpaces(text)
      .split(' ')
      .filter((word) => !emotes.has(word))
      .join(' ');

    if (text.startsWith('!')) return skip('command'); // 例如「@某人 !指令」
    // 清理後再查一次，避免用表情、@名稱或網址把封鎖詞隔開
    if (isBlocked(text)) return skip('blocked');
    if (!/\p{L}/u.test(text)) return skip('empty');

    const language = detectLanguage(text);
    if (language === 'zh') return skip('chinese');
    if (language === 'other') return skip('other');

    const length = [...text].length;
    if (length > config.maxSourceChars) return skip('long');
    if (length < (language === 'ja' ? config.minCharsJapanese : config.minCharsEnglish)) {
      return skip('short');
    }
    // hahaha、wwww 這類只用到一兩種字母的訊息，翻了也沒有意義
    if (language === 'en' && new Set(text.toLowerCase().match(/[a-z]/g)).size <= 2) {
      return skip('noise');
    }
    // kanjiOnly：只用漢字寫的日文。翻譯服務自己猜會猜成中文，所以要明確告訴它
    return { translate: true, language, text, kanjiOnly: language === 'ja' && !hasStrongKana(text) };
  };
}
