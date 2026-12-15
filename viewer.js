import { renderReport, getReportPrint, cleanupReport } from './report.js';
import { openCsvSplit } from './splitter.js';
import { setupDisplay } from './viewer-display.js';

const $ = id => document.getElementById(id);
const PAGE_SIZE = 80;
const PRINT_ROWS = 2000;
const PRINT_COLUMNS = 24;
const FILTER_LABELS = {
  equals: '等于', contains: '包含', empty: '为空', 'not-empty': '有值',
  number: '数值区间', date: '日期范围', duplicate: '重复值', unique: '只出现一次',
};
const requestQueue = new Map();
const num = value => value.toLocaleString();
const firstHeader = () => $('first-header').checked;
const displayedSheet = () => $('sheet').value;
const searchText = () => $('search').value.trim();

let worker;
let requestId = 0;
let working = false;
let searchAllowed = false;
let queryQueued = false;
let searchTimer;
let source;
let activeFile;
let preview;
let result = { count: 0, rows: [] };
let page = 0;
let sort;
let chosen = new Set();
let filters = [];
let types = {};
let plotlyLoad;

function node(tag, text) {
  const item = document.createElement(tag);
  if (text != null) item.textContent = text;
  return item;
}

function callWorker(action, payload) {
  // 用请求 ID 找到对应的 Promise，让不同操作共用一个 Worker。
  if (!worker) {
    worker = new Worker('workbook-worker.js');
    worker.onmessage = ({ data: { id, result, error, code } }) => {
      const request = requestQueue.get(id);
      requestQueue.delete(id);
      if (!request) return;
      if (error) request.reject(Object.assign(Error(error), { code }));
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
        script.remove();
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

async function run(message, task, allowSearch = false) {
  if (working) return;
  working = true;
  searchAllowed = allowSearch;
  $('workspace').setAttribute('aria-busy', 'true');
  updateButtons();
  showStatus(message);
  try {
    await task();
  } catch (error) {
    showStatus(error.message || String(error), true);
  } finally {
    working = false;
    searchAllowed = false;
    $('workspace').setAttribute('aria-busy', 'false');
    updateButtons();
    if (queryQueued) refreshQuery();
  }
}

const controls = [
  'file', 'choose-file', 'replace-file', 'split-csv', 'split-current', 'sheet', 'encoding', 'delimiter', 'first-header', 'csv-retry',
  'filter-column', 'filter-kind', 'filter-value', 'filter-from', 'filter-to', 'filter-add',
  'quality-column', 'csv-type-column', 'csv-type', 'format', 'export-scope',
];

function updateButtons() {
  const pending = working || searchTimer != null || queryQueued;
  $('prev').disabled = pending || page === 0;
  $('next').disabled = pending || (page + 1) * PAGE_SIZE >= result.count;
  $('report').disabled = pending || !result.count || !chosen.size;
  $('report').textContent = chosen.size ? '分析所选列（' + chosen.size + '）' : '分析所选列';
  $('convert').disabled = pending || !source || ($('export-scope').value === 'matched' && !result.count);
  $('quality-refresh').disabled = pending || !preview?.columns.length;
  $('table-pdf').disabled = pending || !result.count;
  $('report-pdf').disabled = pending;
  $('search').disabled = working && !searchAllowed;
  for (const id of controls) $(id).disabled = working;
  for (const button of $('filter-list').querySelectorAll('button')) button.disabled = pending;
  for (const button of $('quality-summary').querySelectorAll('button[data-show]')) {
    button.disabled = pending || Number(button.dataset.show) === 0;
  }
  for (const button of $('table').querySelectorAll('thead button, thead input')) button.disabled = working;
}

function clearReport() {
  const output = $('report-output');
  cleanupReport(output);
  output.replaceChildren();
  output.hidden = true;
  $('report-pdf').hidden = true;
}

function loadFile(file, retry = false) {
  const message = file?.size > 12 * 1024 * 1024 ? '正在读取大文件，请稍候…' : '正在读取文件…';
  run(message, async () => {
    if (file && !retry) {
      $('encoding').value = 'auto';
      $('delimiter').value = 'auto';
      $('csv-retry').hidden = true;
    }
    const isCsv = /\.csv$/i.test(file?.name ?? source?.name ?? '');
    const encoding = isCsv ? $('encoding').value : 'auto';
    const delimiter = isCsv ? $('delimiter').value : 'auto';
    if (isCsv) $('csv-options').hidden = false;
    let loaded;
    try {
      loaded = await callWorker('open', { source: file, encoding, delimiter });
    } catch (error) {
      if (isCsv && error.code === 'CSV_VIEW_LIMIT') {
        $('csv-retry').hidden = true;
        $('csv-options').hidden = !source?.csv;
        openCsvSplit(file ?? activeFile, { encoding, delimiter, reason: error.message });
      } else if (isCsv) {
        $('csv-retry').hidden = !retryFile;
      }
      throw error;
    }
    source = loaded;
    activeFile = file ?? activeFile;
    $('csv-retry').hidden = true;
    $('csv-options').hidden = !source.csv;
    $('csv-types').hidden = !source.csv;
    $('sheet').replaceChildren(...source.sheets.map(name => new Option(name, name)));
    $('filename').textContent = source.name;
    const fileSize = num(Math.round(source.size / 1024));
    $('filemeta').textContent = fileSize + ' KiB · ' + source.sheets.length + ' 张工作表' +
      (source.encoding ? ' · ' + source.encoding.toUpperCase() : '');
    $('workspace').hidden = false;
    $('drop-zone').hidden = true;
    await setPreview(source.preview);
    delete source.preview;
  });
}

async function setPreview(data) {
  preview = data;
  display.openSheet(JSON.stringify([source.name, source.size, activeFile?.lastModified, displayedSheet()]), preview.columns.length);
  sort = null;
  chosen = new Set();
  filters = [];
  types = {};
  $('search').value = '';
  $('export-scope').value = 'source';
  configureColumns(false);
  await queryFirstPage();
}

function heading(index) {
  return (firstHeader() && preview.header[index]?.[1]) || '列 ' + preview.columns[index];
}

function columnLabel(index) {
  return preview.columns[index] + ' · ' + heading(index);
}

function configureColumns(preserve) {
  for (const id of ['filter-column', 'quality-column', 'csv-type-column', 'pdf-col-from', 'pdf-col-to']) {
    const select = $(id);
    const previous = select.value;
    select.replaceChildren(...preview.columns.map((_, index) => new Option(columnLabel(index), index)));
    if (preserve && previous !== '' && Number(previous) < preview.columns.length) select.value = previous;
  }
  $('csv-type').value = types[$('csv-type-column').value] || '';
  renderFilters();
}

function dataTotal() {
  return Math.max(0, preview.totalRows - Number(firstHeader() && preview.totalRows > 0));
}

async function queryFirstPage() {
  clearTimeout(searchTimer);
  searchTimer = null;
  queryQueued = false;
  const search = searchText();
  clearReport();
  $('quality-summary').replaceChildren();
  try {
    const next = await callWorker('query', {
      name: displayedSheet(), firstHeader: firstHeader(), search, filters, sort, types, pageSize: PAGE_SIZE,
    });
    // 等待查询时用户仍可输入，过时的搜索结果无需渲染。
    if (search !== searchText()) return;
    result = next;
    page = 0;
    $('export-scope').value = search || filters.length ? 'matched' : 'source';
    drawTable();
    showStatus('');
  } catch (error) {
    result = { count: 0, rows: [] };
    page = 0;
    drawTable();
    throw error;
  }
}

function refreshQuery(focus) {
  if (!preview) return;
  if (working) {
    queryQueued = true;
    return;
  }
  return run('正在更新筛选结果…', async () => {
    await queryFirstPage();
    if (focus) $('table').querySelector(focus)?.focus({ preventScroll: true });
  }, true);
}

function openPage(nextPage) {
  run('正在翻页…', async () => {
    result = await callWorker('page', { offset: nextPage * PAGE_SIZE, limit: PAGE_SIZE });
    page = nextPage;
    drawTable();
    showStatus('');
  });
}

function drawTable() {
  const columns = display.showing(preview.columns);
  const head = node('thead');
  const headerRow = head.insertRow();
  const rowHeader = node('th', '行');
  rowHeader.scope = 'col';
  rowHeader.className = 'row-number';
  headerRow.append(rowHeader);
  for (const column of columns) {
    const th = node('th');
    th.scope = 'col';
    if (sort?.column === column) th.setAttribute('aria-sort', sort.direction === 1 ? 'ascending' : 'descending');
    const columnControls = node('div');
    columnControls.className = 'column-controls';
    const check = node('input');
    check.type = 'checkbox';
    check.checked = chosen.has(column);
    check.dataset.select = column;
    check.setAttribute('aria-label', '选中 ' + columnLabel(column));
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
    const button = node('button', columnLabel(column) +
      (sort?.column === column ? (sort.direction === 1 ? ' ↑' : ' ↓') : ''));
    button.type = 'button';
    button.dataset.sort = column;
    button.title = '按 ' + heading(column) + ' 排序';
    button.addEventListener('click', () => {
      sort = { column, direction: sort?.column === column ? -sort.direction : 1 };
      refreshQuery('[data-sort="' + column + '"]');
    });
    columnControls.append(check, button);
    th.append(columnControls, display.columnGrip(column, columnLabel(column)));
    headerRow.append(th);
  }
  const body = node('tbody');
  for (const row of result.rows) addTableRow(body, row, columns);
  if (!result.count) {
    const empty = body.insertRow().insertCell();
    empty.colSpan = columns.length + 1;
    empty.textContent = '没有匹配的数据行。';
  }
  $('table').replaceChildren(head, body);
  display.renderColumns(columns, preview.columns.map((_, index) => columnLabel(index)));
  $('page-info').textContent = (result.count ? page + 1 : 0) + ' / ' + Math.ceil(result.count / PAGE_SIZE);
  const offset = page * PAGE_SIZE;
  const scope = !source.csv && preview.availableRows < preview.totalRows
    ? ' · Excel 搜索、筛选和分析限前 ' + num(preview.availableRows) + ' 行预览'
    : ' · 共 ' + num(dataTotal()) + ' 条数据';
  $('info').textContent =
    (result.count ? '第 ' + num(offset + 1) + '–' + num(offset + result.rows.length) + ' 行' : '0 行') +
    ' / ' + num(result.count) + ' 条匹配' + scope +
    (preview.columns.length < preview.totalColumns ? ' · 显示前 ' + num(preview.columns.length) +
      ' / ' + num(preview.totalColumns) + ' 列' : ' · ' + num(preview.totalColumns) + ' 列') +
    (columns.length < preview.columns.length ? ' · 已隐藏 ' + num(preview.columns.length - columns.length) + ' 列' : '');
  updateExportSummary();
  updateButtons();
}

function addTableRow(body, { number, cells }, columns) {
  const row = body.insertRow();
  const label = node('th', num(number));
  label.scope = 'row';
  label.className = 'row-number';
  row.append(label);
  for (const data of columns ? columns.map(index => cells[index]) : cells) {
    const cell = row.insertCell();
    cell.textContent = data?.[1] ?? '';
    cell.title = cell.textContent;
    if (columns) {
      cell.dataset.dataCell = '';
      cell.tabIndex = -1;
    }
  }
}

function filterDescription(filter) {
  const { column, kind, value, from, to } = filter;
  const detail = value != null ? ' ' + value : from || to ? ' ' + (from || '不限') + ' – ' + (to || '不限') : '';
  return heading(column) + ' ' + FILTER_LABELS[kind] + detail;
}

function renderFilters() {
  const list = $('filter-list');
  list.replaceChildren();
  $('filter-count').textContent = filters.length ? '(' + filters.length + ')' : '';
  filters.forEach((filter, index) => {
    const caption = filterDescription(filter);
    const button = node('button', caption + ' ×');
    button.type = 'button';
    button.className = 'button';
    button.setAttribute('aria-label', '移除 ' + caption);
    button.addEventListener('click', () => {
      filters.splice(index, 1);
      renderFilters();
      refreshQuery();
    });
    list.append(button);
  });
}

function configureFilter() {
  const kind = $('filter-kind').value;
  const text = kind === 'equals' || kind === 'contains';
  const bounds = kind === 'number' || kind === 'date';
  $('filter-text').hidden = !text;
  $('filter-value').required = text;
  for (const label of document.querySelectorAll('.filter-bound')) label.hidden = !bounds;
  for (const id of ['filter-from', 'filter-to']) {
    $(id).type = kind === 'date' ? 'date' : 'number';
    $(id).value = '';
  }
}

function addFilter(filter) {
  if (working || !preview?.columns.length) return;
  if (filters.some(saved => saved.column === filter.column && saved.kind === filter.kind &&
    saved.value === filter.value && saved.from === filter.from && saved.to === filter.to)) return;
  filters.push(filter);
  renderFilters();
  refreshQuery();
}

function viewQuality() {
  const column = Number($('quality-column').value);
  run('正在查看列体检…', async () => {
    const stats = await callWorker('quality', { column });
    const box = $('quality-summary');
    box.replaceChildren(node('span', '当前 ' + num(stats.count) + ' 行 · ' + num(stats.distinct) + ' 个不同值'));
    for (const [kind, label, count] of [
      ['empty', '缺失', stats.missing], ['duplicate', '重复值所在行', stats.duplicateRows],
      ['unique', '只出现一次的行', stats.uniqueRows],
    ]) {
      const button = node('button', label + ' ' + num(count));
      button.className = 'button';
      button.type = 'button';
      button.dataset.show = count;
      button.title = '筛出这些行';
      button.addEventListener('click', () => {
        addFilter({ column, kind });
        $('filters').open = true;
        document.querySelector('.table-frame').focus();
      });
      box.append(button);
    }
    showStatus('');
  });
}

function download(data, name, format) {
  const mime = {
    csv: 'text/csv;charset=utf-8',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type: mime[format] }));
  const link = node('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function updateExportSummary() {
  if (!source) return;
  const matched = $('export-scope').value === 'matched';
  const csv = $('format').value === 'csv';
  let label;
  if (matched) {
    label = '当前结果 · ' + num(result.count) + ' 条数据' + (firstHeader() ? '，另含标题' : '') +
      ' · ' + num(preview.totalColumns) + ' 列';
  } else if (csv) {
    label = '原始工作表「' + displayedSheet() + '」 · ' + num(preview.totalRows) + ' 行';
  } else {
    label = '原始工作簿 · ' + source.sheets.length + ' 张工作表';
    if (source.sheetRows) label += ' · ' + num(Object.values(source.sheetRows).reduce((sum, rows) => sum + rows, 0)) + ' 行';
  }
  $('export-summary').textContent = label;
}

function exportFile() {
  const format = $('format').value;
  const scope = $('export-scope').value;
  const name = displayedSheet();
  run('正在转换…', async () => {
    const output = await callWorker('export', { name, format, scope, firstHeader: firstHeader(), types });
    const title = source.name.replace(/\.[^.]+$/, '');
    const suffix = scope === 'matched' ? ' - 筛选'
      : format === 'csv' && source.sheets.length > 1 ? ' - ' + name.replace(/[\\/:*?"<>|]/g, '_') : '';
    download(output.blob ?? output.bytes, title + suffix + '.' + format, format);
    const count = scope === 'matched' ? num(output.count) + ' 条匹配数据' : num(output.count) + ' 行';
    showStatus('已导出 ' + count + '。' + (output.escaped ? ' 已为 ' + num(output.escaped) + ' 个疑似公式的文本加前置单引号。' : ''));
  });
}

function reportScope(count) {
  const conditions = filters.map(filterDescription);
  if (searchText()) conditions.unshift('全表搜索「' + searchText() + '」');
  return source.name + ' · ' + displayedSheet() + ' · ' + num(count) + ' / ' + num(dataTotal()) + ' 条数据' +
    (conditions.length ? ' · ' + conditions.join('；') : '');
}

function generateReport() {
  run('正在生成分析…', async () => {
    clearReport();
    const output = $('report-output');
    const columns = [...chosen].sort((a, b) => a - b);
    const rows = await callWorker('report', { columns });
    output.hidden = false;
    try {
      await loadPlotly();
      const columnTypes = columns.map(column => types[column] === 'text' ? 'category' : types[column]);
      await renderReport(output, columns.map(heading), rows, columnTypes);
    } catch (error) {
      clearReport();
      throw error;
    }
    const scope = node('p', reportScope(rows.length));
    scope.className = 'report-scope';
    output.querySelector('h2')?.after(scope);
    $('report-pdf').hidden = false;
    showStatus('分析报告已生成。');
    output.scrollIntoView({ block: 'start' });
  });
}

function pdfRange() {
  const from = Number($('pdf-row-from').value);
  const to = Number($('pdf-row-to').value);
  const selected = $('pdf-columns').value === 'selected';
  const left = Number($('pdf-col-from').value);
  const right = Number($('pdf-col-to').value);
  const columns = selected ? [...chosen].sort((a, b) => a - b)
    : Array.from({ length: Math.max(0, right - left + 1) }, (_, index) => left + index);
  const rowCount = to - from + 1;
  const valid = Number.isInteger(from) && Number.isInteger(to) && from >= 1 && to <= result.count &&
    rowCount > 0 && rowCount <= PRINT_ROWS && columns.length > 0 && columns.length <= PRINT_COLUMNS &&
    rowCount * columns.length <= 20000;
  return { from, to, columns, rowCount, valid };
}

function updatePdfSummary() {
  const { from, to, columns, rowCount, valid } = pdfRange();
  for (const label of document.querySelectorAll('.pdf-column-range')) label.hidden = $('pdf-columns').value === 'selected';
  $('pdf-print').disabled = !valid;
  $('pdf-summary').textContent = valid
    ? '第 ' + num(from) + '–' + num(to) + ' 行 · ' + num(rowCount) + ' / ' + num(result.count) + ' 条匹配 · ' + columns.length + ' 列'
    : '请选择有效范围。单份 PDF 最多 2,000 行、24 列和 20,000 个单元格。';
}

function openPdfDialog() {
  const limit = String(result.count);
  $('pdf-row-from').max = limit;
  $('pdf-row-to').max = limit;
  $('pdf-row-from').value = 1;
  $('pdf-row-to').value = Math.min(result.count, 500);
  $('pdf-columns').querySelector('[value=selected]').disabled = !chosen.size;
  $('pdf-columns').value = chosen.size ? 'selected' : 'range';
  $('pdf-col-from').value = 0;
  $('pdf-col-to').value = Math.min(preview.columns.length, 12) - 1;
  updatePdfSummary();
  $('pdf-dialog').showModal();
}

async function tablePrintContent({ from, to, rowCount, columns }) {
  const rendered = await callWorker('page', { offset: from - 1, limit: rowCount, columns });
  const content = node('div');
  content.append(node('h1', displayedSheet()), node('p', reportScope(rendered.rows.length)),
    node('p', '当前结果第 ' + num(from) + '–' + num(to) + ' 行，共 ' + num(rendered.count) +
      ' 条匹配；本次打印 ' + columns.length + ' 列。'));
  const table = node('table');
  const head = table.createTHead().insertRow();
  for (const text of ['行', ...columns.map(heading)]) {
    const th = node('th', text);
    th.scope = 'col';
    head.append(th);
  }
  const body = table.createTBody();
  for (const row of rendered.rows) addTableRow(body, row);
  content.append(table);
  return content;
}

function printContent(kind, range) {
  run('正在准备 PDF…', async () => {
    const printView = $('print-view');
    const content = kind === 'table' ? await tablePrintContent(range) : await getReportPrint($('report-output'));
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

const display = setupDisplay($, drawTable);
const theme = $('theme');
theme.value = localStorage.getItem('offline-table-theme') || 'system';
document.documentElement.dataset.theme = theme.value;
theme.addEventListener('change', () => {
  document.documentElement.dataset.theme = theme.value;
  localStorage.setItem('offline-table-theme', theme.value);
});
$('choose-file').addEventListener('click', () => $('file').click());
$('replace-file').addEventListener('click', () => $('file').click());
$('split-csv').addEventListener('click', () => openCsvSplit());
$('split-current').addEventListener('click', () => {
  openCsvSplit(source.csv ? activeFile : null, {
    encoding: source.csv && source.encoding ? source.encoding : 'auto',
    delimiter: ({ ',': 'comma', ';': 'semicolon', '\t': 'tab' })[source.delimiter] || 'auto',
    hasHeader: firstHeader(),
  });
});
let retryFile;
$('file').addEventListener('change', event => {
  const file = event.target.files[0];
  if (file) {
    retryFile = file;
    loadFile(file);
  }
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
  if (!working && !$('split-dialog').open && event.dataTransfer.files.length) {
    retryFile = event.dataTransfer.files[0];
    loadFile(retryFile);
  }
});
$('csv-retry').addEventListener('click', () => loadFile(retryFile, true));
$('sheet').addEventListener('change', () => run('正在载入工作表…', async () => {
  await setPreview(await callWorker('preview', { name: displayedSheet() }));
}));
for (const id of ['encoding', 'delimiter']) $(id).addEventListener('change', () => {
  if ($('csv-retry').hidden && source?.csv) loadFile();
});
$('first-header').addEventListener('change', () => {
  configureColumns(true);
  refreshQuery();
});
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(refreshQuery, 160);
  updateButtons();
});
$('filter-kind').addEventListener('change', configureFilter);
$('filter-form').addEventListener('submit', event => {
  event.preventDefault();
  const column = Number($('filter-column').value);
  const kind = $('filter-kind').value;
  if (kind === 'number' || kind === 'date') {
    const from = $('filter-from').value;
    const to = $('filter-to').value;
    if ((!from && !to) || (from && to && (kind === 'number' ? Number(from) > Number(to) : from > to))) {
      showStatus('请填写有效的上下限，或只填其中一项。', true);
      return;
    }
    addFilter({ column, kind, from, to });
  } else if (kind === 'equals' || kind === 'contains') {
    addFilter({ column, kind, value: $('filter-value').value });
  } else {
    addFilter({ column, kind });
  }
});
$('quality-column').addEventListener('change', () => $('quality-summary').replaceChildren());
$('quality-refresh').addEventListener('click', viewQuality);
$('csv-type-column').addEventListener('change', () => { $('csv-type').value = types[$('csv-type-column').value] || ''; });
$('csv-type').addEventListener('change', () => {
  const column = $('csv-type-column').value;
  if ($('csv-type').value) types[column] = $('csv-type').value;
  else delete types[column];
  refreshQuery();
});
$('prev').addEventListener('click', () => openPage(page - 1));
$('next').addEventListener('click', () => openPage(page + 1));
$('format').addEventListener('change', updateExportSummary);
$('export-scope').addEventListener('change', () => { updateExportSummary(); updateButtons(); });
$('convert').addEventListener('click', exportFile);
$('report').addEventListener('click', generateReport);
$('table-pdf').addEventListener('click', openPdfDialog);
$('report-pdf').addEventListener('click', () => printContent('report'));
$('pdf-cancel').addEventListener('click', () => $('pdf-dialog').close());
$('pdf-form').addEventListener('input', updatePdfSummary);
$('pdf-form').addEventListener('submit', event => {
  event.preventDefault();
  const range = pdfRange();
  if (!range.valid) return;
  $('pdf-dialog').close();
  printContent('table', range);
});
updateButtons();
