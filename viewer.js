import { renderReport, getReportPrint } from './report.js';

const $ = id => document.getElementById(id);
const PAGE_SIZE = 80;
const PRINT_ROWS = 500;
const PRINT_COLUMNS = 12;
const collator = new Intl.Collator('zh-CN', { numeric: true });
const requestQueue = new Map();

let worker;
let requestId = 0;
let working = false;
let source;
let preview;
let view = [];
let page = 0;
let sort;
let chosen = new Set();
let searchTimer;
let plotlyLoad;

function node(tag, text) {
  const item = document.createElement(tag);
  if (text != null) item.textContent = text;
  return item;
}

function callWorker(action, payload) {
  if (!worker) {
    worker = new Worker('workbook-worker.js');
    worker.onmessage = ({ data: { id, result, error } }) => {
      const request = requestQueue.get(id);
      requestQueue.delete(id);
      if (error) request.reject(Error(error));
      else request.resolve(result);
    };
    worker.onerror = () => {
      for (const { reject } of requestQueue.values()) reject(Error('文件处理失败，请重新打开文件。'));
      requestQueue.clear();
      worker.terminate();
      worker = null;
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    requestQueue.set(id, { resolve, reject });
    worker.postMessage({ id, action, payload });
  });
}

function loadPlotly() {
  if (window.Plotly) return Promise.resolve();
  if (!plotlyLoad) {
    plotlyLoad = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'vendor/plotly-strict.min.js';
      script.onload = resolve;
      script.onerror = () => {
        plotlyLoad = null;
        reject(Error('图表组件加载失败，请重新打开报告。'));
      };
      document.head.append(script);
    });
  }
  return plotlyLoad;
}

function showStatus(text, error = false) {
  $('status').textContent = text;
  $('status').dataset.state = error ? 'error' : 'normal';
}

async function run(message, task) {
  if (working) return;
  working = true;
  $('workspace').setAttribute('aria-busy', 'true');
  updateButtons();
  showStatus(message);
  try {
    await task();
  } catch (error) {
    showStatus(error.message || String(error), true);
  } finally {
    working = false;
    $('workspace').setAttribute('aria-busy', 'false');
    updateButtons();
  }
}

function updateButtons() {
  const searching = searchTimer != null;
  $('prev').disabled = searching || page === 0;
  $('next').disabled = searching || (page + 1) * PAGE_SIZE >= view.length;
  $('report').disabled = working || searching || !view.length || !chosen.size;
  $('report').textContent = chosen.size ? '分析所选列（' + chosen.size + '）' : '分析所选列';
  $('convert').disabled = working || !source;
  $('table-pdf').disabled = working || searching || !view.length;
  $('report-pdf').disabled = working;
  for (const id of ['file', 'choose-file', 'replace-file', 'sheet', 'encoding', 'delimiter', 'first-header', 'search']) $(id).disabled = working;
}

function clearReport() {
  const output = $('report-output');
  const plot = output.querySelector('.report-plot');
  if (plot) window.Plotly?.purge(plot);
  output.replaceChildren();
  output.hidden = true;
  $('report-pdf').hidden = true;
}

function loadFile(file) {
  run(file?.size > 12 * 1024 * 1024 ? '正在读取大文件，请稍候…' : '正在读取文件…', async () => {
    const encoding = file ? 'auto' : $('encoding').value;
    const delimiter = file ? 'auto' : $('delimiter').value;
    const loaded = await callWorker('open', { source: file, encoding, delimiter });
    source = loaded;
    $('encoding').value = encoding;
    $('delimiter').value = delimiter;
    $('csv-options').hidden = !source.csv;
    $('sheet').replaceChildren(...source.sheets.map(name => new Option(name, name)));
    $('filename').textContent = source.name;
    $('filemeta').textContent = (source.size / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 }) +
      ' KiB · ' + source.sheets.length + ' 张工作表';
    $('workspace').hidden = false;
    $('drop-zone').hidden = true;
    setPreview(source.preview);
    delete source.preview;
  });
}

function setPreview(data) {
  preview = data;
  page = 0;
  sort = null;
  chosen = new Set();
  $('search').value = '';
  clearReport();
  showStatus('');
  updateView();
}

function heading(index) {
  const letter = preview.columns[index];
  return ($('first-header').checked && preview.rows[0]?.[index]?.[1]) || '列 ' + letter;
}

function dataTotal() {
  return Math.max(0, preview.totalRows - Number($('first-header').checked && preview.totalRows > 0));
}

function updateView() {
  clearTimeout(searchTimer);
  searchTimer = null;
  if (!preview) return;
  const first = Number($('first-header').checked && preview.rows.length > 0);
  const query = $('search').value.trim().toLowerCase();
  view = [];
  for (let index = first; index < preview.rows.length; index++) {
    if (!query || preview.rows[index].some(cell => cell?.[1].toLowerCase().includes(query))) view.push(index);
  }
  if (sort) {
    const { column, direction } = sort;
    view.sort((left, right) => {
      const a = preview.rows[left][column]?.[0];
      const b = preview.rows[right][column]?.[0];
      if (a == null || a === '') return b == null || b === '' ? 0 : 1;
      if (b == null || b === '') return -1;
      if ((typeof a === 'number' && typeof b === 'number') || (a instanceof Date && b instanceof Date)) {
        return direction * (a - b);
      }
      return direction * collator.compare(String(a), String(b));
    });
  }
  page = 0;
  drawTable();
}

function drawTable() {
  const head = node('thead');
  const headerRow = head.insertRow();
  const rowHeader = node('th', '行');
  rowHeader.scope = 'col';
  rowHeader.className = 'row-number';
  headerRow.append(rowHeader);
  preview.columns.forEach((letter, column) => {
    const th = node('th');
    th.scope = 'col';
    if (sort?.column === column) th.setAttribute('aria-sort', sort.direction === 1 ? 'ascending' : 'descending');
    const controls = node('div');
    controls.className = 'column-controls';
    const check = node('input');
    check.type = 'checkbox';
    check.checked = chosen.has(column);
    check.dataset.select = column;
    check.setAttribute('aria-label', '选中 ' + letter + ' 列 ' + heading(column));
    check.addEventListener('change', () => {
      if (check.checked && chosen.size === 3) {
        check.checked = false;
        showStatus('最多可选 3 列。请先取消一列。', true);
        return;
      }
      if (check.checked) chosen.add(column);
      else chosen.delete(column);
      updateButtons();
    });
    const button = node('button', letter + ' · ' + heading(column) +
      (sort?.column === column ? (sort.direction === 1 ? ' ↑' : ' ↓') : ''));
    button.type = 'button';
    button.dataset.sort = column;
    button.title = '按 ' + heading(column) + ' 排序';
    button.addEventListener('click', () => {
      sort = { column, direction: sort?.column === column ? -sort.direction : 1 };
      updateView();
      $('table').querySelector('[data-sort="' + column + '"]')?.focus({ preventScroll: true });
    });
    controls.append(check, button);
    th.append(controls);
    headerRow.append(th);
  });
  const body = node('tbody');
  const offset = page * PAGE_SIZE;
  const columns = preview.columns.map((_, column) => column);
  for (const index of view.slice(offset, offset + PAGE_SIZE)) addTableRow(body, index, columns);
  if (!view.length) {
    const empty = body.insertRow().insertCell();
    empty.colSpan = preview.columns.length + 1;
    empty.textContent = '没有可显示的数据行。';
  }
  $('table').replaceChildren(head, body);
  $('page-info').textContent = (view.length ? page + 1 : 0) + ' / ' + Math.ceil(view.length / PAGE_SIZE);
  $('info').textContent =
    (view.length ? '第 ' + (offset + 1).toLocaleString() + '–' + Math.min(offset + PAGE_SIZE, view.length).toLocaleString() + ' 行' : '0 行') +
    ' / ' + view.length.toLocaleString() + ' 条匹配' +
    (preview.rows.length < preview.totalRows || preview.columns.length < preview.totalColumns
      ? ' · 大表预览 ' + preview.rows.length.toLocaleString() + ' / ' + preview.totalRows.toLocaleString() +
        ' 行，' + preview.columns.length + ' / ' + preview.totalColumns + ' 列。搜索和分析限此预览。'
      : ' · 共 ' + dataTotal().toLocaleString() + ' 条数据，' + preview.totalColumns + ' 列');
  updateButtons();
}

function addTableRow(body, index, columns) {
  const row = body.insertRow();
  const number = node('th', (preview.start + index + 1).toLocaleString());
  number.scope = 'row';
  number.className = 'row-number';
  row.append(number);
  for (const column of columns) {
    const cell = row.insertCell();
    const value = preview.rows[index][column]?.[1] ?? '';
    cell.textContent = value;
    cell.title = value;
  }
}

function download(bytes, name, format) {
  const mime = {
    csv: 'text/csv;charset=utf-8',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
  const url = URL.createObjectURL(new Blob([bytes], { type: mime[format] }));
  const link = node('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function exportFile() {
  const format = $('format').value;
  const name = $('sheet').value;
  run('正在转换…', async () => {
    const { bytes, escaped } = await callWorker('export', { name, format });
    const title = source.name.replace(/\.[^.]+$/, '');
    const suffix = format === 'csv' && source.sheets.length > 1 ? ' - ' + name.replace(/[\\/:*?"<>|]/g, '_') : '';
    download(bytes, title + suffix + '.' + format, format);
    showStatus(format === 'csv'
      ? '已导出工作表“' + name + '”的数据。' + (escaped ? ' 已为 ' + escaped + ' 个疑似公式的文本加前置单引号。' : '')
      : '已导出 ' + source.sheets.length + ' 张工作表的数据和数字格式。');
  });
}

function reportScope(count) {
  return source.name + ' · ' + $('sheet').value + ' · ' + count.toLocaleString() + ' / ' +
    dataTotal().toLocaleString() + ' 条数据' +
    ($('search').value.trim() ? ' · 筛选：' + $('search').value.trim() : '');
}

function generateReport() {
  run('正在生成分析…', async () => {
    clearReport();
    const output = $('report-output');
    const columns = [...chosen].sort((a, b) => a - b);
    const rows = view.map(index => columns.map(column => preview.rows[index][column]?.[0] ?? null));
    output.hidden = false;
    try {
      await loadPlotly();
      await renderReport(output, columns.map(heading), rows);
    } catch (error) {
      clearReport();
      throw error;
    }
    const scope = node('p', reportScope(rows.length));
    scope.className = 'report-scope';
    output.prepend(scope);
    $('report-pdf').hidden = false;
    showStatus('分析报告已生成。');
    output.scrollIntoView({ block: 'start' });
  });
}

function tablePrintContent() {
  const content = node('div');
  const columns = chosen.size ? [...chosen].sort((a, b) => a - b) : preview.columns.slice(0, PRINT_COLUMNS).map((_, i) => i);
  const rows = view.slice(0, PRINT_ROWS);
  content.append(node('h1', $('sheet').value), node('p', reportScope(rows.length) + ' · 导出 ' +
    columns.length + ' / ' + preview.totalColumns + ' 列' +
    (rows.length < view.length ? ' · 仅保留匹配结果的前 ' + PRINT_ROWS + ' 行' : '')));
  const table = node('table');
  const head = table.createTHead().insertRow();
  for (const text of ['行', ...columns.map(heading)]) {
    const th = node('th', text);
    th.scope = 'col';
    head.append(th);
  }
  const body = table.createTBody();
  for (const index of rows) addTableRow(body, index, columns);
  content.append(table);
  return content;
}

function printContent(kind) {
  run('正在准备 PDF…', async () => {
    const printView = $('print-view');
    const content = kind === 'table' ? tablePrintContent() : await getReportPrint($('report-output'));
    printView.replaceChildren(content);
    printView.dataset.kind = kind;
    printView.hidden = false;
    document.body.classList.add('printing');
    try {
      window.print();
      showStatus('PDF 打印预览已打开。');
    } finally {
      printView.hidden = true;
      document.body.classList.remove('printing');
      printView.replaceChildren();
    }
  });
}

const theme = $('theme');
theme.value = localStorage.getItem('offline-table-theme') || 'system';
document.documentElement.dataset.theme = theme.value;
theme.addEventListener('change', () => {
  document.documentElement.dataset.theme = theme.value;
  localStorage.setItem('offline-table-theme', theme.value);
});
$('choose-file').addEventListener('click', () => $('file').click());
$('replace-file').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', event => {
  const file = event.target.files[0];
  if (file) loadFile(file);
  event.target.value = '';
});
document.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  document.body.classList.add('drag-active');
});
document.addEventListener('dragleave', event => {
  if (!event.relatedTarget) document.body.classList.remove('drag-active');
});
document.addEventListener('drop', event => {
  event.preventDefault();
  document.body.classList.remove('drag-active');
  if (event.dataTransfer.files.length) loadFile(event.dataTransfer.files[0]);
});
$('sheet').addEventListener('change', () => run('正在载入工作表…', async () => {
  setPreview(await callWorker('preview', { name: $('sheet').value }));
}));
$('encoding').addEventListener('change', () => loadFile());
$('delimiter').addEventListener('change', () => loadFile());
$('first-header').addEventListener('change', () => {
  clearReport();
  updateView();
});
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(updateView, 120);
  updateButtons();
});
$('prev').addEventListener('click', () => { page--; drawTable(); });
$('next').addEventListener('click', () => { page++; drawTable(); });
$('convert').addEventListener('click', exportFile);
$('report').addEventListener('click', generateReport);
$('table-pdf').addEventListener('click', () => printContent('table'));
$('report-pdf').addEventListener('click', () => printContent('report'));
updateButtons();
