// 各家翻譯服務共用的連線方式。不自動重試，錯誤一律換成自己寫的說明，不帶出原始內容。
const TIMEOUT_MS = 10_000;

// fail：(kind, status) => 要丟出的錯誤
// kindOf：(status, 錯誤內容) => kind，錯誤內容讀不懂時是 null
export async function requestJson(url, { headers, body, fail, kindOf, fetchImpl = fetch, timeoutMs = TIMEOUT_MS }) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: body ? 'POST' : 'GET',
      headers: { ...headers, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
      redirect: 'error', // 不跟著轉址，避免把金鑰帶到別的網站
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw fail('network');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw fail(kindOf(response.status, data), response.status);
  if (data === null) throw fail('response', response.status);
  return { data, headers: response.headers };
}
