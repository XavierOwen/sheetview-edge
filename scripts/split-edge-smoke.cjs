const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const extension = path.resolve(__dirname, '..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sheetview-split-edge-'));
const executable = process.env.EDGE_PATH || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
const edge = spawn(executable, ['--headless=new', '--no-first-run', '--disable-background-networking',
  '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--user-data-dir=' + profile],
{ stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true });

let extensionOrigin = '';
let sequence = 0;
let sessionId = '';
let partial = '';
const pending = new Map();
const failures = [];
edge.stdio[4].on('data', chunk => {
  partial += chunk.toString();
  let end = partial.indexOf('\0');
  while (end >= 0) {
    const raw = partial.slice(0, end); partial = partial.slice(end + 1); end = partial.indexOf('\0');
    if (!raw) continue;
    const event = JSON.parse(raw);
    if (event.method === 'Runtime.exceptionThrown') failures.push(event.params.exceptionDetails.exception?.description || event.params.exceptionDetails.text);
    if (event.method === 'Log.entryAdded' && event.params.entry.level === 'error') failures.push(event.params.entry.text);
    if (event.method === 'Network.requestWillBeSent' && !event.params.request.url.startsWith(extensionOrigin + '/') &&
        !/^(data:|blob:|devtools:|about:)/.test(event.params.request.url)) failures.push('Unexpected network request: ' + event.params.request.url);
    if (event.id && pending.has(event.id)) {
      const task = pending.get(event.id); pending.delete(event.id);
      if (event.error) task.reject(Error(JSON.stringify(event.error))); else task.resolve(event.result);
    }
  }
});

function send(method, params = {}, targetSession = sessionId) {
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
async function waitFor(expression, message, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await evaluate(expression)) return; await delay(100); }
  throw Error(message + ': ' + await evaluate('document.querySelector("#split-status")?.textContent'));
}
async function setInput(selector, filePath) {
  const { root } = await send('DOM.getDocument', { depth: -1 });
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector });
  assert(nodeId, 'Missing file input: ' + selector);
  await send('DOM.setFileInputFiles', { nodeId, files: [filePath] });
}
async function waitSplit() {
  await waitFor('document.querySelector("#split-status")?.dataset.state === "done" || document.querySelector("#split-status")?.dataset.state === "error"', 'split did not finish', 15 * 60 * 1000);
  const result = await evaluate('JSON.stringify({state:document.querySelector("#split-status").dataset.state,text:document.querySelector("#split-status").textContent})');
  assert.equal(JSON.parse(result).state, 'done', JSON.parse(result).text);
}
async function setup() {
  await new Promise((resolve, reject) => { edge.once('spawn', resolve); edge.once('error', reject); });
  const loaded = await send('Extensions.loadUnpacked', { path: extension }, '');
  extensionOrigin = 'chrome-extension://' + loaded.id;
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' }, '');
  sessionId = (await send('Target.attachToTarget', { targetId, flatten: true }, '')).sessionId;
  await Promise.all(['Runtime.enable', 'Page.enable', 'Log.enable', 'Network.enable', 'DOM.enable'].map(method => send(method)));
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await send('Page.navigate', { url: extensionOrigin + '/viewer.html' });
  await waitFor('!!document.querySelector("#split-dialog")', 'extension page did not initialize');
  assert.equal(await evaluate('navigator.onLine'), false, 'Edge must be offline before extension navigation');
  await evaluate(`(async()=>{window.__splitRoot=await navigator.storage.getDirectory();
    window.showDirectoryPicker=async()=>window.__splitRoot;})();`);
  await waitFor('!!window.__splitRoot', 'OPFS directory handle unavailable');
}
function writeCsv(filePath, rows, multiline = false) {
  const fd = fs.openSync(filePath, 'w');
  try {
    fs.writeSync(fd, 'id,value,note\r\n');
    const row = multiline ? '000001,alpha,"first line\r\nsecond line"\r\n' : null;
    if (row) fs.writeSync(fd, row);
    for (let i = row ? 2 : 1; i <= rows; i++) fs.writeSync(fd, String(i).padStart(6, '0') + ',value' + i + ',plain\r\n');
  } finally { fs.closeSync(fd); }
}
async function inspectParts(expectedRows, expectedParts) {
  const info = await evaluate(`(async()=>{const names=[]; for await(const [name,h] of window.__splitRoot.entries()) if(h.kind==='directory'&&name.startsWith('Sheetview-')) names.push(name);
    let selected=null; for(const name of names){const d=await window.__splitRoot.getDirectoryHandle(name);let count=0;for await(const [_,h] of d.entries())if(h.kind==='file')count++;if(count===${expectedParts})selected=name;}
    if(!selected)throw Error('Expected output folder with ${expectedParts} parts not found'); const folder=await window.__splitRoot.getDirectoryHandle(selected); const files=[]; for await(const [name,h] of folder.entries()) if(h.kind==='file') files.push(name);
    files.sort(); const parts=[]; for(const name of files){const f=await (await folder.getFileHandle(name)).getFile(); const text=await f.text();
      const rows=text.replace(/^\\uFEFF/,'').split(/\\r?\\n/).filter(Boolean); parts.push({name,rows:rows.length,header:rows[0],text});}
    return JSON.stringify({folder:names.at(-1),parts});})()`);
  const result = JSON.parse(info);
  assert.equal(result.parts.length, expectedParts);
  assert(result.parts.every(part => part.header === 'id,value,note'), 'every output part must retain its header');
  const physicalLines = result.parts.reduce((sum, part) => sum + part.rows - 1, 0);
  // The multiline test record contributes one extra physical line, but remains one CSV record.
  assert.equal(physicalLines, expectedRows + 1, 'all records should be present, including the embedded newline');
  assert.deepEqual(result.parts.map(part => part.name), result.parts.map((_, i) => `part-${String(i + 1).padStart(4, '0')}.csv`));
  return result;
}

async function main() {
  await setup();
  const large = path.join(profile, 'over-100MiB.csv');
  // 101 MiB ASCII payload, composed of complete, fixed-width CSV rows.
  const fd = fs.openSync(large, 'w');
  const prefix = Buffer.from('id,value,note\r\n');
  fs.writeSync(fd, prefix);
  const record = Buffer.from('000001,value,' + 'x'.repeat(49) + '\r\n');
  const block = Buffer.alloc(record.length * 16384);
  for (let i = 0; i < block.length; i += record.length) record.copy(block, i);
  const rowsToWrite = Math.floor((101 * 1024 * 1024 - prefix.length) / block.length);
  for (let i = 0; i < rowsToWrite; i++) fs.writeSync(fd, block);
  const remainder = 101 * 1024 * 1024 - prefix.length - rowsToWrite * block.length;
  for (let i = 0; i < Math.floor(remainder / record.length); i++) fs.writeSync(fd, record);
  fs.closeSync(fd);
  await setInput('#file', large);
  await waitFor('document.querySelector("#split-dialog")?.open === true', 'oversized CSV did not open splitter');
  assert.equal(Number(await evaluate('document.querySelector("#split-target").value')), 50, 'default split size must be 50 MiB');
  await evaluate('document.querySelector("#split-start").click()');
  await waitSplit();
  const defaultParts = await evaluate(`(async()=>{const names=[]; for await(const [name,h] of window.__splitRoot.entries()) if(h.kind==='directory'&&name.startsWith('Sheetview-')) names.push(name);
    const dir=await window.__splitRoot.getDirectoryHandle(names.at(-1));let count=0,bytes=[];for await(const [name,h] of dir.entries()){if(h.kind==='file'){count++;bytes.push((await h.getFile()).size)}}return JSON.stringify({count,bytes})})()`);
  const defaultResult = JSON.parse(defaultParts);
  assert.equal(defaultResult.count, 3, '101 MiB input at 50 MiB target should create 3 parts');
  assert(defaultResult.bytes.every(bytes => bytes <= 50 * 1024 * 1024), 'each output should respect 50 MiB target');
  console.log('Passed: >100 MiB import opens split dialog; default 50 MiB emits 3 bounded parts.');

  // Row-count mode: 100001 data rows forces two parts and preserves a quoted multiline field.
  const rowFile = path.join(profile, 'row-limit.csv');
  writeCsv(rowFile, 100001, true);
  await evaluate('document.querySelector("#split-close").click();document.querySelector("#split-csv").click()');
  await setInput('#split-file', rowFile);
  await evaluate('document.querySelector("#split-limit-rows").checked=true;document.querySelector("#split-target").value=100;document.querySelector("#split-target").dispatchEvent(new Event("input",{bubbles:true}))');
  await evaluate('document.querySelector("#split-start").click()');
  await waitSplit();
  const rowResult = await inspectParts(100001, 2);
  assert.equal(rowResult.parts[0].rows, 100002, 'first part should have header, 100000 records, and the embedded physical line');
  assert.equal(rowResult.parts[1].rows, 2, 'second part should contain header and final data row');
  assert(rowResult.parts[0].text.includes('"first line\r\nsecond line"'), 'quoted multiline field must stay intact');
  assert((await evaluate('document.querySelector("#split-status").textContent')).includes('100,001 条数据'), 'splitter should report the exact logical record count');
  console.log('Passed: 100k row mode, repeated header, record-safe multiline field, counts, and numbering.');

  if (process.argv.includes('--near-2g')) {
    // Use real OPFS files in the isolated Edge profile. Peak test data is about 4 GiB
    // (2 GiB source plus 2 GiB output), below the agreed 5 GiB temporary budget.
    const source = await evaluate(`(async()=>{const h=await window.__splitRoot.getFileHandle('near-2g.csv',{create:true});
      const w=await h.createWritable(); await w.write('c1,c2\\r\\n'); const row='x'.repeat(4092)+',v\\r\\n'; const block=row.repeat(256);
      for(let i=0;i<2046;i++) await w.write(block); await w.write(row.repeat(223));
      await w.close(); return JSON.stringify({size:(await h.getFile()).size,name:'near-2g.csv'});})()`);
    const sourceInfo = JSON.parse(source);
    assert(sourceInfo.size > 2 * 1024 ** 3 - 5 * 1024 ** 2 && sourceInfo.size <= 2 * 1024 ** 3,
      'synthetic near-limit file should be within 5 MiB of 2 GiB and below the cap');
    await evaluate(`(async()=>{const f=await (await window.__splitRoot.getFileHandle('near-2g.csv')).getFile();
      const d=new DataTransfer();d.items.add(f);const input=document.querySelector('#split-file');input.files=d.files;input.dispatchEvent(new Event('change',{bubbles:true}));
      document.querySelector('#split-target').value=100;document.querySelector('#split-target').dispatchEvent(new Event('input',{bubbles:true}));
      document.querySelector('#split-start').click();})()`);
    await waitSplit();
    const largeResult = JSON.parse(await evaluate(`(async()=>{const names=[];for await(const [n,h] of window.__splitRoot.entries())if(h.kind==='directory'&&n.startsWith('Sheetview-'))names.push(n);
      let selected=null,files=[];for(const n of names){const d=await window.__splitRoot.getDirectoryHandle(n);const entries=[];for await(const [name,h] of d.entries())if(h.kind==='file')entries.push(name);if(entries.length===21){selected=n;files=entries}}
      if(!selected)throw Error('Expected 21 near-2GiB split parts');files.sort();let bytes=0,rows=0;const heads=[],sizes=[];
      for(const n of files){const f=await (await (await window.__splitRoot.getDirectoryHandle(selected)).getFileHandle(n)).getFile();bytes+=f.size;sizes.push(f.size);
        rows+=(f.size-10)/4096;heads.push(Array.from(new Uint8Array(await f.slice(0,10).arrayBuffer())));}
      return JSON.stringify({files,bytes,rows,heads,sizes,status:document.querySelector('#split-status').textContent});})()`));
    assert.equal(largeResult.files.length, 21);
    const expectedHeader = [239,187,191,99,49,44,99,50,13,10];
    assert(largeResult.heads.every(head => JSON.stringify(head) === JSON.stringify(expectedHeader)), 'all large parts should start with UTF-8 BOM and repeated header bytes');
    assert(largeResult.sizes.every(size => size <= 100 * 1024 ** 2), 'each near-2GiB output must stay within 100 MiB');
    assert.equal(largeResult.rows, 523999, 'part sizes should independently account for every complete fixed-width CSV record');
    assert(largeResult.status.includes('523,999 条数据'), 'worker row count must include all near-2GiB records');
    assert(largeResult.bytes >= sourceInfo.size && largeResult.bytes < sourceInfo.size + 21 * 16,
      'output bytes should account only for one BOM and header per part');
    console.log(`Passed: near-2-GiB OPFS source (${sourceInfo.size} bytes) split offline into 21 complete parts.`);
  }

  assert.deepEqual(failures, [], 'browser errors or unexpected network requests occurred');
  console.log('Edge offline CSV split smoke passed.');
}
main().catch(error => { console.error(error); if (failures.length) console.error(failures.slice(0, 12).join('\n')); process.exitCode = 1; })
  .finally(async () => {
    edge.stdio[3].end();
    if (edge.exitCode == null) { edge.kill(); await Promise.race([new Promise(resolve => edge.once('exit', resolve)), delay(3000)]); }
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (error) { console.warn('Temporary test directory cleanup failed:', error.message); }
  });
