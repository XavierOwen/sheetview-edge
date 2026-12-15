const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const extension = path.resolve(__dirname, '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sheetview-edge-'));
const executable = process.env.EDGE_PATH || (process.platform === 'win32'
  ? path.join(process.env['ProgramFiles(x86)'] || process.env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
  : process.platform === 'darwin'
    ? '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    : '/usr/bin/microsoft-edge');
const edge = spawn(executable, [
  '--headless=new',
  '--no-first-run',
  '--disable-background-networking',
  '--remote-debugging-pipe',
  '--enable-unsafe-extension-debugging',
  '--enable-unsafe-swiftshader',
  '--user-data-dir=' + profile,
], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true });

const failures = [];
let extensionOrigin = '';
let sequence = 0;
let sessionId = '';
let partial = '';
const pending = new Map();

edge.stdio[4].on('data', chunk => {
  partial += chunk.toString();
  let end = partial.indexOf('\0');
  while (end >= 0) {
    const raw = partial.slice(0, end);
    partial = partial.slice(end + 1);
    end = partial.indexOf('\0');
    if (!raw) continue;
    const event = JSON.parse(raw);
    if (event.method === 'Runtime.exceptionThrown') failures.push(event.params.exceptionDetails.exception?.description || event.params.exceptionDetails.text);
    if (event.method === 'Log.entryAdded' && event.params.entry.level === 'error') failures.push(event.params.entry.text);
    if (event.method === 'Network.requestWillBeSent' && !event.params.request.url.startsWith(extensionOrigin + '/') &&
        !event.params.request.url.startsWith('data:') && !event.params.request.url.startsWith('blob:') &&
        !event.params.request.url.startsWith('devtools://') && !event.params.request.url.startsWith('about:')) {
      failures.push('Unexpected network request: ' + event.params.request.url);
    }
    if (event.id && pending.has(event.id)) {
      const { resolve, reject } = pending.get(event.id);
      pending.delete(event.id);
      if (event.error) reject(Error(JSON.stringify(event.error)));
      else resolve(event.result);
    }
  }
});

function send(method, params = {}, targetSession = sessionId) {
  const id = ++sequence;
  const message = { id, method, params };
  if (targetSession) message.sessionId = targetSession;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    edge.stdio[3].write(JSON.stringify(message) + '\0');
  });
}

async function waitFor(read, message, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await delay(100);
  }
  throw Error(message);
}

async function evaluate(expression) {
  const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
  return reply.result.value;
}

async function makePdf(kind) {
  await evaluate(`(() => {
    const root = document.querySelector('#print-view');
    root.innerHTML = window.__sheetviewPrint[0];
    root.dataset.kind = '${kind}';
    root.hidden = false;
    document.body.classList.add('printing');
  })()`);
  const { data } = await send('Page.printToPDF', { preferCSSPageSize: true, printBackground: true });
  const pdf = Buffer.from(data, 'base64');
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-', kind + ' output is not a PDF');
  assert(pdf.length > 2500, kind + ' PDF is unexpectedly small');
  await evaluate("document.body.classList.remove('printing'); document.querySelector('#print-view').hidden = true;");
}

async function main() {
  await new Promise((resolve, reject) => {
    edge.once('spawn', resolve);
    edge.once('error', reject);
  });

  const loaded = await send('Extensions.loadUnpacked', { path: extension }, '');
  extensionOrigin = 'chrome-extension://' + loaded.id;
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' }, '');
  const attached = await send('Target.attachToTarget', { targetId, flatten: true }, '');
  sessionId = attached.sessionId;

  await Promise.all(['Runtime.enable', 'Page.enable', 'Log.enable', 'Network.enable'].map(method => send(method)));
  await send('Network.emulateNetworkConditions', {
    offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0,
  });
  const navigation = await send('Page.navigate', { url: extensionOrigin + '/viewer.html' });
  assert.equal(navigation.errorText, undefined);
  await waitFor(() => evaluate('document.querySelector("#report")?.disabled === true'), 'Sheetview controls did not initialize');
  const loadedOffline = await evaluate('navigator.onLine');
  assert.equal(loadedOffline, false, 'Browser page must start offline');

  const csvRows = ['编号,重量,高度,深度,类型'];
  for (let i = 1; i <= 300; i++) {
    csvRows.push(String(i).padStart(4, '0') + ',' + i + ',' + (i + 1) + ',' + (i + 2) + ',' + (i <= 237 ? 'keep' : 'skip'));
  }
  const openCsv = () => evaluate(`(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([${JSON.stringify(csvRows.join('\n'))}], 'edge-smoke.csv', { type: 'text/csv', lastModified: 0 }));
    const input = document.querySelector('#file');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change'));
  })()`);
  await openCsv();
  await waitFor(() => evaluate('document.querySelector("#workspace")?.hidden === false'), 'CSV did not load').catch(async error => { throw Error(error.message + ' ' + await evaluate('JSON.stringify({status: document.querySelector("#status")?.textContent, workspace: document.querySelector("#workspace")?.hidden})')); });
  await waitFor(() => evaluate('document.querySelectorAll("#table tbody tr").length === 80'), 'CSV rows did not render');
  assert.equal(await evaluate('document.querySelector("#table tbody tr td")?.textContent'), '0001', 'CSV identifiers must preserve leading zeros');

  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 800, deviceScaleFactor: 1, mobile: false });
  const frameHeight = 'document.querySelector("#table-frame").clientHeight';
  await waitFor(() => evaluate('document.querySelector("#table-frame").clientWidth > 1300'), 'table did not expand to the window');
  await waitFor(async () => (await evaluate(frameHeight)) > 300, 'table height did not settle');
  const normalHeight = await evaluate(frameHeight);
  await evaluate('document.querySelector("#focus-view").click()');
  const focusedHeight = await waitFor(async () => {
    const height = await evaluate(frameHeight);
    return height > normalHeight && height;
  }, 'focus mode should give more height to the table');
  await evaluate(`document.querySelector('#table-height').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }))`);
  await waitFor(async () => (await evaluate(frameHeight)) === focusedHeight - 10, 'table height should adjust with the keyboard');
  await evaluate('document.querySelector("#table-height").click()');
  await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
  assert.equal(await evaluate('document.querySelector("#focus-view").getAttribute("aria-pressed")'), 'false');

  await evaluate(`(() => {
    document.querySelector('#display-settings').click();
    const set = (id, value) => {
      const control = document.getElementById(id);
      control.value = value;
      control.dispatchEvent(new Event('change'));
    };
    set('ui-size', '17');
    set('data-size', '19');
    set('data-font', 'mono');
    set('row-density', 'compact');
    set('freeze-columns', '2');
    document.querySelector('#wrap-cells').click();
    document.querySelector('[data-column="1"]').click();
    document.querySelector('#display-dialog').close();
  })()`);
  await waitFor(() => evaluate('getComputedStyle(document.body).fontSize === "17px" && getComputedStyle(document.querySelector("#table")).fontSize === "19px"'), 'independent font sizes did not apply');
  assert.deepEqual(await evaluate(`[
    getComputedStyle(document.body).fontSize,
    getComputedStyle(document.querySelector('#table')).fontSize,
    getComputedStyle(document.querySelector('#table td')).whiteSpace,
    document.querySelector('#table').dataset.frozen,
    Array.from(document.querySelectorAll('[data-sort]'), button => button.dataset.sort),
    JSON.parse(localStorage.getItem('sheetview-column-layouts'))[0].hidden
  ]`), ['17px', '19px', 'pre-wrap', '2', ['0','2','3','4'], [1]]);
  assert.match(await evaluate('getComputedStyle(document.querySelector("#table")).fontFamily'), /Consolas/);
  const headerWidth = () => evaluate('document.querySelector("#table thead th:nth-child(2)").offsetWidth');
  const widthBefore = await headerWidth();
  const gripPoint = await evaluate(`(() => {
    const bounds = document.querySelector('.column-grip').getBoundingClientRect();
    return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
  })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...gripPoint });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...gripPoint });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'left', buttons: 1, x: gripPoint.x + 38, y: gripPoint.y });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: gripPoint.x + 38, y: gripPoint.y });
  await waitFor(async () => (await headerWidth()) === widthBefore + 38, 'dragging the column border did not resize the column');
  await evaluate(`document.querySelector('#table tbody td').dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))`);
  assert.equal(await evaluate('document.querySelectorAll("#table tbody .cross-column").length'), 80);
  await evaluate('document.querySelector("#next").click()');
  await waitFor(() => evaluate('document.querySelector("#table tbody td").textContent === "0081"'), 'next page did not load');
  assert.equal(await headerWidth(), widthBefore + 38, 'width was lost during pagination');
  await evaluate(`document.querySelector('#table tbody td').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  assert.equal(await evaluate('document.querySelector("#cell-text").value'), '0081');
  await evaluate(`document.querySelector('#copy-cell').click()`);
  await waitFor(() => evaluate('document.querySelector("#copy-status").textContent.length > 0'), 'copy had no feedback');
  assert.equal(await evaluate('document.querySelector("#copy-status").textContent'), '已复制。');
  await evaluate('document.querySelector("#cell-dialog").close()');
  await send('Page.reload');
  await waitFor(() => evaluate('document.querySelector("#report")?.disabled === true && !!document.querySelector("[data-sort]") === false'), 'reloaded viewer did not initialize');
  await openCsv();
  await waitFor(() => evaluate('document.querySelector("#table tbody td")?.textContent === "0001"'), 'file did not reopen');
  await waitFor(async () => (await headerWidth()) === widthBefore + 38, 'saved column width was not restored');
  assert.equal(await evaluate('document.querySelectorAll("[data-sort]").length'), 4);
  assert.equal(await evaluate('getComputedStyle(document.querySelector("#table")).fontSize'), '19px');
  await evaluate(`
    document.querySelector('#display-settings').click();
    document.querySelector('#fit-columns').click();
    document.querySelector('#reset-display').click();
    document.querySelector('#display-dialog').close();`);
  await waitFor(async () => (await headerWidth()) === widthBefore, 'default column width was not restored');
  assert.equal(await evaluate('document.querySelectorAll("[data-sort]").length'), 5);
  await send('Emulation.setDeviceMetricsOverride', { width: 430, height: 660, deviceScaleFactor: 1, mobile: false });
  await waitFor(() => evaluate(`innerWidth === 430 &&
    document.documentElement.scrollWidth === document.documentElement.clientWidth`), 'narrow viewer should scroll only inside the table');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 800, deviceScaleFactor: 1, mobile: false });

  await evaluate(`(() => {
    document.querySelector('#filter-column').value = '4';
    document.querySelector('#filter-kind').value = 'equals';
    document.querySelector('#filter-value').value = 'keep';
    document.querySelector('#filter-add').click();
  })()`);
  await waitFor(() => evaluate('document.querySelector("#info").textContent.includes("237 条匹配")'), 'filter did not return exactly 237 matching rows');

  await evaluate(`document.querySelector('#display-settings').click();
    document.querySelector('[data-column="4"]').click();
    document.querySelector('#display-dialog').close();`);
  assert.equal(await evaluate('document.querySelectorAll("[data-sort]").length'), 4);

  await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: profile });
  await evaluate(`(() => {
    document.querySelector('#export-scope').value = 'matched';
    document.querySelector('#format').value = 'csv';
    document.querySelector('#convert').click();
  })()`);
  const exportedPath = path.join(profile, 'edge-smoke - 筛选.csv');
  await waitFor(() => fs.existsSync(exportedPath), 'matched CSV export did not download');
  const exportedRows = fs.readFileSync(exportedPath, 'utf8').replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
  assert.equal(exportedRows.length, 238, 'matched CSV must contain one header plus 237 data rows');
  assert(exportedRows.slice(1).every(row => row.split(',')[4] === 'keep'), 'matched export leaked filtered-out rows');

  await evaluate(`document.querySelectorAll("#table thead input[type=checkbox]").forEach((input, index) => {
    input.checked = index >= 1 && index <= 3;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  document.querySelector("#report").click()`);
  await waitFor(() => evaluate(`document.querySelector('.report-plot')?._fullData?.[0]?.type === 'scatter3d'`), 'offline 3D chart did not render');
  const reportText = await evaluate('document.querySelector("#report-output").innerText');
  assert.match(reportText, /237/);
  assert.equal(await evaluate('typeof window.Plotly'), 'object', 'bundled chart library must load on demand');

  await evaluate(`window.print = () => {
    const view = document.querySelector('#print-view');
    window.__sheetviewPrint = [view.innerHTML, view.dataset.kind];
  };
  document.querySelector("#report-pdf").click()`);
  await waitFor(() => evaluate('!!window.__sheetviewPrint?.[0]'), 'report PDF content was not prepared');
  await makePdf('report');

  await evaluate('document.querySelector("#table-pdf").click()');
  await waitFor(() => evaluate('document.querySelector("#pdf-dialog")?.open === true'), 'table PDF options did not open');
  assert.equal(Number(await evaluate('document.querySelector("#pdf-row-to").value')), 237, 'PDF range should reflect all 237 matched rows');
  await evaluate(`window.print = () => {
    const view = document.querySelector('#print-view');
    window.__sheetviewPrint = [view.innerHTML, view.dataset.kind];
  };
  document.querySelector("#pdf-print").click()`);
  await waitFor(() => evaluate('window.__sheetviewPrint?.[1] === "table"'), 'table PDF content was not prepared');
  await makePdf('table');

  assert.deepEqual(failures, [], 'Browser errors or unexpected network requests occurred');
  console.log('Edge offline smoke passed. Table display controls, CSV filter (237 rows), matched export, 3D chart, report PDF, table PDF.');
}

main().catch(error => {
  console.error(error);
  if (failures.length) console.error(failures.slice(0, 12).join('\n'));
  process.exitCode = 1;
}).finally(async () => {
  edge.stdio[3].end();
  if (edge.exitCode == null) {
    edge.kill();
    await Promise.race([
      new Promise(resolve => edge.once('exit', resolve)),
      delay(3000),
    ]);
  }
  try {
    fs.rmSync(profile, { recursive: true, force: true });
  } catch (error) {
    console.warn('Temporary browser profile cleanup failed:', error.message);
  }
});
