// 把 Twitch token 存在 data/tokens.json。這個檔案等同密碼，不會進 git 或映像檔。
import { DATA_DIR, readJson, writeJson } from './json-file.js';

const FILE = 'tokens.json';

export function createTokenStore(directory = DATA_DIR) {
  return {
    // 還沒授權或檔案壞掉時回傳 null
    load() {
      const { accessToken, refreshToken, expiresAt } = readJson(directory, FILE) ?? {};
      if (!accessToken || !refreshToken || !Number.isFinite(expiresAt)) return null;
      return { accessToken, refreshToken, expiresAt };
    },
    save({ accessToken, refreshToken, expiresAt }) {
      writeJson(directory, FILE, { accessToken, refreshToken, expiresAt });
    },
  };
}
