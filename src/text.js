// 文字清理工具。聊天訊息一律視為不可信的純文字。

const EMAIL = /[\w.+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
const URL_WITH_SCHEME = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[!-~]+/gi;
// 後面接著路徑或連接埠的，不論結尾是什麼都視為網址；其餘只認常見的網址結尾
const DOMAIN_WITH_PATH = /(?<![a-z0-9])(?:[a-z0-9_-]+\.)+[a-z]{2,}(?:\/|:\d)[!-~]*/gi;
const BARE_DOMAIN =
  /(?<![a-z0-9])(?:[a-z0-9_-]+\.)+(?:com|net|org|io|gg|tv|co|me|ly|app|dev|xyz|info|link|live|shop|site|online|store|club|top|vip|biz|edu|gov|moe|ai|cc|fm|tw|jp|cn|hk|kr|sg|us|uk|ru|be|de|fr|es|eu|nl|pl|br|ca|au|tk|ml|ga|cf|gq)(?![a-z0-9])(?:[?#][!-~]*)?/gi;
const IP_ADDRESS = /(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.])(?:[:/][!-~]*)?/g;
const PHONE = /(?<!\d)\+?\d[\d\s()./-]{6,}\d(?!\d)/g;

// 看不見的字元，可能被用來躲過過濾
export const removeInvisible = (text) =>
  text
    .replace(/[\r\n\t]/g, ' ')
    .replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800\u{E0000}]/gu, '');

export const collapseSpaces = (text) => text.replace(/\s+/gu, ' ').trim();

export const removeLinks = (text) =>
  [EMAIL, URL_WITH_SCHEME, DOMAIN_WITH_PATH, BARE_DOMAIN, IP_ADDRESS].reduce(
    (result, pattern) => result.replace(pattern, ' '),
    text,
  );

export const removePhones = (text) =>
  text.replace(PHONE, (match) => (match.replace(/\D/g, '').length >= 8 ? ' ' : match));

export const removeMentions = (text) => text.replace(/[@＠][\p{L}\p{N}_]+/gu, ' ');

export const removeEmoji = (text) =>
  text.replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\uFE0F\u20E3]/gu, ' ');

// 外形和英文字母幾乎相同的西里爾與希臘字母
const LOOKALIKES = new Map(
  Object.entries({
    а: 'a', в: 'b', с: 'c', ԁ: 'd', е: 'e', ё: 'e', һ: 'h', і: 'i', ї: 'i', ј: 'j', к: 'k', м: 'm',
    н: 'h', о: 'o', р: 'p', ԛ: 'q', ѕ: 's', т: 't', у: 'y', ԝ: 'w', х: 'x', ı: 'i',
    α: 'a', β: 'b', ε: 'e', η: 'n', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x',
  }),
);

// 比對封鎖詞之前，把各種變形寫法統一成同一種
const normalize = (text) =>
  collapseSpaces(
    removeInvisible(text.normalize('NFKC'))
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .normalize('NFC')
      .replace(/[\u0131\u0370-\u052f]/g, (char) => LOOKALIKES.get(char) ?? char),
  );
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 每個字之間最多容許 3 個符號或空格，才擋得住「k y s」這類寫法。
// 中日文不把逗號、句號算進去，以免誤擋跨句的普通文字。
const ASCII_GAP = '[^\\p{L}\\p{N}]{0,3}';
const CJK_GAP = '[\\s\\p{S}._*\\-・]{0,3}';

// 回傳一個函式：文字命中任何封鎖詞時為 true
export function createBlocklist(words) {
  const patterns = words
    .map((word) => {
      const isPrefix = word.endsWith('*');
      const term = normalize(isPrefix ? word.slice(0, -1) : word).replace(/\s/g, '');
      if (!term) return null;
      const letters = [...term].map(escapeRegExp);
      if (!/^[\x21-\x7e]+$/.test(term)) return new RegExp(letters.join(CJK_GAP), 'u');
      const end = isPrefix ? '' : '(?![a-z0-9])';
      return new RegExp(`(?<![a-z0-9])${letters.join(ASCII_GAP)}${end}`, 'u');
    })
    .filter(Boolean);
  return (text) => {
    const target = normalize(text);
    return patterns.some((pattern) => pattern.test(target));
  };
}
