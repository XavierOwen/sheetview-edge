const fileInput = document.querySelector('#file');
const search = document.querySelector('#search');
const status = document.querySelector('#status');
const table = document.querySelector('table');
const worker = new Worker('csv-worker.js');
let headers = [];
let rows = [];

function filterRows(rows, keyword) {
  const term = keyword.trim().toLowerCase();
  return rows.filter(row => row.some(cell => cell.toLowerCase().includes(term)));
}

function makeRow(cells, tag) {
  const row = document.createElement('tr');
  for (const cell of cells) {
    const item = document.createElement(tag);
    item.textContent = cell;
    row.append(item);
  }
  return row;
}

function renderTable(visibleRows) {
  table.tHead.replaceChildren(...(headers.length ? [makeRow(headers, 'th')] : []));
  table.tBodies[0].replaceChildren(...visibleRows.map(row => makeRow(row, 'td')));
  status.textContent = `显示 ${visibleRows.length} / ${rows.length} 行`;
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files[0];
  if (!file) return;

  headers = [];
  rows = [];
  search.value = '';
  search.disabled = true;
  renderTable([]);
  if (file.size > 64 * 1024) {
    status.textContent = '教学示例最多读取 64 KiB。';
    return;
  }
  fileInput.disabled = true;
  status.textContent = '正在读取…';
  worker.postMessage(file);
});

worker.addEventListener('message', ({ data }) => {
  fileInput.disabled = false;
  if (data.error) {
    status.textContent = data.error;
    return;
  }
  headers = data.headers;
  rows = data.rows;
  search.disabled = false;
  renderTable(rows);
});

search.addEventListener('input', () => {
  renderTable(filterRows(rows, search.value));
});
