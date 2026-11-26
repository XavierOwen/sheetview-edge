const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

export const isPresent = value => value != null && (typeof value !== 'string' || value.trim() !== '');

export function numeric(value) {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (!DECIMAL.test(text) || /^[+-]?0\d+$/.test(text)) return false;
  const digits = text.split(/[eE]/)[0].replace(/[^0-9]/g, '').replace(/^0+|0+$/g, '');
  const parsed = Number(text);
  return digits.length <= 15 && Number.isFinite(parsed) && (parsed !== 0 || !digits);
}

export function dateValue(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : NaN;
  if (typeof value !== 'string') return NaN;
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(value.trim());
  if (!match) return NaN;
  const [, ys, ms, ds, hs = '0', mins = '0', ss = '0', fraction = '0', zone = 'Z'] = match;
  const year = Number(ys), month = Number(ms), day = Number(ds), hour = Number(hs), minute = Number(mins), second = Number(ss);
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return NaN;
  const date = new Date(0);
  date.setUTCHours(hour, minute, second, Number(fraction.padEnd(3, '0')));
  date.setUTCFullYear(year, month - 1, day);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return NaN;
  if (zone !== 'Z') {
    const offset = /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
    if (offset) {
      const hours = Number(offset[2]), minutes = Number(offset[3]);
      if (hours > 23 || minutes > 59) return NaN;
      const delta = (hours * 60 + minutes) * 60_000 * (offset[1] === '+' ? 1 : -1);
      return date.getTime() - delta;
    }
  }
  return date.getTime();
}

export function kind(values) {
  const present = values.filter(isPresent);
  if (present.length && present.every(numeric)) return 'number';
  if (present.length && present.every(value => Number.isFinite(dateValue(value)))) return 'date';
  return 'category';
}

const quantile = (sorted, p) => {
  const rank = (sorted.length - 1) * p, lo = Math.floor(rank), fraction = rank - lo;
  return sorted[lo] * (1 - fraction) + sorted[Math.min(lo + 1, sorted.length - 1)] * fraction;
};

export function numericSummary(numbers) {
  const sorted = numbers.filter(Number.isFinite).sort((a, b) => a - b);
  const count = sorted.length;
  if (!count) return { count: 0, min: NaN, max: NaN, mean: NaN, median: NaN, q1: NaN, q3: NaN, p95: NaN, sd: NaN, lowerFence: NaN, upperFence: NaN, dataMin: NaN, dataMax: NaN, whiskerMin: NaN, whiskerMax: NaN };
  const dataMin = sorted[0], dataMax = sorted[count - 1];
  const scale = Math.max(Math.abs(dataMin), Math.abs(dataMax));
  const normalized = scale ? sorted.map(n => n / scale) : sorted;
  const meanN = normalized.reduce((sum, n) => sum + n / count, 0);
  let sumSquares = 0, runningMean = 0;
  for (let i = 0; i < count; i++) {
    const delta = normalized[i] - runningMean;
    runningMean += delta / (i + 1);
    sumSquares += delta * (normalized[i] - runningMean);
  }
  const medianN = quantile(normalized, .5), q1N = quantile(normalized, .25), q3N = quantile(normalized, .75), p95N = quantile(normalized, .95);
  const spread = q3N - q1N;
  const lowerFenceN = q1N - 1.5 * spread, upperFenceN = q3N + 1.5 * spread;
  let low = 0, high = count - 1;
  while (low < count - 1 && normalized[low] < lowerFenceN) low++;
  while (high > 0 && normalized[high] > upperFenceN) high--;
  const unscale = value => scale ? value * scale : value;
  return {
    count, min: dataMin, max: dataMax, dataMin, dataMax,
    mean: unscale(meanN), median: unscale(medianN), q1: unscale(q1N), q3: unscale(q3N), p95: unscale(p95N),
    sd: count > 1 ? unscale(Math.sqrt(sumSquares / (count - 1))) : NaN,
    lowerFence: unscale(lowerFenceN), upperFence: unscale(upperFenceN),
    whiskerMin: unscale(normalized[low]), whiskerMax: unscale(normalized[high])
  };
}

export function histogram(numbers, stats = numericSummary(numbers)) {
  const values = numbers.filter(Number.isFinite);
  if (!values.length) return { centers: [], widths: [], counts: [] };
  const min = stats.dataMin, max = stats.dataMax;
  if (min === max) return { centers: [min], widths: [Math.max(1, Math.abs(min) * 0.02)], counts: [values.length] };
  const scale = Math.max(Math.abs(min), Math.abs(max)), minN = min / scale, maxN = max / scale;
  const rangeN = maxN - minN, iqrN = stats.q3 / scale - stats.q1 / scale;
  const fdWidth = 2 * iqrN / Math.cbrt(values.length);
  const bins = Math.max(1, Math.min(50, fdWidth > 0 ? Math.ceil(rangeN / fdWidth) : Math.ceil(Math.sqrt(values.length))));
  const widthN = rangeN / bins, counts = Array(bins).fill(0);
  for (const value of values) counts[Math.min(bins - 1, Math.floor((value / scale - minN) / widthN))]++;
  return { centers: counts.map((_, i) => (minN + (i + .5) * widthN) * scale), widths: counts.map(() => widthN * scale), counts };
}

export function validRows(rows, types) {
  const valid = [];
  let missing = 0, invalid = 0;
  for (const row of rows) {
    const normalized = row.slice();
    let absent = false, malformed = false;
    for (let i = 0; i < types.length; i++) {
      const value = row[i];
      if (!isPresent(value)) { absent = true; continue; }
      if (types[i] === 'number') {
        if (!numeric(value)) malformed = true;
        else normalized[i] = Number(value);
      } else if (types[i] === 'date') {
        const time = dateValue(value);
        if (!Number.isFinite(time)) malformed = true;
        else normalized[i] = time;
      }
    }
    if (absent) missing++;
    else if (malformed) invalid++;
    else valid.push(normalized);
  }
  return { rows: valid, missing, invalid };
}

export function fitLine(pairs) {
  const valid = pairs.filter(pair => pair.length >= 2 && Number.isFinite(pair[0]) && Number.isFinite(pair[1]));
  if (valid.length < 2) return null;
  let xScale = 0, yScale = 0, minX = Infinity, maxX = -Infinity;
  for (const [x, y] of valid) { xScale = Math.max(xScale, Math.abs(x)); yScale = Math.max(yScale, Math.abs(y)); minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
  const xs = valid.map(pair => xScale ? pair[0] / xScale : pair[0]);
  const ys = valid.map(pair => yScale ? pair[1] / yScale : pair[1]);
  const mx = xs.reduce((sum, x) => sum + x / xs.length, 0), my = ys.reduce((sum, y) => sum + y / ys.length, 0);
  let xx = 0, yy = 0, xy = 0;
  for (let i = 0; i < xs.length; i++) { const dx = xs[i] - mx, dy = ys[i] - my; xx += dx * dx; yy += dy * dy; xy += dx * dy; }
  if (!xx) return null;
  const normalizedSlope = xy / xx;
  const slope = yScale && xScale ? normalizedSlope * (yScale / xScale) : xScale ? 0 : NaN;
  const intercept = my * yScale - slope * mx * xScale;
  if (!Number.isFinite(slope) || !Number.isFinite(intercept)) return null;
  return { r: yy ? xy / Math.sqrt(xx * yy) : null, slope, intercept, minX, maxX };
}

export function groupedSummary(pairs, categoryIndex) {
  const numericIndex = categoryIndex === 0 ? 1 : 0, groups = new Map();
  for (const pair of pairs) {
    const value = pair[numericIndex], category = pair[categoryIndex];
    if (!Number.isFinite(value)) continue;
    const name = String(category);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(value);
  }
  return [...groups].map(([name, values]) => ({ name, stats: numericSummary(values) })).sort((a, b) => b.stats.count - a.stats.count || a.name.localeCompare(b.name));
}

export function timeSummary(pairs, dateIndex, period = 'day') {
  const groups = new Map(), valueIndex = dateIndex === 0 ? 1 : 0;
  for (const pair of pairs) {
    const time = pair[dateIndex], value = pair[valueIndex];
    if (!Number.isFinite(time) || !Number.isFinite(value)) continue;
    const date = new Date(time);
    if (period === 'week') date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    const key = `${date.getUTCFullYear().toString().padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(value);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([date, values]) => ({ date, stats: numericSummary(values) }));
}
