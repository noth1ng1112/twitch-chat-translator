// 檢查翻譯服務的金鑰與繁體中文支援。只會翻譯下面兩句固定的例句。
import { loadEnv, SetupError } from './env.js';
import { TranslateError } from './translate-error.js';
import { createTranslator } from './translators.js';

const SAMPLES = { en: 'Good evening, everyone! Thanks for the stream.', ja: 'こんばんは、配信ありがとう！' };
const format = (n) => n.toLocaleString('en-US');

// checkSetup：連線前的額外檢查
export async function checkTranslator(id, checkSetup = () => {}) {
  let translator;
  try {
    loadEnv();
    translator = createTranslator(id);
    checkSetup();
    if (translator.load) {
      console.log('[載入] 正在載入模型，第一次可能要等一陣子');
      await translator.load();
    }

    if (translator.getUsage) {
      const usage = await translator.getUsage();
      console.log('[通過] 金鑰有效');
      console.log(`[額度] 本期已用 ${format(usage.used)} / ${format(usage.limit)} 字元`);
    }
    // Google 不回報計費字元，所以自己算，並標示「約」；本地模型不收費
    for (const [language, sample] of Object.entries(SAMPLES)) {
      const result = await translator.translate(sample, language);
      const cost = translator.limitKey ? `計費 ${result.billedCharacters ?? `約 ${[...sample].length}`} 字元` : '不計費';
      console.log(`[翻譯] ${sample}`);
      console.log(`    -> ${result.text}（判定語言 ${result.sourceLang}，${cost}）`);
    }
    console.log(`[完成] ${translator.name} 可以使用。請確認上面兩句譯文是「繁體」中文。`);
  } catch (error) {
    // 只顯示自己寫的說明；其他未預期的錯誤不印內容，以免夾帶金鑰。
    const known = error instanceof SetupError || error instanceof TranslateError;
    const status = known && error.status ? `（代碼 ${error.status}）` : '';
    console.error(`[失敗] ${known ? error.message : '發生未預期的錯誤。'}${status}`);
    process.exitCode = 1;
  }
  await translator?.stop?.();
}
