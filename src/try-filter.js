// 離線試打：輸入一句話，看機器人會不會翻譯它。不連網，也不花 DeepL 額度。
import { createInterface } from 'node:readline';
import { loadBlocklist, loadConfig } from './config.js';
import { SetupError } from './env.js';
import { createFilter, SKIP_REASONS } from './filter.js';
import { createBlocklist } from './text.js';

try {
  const filter = createFilter(loadConfig(), createBlocklist(loadBlocklist()));
  console.log('輸入一句話後按 Enter。要結束請按 Ctrl+C。');
  const terminal = createInterface({ input: process.stdin, output: process.stdout, prompt: '> ' });
  terminal.prompt();
  terminal.on('line', (line) => {
    if (line.trim()) {
      const result = filter({ login: 'viewer', text: line });
      console.log(
        result.translate
          ? `[會翻譯] ${result.language === 'ja' ? '日文' : '英文'}，會送出：${result.text}`
          : `[跳過] ${SKIP_REASONS[result.reason]}`,
      );
    }
    terminal.prompt();
  });
} catch (error) {
  console.error(`[失敗] ${error instanceof SetupError ? error.message : '發生未預期的錯誤。'}`);
  process.exitCode = 1;
}
