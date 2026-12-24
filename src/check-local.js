// 檢查本地模型能不能用。會把模型載入顯示卡，翻完例句後釋放。
import { checkTranslator } from './check-translator.js';

await checkTranslator('local');
