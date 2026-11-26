const CSV_CHUNK_BYTES = 1024 * 1024;
// shortcut: auto delimiter detection samples the first 1 MiB, increase when headers exceed it.
const CSV_SAMPLE_BYTES = 1024 * 1024;
const CSV_MAX_BYTES = 128 * 1024 * 1024;
const CSV_MAX_FIELDS = 5_000_000;
const CSV_MAX_ROWS = 1_000_000;
const CSV_MAX_COLUMNS = 1024;
const CSV_DELIMITERS = { comma: ',', semicolon: ';', tab: '\t' };

function detectCsvEncoding(bytes, requested) {
  if (requested !== 'auto') return requested;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';

  const sampleLength = Math.min(bytes.length, 4096);
  let evenNulls = 0;
  let oddNulls = 0;
  for (let i = 0; i < sampleLength; i++) {
    if (bytes[i] === 0) {
      if (i & 1) oddNulls++;
      else evenNulls++;
    }
  }
  if (sampleLength > 8 && oddNulls > sampleLength / 8 && evenNulls < sampleLength / 32) return 'utf-16le';
  if (sampleLength > 8 && evenNulls > sampleLength / 8 && oddNulls < sampleLength / 32) return 'utf-16be';

  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, sampleLength), { stream: true });
    return 'utf-8';
  } catch {
    return 'gb18030';
  }
}

function decodeCsvChunk(decoder, bytes, options) {
  try {
    return decoder.decode(bytes, options);
  } catch (error) {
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
    if (char === '"') {
      if (quoted && sample[i + 1] === '"') i++;
      else quoted = !quoted;
    } else if (!quoted && (char === '\r' || char === '\n')) {
      break;
    } else if (!quoted && Object.hasOwn(counts, char)) {
      counts[char]++;
    }
  }
  const [candidate, count] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return count ? candidate : ',';
}

async function readCsv(file, { encoding = 'auto', delimiter = 'auto' } = {}) {
  if (!file || typeof file.slice !== 'function' || !Number.isFinite(file.size)) throw Error('无法读取 CSV 文件。');
  if (!file.size) throw Error('文件为空。');
  if (file.size > CSV_MAX_BYTES) throw Error('CSV 超过 128 MiB 上限，请先拆分文件。');
  if (encoding !== 'auto' && !['utf-8', 'gb18030', 'utf-16le', 'utf-16be'].includes(encoding)) throw Error('不支持所选 CSV 编码。');
  if (delimiter !== 'auto' && !Object.hasOwn(CSV_DELIMITERS, delimiter)) throw Error('不支持所选分隔符。');

  const sniffBytes = new Uint8Array(await file.slice(0, Math.min(file.size, 64 * 1024)).arrayBuffer());
  const detectedEncoding = detectCsvEncoding(sniffBytes, encoding);
  const sampleBytes = new Uint8Array(await file.slice(0, Math.min(file.size, CSV_SAMPLE_BYTES)).arrayBuffer());
  const sampleDecoder = new TextDecoder(detectedEncoding);
  const sample = sampleDecoder.decode(sampleBytes, { stream: true });
  const fieldDelimiter = inferCsvDelimiter(sample, delimiter);

  async function parseWithEncoding(selectedEncoding) {
    const decoder = new TextDecoder(selectedEncoding, { fatal: true });
    const rows = [];
    let row = [];
    let parts = [];
    let fieldLength = 0;
    let totalFields = 0;
    let width = 0;
    let inQuotes = false;
    let quoteClosed = false;
    let quotePending = false;
    let skipLF = false;
    let endedOnRecordSeparator = false;

    function addPart(value) {
      if (!value) return;
      fieldLength += value.length;
      if (fieldLength > CSV_MAX_BYTES) throw Error('CSV 单元格文本超过处理上限。');
      parts.push(value);
    }

    function finishField() {
      if (totalFields >= CSV_MAX_FIELDS) throw Error('CSV 超过 500 万个单元格上限。请缩小文件后重试。');
      if (row.length >= CSV_MAX_COLUMNS) throw Error('CSV 超过 1,024 列上限。请缩小文件后重试。');
      row.push(parts.join(''));
      totalFields++;
      parts = [];
      fieldLength = 0;
      quoteClosed = false;
    }

    function finishRow() {
      finishField();
      if (rows.length >= CSV_MAX_ROWS) throw Error('CSV 超过 100 万行上限。请拆分文件后重试。');
      width = Math.max(width, row.length);
      rows.push(row);
      row = [];
      endedOnRecordSeparator = true;
    }

    function parse(text) {
      if (!text.length) return;
      let i = 0;
      if (skipLF) {
        if (text[0] === '\n') i++;
        skipLF = false;
      }
      if (quotePending) {
        quotePending = false;
        if (text[i] === '"') {
          addPart('"');
          i++;
        } else {
          inQuotes = false;
          quoteClosed = true;
        }
      }

      while (i < text.length) {
        const start = i;
        if (inQuotes) {
          while (i < text.length && text[i] !== '"') i++;
          addPart(text.slice(start, i));
          if (i === text.length) break;
          if (i + 1 === text.length) {
            quotePending = true;
            break;
          }
          if (text[i + 1] === '"') {
            addPart('"');
            i += 2;
          } else {
            inQuotes = false;
            quoteClosed = true;
            i++;
          }
          continue;
        }

        if (quoteClosed && text[i] !== fieldDelimiter && text[i] !== '\r' && text[i] !== '\n') {
          throw Error('CSV 引号后出现了额外字符，无法安全解析。');
        }
        const char = text[i];
        if (char === '"' && !fieldLength && parts.length === 0 && !quoteClosed) {
          inQuotes = true;
          endedOnRecordSeparator = false;
          i++;
        } else if (char === fieldDelimiter) {
          finishField();
          endedOnRecordSeparator = false;
          i++;
        } else if (char === '\r' || char === '\n') {
          finishRow();
          i++;
          if (char === '\r') {
            if (text[i] === '\n') i++;
            else if (i === text.length) skipLF = true;
          }
        } else if (char === '"') {
          throw Error('CSV 引号只能出现在字段开头，文件格式异常。');
        } else {
          const segmentStart = i;
          while (i < text.length && text[i] !== fieldDelimiter && text[i] !== '\r' && text[i] !== '\n' && text[i] !== '"') i++;
          addPart(text.slice(segmentStart, i));
          endedOnRecordSeparator = false;
        }
      }
    }

    for (let offset = 0; offset < file.size; offset += CSV_CHUNK_BYTES) {
      const bytes = new Uint8Array(await file.slice(offset, Math.min(file.size, offset + CSV_CHUNK_BYTES)).arrayBuffer());
      parse(decodeCsvChunk(decoder, bytes, { stream: offset + bytes.length < file.size }));
    }
    parse(decodeCsvChunk(decoder, undefined));
    if (quotePending) {
      quotePending = false;
      inQuotes = false;
      quoteClosed = true;
    }
    if (inQuotes) throw Error('CSV 有未闭合的引号。');
    if (!endedOnRecordSeparator || row.length || fieldLength || parts.length || quoteClosed) finishRow();

    return { rows, width, encoding: selectedEncoding, delimiter: fieldDelimiter };
  }

  try {
    return await parseWithEncoding(detectedEncoding);
  } catch (error) {
    if (error.name !== 'CsvDecodeError') throw error;
    if (encoding === 'auto' && detectedEncoding === 'utf-8') {
      try {
        return await parseWithEncoding('gb18030');
      } catch (fallbackError) {
        if (fallbackError.name !== 'CsvDecodeError') throw fallbackError;
      }
    }
    throw Error(encoding === 'auto'
      ? '无法自动识别 CSV 编码，请手动选择 UTF-8、GB18030 或 UTF-16。'
      : '所选 CSV 编码与文件内容不匹配，请更换编码。');
  }
}
