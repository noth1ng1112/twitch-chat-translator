const $ = (id) => document.getElementById(id);
const NUMBERS = ['cooldownSeconds', 'maxPerMinute', 'monthlyCharLimit', 'azureMonthlyCharLimit', 'googleMonthlyCharLimit', 'minCharsEnglish', 'minCharsJapanese', 'maxSourceChars'];
const SERVICES = {
  deepl: { name: 'DeepL', limit: 'monthlyCharLimit' },
  azure: { name: 'Azure', limit: 'azureMonthlyCharLimit' },
  google: { name: 'Google', limit: 'googleMonthlyCharLimit' },
  local: { name: '本地模型', limit: null }, // 不收費，所以沒有上限
};
const LOCAL_MODEL_NOTES = {
  loading: '本地模型載入中，完成前的留言不會翻譯。',
  idle: '本地模型連不上或載入失敗，目前不會翻譯。請確認 Ollama 已啟動、模型已下載，有新留言時會自動再試。',
};
const GOOGLE_FREE = 500_000;
const CHOICES = ['provider', 'languages', 'streamerMode', 'streamerLanguage'];
const TARGETS = { en: '英文', ja: '日文', ko: '韓文' };
const LISTS = ['ignoredBots', 'thirdPartyEmotes'];
const COMMANDS = { pause: 'pause', resume: 'resume', status: 'statusCommand' };

let saved = null; // { version, values, form }：最後一次讀取或存檔的內容
let blocklist = null; // { version, text }：按下顯示之後才會載入

// 送出前只能從文字分辨，所以使用英文字母的語言會歸在一起
function describeLanguage(language) {
  if (language === 'ja') return '日文';
  if (language === 'other') return '其他外語';
  return readForm().languages === 'all' ? '英文，或其他使用英文字母的語言' : '英文';
}

async function api(path, body) {
  let response;
  try {
    response = await fetch(path, body && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('連不上設定網頁程式，請確認終端機裡的程式還開著。');
  }
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), { field: data.field, status: response.status });
  return data;
}

function show(element, text, kind = '') {
  element.textContent = text;
  element.className = kind;
}

const lines = (text) => text.split('\n').map((line) => line.trim()).filter(Boolean);
const countWords = (text) => lines(text).filter((line) => !line.startsWith('#')).length;

function readForm() {
  const values = {
    channel: $('channel').value.trim(),
    dryRun: document.querySelector('[name="dryRun"]:checked')?.value === 'true',
    prefix: $('prefix').value,
    streamerCommand: $('streamerCommand').value.trim(),
    commands: Object.fromEntries(Object.entries(COMMANDS).map(([name, id]) => [name, $(id).value])),
  };
  if (!document.querySelector('[name="dryRun"]:checked')) values.dryRun = null;
  for (const name of CHOICES) values[name] = document.querySelector(`[name="${name}"]:checked`)?.value ?? null;
  for (const id of NUMBERS) values[id] = $(id).value === '' ? null : $(id).valueAsNumber;
  for (const id of LISTS) values[id] = lines($(id).value);
  return values;
}

function fillForm(values) {
  $('channel').value = values.channel ?? '';
  $('prefix').value = values.prefix ?? '';
  $('streamerCommand').value = values.streamerCommand ?? '';
  for (const radio of document.querySelectorAll('[name="dryRun"]')) radio.checked = radio.value === String(values.dryRun);
  for (const name of CHOICES) {
    for (const radio of document.querySelectorAll(`[name="${name}"]`)) radio.checked = radio.value === values[name];
  }
  for (const [name, id] of Object.entries(COMMANDS)) $(id).value = values.commands?.[name] ?? '';
  for (const id of NUMBERS) $(id).value = values[id] ?? '';
  for (const id of LISTS) $(id).value = Array.isArray(values[id]) ? values[id].join('\n') : '';
}

const configChanged = () => saved !== null && JSON.stringify(readForm()) !== saved.form;
const blocklistChanged = () => blocklist !== null && $('blocklist-text').value !== blocklist.text;

function clearProblems() {
  for (const element of document.querySelectorAll('.problem')) element.remove();
  for (const element of document.querySelectorAll('[aria-invalid]')) element.removeAttribute('aria-invalid');
}

function showProblem(field, message) {
  const container = document.querySelector(`[data-field="${field}"]`);
  if (!container) return;
  const problem = document.createElement('p');
  problem.className = 'problem';
  problem.textContent = message;
  container.append(problem);
  const inputs = container.querySelectorAll('input, textarea');
  for (const input of inputs) input.setAttribute('aria-invalid', 'true');
  inputs[0].focus();
}

function refreshButtons() {
  const changed = configChanged();
  $('config-save').disabled = !changed;
  $('config-reset').disabled = !changed;
  $('blocklist-save').disabled = !blocklistChanged();
}

// 合法但可能不是你要的設定
function findWarnings(values) {
  const warnings = [];
  if (values.minCharsEnglish > values.maxSourceChars) warnings.push('英文最少字數大於最多字數，英文訊息都不會翻譯。');
  if (values.minCharsJapanese > values.maxSourceChars) warnings.push('日文最少字數大於最多字數，日文訊息都不會翻譯。');
  const service = SERVICES[values.provider];
  if (service && values[service.limit] === 0) warnings.push(`${service.name} 的每月上限是 0，所有訊息都不會翻譯。`);
  if (values.googleMonthlyCharLimit > GOOGLE_FREE) warnings.push('Google 的上限超過每月 500,000 字元的免費額度，超過的部分會直接收費。');
  if (values.provider === 'local' && values.streamerMode !== 'off') warnings.push('本地模型還不能翻譯頻道主的話，你打的字不會翻譯。');
  if (saved.values.dryRun !== false && values.dryRun === false) warnings.push('將從乾跑切換到正式模式，執行中的機器人幾秒後就會開始在聊天室發言。');
  return warnings;
}

function confirmAction(title, text, action) {
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-ok').textContent = action;
  const dialog = $('confirm');
  dialog.returnValue = 'cancel';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
  });
}

async function loadStatus() {
  try {
    const status = await api('/api/status');
    const service = SERVICES[status.service];
    const chosen = SERVICES[saved?.values.provider];
    const limit = saved?.values[service?.limit];
    const used = (id) => (status.used?.[id] ?? 0).toLocaleString('en-US');
    const texts = {
      none: '還沒有用量紀錄',
      unreadable: '讀不到 data/state.json 的用量紀錄',
      ok: `${status.paused ? '翻譯已暫停' : '翻譯未暫停'}，使用 ${service?.name}，本機紀錄本月已用 ${used(status.service)}${
        Number.isInteger(limit) ? ` / ${limit.toLocaleString('en-US')}` : ''
      } 字元`,
    };
    $('status').textContent = texts[status.state];
    for (const element of document.querySelectorAll('[data-used]')) {
      element.textContent = status.state === 'ok' ? `本月已用 ${used(element.dataset.used)}` : '';
    }
    let note = LOCAL_MODEL_NOTES[status.localModel] ?? '';
    if (service && chosen && service !== chosen) {
      const key = chosen.limit ? `，而且 .env 有填 ${chosen.name} 的金鑰；填好後要重新啟動機器人` : '';
      note = `設定選的是 ${chosen.name}，但機器人還在使用 ${service.name}。如果超過十幾秒仍這樣，請確認機器人已啟動${key}。`;
    }
    show($('service-note'), note, 'warning');
  } catch (error) {
    $('status').textContent = error.message;
  }
}

async function loadConfig() {
  try {
    const { version, values, problem } = await api('/api/config');
    fillForm(values);
    saved = { version, values, form: JSON.stringify(readForm()) };
    clearProblems();
    show($('config-message'), problem ? `目前的設定檔有問題：${problem}` : '', problem ? 'error' : '');
    $('load-error').hidden = true;
    for (const id of ['config', 'try', 'blocklist']) $(id).hidden = false;
  } catch (error) {
    $('load-error').textContent = error.message;
    $('load-error').hidden = false;
  }
  refreshButtons();
}

const conflictHint = (error) => (error.status === 409 ? `${error.message}請重新整理頁面再修改。` : error.message);

$('config').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!configChanged()) return;
  clearProblems();
  const values = readForm();
  const warnings = findWarnings(values);
  if (warnings.length && !(await confirmAction('確定要儲存嗎？', warnings.join('\n'), '儲存'))) return;

  const form = JSON.stringify(values);
  const channelBefore = saved.values.channel;
  $('config-save').disabled = true;
  show($('config-message'), '儲存中');
  try {
    const result = await api('/api/config', { version: saved.version, values });
    const untouched = JSON.stringify(readForm()) === form;
    if (untouched) fillForm(result.values);
    saved = { version: result.version, values: result.values, form: untouched ? JSON.stringify(readForm()) : form };
    show(
      $('config-message'),
      result.values.channel === channelBefore
        ? '已存檔。這台電腦上執行中的機器人幾秒內會套用。'
        : '已存檔。頻道要重新啟動機器人才會更換，其他設定幾秒內會套用。',
    );
    setTimeout(loadStatus, 6_000); // 等機器人套用後再更新
  } catch (error) {
    show($('config-message'), error.field ? '有一項設定需要修正，沒有存檔。' : conflictHint(error), 'error');
    if (error.field) showProblem(error.field, error.message);
  }
  refreshButtons();
});

$('config-reset').addEventListener('click', () => {
  fillForm(saved.values);
  clearProblems();
  show($('config-message'), '');
  refreshButtons();
});

$('try-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const output = $('try-result');
  try {
    const result = await api('/api/try', {
      values: readForm(),
      blocklist: blocklist && $('blocklist-text').value,
      text: $('try-text').value,
      speaker: $('try-speaker').value,
    });
    show(
      output,
      result.translate
        ? `會翻譯（${result.target ? `翻成${TARGETS[result.target]}` : describeLanguage(result.language)}），送出的文字：${result.text}`
        : `不會翻譯：${result.reason}`,
    );
  } catch (error) {
    show(output, error.message, 'error');
  }
});

$('blocklist-toggle').addEventListener('click', async () => {
  const editor = $('blocklist-editor');
  if (editor.hidden && blocklist === null) {
    try {
      blocklist = await api('/api/blocklist');
      $('blocklist-text').value = blocklist.text;
      show($('blocklist-message'), '');
    } catch (error) {
      $('load-error').textContent = error.message;
      $('load-error').hidden = false;
      return;
    }
  }
  editor.hidden = !editor.hidden;
  $('blocklist-toggle').textContent = editor.hidden ? '顯示封鎖詞' : '隱藏封鎖詞';
  refreshButtons();
});

$('blocklist-save').addEventListener('click', async () => {
  const text = $('blocklist-text').value;
  if (
    countWords(text) === 0 &&
    !(await confirmAction('確定要清空封鎖詞嗎？', '儲存後不會再擋下任何詞。', '清空並儲存'))
  ) return;
  $('blocklist-save').disabled = true;
  try {
    const result = await api('/api/blocklist', { version: blocklist.version, text });
    blocklist = { version: result.version, text };
    show($('blocklist-message'), `已存檔，共 ${countWords(text)} 個詞。執行中的機器人幾秒內會套用。`);
  } catch (error) {
    show($('blocklist-message'), conflictHint(error), 'error');
  }
  refreshButtons();
});

document.addEventListener('input', refreshButtons);
window.addEventListener('beforeunload', (event) => {
  if (configChanged() || blocklistChanged()) event.preventDefault();
});

await loadConfig();
await loadStatus();
setInterval(loadStatus, 10_000);
