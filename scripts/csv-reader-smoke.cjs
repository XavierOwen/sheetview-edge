const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const root = require('node:path').resolve(__dirname, '..');
const context = vm.createContext({ TextDecoder, Uint8Array, ArrayBuffer, Error, Math });
// 模拟现场浏览器缺少 Object.hasOwn，覆盖自动识别和手动指定分隔符。
vm.runInContext('delete Object.hasOwn', context);
vm.runInContext(fs.readFileSync(root + '/csv-reader.js', 'utf8'), context);

async function parse(text, options = {}) {
  const bytes = new TextEncoder().encode(text);
  const file = new Blob([bytes]);
  return context.readCsv(file, options);
}

async function run() {
  const basic = await parse('编号,备注,值\r\n00123,"包含,逗号",2\r\nA,"第一行\r\n第二行",\r\n');
  assert.deepEqual(JSON.parse(JSON.stringify(basic.rows)), [
    ['编号', '备注', '值'],
    ['00123', '包含,逗号', '2'],
    ['A', '第一行\r\n第二行', ''],
  ]);
  assert.equal(basic.width, 3);
  assert.equal(basic.encoding, 'utf-8');
  assert.equal(basic.delimiter, ',');
  await assert.rejects(() => parse('a,b\n1,2', { delimiter: 'constructor' }), /不支持所选分隔符/);

  const semicolon = await parse('a;b;c\n1;2;3\n');
  assert.equal(semicolon.delimiter, ';');
  assert.deepEqual(JSON.parse(JSON.stringify(semicolon.rows[1])), ['1', '2', '3']);

  await assert.rejects(() => parse('a,b\n"unclosed,b\n'), /未闭合的引号/);
  await assert.rejects(() => parse('a,b\n"quoted"x,2'), /额外字符/);

  const chunkBytes = 1024 * 1024;
  const splitQuote = '"' + 'x'.repeat(chunkBytes - 2) + '""tail"\r\n';
  const boundary = await parse(splitQuote, { delimiter: 'comma' });
  assert.equal(boundary.rows[0][0], 'x'.repeat(chunkBytes - 2) + '"tail');

  const multibyte = await parse('x'.repeat(chunkBytes - 1) + '中,值\n');
  assert.equal(multibyte.rows[0][1], '值');

  const crlf = await parse('x'.repeat(chunkBytes - 1) + '\r\ny\r\n');
  assert.equal(crlf.rows.length, 2);
  assert.equal(crlf.rows[1][0], 'y');

  const utf16 = new Uint8Array([0xff, 0xfe, 0x78, 0, 0x2c, 0, 0x2d, 0x4e, 0x0a, 0, 0x31, 0, 0x2c, 0, 0x8c, 0x4e, 0x0a, 0]);
  const decoded = await context.readCsv(new Blob([utf16]));
  assert.equal(decoded.encoding, 'utf-16le');
  assert.deepEqual(JSON.parse(JSON.stringify(decoded.rows)), [['x', '中'], ['1', '二']]);

  const utf16leNoBom = new Uint8Array([0x78, 0, 0x2c, 0, 0x2d, 0x4e, 0x0a, 0, 0x31, 0, 0x2c, 0, 0x8c, 0x4e, 0x0a, 0]);
  const noBomDecoded = await context.readCsv(new Blob([utf16leNoBom]));
  assert.equal(noBomDecoded.encoding, 'utf-16le');
  assert.equal(noBomDecoded.rows[0][1], '中');


  const asciiPrefix = new TextEncoder().encode('a,b\n' + 'x'.repeat(64 * 1024) + ',');
  const gbTail = new Uint8Array([0xd6, 0xd0, 0x2c, 0x31, 0x0a]);
  const gbBytes = new Uint8Array(asciiPrefix.length + gbTail.length);
  gbBytes.set(asciiPrefix);
  gbBytes.set(gbTail, asciiPrefix.length);
  const gbFile = new Blob([gbBytes]);
  const fallback = await context.readCsv(gbFile);
  assert.equal(fallback.encoding, 'gb18030');
  assert.equal(fallback.rows[1][1], '中');
  await assert.rejects(() => context.readCsv(gbFile, { encoding: 'utf-8' }), /编码与文件内容不匹配/);

  const streamed = [];
  const progress = [];
  const scan = await context.scanCsv(new Blob([new TextEncoder().encode('a,b\n1,2\n3,4\n')]), {
    maxBytes: 1024,
    batchRows: 1,
    async onBatch(rows, metadata) {
      await Promise.resolve(); // async consumer confirms scanner awaits backpressure
      streamed.push(...JSON.parse(JSON.stringify(rows)));
      assert.equal(metadata.encoding, 'utf-8');
      assert.equal(metadata.delimiter, ',');
      assert.ok(metadata.readBytes > 0);
    },
    onProgress(value) { progress.push(value.rows); },
  });
  assert.deepEqual(streamed, [['a', 'b'], ['1', '2'], ['3', '4']]);
  assert.equal(scan.rows, 3);
  assert.equal(scan.width, 2);
  assert.ok(progress.length > 0);

  const emitted = [];
  await context.scanCsv(gbFile, { maxBytes: gbFile.size, onBatch(rows) { emitted.push(...rows); } });
  assert.equal(emitted[1][1], '中'); // auto fallback completes before any batch is delivered
  await assert.rejects(() => context.scanCsv(new Blob(['too large']), { maxBytes: 2 }), /上限/);

  console.log('CSV streaming, delimiter detection, quoting, multiline fields, UTF encodings, and chunk boundaries passed.');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
