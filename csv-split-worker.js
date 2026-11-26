/* Offline CSV splitter. Runs as a classic dedicated worker. */
importScripts('csv-reader.js');

const MAX_INPUT_BYTES = 2 * 1024 ** 3;
const WRITE_BUFFER_BYTES = 512 * 1024;
const encoder = new TextEncoder();

let activeController = null;

self.onmessage = (event) => {
  const message = event.data || {};
  if (message.type === 'cancel') {
    activeController?.abort();
    return;
  }
  if (message.type !== 'split') return;
  if (activeController) {
    self.postMessage({ type: 'error', message: '拆分任务正在进行。', folderName: '', parts: 0, rows: 0, cancelled: false });
    return;
  }
  const controller = new AbortController();
  activeController = controller;
  splitCsv(message, controller.signal)
    .catch((error) => {
      const state = error.splitState || {};
      const cancelled = error.name === 'AbortError' || controller.signal.aborted;
      self.postMessage({
        type: 'error',
        message: cancelled ? '拆分已取消。' : (error.message || 'CSV 拆分失败。'),
        folderName: state.folderName || '',
        parts: state.parts || 0,
        rows: state.rows || 0,
        cancelled,
      });
    })
    .finally(() => { if (activeController === controller) activeController = null; });
};

function abortError() {
  return new DOMException('拆分已取消。', 'AbortError');
}

function safeBaseName(name) {
  const base = String(name || 'CSV').replace(/\.[^.]*$/, '');
  return base.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 64) || 'CSV';
}

async function createUniqueFolder(parent, base) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const random = new Uint32Array(2);
  crypto.getRandomValues(random);
  const nonce = `${random[0].toString(16)}${random[1].toString(16)}`;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const suffix = attempt ? `-${attempt + 1}` : '';
    const name = `Sheetview-${base}-${stamp}-${nonce}${suffix}`;
    try {
      await parent.getDirectoryHandle(name);
    } catch (error) {
      if (error.name !== 'NotFoundError') throw error;
      return { name, handle: await parent.getDirectoryHandle(name, { create: true }) };
    }
  }
  throw new Error('无法创建唯一的输出文件夹，请重试。');
}

function csvRecord(fields, delimiter) {
  return fields.map((value) => {
    const text = value == null ? '' : String(value);
    if (text.includes('"') || text.includes(delimiter) || /[\r\n]/.test(text)) {
      return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
  }).join(delimiter) + '\r\n';
}

async function splitCsv(options, signal) {
  const file = options.file;
  if (!file || typeof file.size !== 'number') throw new Error('没有收到可读取的 CSV 文件。');
  if (file.size > MAX_INPUT_BYTES) throw new Error('CSV 拆分上限为 2 GiB。');
  if (!options.directory || typeof options.directory.getDirectoryHandle !== 'function') throw new Error('请先选择输出文件夹。');

  const requestedMiB = Number(options.targetMiB ?? 50);
  if (!Number.isInteger(requestedMiB) || requestedMiB < 1 || requestedMiB * 1024 ** 2 > CSV_VIEW_MAX_BYTES) throw new Error('每份大小需为 1–100 MiB 的整数。');
  const targetBytes = requestedMiB * 1024 ** 2;
  const hasHeader = options.hasHeader !== false;
  const limitRows = options.limitRows === true;
  let output = null;
  const state = { folderName: '', parts: 0, rows: 0 };
  let current = null;
  let header = null;
  let delimiter = null;
  let partNumber = 0;
  let partsDataRows = 0;
  let partRecordCount = 0;
  let partFieldCount = 0;
  let buffered = [];
  let bufferedBytes = 0;
  let lastProgressAt = 0;
  let lastProgressStage = '';

  const progress = (stage, bytes, force = false) => {
    const now = Date.now();
    if (!force && stage === lastProgressStage && now - lastProgressAt < 200) return;
    lastProgressAt = now;
    lastProgressStage = stage;
    self.postMessage({
      type: 'progress', stage, bytes: Math.min(bytes || 0, file.size), totalBytes: file.size,
      parts: state.parts, rows: state.rows,
    });
  };

  const writeBytes = async (bytes) => {
    if (bytes.length) await current.writable.write(bytes);
  };

  const flush = async () => {
    if (!buffered.length) return;
    if (signal.aborted) throw abortError();
    const bytes = new Uint8Array(bufferedBytes);
    let offset = 0;
    for (const chunk of buffered) { bytes.set(chunk, offset); offset += chunk.length; }
    await writeBytes(bytes);
    buffered = [];
    bufferedBytes = 0;
  };

  const closePart = async () => {
    if (!current) return;
    await flush();
    if (signal.aborted) throw abortError();
    await current.writable.close();
    current = null;
    state.parts += 1;
    state.rows += partsDataRows;
  };

  const openPart = async () => {
    partNumber += 1;
    const name = `part-${String(partNumber).padStart(4, '0')}.csv`;
    const prefix = '\uFEFF' + (hasHeader && header ? csvRecord(header, delimiter) : '');
    const prefixData = encoder.encode(prefix);
    const prefixBytes = prefixData.byteLength;
    if (prefixBytes > targetBytes) throw new Error('表头本身已超过每份文件大小上限，无法拆分。');
    if (hasHeader && header && (header.length > CSV_MAX_COLUMNS || header.length > CSV_MAX_FIELDS)) {
      throw new Error('表头超出每份文件的 CSV 列数或字段数限制。');
    }
    if (!output) {
      output = await createUniqueFolder(options.directory, safeBaseName(file.name));
      state.folderName = output.name;
    }
    const handle = await output.handle.getFileHandle(name, { create: true });
    current = { name, writable: null, bytes: 0 };
    current.writable = await handle.createWritable();
    partsDataRows = 0;
    partRecordCount = 0;
    partFieldCount = 0;
    current.bytes += prefixBytes;
    partRecordCount += hasHeader && header ? 1 : 0;
    partFieldCount += hasHeader && header ? header.length : 0;
    buffered.push(prefixData);
    bufferedBytes += prefixBytes;
    if (bufferedBytes >= WRITE_BUFFER_BYTES) await flush();
  };

  const addRecord = async (row, isHeader) => {
    if (signal.aborted) throw abortError();
    if (isHeader) {
      header = row;
      return;
    }
    const recordData = encoder.encode(csvRecord(row, delimiter));
    const recordBytes = recordData.byteLength;
    const partRowsLimitReached = limitRows && partsDataRows >= 100_000;
    const parserLimitReached = current && (
      partRecordCount + 1 > CSV_MAX_ROWS ||
      partFieldCount + row.length > CSV_MAX_FIELDS ||
      row.length > CSV_MAX_COLUMNS
    );
    if (current && (partRowsLimitReached || parserLimitReached || current.bytes + recordBytes > targetBytes)) {
      await closePart();
    }
    if (!current) await openPart();
    if (partRecordCount + 1 > CSV_MAX_ROWS || partFieldCount + row.length > CSV_MAX_FIELDS || row.length > CSV_MAX_COLUMNS) {
      throw new Error('单条记录超出分片的 CSV 行数、字段数或列数限制。');
    }
    if (current.bytes + recordBytes > targetBytes) throw new Error('单条记录加上表头后超过每份大小上限，无法拆分。');
    current.bytes += recordBytes;
    partRecordCount += 1;
    partFieldCount += row.length;
    partsDataRows += 1;
    if (recordBytes >= WRITE_BUFFER_BYTES) {
      await flush();
      await writeBytes(recordData);
    } else {
      buffered.push(recordData);
      bufferedBytes += recordBytes;
      if (bufferedBytes >= WRITE_BUFFER_BYTES) await flush();
    }
  };

  try {
    progress('encoding', 0, true);
    await scanCsv(file, {
      encoding: options.encoding,
      delimiter: options.delimiter,
      maxBytes: MAX_INPUT_BYTES,
      signal,
      onBatch: async (rows, meta) => {
        if (signal.aborted) throw abortError();
        if (delimiter == null) delimiter = meta.delimiter || ',';
        for (const row of rows) {
          await addRecord(row, hasHeader && header == null);
        }
        progress('writing', meta.readBytes);
      },
      onProgress: (info) => progress(info.stage === 'encoding' ? 'encoding' : 'writing', info.readBytes),
    });

    // A header-only file is useful and must still produce one part.
    if (hasHeader && header && !current) await openPart();
    await closePart();
    progress('complete', file.size, true);
    self.postMessage({ type: 'done', folderName: state.folderName, parts: state.parts, rows: state.rows });
  } catch (error) {
    if (current) {
      try { await current.writable?.abort(); } catch (_) { /* already closed or aborted */ }
      try { await output?.handle.removeEntry(current.name); } catch (_) { /* only remove the incomplete part */ }
      current = null;
    }
    if (output && !state.parts) {
      try {
        await options.directory.removeEntry(output.name);
        state.folderName = '';
      } catch (_) { /* keep the folder if it could not be removed */ }
    }
    error.splitState = state;
    throw error;
  }
}
