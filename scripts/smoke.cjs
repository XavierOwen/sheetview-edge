const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const manifest = JSON.parse(read('manifest.json'));
for (const key of ['permissions', 'optional_permissions', 'host_permissions', 'optional_host_permissions']) {
  assert.equal((manifest[key] || []).length, 0, `Sheetview must not request ${key}`);
}
const policy = manifest.content_security_policy.extension_pages;
assert.match(policy, /(?:^|;)\s*worker-src 'self';/);
assert.match(policy, /(?:^|;)\s*connect-src 'none';/);

const messages = [];
const self = { postMessage(message) { messages.push(message); } };
const context = vm.createContext({ self, Uint8Array, ArrayBuffer, TextDecoder, TextEncoder, Blob, Intl, Object, Map, Set });
context.importScripts = (...sources) => sources.forEach(source => vm.runInContext(read(source), context));
vm.runInContext(read('workbook-worker.js'), context);
const XLSX = context.XLSX;

async function send(action, payload) {
  const id = messages.length + 1;
  await self.onmessage({ data: { id, action, payload } });
  const reply = messages.at(-1);
  assert.equal(reply.id, id);
  assert.equal(reply.error, undefined, reply.error);
  return reply.result;
}

function csvFile(name, text) {
  const blob = new Blob([text]);
  return Object.assign(blob, { name });
}

async function formatRoundTrips() {
  const original = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['编号', '比例', '合计'], ['0012', 0.125, 3], ['B-3', null, 4], ['=1+1', null, 8]]);
  sheet.B2.z = '0.0%';
  sheet.C2.f = '1+2';
  XLSX.utils.book_append_sheet(original, sheet, '主表');
  XLSX.utils.book_append_sheet(original, XLSX.utils.aoa_to_sheet([['备注']]), '第二张表');
  const inputs = {
    xls: XLSX.write(original, { bookType: 'xls', type: 'array' }),
    xlsx: XLSX.write(original, { bookType: 'xlsx', type: 'array' }),
    csv: '编号,比例,合计\n0012,0.125,3\nB-3,,4\n=1+1,,8',
  };
  for (const [from, bytes] of Object.entries(inputs)) {
    const source = from === 'csv'
      ? csvFile('样表.csv', bytes)
      : Object.assign(new Blob([bytes]), { name: '样表.' + from });
    const opened = await send('open', { source, encoding: 'auto', delimiter: 'comma' });
    const name = opened.sheets[0];
    const page = await send('query', { name, firstHeader: true, pageSize: 10 });
    assert.equal(page.rows[0].cells[0][0], '0012');
    if (from !== 'csv') assert.equal(page.rows[0].cells[1][1], '12.5%');
    if (from !== 'csv') assert.equal((await send('preview', { name: '第二张表' })).totalRows, 1);
    for (const format of ['xls', 'xlsx', 'csv']) {
      const converted = await send('export', { name, format, firstHeader: true, scope: 'source' });
      assert.equal(converted.count, format === 'csv' ? opened.sheetRows[name] : Object.values(opened.sheetRows).reduce((sum, rows) => sum + rows, 0));
      const parsed = XLSX.read(converted.bytes, { type: 'array', raw: true, cellNF: true, dense: true });
      const data = parsed.Sheets[parsed.SheetNames[0]]['!data'];
      assert.equal(data[1][0].v, '0012');
      assert.equal(Number(data[1][1].v), 0.125);
      assert.equal(Number(data[1][2].v), 3);
      assert.equal(data[1][2].f, undefined);
      assert.equal(data[3][0].v, format === 'csv' ? "'=1+1" : '=1+1');
      assert.equal(parsed.SheetNames.length, from === 'csv' || format === 'csv' ? 1 : 2);
      if (from !== 'csv' && format !== 'csv') assert.equal(data[1][1].z, '0.0%');
    }
    const converted = await send('export', { name, format: 'csv', firstHeader: true, scope: 'source' });
    assert.equal(converted.count, opened.sheetRows[name]);
    if (from !== 'csv') {
      await send('query', { name, firstHeader: true, pageSize: 80 });
      const matched = await send('export', { name, format: 'xlsx', scope: 'matched' });
      const matchedBook = XLSX.read(matched.bytes, { type: 'array', dense: true, cellNF: true });
      assert.equal(matched.count, opened.sheetRows[name] - 1);
      assert.equal(matchedBook.Sheets[name]['!data'][1][1].z, '0.0%');
    }
  }
}

async function staleExcelDimensions() {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['标记'], ['第一条'], ['最后一条']]), '测试');
  const bytes = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  const zip = XLSX.CFB.read(new Uint8Array(bytes), { type: 'array' });
  const entry = XLSX.CFB.find(zip, '/xl/worksheets/sheet1.xml');
  const xml = Buffer.from(entry.content).toString('utf8');
  assert.match(xml, /<dimension ref="A1:A3"\/>/);
  entry.content = new TextEncoder().encode(xml.replace('<dimension ref="A1:A3"/>', '<dimension ref="A1:A2"/>'));
  entry.size = entry.content.length;
  const source = Object.assign(new Blob([XLSX.CFB.write(zip, { fileType: 'zip', type: 'array' })]), { name: '过时范围.xlsx' });
  const opened = await send('open', { source });
  assert.equal(opened.preview.totalRows, 3);
  const page = await send('query', { name: '测试', firstHeader: true, pageSize: 10 });
  assert.equal(page.count, 2);
  assert.equal(page.rows[1].cells[0][0], '最后一条');
  const exported = await send('export', { name: '测试', format: 'xlsx', scope: 'source' });
  const roundTrip = XLSX.read(exported.bytes, { type: 'array' });
  assert.equal(roundTrip.Sheets['测试'].A3.v, '最后一条');
}

async function matchedScope() {
  const lines = ['id,group,measure,blank'];
  for (let i = 0; i < 1000; i++) lines.push(`id-${i},${i < 237 ? 'keep' : 'drop'},${i + 10},${i < 4 ? ' ' : ''}`);
  const opened = await send('open', { source: csvFile('matches.csv', lines.join('\n')), encoding: 'auto', delimiter: 'auto' });
  assert.equal(opened.preview.availableRows, 1001);
  const first = await send('query', {
    name: 'Sheet1', firstHeader: true, pageSize: 80,
    filters: [
      { column: 1, kind: 'equals', value: 'keep' },
      { column: 2, kind: 'number', from: '10', to: '246' },
    ],
  });
  assert.equal(first.count, 237);
  assert.equal(first.rows.length, 80);
  const lastPage = await send('page', { offset: 230, limit: 20, columns: [0, 2] });
  assert.equal(lastPage.count, 237);
  assert.equal(lastPage.rows.length, 7);
  assert.equal(lastPage.rows[0].number, 232);
  assert.equal(lastPage.rows[0].cells.length, 2);
  assert.equal((await send('quality', { column: 1 })).duplicateRows, 237);
  assert.equal((await send('quality', { column: 3 })).missing, 237);
  const report = await send('report', { columns: [0, 2] });
  assert.equal(report.length, 237);
  assert.deepEqual(report[0], ['id-0', '10']);
  const matchedCsv = await send('export', { name: 'Sheet1', format: 'csv', scope: 'matched' });
  assert.equal(matchedCsv.count, 237);
  const parsedCsv = XLSX.read(matchedCsv.bytes, { type: 'array', dense: true });
  assert.equal(parsedCsv.Sheets.Sheet1['!data'].length, 238);
  const matchedXlsx = await send('export', { name: 'Sheet1', format: 'xlsx', scope: 'matched', types: { 2: 'number' } });
  assert.equal(matchedXlsx.count, 237);
  const parsedXlsx = XLSX.read(matchedXlsx.bytes, { type: 'array', dense: true });
  assert.equal(parsedXlsx.Sheets.Sheet1['!data'][1][2].t, 'n');
  assert.equal(parsedXlsx.Sheets.Sheet1['!data'][1][2].v, 10);
}

async function typedAndDatedCsv() {
  await send('open', {
    source: csvFile('typed.csv', 'id,measure,date\n0012,12.5,2026-11-25\n0013,1234567890123456,2026-11-31'),
  });
  const result = await send('query', {
    name: 'Sheet1', firstHeader: true,
    filters: [{ column: 2, kind: 'date', from: '2026-11-25', to: '2026-12-01' }],
  });
  assert.equal(result.count, 1);
  const output = await send('export', {
    name: 'Sheet1', format: 'xlsx', scope: 'source', types: { 1: 'number' },
  });
  const parsed = XLSX.read(output.bytes, { type: 'array', dense: true });
  const rows = parsed.Sheets.Sheet1['!data'];
  assert.equal(rows[1][0].v, '0012');
  assert.equal(rows[1][1].t, 'n');
  assert.equal(rows[1][1].v, 12.5);
  assert.equal(rows[2][1].v, '1234567890123456');
}

async function searchesBeyondPreviousPreview() {
  const lines = ['id,value'];
  for (let row = 0; row < 100005; row++) lines.push(`row-${row},${row === 100004 ? 'NEEDLE-END' : row}`);
  const opened = await send('open', { source: csvFile('large.csv', lines.join('\n')), encoding: 'auto', delimiter: 'auto' });
  assert.equal(opened.preview.availableRows, 100006);
  const result = await send('query', { name: 'Sheet1', firstHeader: true, search: 'NEEDLE-END', pageSize: 10 });
  assert.equal(result.count, 1);
  assert.equal(result.rows[0].number, 100006);
  assert.equal(result.rows[0].cells[1][0], 'NEEDLE-END');
}

(async () => {
  await formatRoundTrips();
  await staleExcelDimensions();
  await matchedScope();
  await typedAndDatedCsv();
  await searchesBeyondPreviousPreview();
  console.log('Worker smoke passed: format round trips, 237 matched rows, quality/report/PDF-page projection, typed export, and CSV search past 100,000 rows.');
})().catch(error => { console.error(error); process.exitCode = 1; });
