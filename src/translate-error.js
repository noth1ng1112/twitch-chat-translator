// 各家翻譯服務共用的錯誤。只帶自己寫的說明文字，不保留原始錯誤，因為原始錯誤可能夾帶金鑰。
// kind：auth、quota、rate、request、server、network、response
export class TranslateError extends Error {
  constructor(message, kind, status = null) {
    super(message);
    this.name = 'TranslateError';
    this.kind = kind;
    this.status = status;
  }
}
