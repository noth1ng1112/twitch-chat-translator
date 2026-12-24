// 檢查 DeepL 金鑰、繁體中文支援與免費額度。
import { checkTranslator } from './check-translator.js';
import { requireSecret, SetupError } from './env.js';

await checkTranslator('deepl', () => {
  if (!requireSecret('DEEPL_API_KEY').endsWith(':fx')) {
    throw new SetupError('這把金鑰的結尾不是 :fx，不是 DeepL API Free 的金鑰。');
  }
});
