const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const extension = path.resolve(__dirname, '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sheetview-report-edge-'));
const output = process.env.REPORT_QA_OUTPUT || fs.mkdtempSync(path.join(os.tmpdir(), 'sheetview-report-pdf-'));
fs.mkdirSync(output, { recursive: true });
const executable = process.env.EDGE_PATH || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
const edge = spawn(executable, ['--headless=new', '--no-first-run', '--disable-background-networking',
  '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--enable-unsafe-swiftshader',
  '--user-data-dir=' + profile], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
const failures = [];
let origin = '', session = '', sequence = 0, partial = '';
const pending = new Map();

edge.stdio[4].on('data', chunk => {
  partial += chunk.toString();
  let end = partial.indexOf('\0');
  while (end >= 0) {
    const raw = partial.slice(0, end); partial = partial.slice(end + 1); end = partial.indexOf('\0');
    if (!raw) continue;
    const event = JSON.parse(raw);
    if (event.method === 'Runtime.exceptionThrown') failures.push(event.params.exceptionDetails.exception?.description || event.params.exceptionDetails.text);
    if (event.method === 'Log.entryAdded' && event.params.entry.level === 'error') failures.push(event.params.entry.text);
    if (event.method === 'Network.requestWillBeSent' && !event.params.request.url.startsWith(origin + '/') &&
        !/^(data:|blob:|devtools:|about:)/.test(event.params.request.url)) failures.push('Unexpected network request: ' + event.params.request.url);
    if (event.id && pending.has(event.id)) {
      const { resolve, reject } = pending.get(event.id); pending.delete(event.id);
      event.error ? reject(Error(JSON.stringify(event.error))) : resolve(event.result);
    }
  }
});

function send(method, params = {}, targetSession = session) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    edge.stdio[3].write(JSON.stringify({ id, method, params, ...(targetSession ? { sessionId: targetSession } : {}) }) + '\0');
  });
}
async function evaluate(expression) {
  const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
  return reply.result.value;
}
async function waitFor(read, message, timeout = 120000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) { const value = await read(); if (value) return value; await delay(100); }
  throw Error(message);
}
async function selectColumns(columns) {
  await evaluate(`document.querySelectorAll('[data-select]').forEach((box, i) => {
    box.checked = ${JSON.stringify(columns)}.includes(i); box.dispatchEvent(new Event('change', { bubbles: true }));
  })`);
}
async function report(columns) {
  await selectColumns(columns);
  const started = Date.now();
  await evaluate("document.querySelector('#report').click()");
  await waitFor(() => evaluate("document.querySelector('#report-pdf')?.hidden === false && document.querySelector('#workspace')?.getAttribute('aria-busy') === 'false' && !!document.querySelector('.report-plot')?.data"), 'report did not finish');
  return { ms: Date.now() - started, details: await evaluate(`({
    rowText: document.querySelector('#info')?.textContent,
    summary: document.querySelector('#report-output')?.innerText,
    chartType: document.querySelector('.report-plot')?._fullData?.[0]?.type,
    traces: document.querySelector('.report-plot')?.data?.length,
    points: document.querySelector('.report-plot')?._fullData?.[0]?.x?.length || document.querySelector('.report-plot')?._fullData?.[0]?.y?.length,
    controls: [...document.querySelectorAll('.report-controls select')].map(x => x.value),
  })`) };
}
async function pdf(name) {
  await evaluate(`window.print = () => {
    const view = document.querySelector('#print-view');
    window.__sheetviewPrint = [view.innerHTML, view.dataset.kind];
  };
  window.__sheetviewPrint = null;
  document.querySelector('#report-pdf').click()`);
  await waitFor(() => evaluate('!!window.__sheetviewPrint?.[0]'), 'report PDF markup was not prepared');
  await evaluate(`(() => { const root=document.querySelector('#print-view'); root.innerHTML=window.__sheetviewPrint[0]; root.dataset.kind='report'; root.hidden=false; document.body.classList.add('printing'); })()`);
  const { data } = await send('Page.printToPDF', { preferCSSPageSize: true, printBackground: true });
  const file = path.join(output, name + '.pdf');
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  assert(fs.statSync(file).size > 2500, 'PDF output is unexpectedly small');
  const pages = Number(execFileSync('pdfinfo', [file], { encoding: 'utf8' }).match(/^Pages:\s+(\d+)/m)?.[1]);
  const imageRows = execFileSync('pdfimages', ['-list', file], { encoding: 'utf8' }).trim().split(/\r?\n/).slice(2).filter(Boolean);
  const text = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
  assert.equal(pages, 1, name + ' PDF should not include blank trailing pages');
  assert.equal(imageRows.length, 0, name + ' PDF should retain chart vectors rather than embed raster images');
  if (name === 'category-long-labels') {
    assert.match(text, /类别_10/);
    assert.match(text, /其他（16 类）/);
  }
  await evaluate("document.body.classList.remove('printing'); document.querySelector('#print-view').hidden=true");
  return { file, pages, rasterImages: imageRows.length };
}

async function main() {
  await new Promise((resolve, reject) => { edge.once('spawn', resolve); edge.once('error', reject); });
  const loaded = await send('Extensions.loadUnpacked', { path: extension }, '');
  origin = 'chrome-extension://' + loaded.id;
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' }, '');
  session = (await send('Target.attachToTarget', { targetId, flatten: true }, '')).sessionId;
  await Promise.all(['Runtime.enable', 'Page.enable', 'Log.enable', 'Network.enable'].map(method => send(method)));
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await send('Page.navigate', { url: origin + '/viewer.html' });
  await waitFor(() => evaluate('document.querySelector("#report")?.disabled === true'), 'Sheetview controls did not initialize');
  assert.equal(await evaluate('navigator.onLine'), false, 'Edge must remain offline for the whole test');

  await evaluate(`(() => {
    const names = Array.from({length:26}, (_,i) => '超长中文类别_' + String(i+1).padStart(2,'0') + '_这是用于检查图表和PDF标签完整可读性的样本名称');
    const lines = ['category,x,y,z'];
    for (let i=0; i<100000; i++) {
      const n=i%100, category=i%1000===0 ? '' : names[n<60 ? n%5 : 5+(n-60)%21];
      lines.push(category + ',' + i + ',' + ((i%997)*0.1 + i*0.02).toFixed(2) + ',' + ((i%211)*1.25).toFixed(2));
    }
    window.__qaFile = new File([lines.join('\\n')], 'sheetview-100k-sample.csv', {type:'text/csv'});
  })()`);
  const started = Date.now();
  await evaluate(`(() => { const transfer = new DataTransfer(); transfer.items.add(window.__qaFile); const input=document.querySelector('#file'); input.files=transfer.files; input.dispatchEvent(new Event('change')); })()`);
  await waitFor(() => evaluate("document.querySelector('#workspace')?.hidden === false && document.querySelector('#workspace')?.getAttribute('aria-busy') === 'false'"), '100,000-row CSV did not open');
  const openMs = Date.now() - started;
  assert.match(await evaluate("document.querySelector('#info')?.textContent || ''"), /100,000/);

  const category = await report([0]);
  assert.match(category.details.summary, /99,900|100,000/);
  assert(category.details.points <= 11, 'category chart should aggregate groups into top categories plus other');
  const categoryPdf = await pdf('category-long-labels');

  const cold3d = await report([1,2,3]);
  assert.equal(cold3d.details.chartType, 'scatter3d', 'three numeric columns should show interactive 3D online');
  await evaluate(`window.print = () => { const view=document.querySelector('#print-view'); window.__sheetviewPrint=[view.innerHTML,view.dataset.kind]; };
    window.__sheetviewPrint = null;
    document.querySelector('#report-pdf').click(); 'waiting'`);
  await waitFor(() => evaluate('!!window.__sheetviewPrint?.[0]'), '3D report PDF was not prepared');
  const printableSvg = await evaluate(`(() => { const html=window.__sheetviewPrint[0]; const src=html.match(/src="(data:image\\/svg\\+xml[^\"]+)"/i)?.[1] || ''; const svg=src.startsWith('data:image/svg+xml;base64,') ? atob(src.split(',')[1]) : decodeURIComponent(src.split(',').slice(1).join(',')); return {
    hasSvg: !!src, hasRaster: /data:image\\/(?:png|jpeg)/i.test(html),
    hasThirdColumn: /z|第三列/.test(svg), hasColorScale: /colorbar|Viridis/.test(svg),
    hasScatter3d: /scatter3d/i.test(html), svgStart: svg.slice(0, 200)
  }; })()`);
  const printAxisTitles = await evaluate(`(() => { const html=window.__sheetviewPrint[0]; const src=html.match(/src="(data:image\\/svg\\+xml[^"]+)"/i)?.[1] || ''; const svg=src.startsWith('data:image/svg+xml;base64,') ? atob(src.split(',')[1]) : decodeURIComponent(src.split(',').slice(1).join(',')); return [...new DOMParser().parseFromString(svg,'image/svg+xml').querySelectorAll('text')].map(node=>node.textContent.trim()).filter(label=>['x','y','z'].includes(label)); })()`);
  assert(printableSvg.hasSvg, 'report PDF should use SVG for the 2D print chart');
  assert.deepEqual([...new Set(printAxisTitles)].sort(), ['x', 'y', 'z'], 'print SVG should label x, y, and third-column z axes');
  assert(printableSvg.hasThirdColumn && printableSvg.hasColorScale, 'print SVG should encode the third column as a labeled color scale');
  assert(!printableSvg.hasRaster, 'report PDF chart unexpectedly contains a raster image');
  assert(!printableSvg.hasScatter3d, '3D interaction should be converted to a printable 2D chart');
  await evaluate("window.__sheetviewPrint = null");
  const threeColumnPdf = await pdf('three-column-print');

  const repeated = [];
  for (let i=0; i<3; i++) repeated.push((await report([1,2])).ms);
  assert.deepEqual(failures, [], 'browser errors or unexpected network requests occurred');
  console.log(JSON.stringify({
    browser: 'Microsoft Edge for macOS, headless CDP, network offline',
    device: 'Apple M3 (host)', rows: 100000, columns: 4, openToReadyMs: openMs,
    categoryReportColdMs: category.ms, threeNumeric3dReportMs: cold3d.ms,
    numeric2dReportWarmMs: repeated, pdfs: [categoryPdf, threeColumnPdf],
    category: category.details, threeNumeric: cold3d.details, printable: printableSvg,
    networkErrors: failures.length,
  }, null, 2));
  console.log('PDF output directory: ' + output);
}

main().catch(error => { console.error(error); if (failures.length) console.error(failures.slice(0, 12).join('\n')); process.exitCode = 1; })
  .finally(async () => {
    edge.stdio[3].end();
    if (edge.exitCode == null) { edge.kill(); await Promise.race([new Promise(resolve => edge.once('exit', resolve)), delay(3000)]); }
    fs.rmSync(profile, { recursive: true, force: true });
  });
