importScripts('vendor/xlsx.full.min.js', 'csv-reader.js');

const MAX_EXCEL_BYTES = 64 * 1024 * 1024;
const MAX_COLUMNS = 160;
const MAX_PREVIEW_CELLS = 350000;
const MAX_PREVIEW_ROWS = 100000;
const MAX_REPORT_ROWS = 100000;
const MAX_CSV_EXPORT_CELLS = 5000000;
const collator = new Intl.Collator('zh-CN', { numeric: true });

let file;
let workbook;
let csvRows;
let csvWidth = 0;
let activeName;
let matchedRows = [];
let matchConfig;
let matchCount = 0;
let matchedTypes = {};
let matchShape;
const shapeCache = new Map();

function sheetNames() {
  return csvRows ? ['Sheet1'] : workbook?.SheetNames ?? [];
}

function worksheet(name) {
  if (csvRows) {
    if (name !== 'Sheet1') throw Error('请先打开工作表。');
    return null;
  }
  const sheet = workbook?.Sheets[name];
  if (!sheet) throw Error('请先打开工作表。');
  return sheet;
}

function getSheetShape(name) {
  if (shapeCache.has(name)) return shapeCache.get(name);
  if (csvRows) {
    const shape = { startRow: 0, startColumn: 0, endRow: csvRows.length, endColumn: csvWidth, totalRows: csvRows.length, totalColumns: csvWidth };
    shapeCache.set(name, shape);
    return shape;
  }
  let shape;
  const sheet = worksheet(name);
  if (!sheet['!ref']) return { startRow: 0, startColumn: 0, endRow: 0, endColumn: 0, totalRows: 0, totalColumns: 0 };
  const range = XLSX.utils.decode_range(sheet['!ref']);
  shape = {
    startRow: range.s.r,
    startColumn: range.s.c,
    endRow: range.e.r + 1,
    endColumn: range.e.c + 1,
    totalRows: range.e.r - range.s.r + 1,
    totalColumns: range.e.c - range.s.c + 1,
  };
  shapeCache.set(name, shape);
  return shape;
}

function rawCell(name, rowIndex, columnIndex) {
  if (csvRows) return csvRows[rowIndex]?.[columnIndex] ?? null;
  const shape = getSheetShape(name);
  if (rowIndex >= shape.totalRows || columnIndex >= shape.totalColumns) return null;
  const row = worksheet(name)['!data']?.[shape.startRow + rowIndex];
  const cell = row?.[shape.startColumn + columnIndex];
  return !cell || cell.t === 'e' || cell.v == null ? null : cell.v;
}

function displayCell(name, rowIndex, columnIndex) {
  const value = rawCell(name, rowIndex, columnIndex);
  if (value == null) return null;
  if (csvRows) return [value, value];
  const shape = getSheetShape(name);
  const sheet = worksheet(name);
  return [value, sheet['!data']?.[shape.startRow + rowIndex]?.[shape.startColumn + columnIndex]?.w ?? String(value)];
}

function previewSheet(name) {
  const shape = getSheetShape(name);
  const totalColumns = shape.totalColumns;
  const totalRows = shape.totalRows;
  const width = Math.min(MAX_COLUMNS, totalColumns);
  const availableRows = csvRows ? totalRows : Math.min(totalRows, MAX_PREVIEW_ROWS, width ? Math.floor(MAX_PREVIEW_CELLS / width) : 0);
  const columns = Array.from({ length: width }, (_, index) => XLSX.utils.encode_col(shape.startColumn + index));
  const header = columns.map((_, index) => displayCell(name, 0, index));
  return {
    columns,
    header,
    totalRows,
    totalColumns,
    availableRows,
    start: shape.startRow,
  };
}

async function openFile({ source, encoding, delimiter }) {
  const selectedFile = source ?? file;
  if (!selectedFile || !/\.(xlsx?|csv)$/i.test(selectedFile.name)) throw Error('请选择 XLS、XLSX 或 CSV 文件。');
  if (!selectedFile.size) throw Error('文件为空。');

  const isCsv = /\.csv$/i.test(selectedFile.name);
  if (!isCsv && selectedFile.size > MAX_EXCEL_BYTES) throw Error('Excel 文件超过 64 MiB，请先拆分工作簿。');
  let nextWorkbook = null;
  let nextCsvRows = null;
  let nextCsvWidth = 0;
  let usedEncoding;
  let usedDelimiter;

  if (isCsv) {
    const parsed = await readCsv(selectedFile, { encoding, delimiter });
    nextCsvRows = parsed.rows;
    nextCsvWidth = parsed.width;
    usedEncoding = parsed.encoding;
    usedDelimiter = parsed.delimiter;
  } else {
    const bytes = new Uint8Array(await selectedFile.arrayBuffer());
    // Some exporters write dimensions that stop before the last populated cell.
    nextWorkbook = XLSX.read(bytes, { type: 'array', dense: true, cellDates: true, cellNF: true, cellHTML: false, cellFormula: false, nodim: true });
    if (!nextWorkbook.SheetNames.length) throw Error('文件内没有可读取的工作表。');
  }

  file = selectedFile;
  workbook = nextWorkbook;
  csvRows = nextCsvRows;
  csvWidth = nextCsvWidth;
  shapeCache.clear();
  activeName = sheetNames()[0];
  matchedRows = [];
  matchConfig = null;
  matchShape = null;
  return {
    name: file.name,
    size: file.size,
    csv: isCsv,
    sheets: sheetNames(),
    sheetRows: Object.fromEntries(sheetNames().map(name => [name, getSheetShape(name).totalRows])),
    encoding: usedEncoding,
    delimiter: usedDelimiter,
    preview: previewSheet(activeName),
  };
}

const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function numericValue(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value !== 'string') return NaN;
  const text = value.trim();
  if (!DECIMAL.test(text) || /^[+-]?0\d+$/.test(text)) return NaN;
  const digits = text.split(/[eE]/)[0].replace(/[^0-9]/g, '').replace(/^0+|0+$/g, '');
  const number = Number(text);
  return digits.length <= 15 && Number.isFinite(number) && (number !== 0 || !digits) ? number : NaN;
}

function dateDay(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : null;
  const match = typeof value === 'string' ? value.trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T].*)?$/) : null;
  if (!match) return null;
  const iso = match[1] + '-' + match[2].padStart(2, '0') + '-' + match[3].padStart(2, '0');
  const time = Date.parse(iso);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(iso) ? iso : null;
}

function typedValue(value, types, column) {
  if (types?.[column] === 'text' && value != null) return String(value);
  if (types?.[column] === 'number') {
    const number = numericValue(value);
    return Number.isFinite(number) ? number : value;
  }
  return value;
}

function selectedDataRows(config, shape) {
  const stop = csvRows ? shape.totalRows : Math.min(shape.totalRows, MAX_PREVIEW_ROWS, shape.totalColumns ? Math.floor(MAX_PREVIEW_CELLS / Math.min(shape.totalColumns, MAX_COLUMNS)) : 0);
  const from = config.firstHeader && stop > 0 ? 1 : 0;
  return { from, stop };
}

function matchesOrdinary(name, row, config) {
  const search = config.search;
  if (search && csvRows) {
    if (!csvRows[row].some(value => value.toLowerCase().includes(search))) return false;
  } else if (search) {
    let found = false;
    for (let column = 0; column < config.width; column++) {
      const cell = displayCell(name, row, column);
      if (cell && (cell[1].toLowerCase().includes(search) || String(cell[0]).toLowerCase().includes(search))) {
        found = true;
        break;
      }
    }
    if (!found) return false;
  }

  for (const filter of config.filters ?? []) {
    const value = rawCell(name, row, filter.column);
    if (filter.kind === 'empty' && value != null && String(value).trim() !== '') return false;
    if (filter.kind === 'not-empty' && (value == null || String(value).trim() === '')) return false;
    if (filter.kind === 'equals' && String(value ?? '').toLowerCase() !== filter.value) return false;
    if (filter.kind === 'contains' && !String(value ?? '').toLowerCase().includes(filter.value)) return false;
    if (filter.kind === 'number') {
      const number = numericValue(value);
      if (!Number.isFinite(number)) return false;
      if (filter.from !== '' && filter.from != null && number < Number(filter.from)) return false;
      if (filter.to !== '' && filter.to != null && number > Number(filter.to)) return false;
    }
    if (filter.kind === 'date') {
      const date = dateDay(value);
      if (!date) return false;
      if (filter.from && date < filter.from) return false;
      if (filter.to && date > filter.to) return false;
    }
  }
  return true;
}

function duplicateFilterRows(name, rows, filters) {
  let result = rows;
  for (const filter of filters.filter(item => item.kind === 'duplicate' || item.kind === 'unique')) {
    const counts = new Map();
    for (const row of result) {
      const value = rawCell(name, row, filter.column);
      if (value == null || String(value).trim() === '') continue;
      const key = value instanceof Date ? value.getTime() : String(value);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    result = result.filter(row => {
      const value = rawCell(name, row, filter.column);
      const count = value == null || String(value).trim() === '' ? 0 : counts.get(value instanceof Date ? value.getTime() : String(value)) ?? 0;
      return filter.kind === 'duplicate' ? count >= 2 : count === 1;
    });
  }
  return result;
}

function queryRows({ name, firstHeader = true, search = '', filters = [], sort, types = {} }) {
  activeName = name;
  const shape = getSheetShape(name);
  const { from, stop } = selectedDataRows({ firstHeader }, shape);
  let rows = [];
  const ordinaryFilters = filters.filter(filter => filter.kind !== 'duplicate' && filter.kind !== 'unique')
    .map(filter => ({ ...filter, value: String(filter.value ?? '').toLowerCase() }));
  const config = { search: String(search ?? '').trim().toLowerCase(), filters: ordinaryFilters, width: Math.min(MAX_COLUMNS, shape.totalColumns) };
  for (let row = from; row < stop; row++) if (matchesOrdinary(name, row, config)) rows.push(row);
  rows = duplicateFilterRows(name, rows, filters);

  if (sort && Number.isInteger(sort.column) && sort.column >= 0 && sort.column < shape.totalColumns) {
    const direction = sort.direction === -1 ? -1 : 1;
    rows.sort((left, right) => {
      const a = typedValue(rawCell(name, left, sort.column), types, sort.column);
      const b = typedValue(rawCell(name, right, sort.column), types, sort.column);
      if (a == null || a === '') return b == null || b === '' ? left - right : 1;
      if (b == null || b === '') return -1;
      if (a instanceof Date && b instanceof Date) return direction * (a - b) || left - right;
      if (typeof a === 'number' && typeof b === 'number') return direction * (a - b) || left - right;
      return direction * collator.compare(String(a), String(b)) || left - right;
    });
  }

  // 保留完整匹配行的索引供分页、体检和导出复用，页面只接收所需数据。
  matchedRows = rows;
  matchCount = rows.length;
  matchedTypes = { ...types };
  matchShape = shape;
  matchConfig = { name, firstHeader, search, filters: filters.map(filter => ({ ...filter })), sort: sort ? { ...sort } : null, types: { ...types } };
  return { shape, rows, types };
}

function query({ name, firstHeader, search, filters, sort, types, pageSize = 80, offset = 0 }) {
  const result = queryRows({ name, firstHeader, search, filters, sort, types });
  const limit = Math.max(1, Math.min(500, Number(pageSize) || 80));
  const start = Math.max(0, Number(offset) || 0);
  return page({ offset: start, limit, columns: null }, result);
}

function page({ offset = 0, limit = 80, columns = null } = {}, result = null) {
  const config = ensureQueryCurrent();
  const shape = result?.shape ?? matchShape;
  const indexes = columns == null ? Array.from({ length: Math.min(MAX_COLUMNS, shape.totalColumns) }, (_, index) => index) : columns;
  const start = Math.max(0, Number(offset) || 0);
  const count = Math.max(1, Math.min(2000, Number(limit) || 80));
  const rows = matchedRows.slice(start, start + count).map(index => ({
    number: shape.startRow + index + 1,
    cells: indexes.map(column => {
      const value = typedValue(rawCell(config.name, index, column), matchedTypes, column);
      const display = displayCell(config.name, index, column);
      return value == null ? null : [value, display?.[1] ?? String(value)];
    }),
  }));
  return { count: matchCount, offset: start, columns: indexes, rows };
}

function ensureQueryCurrent() {
  if (!matchConfig) throw Error('请先刷新筛选结果。');
  return matchConfig;
}

function quality({ column }) {
  const config = ensureQueryCurrent();
  const counts = new Map();
  let missing = 0;
  for (const row of matchedRows) {
    const value = rawCell(config.name, row, column);
    if (value == null || String(value).trim() === '') { missing++; continue; }
    const key = value instanceof Date ? value.getTime() : String(value);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let duplicateRows = 0;
  let uniqueRows = 0;
  for (const count of counts.values()) {
    if (count > 1) duplicateRows += count;
    else uniqueRows++;
  }
  return { count: matchedRows.length, missing, distinct: counts.size, duplicateRows, uniqueRows };
}

function report({ columns }) {
  const config = ensureQueryCurrent();
  if (matchedRows.length > MAX_REPORT_ROWS) throw Error('当前筛选结果超过报告上限 100,000 行，请缩小筛选范围。');
  return matchedRows.map(row => columns.map(column => typedValue(rawCell(config.name, row, column), config.types, column)));
}

function buildExport({ name, format, scope = 'source', firstHeader, types }) {
  if (!['xlsx', 'xls', 'csv'].includes(format)) throw Error('请选择导出格式。');
  if (scope !== 'source' && scope !== 'matched') throw Error('请选择导出范围。');
  const config = scope === 'matched' ? ensureQueryCurrent() : null;
  const includeHeader = config?.firstHeader ?? firstHeader ?? true;
  const exportTypes = types ?? config?.types ?? {};
  const sourceName = config?.name ?? name;
  if (!sheetNames().includes(sourceName)) throw Error('请先打开工作表。');

  const asCsv = format === 'csv';
  const names = asCsv || config ? [sourceName] : sheetNames();
  const output = XLSX.utils.book_new();
  let escaped = 0;
  let count = 0;

  function csvSafe(value) {
    if (asCsv && typeof value === 'string' && /^\s*[=+\-@]/u.test(value) && !DECIMAL.test(value.trim())) {
      escaped++;
      return "'" + value;
    }
    return value;
  }

  function copyCell(cell) {
    if (!cell || cell.v == null || cell.t === 'z') return;
    const result = { t: cell.t, v: csvSafe(cell.v) };
    if (cell.z != null) result.z = cell.z;
    return result;
  }

  function copyCsvRow(row, isHeader) {
    return row.map((value, column) => {
      const data = asCsv || isHeader ? value : typedValue(value, exportTypes, column);
      return { t: typeof data === 'number' ? 'n' : 's', v: csvSafe(data) };
    });
  }

  for (const sheetName of names) {
    const shape = getSheetShape(sheetName);
    const hasHeader = includeHeader && shape.totalRows > 0;
    const height = config ? matchedRows.length + Number(hasHeader) : shape.totalRows;
    const width = shape.totalColumns;
    const rowEnd = config ? height : shape.startRow + height;
    const columnEnd = config ? width : shape.startColumn + width;
    if (format === 'xls' && (rowEnd > 65536 || columnEnd > 256)) {
      throw Error('工作表“' + sheetName + '”超过 XLS 的 65,536 行或 256 列上限。请选择 XLSX。');
    }
    if (format === 'xlsx' && (rowEnd > 1048576 || columnEnd > 16384)) {
      throw Error('工作表“' + sheetName + '”超过 XLSX 的行列上限。请缩小筛选范围。');
    }
    if (asCsv && height * width > MAX_CSV_EXPORT_CELLS) {
      throw Error('CSV 导出超过 500 万个单元格，请缩小筛选范围。');
    }

    const sheet = {};
    if (config) {
      const original = csvRows ?? worksheet(sheetName)['!data'];
      const copyRow = csvRows
        ? (index, header = false) => copyCsvRow(original[index], header)
        : index => original?.[shape.startRow + index]?.slice(shape.startColumn, shape.startColumn + width).map(copyCell);
      const rows = matchedRows.map(index => copyRow(index));
      if (hasHeader) rows.unshift(copyRow(0, true));
      sheet['!data'] = rows;
    } else if (csvRows) {
      sheet['!data'] = csvRows.map((row, index) => copyCsvRow(row, hasHeader && index === 0));
    } else {
      sheet['!data'] = worksheet(sheetName)['!data']?.map(row => row?.map(copyCell)) ?? [];
    }
    if (height && width) {
      sheet['!ref'] = XLSX.utils.encode_range({
        s: { r: config ? 0 : shape.startRow, c: config ? 0 : shape.startColumn },
        e: { r: rowEnd - 1, c: columnEnd - 1 },
      });
    }
    XLSX.utils.book_append_sheet(output, sheet, sheetName);
    count += config ? matchedRows.length : height;
  }

  if (asCsv) {
    const text = XLSX.utils.sheet_to_csv(output.Sheets[sourceName], { rawNumbers: true });
    return { bytes: new TextEncoder().encode('\uFEFF' + text).buffer, escaped, count };
  }
  return { bytes: XLSX.write(output, { type: 'array', bookType: format }), escaped, count };
}

self.onmessage = async ({ data: { id, action, payload = {} } }) => {
  try {
    const result = action === 'open' ? await openFile(payload)
      : action === 'preview' ? previewSheet(payload.name)
          : action === 'query' ? query(payload)
            : action === 'page' ? page(payload)
          : action === 'quality' ? quality(payload)
            : action === 'report' ? report(payload)
              : action === 'export' ? buildExport(payload)
                : (() => { throw Error('未知的工作簿操作。'); })();
    // 转移导出缓冲区的所有权，避免把大文件再复制一份给页面。
    self.postMessage({ id, result }, result?.bytes instanceof ArrayBuffer ? [result.bytes] : []);
  } catch (error) {
    self.postMessage({ id, error: error.message || String(error), code: error.code });
  }
};
