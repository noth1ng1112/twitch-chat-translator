// 授權時暫時開在自己電腦上的小網頁，用來接收 Twitch 傳回的一次性授權碼。
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { SetupError } from './env.js';
import { REDIRECT_URI, SCOPES } from './twitch-auth.js';

const page = (text) =>
  `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>機器人授權</title><p>${text}</p></html>`;

export function waitForCode({ clientId, port = 3000, timeoutMs = 10 * 60_000, onReady = () => {} }) {
  // 隨機值，用來確認回來的請求真的是由我們發起的那一次授權
  const state = randomBytes(32).toString('hex');

  return new Promise((resolve, reject) => {
    const send = (response, status, text) => {
      response.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      });
      response.end(page(text));
    };

    let settled = false;
    const finish = (action, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // 稍等一下再關閉，讓瀏覽器來得及顯示結果頁
      setTimeout(() => {
        server.close();
        server.closeAllConnections();
      }, 1000);
      action(value);
    };

    const server = createServer((request, response) => {
      if (request.method !== 'GET') return send(response, 405, '不支援的操作。');
      if (!URL.canParse(request.url, REDIRECT_URI)) return send(response, 400, '網址格式不正確。');
      const url = new URL(request.url, REDIRECT_URI);

      if (url.pathname === '/start') {
        const target = new URL('https://id.twitch.tv/oauth2/authorize');
        target.search = new URLSearchParams({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: REDIRECT_URI,
          scope: SCOPES.join(' '),
          state,
          force_verify: 'true', // 每次都顯示同意畫面，讓你確認是哪個帳號
        });
        response.writeHead(302, { Location: target.href, 'Cache-Control': 'no-store' });
        return response.end();
      }
      if (url.pathname === '/done') {
        return send(response, 200, '已收到 Twitch 的回覆。請關閉這個分頁，回到終端機看結果。');
      }
      if (url.pathname !== '/' || !url.search) return send(response, 404, '沒有這個頁面。');
      if (url.searchParams.get('state') !== state) {
        return send(response, 400, '這不是本次授權的回應，已忽略。請重新開啟 /start。');
      }

      // 立刻轉到乾淨的網址，不讓授權碼留在網址列
      response.writeHead(303, {
        Location: '/done',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      });
      response.end();
      const code = url.searchParams.get('code');
      if (code) finish(resolve, code);
      else finish(reject, new SetupError('你在 Twitch 按了取消，沒有完成授權。'));
    });

    const timer = setTimeout(
      () => finish(reject, new SetupError('等候超過 10 分鐘，已停止。請重新執行一次。')),
      timeoutMs,
    );
    server.on('error', (error) => {
      finish(
        reject,
        new SetupError(
          error.code === 'EADDRINUSE'
            ? `連接埠 ${port} 正被其他程式使用，請關掉那個程式後再試。`
            : '無法在本機開啟授權頁面。',
        ),
      );
    });
    server.listen(port, 'localhost', () => onReady(server.address().port));
  });
}
