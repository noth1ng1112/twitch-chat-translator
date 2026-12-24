// 修改 JSONC 文字裡的值，其餘內容（註解、空行、順序）保持原樣。
import { isDeepStrictEqual } from 'node:util';
import { parseJsonc } from '../src/config.js';

const TOKEN = /"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\/|[{}[\]:,]|[^\s{}[\]:,"/]+/g;

// 找出每個值在原文的位置，回傳 Map：'commands.pause' => { start, end }
function locateValues(source) {
  const tokens = [...source.matchAll(TOKEN)]
    .filter(([text]) => !text.startsWith('//') && !text.startsWith('/*'))
    .map((match) => ({ text: match[0], start: match.index, end: match.index + match[0].length }));
  const spans = new Map();
  let position = 0;

  function readValue(path) {
    const first = tokens[position++];
    let last = first;
    if (first.text === '{') {
      while (tokens[position].text !== '}') {
        if (tokens[position].text === ',') {
          position += 1;
          continue;
        }
        const key = JSON.parse(tokens[position].text);
        position += 2; // 名稱與冒號
        readValue([...path, key]);
      }
      last = tokens[position++];
    } else if (first.text === '[') {
      while (tokens[position].text !== ']') {
        if (tokens[position].text === ',') position += 1;
        else readValue([...path, '[]']);
      }
      last = tokens[position++];
    }
    spans.set(path.join('.'), { start: first.start, end: last.end });
  }

  readValue([]);
  return spans;
}

function flatten(values, prefix = '') {
  return Object.entries(values).flatMap(([key, value]) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? flatten(value, `${prefix}${key}.`)
      : [[prefix + key, value]],
  );
}

const valueAt = (object, path) => path.split('.').reduce((value, key) => value?.[key], object);

// 只替換和原本不同的值。沒有任何改動時，回傳的文字與原文完全相同。
// addable：{ 名稱: 說明 }，原文沒有這些項目時，會連同說明加在最前面；其他項目缺少時會丟出錯誤。
export function updateJsonc(source, values, addable = {}) {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const current = parseJsonc(source);
  const spans = locateValues(source);
  const edits = [];
  const added = [];

  for (const [path, value] of flatten(values)) {
    if (isDeepStrictEqual(valueAt(current, path), value)) continue;
    const span = spans.get(path);
    if (!span && Object.hasOwn(addable, path)) {
      added.push(`  // ${addable[path]}`, `  ${JSON.stringify(path)}: ${JSON.stringify(value)},`, '');
      continue;
    }
    if (!span) throw new Error(`missing ${path}`);
    const indent = /^[ \t]*/.exec(source.slice(source.lastIndexOf('\n', span.start - 1) + 1))[0];
    edits.push({ ...span, text: JSON.stringify(value, null, 2).replaceAll('\n', newline + indent) });
  }

  if (added.length) {
    const start = spans.get('').start + 1; // 開頭的 { 後面
    edits.push({ start, end: start, text: newline + added.join(newline) });
  }

  let result = source;
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, start) + text + result.slice(end);
  }
  // 最後確認：重新解析後的值必須和要存的完全一樣
  const saved = parseJsonc(result);
  if (flatten(values).some(([path, value]) => !isDeepStrictEqual(valueAt(saved, path), value))) {
    throw new Error('verification failed');
  }
  return result;
}
