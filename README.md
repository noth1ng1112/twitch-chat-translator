# twitch-chat-translator

把 Twitch 聊天室的外語訊息自動翻成繁體中文，並由機器人帳號貼回聊天室。預設只翻英文和日文，可以改成所有外語。

> A self-hosted Twitch chat bot that translates English and Japanese messages (or, optionally, all other languages) into Traditional Chinese, using DeepL, Azure, Google, or a local model through Ollama. The interface and documentation are in Traditional Chinese.

## 功能

- 翻譯服務可選 DeepL、Azure、Google，或自己電腦上的本地模型。
- 翻譯範圍可選「只翻英文和日文」或「所有外語」。中文一律不翻；本地模型只支援[其中 13 種語言](操作手冊.md#選擇翻譯範圍)。
- 附設定網頁，只有執行機器人的那台電腦連得到；存檔後幾秒內自動套用。
- 有封鎖詞、同一觀眾的冷卻時間、每分鐘則數與每月字元上限。
- 會略過指令、表情、網址和其他機器人的訊息。
- 頻道主和管理員可以在聊天室用 `!tr pause`、`!tr resume`、`!tr status` 控制。
- 不使用第三方 npm 套件。

## 使用前請先了解

- **觀眾的訊息會送到你選的翻譯服務。** 程式不會另外送出觀眾名稱，也會盡量移除 @名稱、網址、電子郵件和電話，但無法濾掉所有個資。選用本地模型時，訊息不會送到翻譯服務。
- **DeepL 免費版 API**：條款寫明可永久保存送出的內容，也不得用來處理個人資料。請先閱讀 [DeepL 條款](https://www.deepl.com/en/pro-license)，再決定是否使用。
- **Google 超過免費額度會直接收費。** 機器人的上限只計算這台電腦的用量，不能當成唯一的保險。請見[操作手冊](操作手冊.md#google-要特別注意收費)。
- **機器翻譯會出錯**，也可能翻出不適當的內容。請自行補充封鎖詞。
- 請自行確認使用方式符合 Twitch 和翻譯服務的條款。

以上條款是 2026 年 12 月查到的，之後可能改變，以官方網站為準。

## 需要準備

- [Node.js](https://nodejs.org/) 24 版。改用 Docker 執行時，第一次授權仍需要它。
- 兩個 Twitch 帳號：你的頻道帳號，以及**另一個**給機器人發言的帳號。
- 一家翻譯服務的 API 金鑰；或 8GB 以上記憶體的 NVIDIA 顯示卡，用來執行本地模型。
- 選用：Docker。

## 第一次設定

直播時不要做這些步驟，畫面上會出現金鑰。

### 1. 下載程式並建立設定檔

Windows（PowerShell）：

```powershell
git clone https://github.com/noth1ng1112/twitch-chat-translator.git
cd twitch-chat-translator
mkdir settings
copy .env.example .env
copy config.example.jsonc settings/config.jsonc
copy blocklist.example.txt settings/blocklist.txt
```

Linux：

```bash
git clone https://github.com/noth1ng1112/twitch-chat-translator.git
cd twitch-chat-translator
mkdir settings
cp .env.example .env
cp config.example.jsonc settings/config.jsonc
cp blocklist.example.txt settings/blocklist.txt
chmod 600 .env
```

### 2. 建立 Twitch 應用程式

1. 登入 [Twitch 開發者主控台](https://dev.twitch.tv/console)。帳號要先驗證電子郵件，並開啟雙重驗證。
2. 在「應用程式」按「註冊您的應用程式」：
   - 名稱：自己取，不能和別人重複。
   - OAuth 重新導向網址：`http://localhost:3000`，結尾不要加 `/`。
   - 分類：Chat Bot。
   - 如果有「用戶端類型」，選「機密」（Confidential）。
3. 建立後按「管理」，複製 Client ID，再按「新密鑰」取得 Client Secret。
4. 用文字編輯器打開 `.env`，填入 `TWITCH_CLIENT_ID` 和 `TWITCH_CLIENT_SECRET`。

### 3. 設定頻道與翻譯服務

1. 打開 `settings/config.jsonc`，在 `channel` 填你的頻道帳號，也就是 `twitch.tv/` 後面那一段。
2. `provider` 選擇翻譯服務，並把金鑰填進 `.env`。申請方式見[操作手冊](操作手冊.md#申請金鑰)。
3. 檢查金鑰，只要執行你選的那一家：

| 服務 | `provider` | `.env` 欄位 | 檢查指令 |
|---|---|---|---|
| DeepL | `deepl` | `DEEPL_API_KEY` | `node src/check-deepl.js` |
| Azure | `azure` | `AZURE_TRANSLATOR_KEY` | `node src/check-azure.js` |
| Google | `google` | `GOOGLE_TRANSLATE_KEY` | `node src/check-google.js` |
| 本地模型 | `local` | 不用金鑰 | 見[操作手冊](操作手冊.md#使用本地模型) |

### 4. 授權機器人帳號

1. 執行 `node src/authorize.js`。
2. 用**無痕視窗**打開 `http://localhost:3000/start`，登入**機器人帳號**並同意。
3. 看到 `[完成]` 後，執行 `node src/check-twitch.js`，確認出現三個 `[通過]`。

### 5. 先測試，再正式發言

範本預設是乾跑模式（`dryRun: true`），只在終端機顯示結果，不會在聊天室發言，但仍會用掉翻譯額度。

1. 執行 `node src/index.js`，看到 `[連線] 已連上聊天室。` 就代表成功。
2. 用頻道主和機器人**以外**的帳號，在聊天室打一句英文或日文，確認終端機出現翻譯。
3. 沒問題後，把 `settings/config.jsonc` 的 `dryRun` 改成 `false` 並存檔。

按 Ctrl+C 停止。要改用 Docker，先停止再執行：

```text
docker compose up -d --build
```

Docker 會一起啟動設定網頁：`http://localhost:3100`。不用 Docker 時，另外執行 `node gui/server.js`。Linux 用 Docker 前，請先完成[操作手冊的權限設定](操作手冊.md#在-linuxpop_osubuntu執行)。

更多操作與疑難排解，請看[操作手冊](操作手冊.md)。

## 金鑰安全

- `.env` 和 `data` 資料夾裡有金鑰與授權，**不要公開、上傳，或在直播時打開**。
- 回報問題時，請先遮掉金鑰、token 和觀眾名稱。
- 萬一外洩，依[操作手冊](操作手冊.md#更新金鑰)更換。

## 維護與回報

這是個人專案，不保證回覆時間，也不保證會加入要求的功能。

- 錯誤或建議：開 issue。
- 想修改程式：請先開 issue 討論，再送 PR。詳見[貢獻說明](CONTRIBUTING.md)。
- 安全漏洞：不要開公開的 issue，請依[安全性說明](SECURITY.md)私下回報。

## AI 協助說明

這個專案的程式碼、測試和文件，主要由 Anthropic 的 Claude（透過 Claude Code，包含 Claude Opus 5.6）依照維護者的需求與決定撰寫。使用前請自行評估是否符合你的需要。

## 授權

Copyright (C) 2026 noth1ng1112

本專案採用 [GNU 通用公共授權條款第 3 版](LICENSE)（GPL-3.0-only）。你可以自由使用和修改；散布原版或修改版時，必須依 GPL-3.0 提供原始碼。**本程式不提供任何擔保。**

本專案與 Twitch、DeepL、Microsoft、Google、Ollama、Anthropic 沒有從屬或合作關係。翻譯服務和本地模型不包含在這份授權內，各有自己的條款。
