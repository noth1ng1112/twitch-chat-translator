// 設定網頁。啟動：node gui/server.js　停止：Ctrl+C
// 只有這台電腦連得到。不讀取 .env 與 Twitch token。
// 在 Docker 裡會跟機器人一起啟動，由 compose.yaml 限制只有本機能連。
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { parseBlocklist, SETTINGS_DIR } from '../src/config.js';
import { createFilter, createStreamerFilter, SKIP_REASONS } from '../src/filter.js';
import { DATA_DIR, readJson } from '../src/json-file.js';
import { isLocalLanguage } from '../src/languages.js';
import { monthOf } from '../src/state.js';
import { createBlocklist } from '../src/text.js';
import { SERVICE_IDS } from '../src/translators.js';
import { checkValues, createSettingsFiles, RequestError } from './settings-files.js';

const PORT = 3100; // 3000 留給 Twitch 授權程式
const HOST = process.env.GUI_HOST || 'localhost'; // 只有容器內才需要改
const MAX_BODY = 1_000_000;
const MAX_TRY_LENGTH = 500; // Twitch 單則訊息上限

const PAGES = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
};

const HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

// 只讀取本機紀錄，不連翻譯服務。service 是機器人最後使用的那一家，可能和設定選的不同
function readStatus(directory) {
  let saved;
  try {
    saved = readJson(directory, 'state.json');
  } catch {
    return { state: 'unreadable' };
  }
  if (saved === null) return { state: 'none' };
  if (!Number.isInteger(saved?.used) || typeof saved.paused !== 'boolean') return { state: 'unreadable' };
  const isCurrent = saved.month === monthOf(Date.now());
  return {
    state: 'ok',
    paused: saved.paused,
    service: SERVICE_IDS.includes(saved.service) ? saved.service : 'deepl',
    ...(saved.service === 'local' && { localModel: saved.localModel ?? null }),
    used: isCurrent ? { ...saved.others, deepl: saved.used } : {},
  };
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new RequestError('送出的內容太長。', { status: 413 });
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    body = null;
  }
  if (body === null || typeof body !== 'object') throw new RequestError('送出的內容格式不正確。');
  return body;
}

export function createGuiServer({ directory, dataDirectory }) {
  const files = createSettingsFiles(directory);

  const routes = {
    'GET /api/config': () => files.readConfig(),
    'GET /api/status': () => readStatus(dataDirectory),
    'GET /api/blocklist': () => files.readBlocklist(),
    'POST /api/config': (body) => files.saveConfig(body),
    'POST /api/blocklist': (body) => files.saveBlocklist(body),
    // 用畫面上還沒儲存的設定試打；blocklist 沒送來就用已存檔的
    'POST /api/try': ({ values, blocklist, text, speaker }) => {
      if (typeof text !== 'string' || !text.trim()) throw new RequestError('請先輸入一句話。');
      if ([...text].length > MAX_TRY_LENGTH) throw new RequestError(`最多 ${MAX_TRY_LENGTH} 個字。`);
      const words = parseBlocklist(typeof blocklist === 'string' ? blocklist : files.readBlocklist().text);
      const config = checkValues(values, { needsChannel: false });
      if (speaker === 'streamer') {
        const { translate, reason, text: cleaned } = createStreamerFilter(config, createBlocklist(words))({ text });
        if (!translate) return { translate, reason: SKIP_REASONS[reason] };
        return config.provider === 'local'
          ? { translate: false, reason: SKIP_REASONS.localStreamer }
          : { translate, target: config.streamerLanguage, text: cleaned };
      }
      const result = createFilter(config, createBlocklist(words))({ login: 'viewer', text });
      if (result.translate && config.provider === 'local' && !isLocalLanguage(result.identified, config.languages)) {
        return { translate: false, reason: SKIP_REASONS.unsupported };
      }
      return result.translate
        ? { translate: true, language: result.language, text: result.text }
        : { translate: false, reason: SKIP_REASONS[result.reason] };
    },
  };

  const server = createServer(async (request, response) => {
    const send = (status, type, body) => {
      response.writeHead(status, { ...HEADERS, 'Content-Type': `${type}; charset=utf-8` });
      response.end(body);
    };
    const sendJson = (status, value) => send(status, 'application/json', JSON.stringify(value));

    try {
      // 檢查主機名稱與來源，其他網站就無法透過你的瀏覽器讀取或修改設定
      const { port } = server.address();
      const hosts = [`localhost:${port}`, `127.0.0.1:${port}`];
      if (!hosts.includes(request.headers.host)) throw new RequestError('不接受這個網址。', { status: 403 });

      const page = request.method === 'GET' && Object.hasOwn(PAGES, request.url) && PAGES[request.url];
      if (page) return send(200, page[1], readFileSync(new URL(`public/${page[0]}`, import.meta.url)));

      const key = `${request.method} ${request.url}`;
      if (!Object.hasOwn(routes, key)) throw new RequestError('沒有這個頁面。', { status: 404 });
      if (request.method === 'GET') return sendJson(200, routes[key]());

      if (
        request.headers.origin !== `http://${request.headers.host}` ||
        request.headers['content-type'] !== 'application/json'
      ) {
        throw new RequestError('不接受來自其他網站的操作。', { status: 403 });
      }
      sendJson(200, routes[key](await readBody(request)));
    } catch (error) {
      if (response.headersSent) return response.destroy();
      // 內容還沒收完就回應，這條連線不能再用，否則瀏覽器的下一個請求可能會失敗
      if (!request.complete) response.setHeader('Connection', 'close');
      if (error instanceof RequestError) {
        return sendJson(error.status, { error: error.message, field: error.field });
      }
      sendJson(500, { error: '發生未預期的錯誤，沒有完成這個操作。', field: null });
    }
  });
  return server;
}

if (import.meta.main) {
  const server = createGuiServer({
    directory: SETTINGS_DIR,
    dataDirectory: DATA_DIR,
  });
  server.on('error', (error) => {
    console.error(
      error.code === 'EADDRINUSE'
        ? `[失敗] 連接埠 ${PORT} 已被使用。設定網頁可能已經開著，請直接打開 http://localhost:${PORT}`
        : '[失敗] 無法開啟設定網頁。',
    );
    process.exitCode = 1;
  });
  server.listen(PORT, HOST, () => {
    console.log(`設定網頁已開啟：http://localhost:${PORT}`);
    console.log('用完後按 Ctrl+C 關閉。關閉網頁不會影響機器人。');
  });
}
