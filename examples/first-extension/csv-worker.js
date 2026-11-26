function parseCsv(text) {
  // shortcut: only unquoted, comma-delimited cells. Use a real parser for general CSV.
  if (text.includes('"')) throw Error('教学示例只支持不带双引号的 CSV。');

  const lines = text.split(/\r\n|\n|\r/);
  if (lines[lines.length - 1] === '') lines.pop();
  const [header, ...body] = lines;
  if (!header?.trim()) throw Error('CSV 缺少表头。');
  const headers = header.split(',');
  const rows = body.map(line => line.split(','));
  if (rows.some(row => row.length !== headers.length)) throw Error('CSV 各记录的列数须与表头相同。');
  return { headers, rows };
}

self.addEventListener('message', async ({ data: file }) => {
  try {
    const text = await file.text();
    self.postMessage(parseCsv(text));
  } catch (error) {
    self.postMessage({ error: error.message });
  }
});
