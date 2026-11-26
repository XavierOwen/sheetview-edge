const $ = id => document.getElementById(id);
const MIB = 1024 * 1024;
const MAX_BYTES = 2 * 1024 * MIB;
const settings = ['split-choose', 'split-file', 'split-target', 'split-has-header', 'split-limit-rows', 'split-encoding', 'split-delimiter'];

let sourceFile;
let phase = 'idle';
let splitWorker;

function showStatus(message, state = '') {
  const status = $('split-status');
  status.textContent = message;
  status.dataset.state = state;
}

function fileError(file) {
  if (!file) return '';
  if (!/\.csv$/i.test(file.name)) return '请选择 CSV 文件。';
  if (!file.size) return 'CSV 文件为空。';
  if (file.size > MAX_BYTES) return 'CSV 超过 2 GiB 拆分上限。';
  return '';
}

function updateControls() {
  const idle = phase === 'idle';
  for (const id of settings) $(id).disabled = !idle;
  $('split-close').disabled = !idle;
  $('split-cancel').hidden = phase !== 'splitting' && phase !== 'stopping';
  $('split-cancel').disabled = phase === 'stopping';
  $('split-start').disabled = !idle || !sourceFile || !!fileError(sourceFile) || !$('split-target').validity.valid;
}

function setFile(file, reason = '') {
  sourceFile = file;
  $('split-file').value = '';
  $('split-name').textContent = file
    ? file.name + ' · ' + (file.size / MIB).toLocaleString(undefined, { maximumFractionDigits: 2 }) + ' MiB'
    : '尚未选择文件';
  $('split-progress').hidden = true;
  const error = fileError(file);
  showStatus(error || reason, error ? 'error' : '');
  updateControls();
}

export function openCsvSplit(file = null, { encoding = 'auto', delimiter = 'auto', hasHeader = true, reason = '' } = {}) {
  const dialog = $('split-dialog');
  if (dialog.open) return;
  $('split-target').value = 50;
  $('split-limit-rows').checked = false;
  $('split-has-header').checked = hasHeader;
  $('split-encoding').value = encoding;
  $('split-delimiter').value = delimiter;
  setFile(file, reason);
  dialog.showModal();
}

function finishSplit(message, state) {
  splitWorker?.terminate();
  splitWorker = null;
  phase = 'idle';
  if (state !== 'done') $('split-progress').hidden = true;
  showStatus(message, state);
  updateControls();
}

function count(value) {
  return value.toLocaleString();
}

function handleSplitMessage({ data }) {
  const progress = $('split-progress');
  if (data.type === 'progress' && phase === 'splitting') {
    if (data.stage === 'encoding') progress.removeAttribute('value');
    else progress.value = data.totalBytes ? Math.min(1, data.bytes / data.totalBytes) : 0;
    showStatus(data.stage === 'encoding' ? '正在检查源文件编码…'
      : '正在拆分 · 已完成 ' + count(data.parts) + ' 份，' + count(data.rows) + ' 条数据。', 'running');
  } else if (data.type === 'done') {
    progress.value = 1;
    finishSplit('已写入「' + data.folderName + '」 · ' + count(data.parts) + ' 份，' +
      count(data.rows) + ' 条数据。', 'done');
  } else if (data.type === 'error') {
    const saved = data.parts
      ? '「' + data.folderName + '」中已保留 ' + count(data.parts) + ' 份，' + count(data.rows) + ' 条数据。'
      : '';
    finishSplit((data.cancelled ? '已停止拆分。' : data.message) + (saved ? ' ' + saved : ''), data.cancelled ? 'stopped' : 'error');
  }
}

async function startSplit(event) {
  event.preventDefault();
  const file = sourceFile;
  if (phase !== 'idle' || !file || fileError(file) || !$('split-target').validity.valid) return;
  if (typeof window.showDirectoryPicker !== 'function') {
    showStatus('当前浏览器无法选择可写目录，请使用支持本地文件访问的桌面版 Edge 或 Chrome。', 'error');
    return;
  }

  const options = {
    type: 'split',
    file,
    targetMiB: Number($('split-target').value),
    limitRows: $('split-limit-rows').checked,
    hasHeader: $('split-has-header').checked,
    encoding: $('split-encoding').value,
    delimiter: $('split-delimiter').value,
  };
  phase = 'choosing';
  updateControls();
  try {
    // The picker needs user activation from the submit event.
    const directory = await window.showDirectoryPicker({ mode: 'readwrite' });
    splitWorker = new Worker('csv-split-worker.js');
    splitWorker.onmessage = handleSplitMessage;
    splitWorker.onerror = () => finishSplit('拆分线程意外停止，请检查输出目录后重试。', 'error');
    phase = 'splitting';
    $('split-progress').value = 0;
    $('split-progress').hidden = false;
    showStatus('正在拆分…', 'running');
    updateControls();
    splitWorker.postMessage({ ...options, directory });
  } catch (error) {
    if (error.name === 'AbortError') finishSplit('未选择输出目录。', '');
    else finishSplit(error.message || '无法写入选定目录。', 'error');
  }
}

$('split-choose').addEventListener('click', () => $('split-file').click());
$('split-file').addEventListener('change', () => {
  const file = $('split-file').files[0];
  if (file) setFile(file);
});
$('split-target').addEventListener('input', updateControls);
$('split-form').addEventListener('submit', startSplit);
$('split-close').addEventListener('click', () => $('split-dialog').close());
$('split-dialog').addEventListener('cancel', event => {
  if (phase !== 'idle') event.preventDefault();
});
$('split-dialog').addEventListener('close', () => { if (!$('split-dialog').open) sourceFile = null; });
$('split-cancel').addEventListener('click', () => {
  phase = 'stopping';
  showStatus('正在停止拆分…', 'running');
  updateControls();
  splitWorker.postMessage({ type: 'cancel' });
});
