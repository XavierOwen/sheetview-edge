import {
  dateValue, fitLine, groupedSummary, histogram, isPresent, kind, numeric,
  numericSummary, timeSummary, validRows,
} from './report-stats.js';

const MAX_POINTS = 5000;
const fmt = value => Number.isFinite(value) ? new Intl.NumberFormat(undefined, { maximumSignificantDigits: 5 }).format(value) : '—';
const safeText = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
// 散点图限制绘制点数，统计函数仍接收全部有效数据。
const sampled = rows => rows.length <= MAX_POINTS ? rows : Array.from({ length: MAX_POINTS }, (_, i) => rows[Math.floor(i * (rows.length - 1) / (MAX_POINTS - 1))]);
const axis = title => ({ title: { text: safeText(title), standoff: 12 }, automargin: true });
const plotConfig = { responsive: true, displaylogo: false, scrollZoom: true };
const dateLabel = iso => new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', dateStyle: 'medium' }).format(new Date(iso));

function themeColors() {
  const style = getComputedStyle(document.documentElement);
  return { ink: style.getPropertyValue('--ink').trim() || '#263238', surface: style.getPropertyValue('--surface').trim() || '#fff', accent: style.getPropertyValue('--accent').trim() || '#167d69' };
}

function emptyNote(plot, message) {
  Plotly.purge(plot);
  plot.replaceChildren();
  const note = document.createElement('p'); note.className = 'report-chart-note'; note.textContent = message; plot.append(note);
}

function columnSummary(name, values, type) {
  const el = document.createElement('article'); el.className = 'report-stats';
  const title = document.createElement('h3'); title.textContent = name; el.append(title);
  const list = document.createElement('dl');
  const add = (key, value) => { const dt = document.createElement('dt'); dt.textContent = key; const dd = document.createElement('dd'); dd.textContent = value; list.append(dt, dd); };
  const missing = values.filter(value => !isPresent(value)).length;
  const valid = type === 'number' ? values.filter(numeric).map(Number) : type === 'date' ? values.filter(value => Number.isFinite(dateValue(value))).map(dateValue) : values.filter(isPresent);
  add('有效值', fmt(valid.length)); add('缺失值', fmt(missing)); add('类型不符', fmt(values.length - missing - valid.length));
  if (type === 'number') {
    if (valid.length) {
      const s = numericSummary(valid);
      add('均值', fmt(s.mean)); add('中位数', fmt(s.median)); add('标准差', fmt(s.sd));
      add('最小值 / 最大值', `${fmt(s.dataMin)} / ${fmt(s.dataMax)}`);
      add('Q1 / Q3', `${fmt(s.q1)} / ${fmt(s.q3)}`); add('P95', fmt(s.p95));
    }
  } else if (type === 'date') {
    if (valid.length) { const min = valid.reduce((a, b) => Math.min(a, b), Infinity), max = valid.reduce((a, b) => Math.max(a, b), -Infinity); add('最早', dateLabel(new Date(min).toISOString())); add('最晚', dateLabel(new Date(max).toISOString())); }
  } else {
    const counts = new Map(); valid.forEach(value => counts.set(String(value), (counts.get(String(value)) || 0) + 1));
    add('类别数', fmt(counts.size));
    [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5).forEach(([label, count]) => add(label, fmt(count)));
  }
  el.append(list); return el;
}

function groupTable(container, groups, omitted = 0) {
  container.replaceChildren();
  if (!groups.length) return;
  const table = document.createElement('table'); table.className = 'report-group-summary';
  const head = document.createElement('thead'); const hr = document.createElement('tr');
  ['类别', 'n', '中位数', 'Q1', 'Q3'].forEach(label => { const th = document.createElement('th'); th.textContent = label; hr.append(th); }); head.append(hr); table.append(head);
  const body = document.createElement('tbody');
  groups.forEach(group => { const row = document.createElement('tr'); [group.name, fmt(group.stats.count), fmt(group.stats.median), fmt(group.stats.q1), fmt(group.stats.q3)].forEach(value => { const td = document.createElement('td'); td.textContent = value; row.append(td); }); body.append(row); });
  table.append(body); container.append(table);
  if (omitted) note(container.parentElement, `图表展示前 ${groups.length} 组，另有 ${fmt(omitted)} 组未绘制。`);
}

function commonLayout(legend = false, width) {
  const theme = themeColors();
  return { autosize: !width, ...(width ? { width } : {}), margin: { t: 24, r: 24, b: 66, l: 72 }, paper_bgcolor: theme.surface, plot_bgcolor: theme.surface, font: { color: theme.ink, size: 13 }, showlegend: legend, legend: { orientation: 'h', y: -0.22 }, hoverlabel: { namelength: -1 } };
}

function validCaption(rows, types, checked = validRows(rows, types), sampledCount = checked.rows.length) {
  const sample = checked.rows.length > sampledCount ? ` · 绘图抽样 ${fmt(sampledCount)} 点` : '';
  return `有效配对 ${fmt(checked.rows.length)} · 缺失 ${fmt(checked.missing)} · 类型不符 ${fmt(checked.invalid)}${sample}；统计基于全部有效数据。`;
}

function numericBox(stats, name) {
  return { type: 'box', name: safeText(name), q1: [stats.q1], median: [stats.median], q3: [stats.q3], lowerfence: [stats.whiskerMin], upperfence: [stats.whiskerMax], boxpoints: false, hovertemplate: `${safeText(name)}<br>Q1 %{q1}<br>中位数 %{median}<br>Q3 %{q3}<extra></extra>` };
}

function categoryBars(values, name, mode) {
  const counts = new Map(); values.filter(isPresent).forEach(value => { const key = String(value); counts.set(key, (counts.get(key) || 0) + 1); });
  const ranked = [...counts].sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return { traces: [], layout: commonLayout(false), caption: '没有可用的非空类别。' };
  const top = ranked.slice(0, 10); const other = ranked.slice(10);
  const items = other.length ? [...top, [`其他（${fmt(other.length)} 类）`, other.reduce((sum, [, count]) => sum + count, 0)]] : top;
  const labels = items.map(([label]) => safeText(label).match(/.{1,18}/gu)?.join('<br>') || ''); const fullLabels = items.map(([label]) => safeText(label)); const countsForChart = items.map(([, count]) => count);
  const traces = mode === 'pie'
    ? [{ type: 'pie', labels: fullLabels, values: countsForChart, textinfo: 'label+value', textposition: 'auto', sort: false, showlegend: false, hovertemplate: '%{label}<br>%{value} 行<br>%{percent}<extra></extra>' }]
    : [{ type: 'bar', orientation: 'h', x: countsForChart, y: labels, customdata: fullLabels, text: countsForChart.map(fmt), textposition: 'outside', cliponaxis: false, marker: { color: themeColors().accent }, hovertemplate: '%{customdata}<br>%{x} 行<extra></extra>' }];
  const layout = commonLayout(false);
  if (mode !== 'pie') { layout.margin.l = 24; layout.margin.r = 90; layout.yaxis = { automargin: true, autorange: 'reversed', tickfont: { size: 12 } }; layout.xaxis = { title: '记录数', rangemode: 'tozero' }; }
  return { traces, layout, caption: `共 ${fmt(ranked.length)} 类；${fmt(ranked.reduce((sum, [, count]) => sum + count, 0))} 条非空记录。${other.length ? ` 图表合并其余 ${fmt(other.length)} 类。` : ''}` };
}

function histogramChart(values, name) {
  const stats = numericSummary(values); const bins = histogram(values, stats);
  return { traces: [{ type: 'bar', x: bins.centers, y: bins.counts, width: bins.widths, marker: { color: themeColors().accent }, customdata: bins.centers.map((center, i) => [center - bins.widths[i] / 2, center + bins.widths[i] / 2]), hovertemplate: '%{customdata[0]:.5g} – %{customdata[1]:.5g}<br>%{y} 个值<extra></extra>' }], layout: commonLayout(false), caption: `${safeText(name)}：完整有效数据 ${fmt(stats.count)} 个，${fmt(bins.counts.length)} 个数值区间。` };
}

function tableForGroups(allGroups) {
  const visible = allGroups.slice(0, 30);
  return { visible, omitted: Math.max(0, allGroups.length - visible.length) };
}

export async function renderReport(container, columns, rows, initialTypes = []) {
  cleanupReport(container);
  container.replaceChildren();
  const values = columns.map((_, i) => rows.map(row => row[i]));
  const types = values.map((column, i) => initialTypes[i] || kind(column));
  const heading = document.createElement('h2'); heading.textContent = '数据分析'; container.append(heading);
  const meta = document.createElement('p'); meta.className = 'report-summary'; meta.textContent = `${fmt(rows.length)} 行 · ${columns.length} 列`; container.append(meta);
  const stats = document.createElement('div'); stats.className = 'report-summary';
  const refreshStats = () => { stats.replaceChildren(...values.map((column, i) => columnSummary(columns[i], column, types[i]))); };
  refreshStats(); container.append(stats);
  const controls = document.createElement('div'); controls.className = 'report-controls';
  const modeSelect = document.createElement('select'); modeSelect.setAttribute('aria-label', '图表类型'); controls.append(modeSelect);
  columns.forEach((name, i) => {
    const label = document.createElement('label'); label.append(document.createTextNode(`${name} 类型 `));
    const select = document.createElement('select'); select.setAttribute('aria-label', `${name} 类型`);
    [['number', '数值'], ['category', '类别'], ['date', '日期']].forEach(([value, text]) => { const option = document.createElement('option'); option.value = value; option.textContent = text; select.append(option); });
    select.value = types[i]; select.addEventListener('change', () => { types[i] = select.value; refreshStats(); refreshModes(); queueDraw(); }); label.append(select); controls.append(label);
  });
  const trendLabel = document.createElement('label'); const trend = document.createElement('input'); trend.type = 'checkbox'; trendLabel.append(trend, document.createTextNode(' 显示趋势线'));
  const period = document.createElement('select'); period.setAttribute('aria-label', '走势时间粒度'); [['day', '按日'], ['week', '按周']].forEach(([value, text]) => { const option = document.createElement('option'); option.value = value; option.textContent = text; period.append(option); });
  const legendLabel = document.createElement('label'); const legend = document.createElement('input'); legend.type = 'checkbox'; legend.checked = true; legendLabel.append(legend, document.createTextNode(' 显示图例'));
  const chart = document.createElement('section'); chart.className = 'report-chart';
  const plot = document.createElement('div'); plot.className = 'report-plot'; plot.style.minHeight = '360px';
  const groupOutput = document.createElement('div'); groupOutput.className = 'report-group-summary';
  const caption = document.createElement('p'); caption.className = 'report-chart-note'; chart.append(plot, groupOutput, caption);
  const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { chart.classList.add('in-view'); observer.disconnect(); } }); observer.observe(chart);
  container.append(controls, chart);
  let drawQueue = Promise.resolve();

  function refreshModes() {
    const previous = modeSelect.value;
    let options = [];
    if (columns.length === 1) options = types[0] === 'number' ? [['histogram', '直方图'], ['box', '箱线图']] : [['bar', '频数条形图'], ['pie', '饼图']];
    else if (columns.length === 2 && types.includes('date') && types.includes('number')) options = [['trend', '走势分析']];
    else if (columns.length === 2 && types.every(type => type === 'number')) options = [['scatter', '散点图'], ['residual', '残差图']];
    else if (columns.length === 2) options = [['group', '分组箱线图']];
    else if (types.filter(type => type === 'number').length === 3) options = [['3d', '三维散点图'], ['projection', '二维投影（颜色表示第三列）']];
    else if (types.includes('number') && types.includes('category')) options = [['group', '分类散点图']];
    else if (types.includes('date') && types.includes('number')) options = [['trend', '走势分析']];
    else options = [['unsupported', '当前字段类型不支持']];
    modeSelect.replaceChildren(...options.map(([value, text]) => { const option = document.createElement('option'); option.value = value; option.textContent = text; return option; }));
    if (options.some(([value]) => value === previous)) modeSelect.value = previous;
    trendLabel.hidden = !(columns.length === 2 && types.every(type => type === 'number'));
    period.hidden = modeSelect.value !== 'trend' || !types.includes('date');
    legendLabel.hidden = !(types.includes('category') && columns.length > 1);
    if (!period.isConnected) controls.append(period);
    if (!trendLabel.hidden && !trendLabel.isConnected) controls.append(trendLabel);
    if (!legendLabel.hidden && !legendLabel.isConnected) controls.append(legendLabel);
    if (legendLabel.hidden) legend.checked = false;
  }

  async function draw() {
    refreshModes();
    const mode = modeSelect.value; let traces = []; let layout = commonLayout(false); let captionText = ''; let rowsForTypes = []; groupOutput.replaceChildren();
    const selected = rows.map(row => columns.map((_, i) => row[i]));
    if (columns.length === 1 && types[0] === 'number') {
      const values = selected.map(row => row[0]).filter(numeric).map(Number);
      if (!values.length) { captionText = `缺失 ${fmt(rows.filter(row => !isPresent(row[0])).length)} · 类型不符 ${fmt(rows.filter(row => isPresent(row[0]) && !numeric(row[0])).length)}。`; emptyNote(plot, '没有可用于数值分析的有效数据。'); caption.textContent = captionText; return; }
      if (mode === 'box') { const s = numericSummary(values); traces = [numericBox(s, columns[0])]; layout.yaxis = axis(columns[0]); layout.showlegend = false; captionText = `完整有效数据 ${fmt(s.count)} 个；须线范围 ${fmt(s.whiskerMin)} – ${fmt(s.whiskerMax)}（1.5×IQR 内的最远值）。`; }
      else { ({ traces, layout, caption: captionText } = histogramChart(values, columns[0])); layout.xaxis = axis(columns[0]); layout.yaxis = axis('记录数'); }
      captionText += ` 缺失 ${fmt(rows.filter(row => !isPresent(row[0])).length)} · 类型不符 ${fmt(rows.filter(row => isPresent(row[0]) && !numeric(row[0])).length)}。`;
    } else if (columns.length === 1) {
      ({ traces, layout, caption: captionText } = categoryBars(selected.map(row => row[0]), columns[0], mode));
      layout.xaxis = axis('记录数');
    } else if (columns.length === 2 && types.every(type => type === 'number')) {
      rowsForTypes = validRows(selected, types).rows; const pairs = rowsForTypes.map(row => [row[0], row[1]]); const line = fitLine(pairs);
      if (!pairs.length || (mode === 'residual' && !line)) { emptyNote(plot, '残差图至少需要 2 组有效配对，且两列都不能是常量。'); caption.textContent = validCaption(selected, types); return; }
      const points = sampled(pairs); const count = pairs.length;
      if (mode === 'residual') {
        const fitY = pair => line.slope * pair[0] + line.intercept;
        traces = [{ type: 'scatter', mode: 'markers', name: '残差', x: points.map(fitY), y: points.map(pair => pair[1] - fitY(pair)), marker: { color: themeColors().accent }, hovertemplate: '拟合值 %{x:.5g}<br>残差 %{y:.5g}<extra></extra>' }, { type: 'scatter', mode: 'lines', name: '零线', x: [line.slope * line.minX + line.intercept, line.slope * line.maxX + line.intercept], y: [0, 0], hoverinfo: 'skip', line: { color: '#777', dash: 'dash' } }];
        layout.xaxis = axis('拟合值'); layout.yaxis = axis('残差'); layout.showlegend = false;
        captionText = `有效配对 ${fmt(count)} · Pearson 线性相关 r = ${fmt(line.r)}。残差随拟合值逐渐变宽时，可能提示异方差；请结合背景判断。`;
      } else {
        traces = [{ type: 'scatter', mode: 'markers', name: '数据', x: points.map(pair => pair[0]), y: points.map(pair => pair[1]), marker: { color: themeColors().accent, opacity: .68 }, hovertemplate: `${safeText(columns[0])} %{x:.5g}<br>${safeText(columns[1])} %{y:.5g}<extra></extra>` }];
        if (trend.checked && line) traces.push({ type: 'scatter', mode: 'lines', name: '线性拟合', x: [line.minX, line.maxX], y: [line.slope * line.minX + line.intercept, line.slope * line.maxX + line.intercept], line: { color: '#d06b42' }, hoverinfo: 'skip' });
        layout.xaxis = axis(columns[0]); layout.yaxis = axis(columns[1]); layout.showlegend = trend.checked;
        captionText = `有效配对 ${fmt(count)} · Pearson 线性相关 r = ${fmt(line?.r)}；r 描述线性关联，不代表因果关系。`;
      }
      if (points.length < count) captionText += ` 绘图抽样 ${fmt(points.length)} 点，统计使用全部配对。`;
      const checked = validRows(selected, types); captionText += ` 缺失 ${fmt(checked.missing)} · 类型不符 ${fmt(checked.invalid)}。`;
    } else if (columns.length === 2 && types.includes('date') && types.includes('number')) {
      const dateIndex = types.indexOf('date'); const numberIndex = 1 - dateIndex;
      const checked = validRows(selected, types); const normalized = checked.rows.map(row => [row[dateIndex], row[numberIndex]]);
      const summary = timeSummary(normalized, 0, period.value); const points = summary.map(item => [item.date, item.stats]);
      if (!points.length) { emptyNote(plot, '没有可用的日期与数值配对。'); caption.textContent = validCaption(selected, types); return; }
      traces = [{ type: 'scatter', mode: 'lines+markers', name: safeText(columns[numberIndex]), x: points.map(([date]) => date), y: points.map(([, s]) => s.median), customdata: points.map(([, s]) => [s.count, s.mean]), connectgaps: false, hovertemplate: '%{x}<br>中位数 %{y:.5g}<br>均值 %{customdata[1]:.5g}<br>n = %{customdata[0]}<extra></extra>' }];
      layout.xaxis = axis(columns[dateIndex]); layout.yaxis = axis(`${columns[numberIndex]} 中位数`); layout.showlegend = false;
      captionText = `${period.value === 'day' ? '按日' : '按周（UTC，周一开始）'}汇总；每点为该段中位数，n 为有效记录数。未出现日期不会补为 0。${validCaption(selected, types, checked)}`;
    } else if (columns.length === 2) {
      const categoryIndex = types.indexOf('category'); const numberIndex = 1 - categoryIndex;
      if (categoryIndex < 0 || types[numberIndex] !== 'number') { emptyNote(plot, '请选择一列类别和一列数值。'); caption.textContent = validCaption(selected, types); return; }
      const checked = validRows(selected, types); const pairs = checked.rows.map(row => [row[categoryIndex], row[numberIndex]]);
      const allGroups = groupedSummary(pairs, 0); const { visible, omitted } = tableForGroups(allGroups);
      if (!visible.length) { emptyNote(plot, '没有可用于分组统计的有效数据。'); caption.textContent = validCaption(selected, types); return; }
      traces = visible.map(group => numericBox(group.stats, group.name)); layout.yaxis = axis(columns[numberIndex]); layout.margin.l = 130; layout.showlegend = false;
      groupTable(groupOutput, visible, omitted);
      captionText = `按类别完整汇总；显示 ${fmt(visible.length)} 组${omitted ? `，其余 ${fmt(omitted)} 组见图表限制说明` : ''}。${validCaption(selected, types)}`;
    } else if (types.filter(type => type === 'number').length === 3) {
      const checked = validRows(selected, types); const points = sampled(checked.rows); const n = checked.rows.length;
      if (!points.length) { emptyNote(plot, '没有三列均有效的数值配对。'); caption.textContent = validCaption(selected, types); return; }
      if (mode === '3d') {
        traces = [{ type: 'scatter3d', mode: 'markers', x: points.map(row => row[0]), y: points.map(row => row[1]), z: points.map(row => row[2]), name: '数据', marker: { size: 3, color: themeColors().accent, opacity: .7 }, hovertemplate: `${safeText(columns[0])} %{x:.5g}<br>${safeText(columns[1])} %{y:.5g}<br>${safeText(columns[2])} %{z:.5g}<extra></extra>` }];
        layout.scene = { xaxis: { title: { text: safeText(columns[0]) } }, yaxis: { title: { text: safeText(columns[1]) } }, zaxis: { title: { text: safeText(columns[2]) } }, bgcolor: themeColors().surface };
      } else {
        traces = [{ type: 'scatter', mode: 'markers', x: points.map(row => row[0]), y: points.map(row => row[1]), marker: { color: points.map(row => row[2]), colorscale: 'Viridis', showscale: true, colorbar: { title: { text: safeText(columns[2]), side: 'top' }, thickness: 15 }, opacity: .75 }, customdata: points.map(row => row[2]), hovertemplate: `${safeText(columns[0])} %{x:.5g}<br>${safeText(columns[1])} %{y:.5g}<br>${safeText(columns[2])} %{customdata:.5g}<extra></extra>` }];
        layout.xaxis = axis(columns[0]); layout.yaxis = axis(columns[1]);
      }
      captionText = `有效三列数据 ${fmt(n)} 行 · 缺失 ${fmt(checked.missing)} · 类型不符 ${fmt(checked.invalid)}${points.length < n ? ` · 绘图抽样 ${fmt(points.length)} 点` : ''}。`;
    } else if (types.includes('number') && types.includes('category')) {
      const numberIndex = types.indexOf('number'); const categoryIndex = types.indexOf('category'); const dateIndex = types.indexOf('date');
      const xIndex = dateIndex >= 0 ? dateIndex : [0, 1, 2].find(i => i !== numberIndex && i !== categoryIndex);
      const checked = validRows(selected, types); const allGroups = groupedSummary(checked.rows.map(row => [row[categoryIndex], row[numberIndex]]), 0); const visibleNames = new Set(allGroups.slice(0, 12).map(group => group.name));
      const plotted = sampled(checked.rows); const groups = new Map(); plotted.forEach(row => { const name = String(row[categoryIndex]); if (!visibleNames.has(name)) return; if (!groups.has(name)) groups.set(name, { x: [], y: [] }); groups.get(name).x.push(dateIndex >= 0 ? new Date(row[xIndex]).toISOString() : row[xIndex]); groups.get(name).y.push(row[numberIndex]); });
      traces = [...groups].map(([name, group]) => ({ type: 'scatter', mode: 'markers', name: safeText(name), x: group.x, y: group.y, hovertemplate: `${safeText(columns[xIndex])} %{x}<br>${safeText(columns[numberIndex])} %{y:.5g}<extra>${safeText(name)}</extra>` }));
      layout.xaxis = axis(columns[xIndex]); layout.yaxis = axis(columns[numberIndex]); layout.showlegend = legend.checked;
      captionText = `有效三列数据 ${fmt(checked.rows.length)} 行；图表展示前 ${fmt(visibleNames.size)} 个类别。${validCaption(selected, types, checked, plotted.length)}`;
    } else {
      emptyNote(plot, '当前字段类型组合无法生成图表，请调整列类型。'); caption.textContent = validCaption(selected, types); return;
    }
    Plotly.purge(plot);
    caption.textContent = captionText;
    await Plotly.newPlot(plot, traces, layout, plotConfig);
  }

  const queueDraw = () => { drawQueue = drawQueue.then(draw); return drawQueue; };
  modeSelect.addEventListener('change', queueDraw); trend.addEventListener('change', queueDraw); period.addEventListener('change', queueDraw); legend.addEventListener('change', queueDraw);
  const themeObserver = new MutationObserver(() => {
    if (!plot.isConnected || !plot.data) return;
    const theme = themeColors();
    Plotly.relayout(plot, { paper_bgcolor: theme.surface, plot_bgcolor: theme.surface, 'font.color': theme.ink, 'scene.bgcolor': theme.surface });
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  container._reportCleanup = () => { observer.disconnect(); themeObserver.disconnect(); };
  refreshModes(); await queueDraw();
}

export async function getReportPrint(container) {
  const copy = container.cloneNode(true); copy.querySelectorAll('.report-controls').forEach(el => el.remove());
  const originalPlots = container.querySelectorAll('.report-plot'); const copiedPlots = copy.querySelectorAll('.report-plot');
  for (let i = 0; i < originalPlots.length; i++) {
    const original = originalPlots[i]; if (!original.data?.length) continue;
    const layout = { ...original.layout, autosize: false, width: 760, height: 520, paper_bgcolor: '#fff', plot_bgcolor: '#fff', font: { ...original.layout.font, color: '#111', size: 15 }, margin: { t: 30, r: 35, b: 80, l: 95 } };
    const from3d = original.data.some(trace => trace.type === 'scatter3d');
    const scene = original.layout.scene;
    const printData = original.data.map(trace => {
      if (trace.type === 'scatter3d') {
        const { z, ...projection } = trace;
        return {
          ...projection, type: 'scatter', customdata: z, hoverinfo: 'skip',
          marker: {
            ...trace.marker, color: z, colorscale: 'Viridis', showscale: true,
            colorbar: { title: { text: scene?.zaxis?.title?.text ?? '第三列', side: 'top' }, thickness: 15 },
          },
        };
      }
      const marker = trace.marker;
      return {
        ...trace, type: trace.type === 'scattergl' ? 'scatter' : trace.type,
        ...(typeof marker?.color === 'string' ? { marker: { ...marker, color: '#167d69' } } : {}),
      };
    });
    if (from3d) {
      layout.xaxis = { title: scene?.xaxis?.title, color: '#111', gridcolor: '#ddd', automargin: true };
      layout.yaxis = { title: scene?.yaxis?.title, color: '#111', gridcolor: '#ddd', automargin: true };
      layout.margin.r = 95;
      delete layout.scene;
    }
    if (printData[0].orientation === 'h') layout.margin.l = 180;
    const image = document.createElement('img');
    image.alt = '数据图表';
    let ready = false;
    for (const format of ['svg', 'png']) {
      try {
        image.src = await Plotly.toImage({ data: printData, layout, config: plotConfig }, { format, width: 760, height: 520 });
        await image.decode();
        ready = true;
        break;
      } catch { /* try the PNG fallback */ }
    }
    if (!ready) throw Error('图表图片导出失败，请重试。');
    copiedPlots[i].replaceChildren(image);
  }
  return copy;
}

export function cleanupReport(container) {
  if (!container) return;
  container._reportCleanup?.(); delete container._reportCleanup;
  container?.querySelectorAll('.report-plot').forEach(plot => Plotly.purge(plot));
}
