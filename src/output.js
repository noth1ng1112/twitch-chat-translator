// 把譯文整理成可以安全貼到聊天室的一則訊息。
import { collapseSpaces, removeInvisible, removeLinks } from './text.js';

export const MAX_MESSAGE_LENGTH = 500; // Twitch 單則訊息上限

// 全形英數字與句點換成半形，讓全形寫法的網址也能被認出來；中文標點維持原樣
const toHalfWidth = (text) =>
  text.replace(/[Ａ-Ｚａ-ｚ０-９．]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0));

export function cleanTranslation(text) {
  const withoutLinks = removeLinks(toHalfWidth(removeInvisible(text)))
    // 其餘像網址的寫法（abc.def）在點後面加空格，讓它不會變成可點的連結；3.5 這類數字不動
    .replace(/(?<=[\p{L}\p{N}_-])\.(?=[\p{L}\p{N}])(?<!\d\.(?=\d))/gu, '. ')
    // 移除 @，譯文就無法標記任何人
    .replace(/[@＠]/g, '');
  return collapseSpaces(withoutLinks);
}

// 以完整字元為單位切斷，不會切出半個字
function truncate(text, maxLength) {
  if (text.length <= maxLength) return text;
  let result = '';
  for (const char of text) {
    if (result.length + char.length > maxLength - 1) break;
    result += char;
  }
  return `${result}…`;
}

// 沒有內容可貼時回傳 null
export function formatOutput(userName, translation, prefix) {
  const body = cleanTranslation(translation);
  if (!body) return null;
  const name = removeInvisible(userName).replace(/[@＠\s]/g, '');
  const message = truncate(`${prefix} @${name}: ${body}`, MAX_MESSAGE_LENGTH);
  // 最後一道保險：就算設定檢查被繞過，也不送出可能被當成指令的訊息
  return /^[\s/.]/.test(message) ? null : message;
}
