const CSV_CHUNK_BYTES = 1024 * 1024;
const CSV_SAMPLE_BYTES = 1024 * 1024;
const CSV_VIEW_MAX_BYTES = 100 * 1024 * 1024;
const CSV_MAX_FIELDS = 5_000_000;
const CSV_MAX_ROWS = 1_000_000;
const CSV_MAX_COLUMNS = 1024;
const CSV_MAX_RECORD_CHARS = 100 * 1024 * 1024;
const CSV_DELIMITERS = { comma: ',', semicolon: ';', tab: '\t' };

function detectCsvEncoding(bytes, requested) {
  if (requested !== 'auto') return requested;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  const sampleLength = Math.min(bytes.length, 4096);
  let evenNulls = 0, oddNulls = 0;
  for (let i = 0; i < sampleLength; i++) if (bytes[i] === 0) (i & 1 ? oddNulls++ : evenNulls++);
  if (sampleLength > 8 && oddNulls > sampleLength / 8 && evenNulls < sampleLength / 32) return 'utf-16le';
  if (sampleLength > 8 && evenNulls > sampleLength / 8 && oddNulls < sampleLength / 32) return 'utf-16be';
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, sampleLength), { stream: true }); return 'utf-8'; }
  catch { return 'gb18030'; }
}
function decodeCsvChunk(decoder, bytes, options) {
  try { return decoder.decode(bytes, options); }
  catch (error) {
    if (error.name !== 'TypeError') throw error;
    const decodeError = Error('CSV_TEXT_DECODE_ERROR');
    decodeError.name = 'CsvDecodeError';
    throw decodeError;
  }
}
function inferCsvDelimiter(sample, requested) {
  if (requested !== 'auto') return CSV_DELIMITERS[requested];
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (let i = 0; i < sample.length; i++) {
    const char = sample[i];
    if (char === '"') { if (quoted && sample[i + 1] === '"') i++; else quoted = !quoted; }
    else if (!quoted && (char === '\r' || char === '\n')) break;
    else if (!quoted && Object.prototype.hasOwnProperty.call(counts, char)) counts[char]++;
  }
  const [candidate, count] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return count ? candidate : ',';
}
function csvError(message, code) { const error = Error(message); if (code) error.code = code; return error; }
function checkAbort(signal) { if (signal?.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError'); }
function validateOptions(encoding, delimiter) {
  if (encoding !== 'auto' && !['utf-8', 'gb18030', 'utf-16le', 'utf-16be'].includes(encoding)) throw Error('不支持所选 CSV 编码。');
  if (delimiter !== 'auto' && !Object.prototype.hasOwnProperty.call(CSV_DELIMITERS, delimiter)) throw Error('不支持所选分隔符。');
}
async function readBytes(file, start, end, signal) {
  checkAbort(signal);
  const bytes = new Uint8Array(await file.slice(start, end).arrayBuffer());
  checkAbort(signal);
  return bytes;
}
async function chooseEncoding(file, requested, signal, onProgress) {
  const sniff = await readBytes(file, 0, Math.min(file.size, 64 * 1024), signal);
  const guess = detectCsvEncoding(sniff, requested);
  async function validate(encoding) {
    const decoder = new TextDecoder(encoding, { fatal: true });
    for (let offset = 0; offset < file.size; offset += CSV_CHUNK_BYTES) {
      const bytes = await readBytes(file, offset, Math.min(file.size, offset + CSV_CHUNK_BYTES), signal);
      decodeCsvChunk(decoder, bytes, { stream: offset + bytes.length < file.size });
      onProgress?.({ stage: 'encoding', readBytes: offset + bytes.length, totalBytes: file.size });
    }
    decodeCsvChunk(decoder, undefined);
  }
  try { await validate(guess); return guess; }
  catch (error) {
    if (error.name !== 'CsvDecodeError') throw error;
    if (requested === 'auto' && guess === 'utf-8') {
      try { await validate('gb18030'); return 'gb18030'; }
      catch (fallbackError) { if (fallbackError.name !== 'CsvDecodeError') throw fallbackError; }
    }
    throw Error(requested === 'auto' ? '无法自动识别 CSV 编码，请手动选择 UTF-8、GB18030 或 UTF-16。' : '所选 CSV 编码与文件内容不匹配，请更换编码。');
  }
}
async function chooseDelimiter(file, encoding, requested, signal) {
  if (requested !== 'auto') return CSV_DELIMITERS[requested];
  const bytes = await readBytes(file, 0, Math.min(file.size, CSV_SAMPLE_BYTES), signal);
  return inferCsvDelimiter(new TextDecoder(encoding).decode(bytes, { stream: true }), requested);
}

// The scanner owns at most one batch and one record. Awaiting onBatch provides backpressure.
async function scanCsv(file, { encoding = 'auto', delimiter = 'auto', maxBytes = 2 * 1024 ** 3, signal, onBatch = () => {}, onProgress, batchRows = 1000, preflight = true } = {}) {
  if (!file || typeof file.slice !== 'function' || !Number.isFinite(file.size)) throw Error('无法读取 CSV 文件。');
  if (!file.size) throw Error('文件为空。');
  if (file.size > maxBytes) throw Error(`CSV 超过 ${Math.floor(maxBytes / 1024 ** 2)} MiB 上限。`);
  validateOptions(encoding, delimiter);
  if (!Number.isInteger(batchRows) || batchRows < 1) throw Error('无效的 CSV 批次大小。');
  const selectedEncoding = preflight ? await chooseEncoding(file, encoding, signal, onProgress) : detectCsvEncoding(await readBytes(file, 0, Math.min(file.size, 64 * 1024), signal), encoding);
  const fieldDelimiter = await chooseDelimiter(file, selectedEncoding, delimiter, signal);
  const decoder = new TextDecoder(selectedEncoding, { fatal: true });
  let batch = [], row = [], parts = [], fieldLength = 0, recordChars = 0;
  let totalFields = 0, rowCount = 0, width = 0;
  // 一个带引号的字段或 CRLF 可能跨过读取边界，解析状态跟着整份文件走。
  let inQuotes = false, quoteClosed = false, quotePending = false, skipLF = false, endedOnRecordSeparator = false;
  let readBytesCount = 0;
  function addPart(value) {
    if (!value) return;
    fieldLength += value.length; recordChars += value.length;
    if (fieldLength > CSV_MAX_RECORD_CHARS || recordChars > CSV_MAX_RECORD_CHARS) throw Error('CSV 单条记录超过 100 MiB 字符处理上限。');
    parts.push(value);
  }
  function finishField() {
    if (row.length >= CSV_MAX_COLUMNS) throw Error('CSV 超过 1,024 列上限。请缩小文件后重试。');
    row.push(parts.join('')); totalFields++; parts = []; fieldLength = 0; quoteClosed = false;
  }
  async function flush() {
    if (!batch.length) return;
    const output = batch; batch = [];
    // 等调用者处理完当前批次再读取，拆分写盘时不会积压记录。
    await onBatch(output, { encoding: selectedEncoding, delimiter: fieldDelimiter, readBytes: readBytesCount });
  }
  function finishRow() {
    finishField(); width = Math.max(width, row.length); rowCount++;
    batch.push(row); row = []; recordChars = 0; endedOnRecordSeparator = true;
  }
  async function parse(text) {
    if (!text.length) return;
    let i = 0;
    if (skipLF) { if (text[0] === '\n') i++; skipLF = false; }
    if (quotePending) {
      quotePending = false;
      if (text[i] === '"') { addPart('"'); i++; }
      else { inQuotes = false; quoteClosed = true; }
    }
    while (i < text.length) {
      const start = i;
      if (inQuotes) {
        while (i < text.length && text[i] !== '"') i++;
        addPart(text.slice(start, i));
        if (i === text.length) break;
        if (i + 1 === text.length) { quotePending = true; break; }
        if (text[i + 1] === '"') { addPart('"'); i += 2; }
        else { inQuotes = false; quoteClosed = true; i++; }
        continue;
      }
      if (quoteClosed && text[i] !== fieldDelimiter && text[i] !== '\r' && text[i] !== '\n') throw Error('CSV 引号后出现了额外字符，无法安全解析。');
      const char = text[i];
      if (char === '"' && !fieldLength && parts.length === 0 && !quoteClosed) { inQuotes = true; endedOnRecordSeparator = false; i++; }
      else if (char === fieldDelimiter) { finishField(); endedOnRecordSeparator = false; i++; }
      else if (char === '\r' || char === '\n') {
        finishRow();
        if (batch.length >= batchRows) await flush();
        i++;
        if (char === '\r') { if (text[i] === '\n') i++; else if (i === text.length) skipLF = true; }
      } else if (char === '"') throw Error('CSV 引号只能出现在字段开头，文件格式异常。');
      else {
        const segmentStart = i;
        while (i < text.length && text[i] !== fieldDelimiter && text[i] !== '\r' && text[i] !== '\n' && text[i] !== '"') i++;
        addPart(text.slice(segmentStart, i)); endedOnRecordSeparator = false;
      }
    }
  }
  for (let offset = 0; offset < file.size; offset += CSV_CHUNK_BYTES) {
    checkAbort(signal);
    const bytes = await readBytes(file, offset, Math.min(file.size, offset + CSV_CHUNK_BYTES), signal);
    readBytesCount = offset + bytes.length;
    await parse(decodeCsvChunk(decoder, bytes, { stream: readBytesCount < file.size }));
    await flush();
    onProgress?.({ stage: 'reading', readBytes: readBytesCount, totalBytes: file.size, rows: rowCount });
  }
  await parse(decodeCsvChunk(decoder, undefined));
  if (quotePending) { quotePending = false; inQuotes = false; quoteClosed = true; }
  if (inQuotes) throw Error('CSV 有未闭合的引号。');
  if (!endedOnRecordSeparator || row.length || fieldLength || parts.length || quoteClosed) finishRow();
  await flush();
  return { rows: rowCount, width, encoding: selectedEncoding, delimiter: fieldDelimiter, readBytes: readBytesCount };
}
async function readCsv(file, { encoding = 'auto', delimiter = 'auto' } = {}) {
  if (file?.size > CSV_VIEW_MAX_BYTES) throw csvError('CSV 超过 100 MiB 查看上限，请先拆分文件。', 'CSV_VIEW_LIMIT');
  const rows = [];
  let width = 0;
  let totalFields = 0;
  async function collect(selectedEncoding) {
    rows.length = 0; width = 0; totalFields = 0;
    const result = await scanCsv(file, {
      encoding: selectedEncoding, delimiter, maxBytes: CSV_VIEW_MAX_BYTES, batchRows: 1000, preflight: false,
      onBatch(batch) {
        const batchFields = batch.reduce((sum, row) => sum + row.length, 0);
        if (rows.length + batch.length > CSV_MAX_ROWS || totalFields + batchFields > CSV_MAX_FIELDS) {
          throw csvError(rows.length + batch.length > CSV_MAX_ROWS ? 'CSV 超过 100 万行上限。请拆分文件后重试。' : 'CSV 超过 500 万个单元格上限。请缩小文件后重试。', 'CSV_VIEW_LIMIT');
        }
        rows.push(...batch); totalFields += batchFields; for (const row of batch) width = Math.max(width, row.length);
      }
    });
    return { rows, width, encoding: result.encoding, delimiter: result.delimiter };
  }
  try { return await collect(encoding); }
  catch (error) {
    if (error.code === 'CSV_VIEW_LIMIT') throw error;
    if (encoding === 'auto' && error.name === 'CsvDecodeError') return collect('gb18030');
    if (encoding !== 'auto' && error.name === 'CsvDecodeError') throw Error('所选 CSV 编码与文件内容不匹配，请更换编码。');
    throw error;
  }
}
