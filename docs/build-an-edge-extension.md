# 从零制作 Edge 扩展

你会从空文件夹写出一个离线 CSV 查看器。点扩展图标打开新标签页，选择样表，在页面里搜索数据。准备 Microsoft Edge 和任意纯文本编辑器就可以开始。下面每个代码块上方是文件名，所有文件放在同一个目录。保存时使用 UTF-8，留意编辑器有没有额外加上 `.txt` 后缀。

跟做时可随时对照[可直接加载的完整示例](../examples/first-extension/)。也可以在 GitHub 仓库首页点「Code → Download ZIP」，解压后将 `examples/first-extension` 选为扩展目录。示例文件和样表都在该目录，拷到断网电脑也能加载。

## 1. 从空文件夹打开第一个标签页

新建空文件夹 `my-csv-viewer`，依次新建以下三个文件。

**`manifest.json`**

<!-- file: manifest.json -->
```json
{
  "manifest_version": 3,
  "name": "我的离线 CSV 查看器",
  "version": "1.0.0",
  "action": { "default_title": "打开 CSV 查看器" },
  "background": { "service_worker": "background.js" },
  "content_security_policy": {
    "extension_pages": "script-src 'self'; object-src 'none'; connect-src 'none'; worker-src 'self'"
  }
}
```

JSON 用键和值描述配置。冒号隔开键与值，逗号隔开同一组的各项，大括号表示一个对象。键名和字符串使用双引号。实际文件中的 JSON 不能写注释，最后一项后面也没有逗号。

- `manifest_version` 选扩展清单规范的第三版。它和你给自己扩展标的 `version` 是两个字段。
- `action` 声明工具栏上的扩展操作。这里没有配置弹窗，点击会交给后台脚本中的监听器。
- `background.service_worker` 告诉 Edge 用哪个脚本响应后台事件。
- `content_security_policy` 约束扩展页面。这里将脚本和 Worker 限定在扩展自身来源，并用 `connect-src 'none'` 禁止页面发起网络连接。后面用外部 JS 文件加载代码。

**`background.js`**

<!-- file: background.js -->
```js
chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL('viewer.html') });
});
```

`() => { ... }` 定义一个函数。这里把它交给 `addListener`，Edge 在用户点击图标后才执行它。函数先用 `getURL` 取得扩展里页面的完整地址，再交给 `chrome.tabs.create`。两个 API 都来自 Edge 支持的扩展接口。这个例子打开自己的页面，不需要申请网站访问权限。

**`viewer.html`**

<!-- file: viewer.html -->
```html
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>我的第一个扩展</title>
</head>
<body>
  <h1>我的扩展已打开</h1>
</body>
</html>
```

标签用尖括号写。比如 `<h1>…</h1>` 表示一级标题，`<title>` 决定浏览器标签页显示的名字。属性写在开始标签里，例如 `lang="zh-CN"` 声明正文语言。

在 Edge 地址栏输入 `edge://extensions`，开启「开发人员模式」，点击「加载解压缩的扩展」，选择整个 `my-csv-viewer` 目录。从 Edge 扩展菜单点击「我的离线 CSV 查看器」。新标签页应显示「我的扩展已打开」。以后修改完文件，可以在扩展卡片上点击「重新加载」，再从扩展菜单打开一个新标签页。加载失败时先检查所选文件夹中是否直接包含 `manifest.json`，再看扩展页面给出的具体文件和错误。

## 2. 用写在代码里的数据画表格

把 `viewer.html` 替换为下面的内容，再创建两个文件。

**`viewer.html`**

<!-- file: viewer.html -->
```html
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>我的 CSV 查看器</title>
  <link rel="stylesheet" href="viewer.css">
  <script src="viewer.js" defer></script>
</head>
<body>
  <h1>我的 CSV 查看器</h1>
  <p><label>选择 CSV <input id="file" type="file" accept=".csv,text/csv"></label></p>
  <p><label>搜索 <input id="search" type="search" disabled></label></p>
  <p id="status" role="status">请选择样表。</p>
  <table>
    <caption>CSV 数据</caption>
    <thead></thead>
    <tbody></tbody>
  </table>
</body>
</html>
```

HTML 里的 `id` 给元素一个名字，后面的 JavaScript 可以凭它找到那个元素。`<thead>` 放表头，`<tbody>` 放数据。`defer` 让浏览器先解析页面，再执行脚本，下面的代码就可以找到搜索框和表格。

**`viewer.css`**

<!-- file: viewer.css -->
```css
body {
  font: 1rem/1.5 system-ui, sans-serif;
  max-width: 44rem;
  margin: 2rem auto;
  padding: 0 1rem;
}

table {
  border-collapse: collapse;
  width: 100%;
}

th, td {
  border: 1px solid #aaa;
  padding: 0.4rem 0.7rem;
  text-align: left;
}
```

CSS 花括号前是选择器，例如 `table` 选中表格，`th, td` 同时选中表头和数据单元格。括号内写属性和值，一行修改 `padding` 就能看到单元格留白变化。

**`viewer.js`**

<!-- file: viewer.js -->
```js
const headers = ['编号', '名称', '重量'];
const rows = [
  ['001', '苹果', '3'],
  ['002', '梨', '5'],
  ['003', '苹果干', '8'],
];
const table = document.querySelector('table');
const search = document.querySelector('#search');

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
  table.tHead.replaceChildren(makeRow(headers, 'th'));
  table.tBodies[0].replaceChildren(...visibleRows.map(row => makeRow(row, 'td')));
  document.querySelector('#status').textContent = `显示 ${visibleRows.length} / ${rows.length} 行`;
}

search.disabled = false;
search.addEventListener('input', () => {
  const term = search.value.trim().toLowerCase();
  const matching = rows.filter(row => row.some(cell => cell.toLowerCase().includes(term)));
  renderTable(matching);
});
renderTable(rows);
```

- `const` 声明一个不会被重新赋值的变量。后面用 `let` 保存会随文件更换而变化的表头和数据。
- `['001', '苹果', '3']` 是数组，表示一行。多行合起来是数组的数组。`'001'` 是字符串，因此保留了前导零。
- `function makeRow(cells, tag)` 让创建表头和数据行共用同一段代码。`for…of` 逐个遍历单元格，`return` 把创建好的行交给调用者。
- 浏览器把 HTML 表达成一棵由元素组成的树，称为 DOM。用 `querySelector` 找元素，用 `createElement` 新建元素，用 `textContent` 放文字。CSV 单元格以后也用 `textContent`，这样用户文件里的尖括号会按字面显示。
- `map` 把每一行数据转换为表格行。这里的 `...` 将数组中的各个表格行展开，分别传给 `replaceChildren`。搜索里的 `filter` 留下符合条件的行，`some` 判断这一行是否至少有一个匹配的单元格。

重载并打开新标签页，应该先看到三行数据。输入「苹果」会显示两行。这一节的数据已写在 JS 文件里，文件选择框要等到下一节才接上。

## 3. 换成本地文件，用 Worker 解析

保留上一节的 HTML 和 CSS。新建 `csv-worker.js` 和 `sample.csv`，把 `viewer.js` 替换为最终版。

**`csv-worker.js`**

<!-- file: csv-worker.js -->
```js
function parseCsv(text) {
  // shortcut: only unquoted, comma-delimited cells. Use a real parser for general CSV.
  if (text.includes('"')) throw Error('教学示例只支持不带双引号的 CSV。');

  const lines = text.split(/\r\n|\n|\r/);
  if (lines[lines.length - 1] === '') lines.pop();
  const [header, ...body] = lines;
  if (!header?.trim()) throw Error('CSV 缺少表头。');
  const headers = header.split(',');
  const rows = body.map(line => line.split(','));
  if (rows.some(row => row.length !== headers.length)) throw Error('CSV 各记录的列数须与表头相同。');
  return { headers, rows };
}

self.addEventListener('message', async ({ data: file }) => {
  try {
    const text = await file.text();
    self.postMessage(parseCsv(text));
  } catch (error) {
    self.postMessage({ error: error.message });
  }
});
```

`file.text()` 返回 Promise，代表稍后完成的读取。`await` 等它给出文字，然后继续执行同一个 `async` 函数里的下一行。`try` 里读取或解析失败时，`catch` 把错误交还给页面。

`const [header, ...body] = lines` 把第一行取出来做标题，其余行收集为数组。解析结果 `{ headers, rows }` 是对象，两个键分别指向表头和数据。教学解析器只接受 UTF-8、逗号分隔且没有带引号字段的小文件。遇到引号或列数对不上时会给出提示。正式 CSV 中，字段可能含逗号、双引号或换行，所以 Sheetview 用独立解析器。

**`viewer.js`**

<!-- file: viewer.js -->
```js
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
```

1. `change` 在选中文件时触发。页面保存当前状态，检查文件大小，再通过 `postMessage(file)` 把文件对象交给 Worker。
2. Worker 在单独的执行环境中读文件和解析，没有页面 DOM。它用 `postMessage` 回传结果。`({ data })` 从消息事件对象中取出 `data`。
3. 页面收到成功结果便更新表头和全部数据。之后 `input` 事件每次只筛选现有行，文件只读一次。读取期间禁用文件选择，所以这个示例同一时间只有一个请求。

**`sample.csv`**

<!-- file: sample.csv -->
```csv
编号,名称,重量
001,苹果,3
002,梨,5
003,苹果干,8
```

## 4. 断网验收，再改一个自己的功能

关闭 Wi‑Fi 或断开网线后，重载扩展，从扩展菜单打开它，选择刚保存的 `sample.csv`。

| 操作 | 应看到的结果 |
| --- | --- |
| 打开 `sample.csv` | 显示 **3 / 3 行**，第一行编号是 `001` |
| 搜索「苹果」 | 显示 **2 / 3 行**，编号是 `001` 和 `003` |
| 搜索 `002` | 显示 **1 / 3 行**，只剩「梨」 |
| 搜索「香蕉」，再清空 | 先显示 **0 / 3 行**，然后恢复三行 |
| 复制一份样表，删除其中一行的一个字段及分隔它的逗号，再打开这份副本 | 显示列数错误，可以重新选择文件 |

排查页面交互时，在查看页打开开发者工具看 Console。排查图标点击时，在 `edge://extensions` 的扩展卡片打开后台 Service Worker 的检查入口。两处控制台分别对应页面脚本和后台入口。选文件时如果显示了扩展的错误提示，可以先看样表本身是否符合教学示例的格式。

回头看搜索代码。上一节把筛选写在输入事件里，现在 `filterRows(rows, keyword)` 只负责按关键词挑出行。它获取数据和条件，返回结果。这是这里的第一个**抽象**：给一段有明确输入输出的行为起名字，让事件监听器不用关心每个单元格是怎么匹配的。

在查看页的 Console 里可以单独检查这个函数。`===` 比较两边的值，条件为假时 `console.assert` 会报错。这里直接提供三行数据，因此无需重新打开文件。

```js
const sampleRows = [['001', '苹果', '3'], ['002', '梨', '5'], ['003', '苹果干', '8']];
console.assert(filterRows(sampleRows, '苹果').length === 2, '应匹配两行');
```

动手试一次：把搜索改成只匹配「名称」列。在 `filterRows` 里只检查每行的 `row[1]`。JavaScript 数组从 `0` 开始，`row[1]` 就是第二列。改完后搜「苹果」仍有两行，搜 `002` 应变成零行。这一步能确认你定位到了筛选规则，而且修改只影响预期行为。

接下来打开[Sheetview 源码导读](sheetview-source-guide.md)，沿真实的文件打开与搜索流程，看看正式项目如何处理大文件、多个请求和共用解析器。
