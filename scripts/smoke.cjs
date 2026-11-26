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
const context = vm.createContext({ self, Uint8Array, ArrayBuffer, TextDecoder, TextEncoder });
context.importScripts = source => vm.runInContext(read(source), context);
vm.runInContext(read('workbook-worker.js'), context);
const XLSX = context.XLSX;

async function send(action, payload) {
  const id = messages.length + 1;
  await self.onmessage({ data: { id, action, payload } });
  const reply = messages.at(-1);
  assert.equal(reply.id, id);
  assert.equal(reply.error, undefined);
  return reply.result;
}

function file(name, bytes) {
  const data = Uint8Array.from(bytes);
  return { name, size: data.byteLength, async arrayBuffer() { return data.buffer; } };
}

async function smoke() {
  const original = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['编号', '比例', '合计'], ['0012', 0.125, 3], ['B-3', null, 4]]);
  sheet.B2.z = '0.0%';
  sheet.C2.f = '1+2';
  XLSX.utils.book_append_sheet(original, sheet, '主表');
  XLSX.utils.book_append_sheet(original, XLSX.utils.aoa_to_sheet([['备注']]), '第二张表');

  const inputs = {
    xls: XLSX.write(original, { bookType: 'xls', type: 'array' }),
    xlsx: XLSX.write(original, { bookType: 'xlsx', type: 'array' }),
    csv: new TextEncoder().encode('编号,比例,合计\n0012,0.125,3\nB-3,,4\n=1+1,,8'),
  };
  for (const [from, bytes] of Object.entries(inputs)) {
    const opened = await send('open', { source: file('样表.' + from, new Uint8Array(bytes)), encoding: 'auto', delimiter: 'comma' });
    const name = opened.sheets[0];
    assert.equal(opened.preview.rows[1][0][0], '0012');
    if (from !== 'csv') {
      assert.equal(opened.preview.rows[1][1][1], '12.5%');
      assert.equal((await send('preview', { name: '第二张表' })).rows[0][0][0], '备注');
    }

    for (const format of Object.keys(inputs)) {
      const converted = await send('export', { name, format });
      const parsed = XLSX.read(converted.bytes, { type: 'array', raw: true, cellNF: true, dense: true });
      const rows = parsed.Sheets[parsed.SheetNames[0]]['!data'];
      assert.equal(rows[1][0].v, '0012');
      assert.equal(Number(rows[1][1].v), 0.125);
      assert.equal(Number(rows[1][2].v), 3);
      assert.equal(rows[1][2].f, undefined);
      assert.equal(parsed.SheetNames.length, from === 'csv' || format === 'csv' ? 1 : 2);
      if (from !== 'csv' && format !== 'csv') assert.equal(rows[1][1].z, '0.0%');
      if (from === 'csv' && format === 'csv') {
        assert.equal(converted.escaped, 1);
        assert.equal(rows[3][0].v, "'=1+1");
      }
    }
  }
}

smoke().then(() => console.log('Offline manifest and all XLS/XLSX/CSV import/export pairs passed.'));
