const assert = require('node:assert/strict');

async function main() {
  const stats = await import('../report-stats.js');
  assert.equal(stats.numeric('0012'), false);
  assert.equal(stats.numeric('12.5'), true);
  assert.equal(stats.kind(['', '2024-02-29']), 'date');
  assert.equal(stats.dateValue('2023-02-29'), Number.NaN);
  assert.equal(stats.dateValue('2024-02-29'), Date.UTC(2024, 1, 29));
  assert.equal(stats.dateValue('2024-13-01'), Number.NaN);

  const summary = stats.numericSummary(Array.from({ length: 20 }, (_, i) => i + 1));
  assert.deepEqual([summary.count, summary.dataMin, summary.dataMax, summary.median, summary.q1, summary.q3, summary.p95], [20, 1, 20, 10.5, 5.75, 15.25, 19.05]);
  assert.equal(summary.sd, Math.sqrt(35));
  const outlier = stats.numericSummary([1, 2, 3, 4, 5, 100]);
  assert.equal(outlier.dataMax, 100);
  assert.equal(outlier.max, 100);
  assert.equal(outlier.whiskerMax, 5);
  const chart = stats.histogram(Array.from({ length: 5000 }, (_, i) => i), stats.numericSummary(Array.from({ length: 5000 }, (_, i) => i)));
  assert.ok(chart.counts.length <= 50);
  assert.equal(chart.counts.reduce((sum, count) => sum + count, 0), 5000);
  assert.deepEqual(stats.histogram([7, 7, 7]).counts, [3]);

  const cleaned = stats.validRows([[1, 'a'], ['', 'b'], ['bad', 'c'], ['bad', ''] ], ['number', 'category']);
  assert.deepEqual(cleaned.rows, [[1, 'a']]);
  assert.deepEqual([cleaned.missing, cleaned.invalid], [2, 1]);
  const dated = stats.validRows([['2024-01-02', 3]], ['date', 'number']);
  assert.equal(dated.rows[0][0], Date.UTC(2024, 0, 2));

  const line = stats.fitLine([[1, 3], [2, 5], [3, 7]]);
  assert.ok(Math.abs(line.r - 1) < 1e-12 && Math.abs(line.slope - 2) < 1e-12 && Math.abs(line.intercept - 1) < 1e-12);
  assert.deepEqual([line.minX, line.maxX], [1, 3]);
  assert.equal(stats.fitLine([[1, 2], [1, 3]]), null);
  const grouped = stats.groupedSummary([[2, 'b'], [4, 'a'], [6, 'b']], 1);
  assert.deepEqual(grouped.map(group => [group.name, group.stats.count, group.stats.mean]), [['b', 2, 4], ['a', 1, 4]]);
  const daily = stats.timeSummary([[Date.UTC(2024, 0, 2), 10], [Date.UTC(2024, 0, 2, 23), 20], [Date.UTC(2024, 0, 4), 30]], 0);
  assert.deepEqual(daily.map(day => [day.date, day.stats.count, day.stats.median]), [['2024-01-02', 2, 15], ['2024-01-04', 1, 30]]);
  const weekly = stats.timeSummary([[Date.UTC(2024, 0, 7), 1], [Date.UTC(2024, 0, 8), 2]], 0, 'week');
  assert.deepEqual(weekly.map(week => week.date), ['2024-01-01', '2024-01-08']);

  console.log('report statistics smoke passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
