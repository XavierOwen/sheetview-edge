importScripts('vendor/xlsx.full.min.js');

const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_COLUMNS = 160;
const MAX_PREVIEW_CELLS = 350000;
const MAX_PREVIEW_ROWS = 100000;
const DELIMITERS = { comma: ',', semicolon: ';', tab: '\t' };

let file;
let workbook;

function decodeCsv(bytes, encoding) {
  if (encoding !== 'auto') return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('gb18030', { fatal: true }).decode(bytes);
  }
}

async function openFile({ source, encoding, delimiter }) {
  const selectedFile = source ?? file;
  if (!selectedFile || !/\.(xlsx?|csv)$/i.test(selectedFile.name)) throw Error('请选择 XLS、XLSX 或 CSV 文件。');
  if (selectedFile.size > MAX_FILE_BYTES) throw Error('文件超过 64 MiB。请先将文件拆成更小的部分。');
  if (!selectedFile.size) throw Error('文件为空。');
  const bytes = new Uint8Array(await selectedFile.arrayBuffer());
  const csv = /\.csv$/i.test(selectedFile.name);
  if (csv && bytes.includes(0) && encoding === 'auto' &&
      !(bytes[0] === 0xff && bytes[1] === 0xfe) && !(bytes[0] === 0xfe && bytes[1] === 0xff)) {
    throw Error('CSV 含空字节。若文件为 UTF-16，请手动选择编码。');
  }
  // Text CSV is read literally so that identifiers and formula-like strings survive import.
  const input = csv ? decodeCsv(bytes, encoding) : bytes;
  const options = csv
    ? { type: 'string', raw: true, FS: DELIMITERS[delimiter] }
    : { type: 'array', cellDates: true, cellNF: true, cellHTML: false };
  const parsed = XLSX.read(input, { ...options, dense: true, cellFormula: false });
  if (!parsed.SheetNames.length) throw Error('文件内没有可读取的工作表。');
  file = selectedFile;
  workbook = parsed;
  return {
    name: file.name, size: file.size, csv,
    sheets: workbook.SheetNames,
    preview: previewSheet(workbook.SheetNames[0]),
  };
}

function sourceSheet(name) {
  const sheet = workbook?.Sheets[name];
  if (!sheet) throw Error('请先打开工作表。');
  return sheet;
}

function previewSheet(name) {
  const sheet = sourceSheet(name);
  if (!sheet['!ref']) return { rows: [], columns: [], totalRows: 0, totalColumns: 0, start: 0 };
  const { s, e } = XLSX.utils.decode_range(sheet['!ref']);
  const totalColumns = e.c - s.c + 1;
  const totalRows = e.r - s.r + 1;
  const width = Math.min(MAX_COLUMNS, totalColumns);
  const height = Math.min(totalRows, MAX_PREVIEW_ROWS, Math.floor(MAX_PREVIEW_CELLS / width));
  const columns = Array.from({ length: width }, (_, offset) => XLSX.utils.encode_col(s.c + offset));
  const data = sheet['!data'];
  const rows = Array.from({ length: height }, (_, offset) => {
    const row = data?.[s.r + offset];
    return Array.from({ length: width }, (_, column) => {
      const cell = row?.[s.c + column];
      if (!cell || cell.v == null) return null;
      return [cell.t === 'e' ? null : cell.v, cell.w ?? String(cell.v)];
    });
  });
  return { rows, columns, totalRows, totalColumns, start: s.r };
}

function buildExport({ name, format }) {
  if (!['xlsx', 'xls', 'csv'].includes(format)) throw Error('请选择导出格式。');
  const csv = format === 'csv';
  const names = csv ? [name] : workbook.SheetNames;
  const output = XLSX.utils.book_new();
  let escaped = 0;
  function copyCell(cell) {
    if (!cell || cell.v == null || cell.t === 'z') return;
    let value = cell.v;
    if (csv && typeof value === 'string' && /^\s*[=+\-@]/u.test(value) &&
        !/^[-+]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)) {
      value = "'" + value;
      escaped++;
    }
    const copy = { t: cell.t, v: value };
    if (cell.z != null) copy.z = cell.z;
    return copy;
  }

  for (const sheetName of names) {
    const original = sourceSheet(sheetName);
    const values = {};
    if (original['!ref']) {
      const range = XLSX.utils.decode_range(original['!ref']);
      if (format === 'xls' && (range.e.r >= 65536 || range.e.c >= 256)) {
        throw Error('工作表“' + sheetName + '”超过 XLS 的 65,536 行或 256 列上限。请选择 XLSX。');
      }
      // shortcut: cap CSV export by cell count while the writer builds one string in memory.
      if (csv && (range.e.r - range.s.r + 1) * (range.e.c - range.s.c + 1) > 5000000) {
        throw Error('当前工作表超过 500 万个单元格的 CSV 导出上限。请选择 XLSX，或先拆分工作表。');
      }
      values['!ref'] = original['!ref'];
    }
    if (original['!data']) values['!data'] = original['!data'].map(row => row?.map(copyCell));
    XLSX.utils.book_append_sheet(output, values, sheetName);
  }
  if (csv) {
    const text = XLSX.utils.sheet_to_csv(output.Sheets[name], { rawNumbers: true });
    return { bytes: new TextEncoder().encode('\uFEFF' + text).buffer, escaped };
  }
  return { bytes: XLSX.write(output, { type: 'array', bookType: format }), escaped };
}

self.onmessage = async ({ data: { id, action, payload } }) => {
  try {
    const result = action === 'open' ? await openFile(payload)
      : action === 'preview' ? previewSheet(payload.name) : buildExport(payload);
    self.postMessage({ id, result }, result.bytes ? [result.bytes] : []);
  } catch (error) {
    self.postMessage({ id, error: error.message || String(error) });
  }
};
