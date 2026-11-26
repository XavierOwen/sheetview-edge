const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const formatter = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 5 });

function numeric(value) {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (!DECIMAL.test(text) || /^[+-]?0\d+$/.test(text)) return false;
  const digits = text.split(/[eE]/)[0].replace(/[^0-9]/g, '').replace(/^0+|0+$/g, '');
  const number = Number(text);
  return digits.length <= 15 && Number.isFinite(number) && (number !== 0 || !digits);
}
const number = value => Number(value);
const isPresent = value => value != null && (typeof value !== 'string' || value.trim() !== '');
const dateValue = value => value instanceof Date ? value.getTime() : (typeof value === 'string' && /^\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[ T].*)?$/.test(value.trim()) && Number.isFinite(Date.parse(value)) ? Date.parse(value) : NaN);
const median = values => { const sorted = [...values].sort((a, b) => a - b); return !sorted.length ? NaN : sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2; };
const fmt = value => Number.isFinite(value) ? formatter.format(value) : '—';
const safeText = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const MAX_CHART_ROWS = 5000;
const sampleRows = rows => rows.length <= MAX_CHART_ROWS ? rows : Array.from({ length: MAX_CHART_ROWS }, (_, i) => rows[Math.floor(i * (rows.length - 1) / (MAX_CHART_ROWS - 1))]);

function kind(values) {
  const present = values.filter(isPresent);
  if (present.length && present.every(numeric)) return 'number';
  if (present.length && present.every(value => Number.isFinite(dateValue(value)))) return 'date';
  return 'category';
}

function summary(label, values, type) {
  const present = values.filter(isPresent);
  const el = document.createElement('article');
  el.className = 'report-stats';
  const title = document.createElement('h3'); title.textContent = label; el.append(title);
  const list = document.createElement('dl');
  const add = (key, value) => { const dt = document.createElement('dt'); dt.textContent = key; const dd = document.createElement('dd'); dd.textContent = value; list.append(dt, dd); };
  const valid = type === 'number' ? present.filter(numeric)
    : type === 'date' ? present.filter(value => Number.isFinite(dateValue(value))) : present;
  add('有效值', String(valid.length));
  add('缺失值', String(values.length - present.length));
  if (valid.length < present.length) add('类型不符', String(present.length - valid.length));
  if (type === 'number') {
    const nums = valid.map(number), mean = nums.reduce((a, b) => a + b, 0) / nums.length;
    add('均值', fmt(mean)); add('中位数', fmt(median(nums)));
    add('标准差', fmt(nums.length > 1 ? Math.sqrt(nums.reduce((sum, n) => sum + (n - mean) ** 2, 0) / (nums.length - 1)) : NaN));
    add('范围', nums.length ? `${fmt(nums.reduce((min, n) => Math.min(min, n), Infinity))} – ${fmt(nums.reduce((max, n) => Math.max(max, n), -Infinity))}` : '—');
  } else if (type === 'date') {
    const times = valid.map(dateValue);
    const start = times.reduce((min, time) => Math.min(min, time), Infinity);
    const end = times.reduce((max, time) => Math.max(max, time), -Infinity);
    add('最早', times.length ? new Date(start).toLocaleDateString(undefined, { timeZone: 'UTC' }) : '—');
    add('最晚', times.length ? new Date(end).toLocaleDateString(undefined, { timeZone: 'UTC' }) : '—');
  } else {
    const counts = new Map(); present.forEach(value => counts.set(String(value), (counts.get(String(value)) || 0) + 1));
    add('类别数', String(counts.size));
    [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5).forEach(([name, count]) => add(name, String(count)));
  }
  el.append(list); return el;
}

export async function renderReport(container, columns, rows, initialTypes = []) {
  container.replaceChildren();
  const values = columns.map((_, i) => rows.map(row => row[i]));
  const chartRows = sampleRows(rows);
  const types = values.map((column, index) => initialTypes[index] || kind(column));
  const heading = document.createElement('h2'); heading.textContent = '数据分析'; container.append(heading);
  const meta = document.createElement('p'); meta.className = 'report-summary';
  const scope = `${rows.length.toLocaleString()} 行 · ${columns.length} 列`;
  meta.textContent = scope; container.append(meta);
  const stats = document.createElement('div'); stats.className = 'report-summary';
  const refreshStats = () => { stats.replaceChildren(); values.forEach((column, i) => stats.append(summary(columns[i], column, types[i]))); };
  refreshStats(); container.append(stats);
  const controls = document.createElement('div'); controls.className = 'report-controls';
  const select = document.createElement('select'); select.setAttribute('aria-label', '图表类型');
  columns.forEach((name, i) => { const label = document.createElement('label'); label.append(document.createTextNode(`${name} 类型 `)); const typeSelect = document.createElement('select'); typeSelect.setAttribute('aria-label', `${name} 类型`); [['number','数值'],['category','类别'],['date','日期']].forEach(([value,text])=>{const option=document.createElement('option');option.value=value;option.textContent=text;typeSelect.append(option);}); typeSelect.value=types[i]; typeSelect.addEventListener('change',()=>{types[i]=typeSelect.value;refreshStats();refreshChartTypes();render();}); label.append(typeSelect); controls.append(label); });
  const refreshChartTypes = () => { const old=select.value; select.replaceChildren(); const options = columns.length === 1 ? (types[0] === 'number' ? [['histogram','直方图'],['box','箱线图']] : [['bar','频数条形图'],['pie','饼图']]) : columns.length === 2 ? (types.every(t => t === 'number') ? [['scatter','散点图'],['residual','残差图']] : types.includes('date') && types.includes('number') ? [['trend','走势']] : [['group','分组汇总']]) : [['3d','三维散点图'],['scatter','二维散点图']]; options.forEach(([value,label])=>{const option=document.createElement('option');option.value=value;option.textContent=label;select.append(option);}); if(options.some(option=>option[0]===old))select.value=old; };
  refreshChartTypes();
  controls.append(select);
  const trendLabel = document.createElement('label'); const trend = document.createElement('input'); trend.type='checkbox'; trendLabel.append(trend, document.createTextNode(' 显示趋势线')); if(columns.length===2)controls.append(trendLabel);
  const legendLabel = document.createElement('label'); const legend = document.createElement('input'); legend.type = 'checkbox'; legend.checked = true; legendLabel.append(legend, document.createTextNode(' 显示图例')); controls.append(legendLabel);
  const chart = document.createElement('div'); chart.className = 'report-chart'; const plot = document.createElement('div'); plot.className = 'report-plot'; plot.style.minHeight = '360px'; chart.append(plot);
  container.append(controls, chart);
  let hasPlot = false;
  const observer = new IntersectionObserver(entries => entries.forEach(entry => { if (entry.isIntersecting) { chart.classList.add('in-view'); observer.unobserve(chart); } })); observer.observe(chart);
  const render = async () => {
    const [x, y, z] = values, [tx, ty] = types, mode = select.value;
    meta.textContent = scope;
    const color = getComputedStyle(document.body).color;
    let data = [], layout = { autosize: true, margin: { t: 30, r: 20, b: 55, l: 55 }, paper_bgcolor: 'transparent', plot_bgcolor: 'transparent', font: { color }, showlegend: legend.checked };
    let sampledForPlot = false;
    const axis = title => ({ title: { text: safeText(title) } });
    const noData = message => { if (hasPlot) Plotly.purge(plot); hasPlot = false; plot.replaceChildren(); const note=document.createElement('p');note.textContent=message;plot.append(note); };
    if (columns.length === 1 && types[0] === 'number') {
      const nums = chartRows.map(row => row[0]).filter(numeric).map(number);
      sampledForPlot = chartRows.length < rows.length;
      data = mode === 'box' ? [{ y: nums, type: 'box', name: safeText(columns[0]) }] : [{ x: nums, type: 'histogram', name: safeText(columns[0]) }];
    } else if (columns.length === 1) {
      const counts = new Map(); x.filter(isPresent).forEach(v => counts.set(String(v), (counts.get(String(v)) || 0) + 1));
      const ranked = [...counts].sort((a,b)=>b[1]-a[1]);
      const pairs = ranked.length > 80 ? [...ranked.slice(0, 79), ['其他类别', ranked.slice(79).reduce((total, pair) => total + pair[1], 0)]] : ranked;
      data = [{ x: pairs.map(p => safeText(p[0])), y: pairs.map(p => p[1]), type: mode === 'pie' ? 'pie' : 'bar', labels: pairs.map(p => safeText(p[0])), values: pairs.map(p => p[1]), name: safeText(columns[0]) }];
    } else if (columns.length === 2 && types.every(t => t === 'number')) {
      const pairs = rows.filter(r => numeric(r[0]) && numeric(r[1])); const xv = pairs.map(r => number(r[0])), yv = pairs.map(r => number(r[1]));
      const mx=xv.reduce((a,b)=>a+b,0)/xv.length,my=yv.reduce((a,b)=>a+b,0)/yv.length,ssx=xv.reduce((s,v)=>s+(v-mx)**2,0),ssy=yv.reduce((s,v)=>s+(v-my)**2,0),cov=xv.reduce((s,v,i)=>s+(v-mx)*(yv[i]-my),0),slope=cov/ssx,intercept=my-slope*mx;
      meta.textContent=`${scope}${ssx&&ssy ? ` · 相关系数 r = ${fmt(cov/Math.sqrt(ssx*ssy))}` : ' · 相关系数不可计算（常量或无有效配对）'}`;
      if (mode === 'residual') { if(pairs.length<3||!ssx){noData('残差图至少需要 3 组有效数据，且自变量不能为常量。');return;} const plotted = chartRows.filter(r => numeric(r[0]) && numeric(r[1])); sampledForPlot = plotted.length < pairs.length; data = [{ x: plotted.map(r => slope*number(r[0])+intercept), y: plotted.map(r => number(r[1])-(slope*number(r[0])+intercept)), mode: 'markers', type: 'scatter', name: '残差' }]; layout.xaxis = axis('拟合值'); layout.yaxis = axis('残差'); }
      else { const plotted = chartRows.filter(r => numeric(r[0]) && numeric(r[1])); sampledForPlot = plotted.length < pairs.length; data = [{ x: plotted.map(r => number(r[0])), y: plotted.map(r => number(r[1])), mode: 'markers', type: 'scatter', name: safeText(columns.join(' × ')) }]; if(trend.checked&&ssx){const min=xv.reduce((a,b)=>Math.min(a,b),Infinity),max=xv.reduce((a,b)=>Math.max(a,b),-Infinity);data.push({x:[min,max],y:[slope*min+intercept,slope*max+intercept],mode:'lines',type:'scatter',name:'线性趋势'});} layout.xaxis = axis(columns[0]); layout.yaxis = axis(columns[1]); }
    } else if (columns.length === 2 && types.includes('date')) {
      const di = tx === 'date' ? 0 : 1, vi = 1-di; const pairs = rows.filter(r => Number.isFinite(dateValue(r[di])) && numeric(r[vi])).sort((a,b)=>dateValue(a[di])-dateValue(b[di]));
      if(!pairs.length){noData('没有可用的日期与数值配对。');return;} const plotted = sampleRows(pairs); sampledForPlot = plotted.length < pairs.length; data = [{ x: plotted.map(r=>new Date(dateValue(r[di]))), y: plotted.map(r=>number(r[vi])), mode:'lines+markers', type:'scatter', name:safeText(columns[vi]) }]; layout.xaxis=axis(columns[di]); layout.yaxis=axis(columns[vi]);
    } else if (columns.length === 2) {
      const ci = tx === 'category' ? 0 : 1, ni = 1-ci, groups = new Map(); chartRows.forEach(r=>{ if(isPresent(r[ci]) && numeric(r[ni])) { const k=String(r[ci]); if(!groups.has(k))groups.set(k,[]); groups.get(k).push(number(r[ni])); } }); sampledForPlot = chartRows.length < rows.length;
      data=[...groups].slice(0,40).map(([name,nums])=>({y:nums,type:'box',name:safeText(name)})); if(!data.length){noData('请选择一列数值和一列类别，或检查所选字段类型。');return;} layout.yaxis=axis(columns[ni]);
    } else if (types.every(t => t === 'number')) {
      const points=chartRows.filter(r=>r.every(numeric)); sampledForPlot = points.length < rows.filter(r => r.every(numeric)).length; data=mode==='3d'?[{x:points.map(r=>number(r[0])),y:points.map(r=>number(r[1])),z:points.map(r=>number(r[2])),mode:'markers',type:'scatter3d',name:'数据'}]:[{x:points.map(r=>number(r[0])),y:points.map(r=>number(r[1])),mode:'markers',type:'scatter',name:safeText(columns[2])}];
      layout.scene={xaxis:{title:safeText(columns[0])},yaxis:{title:safeText(columns[1])},zaxis:{title:safeText(columns[2])}};
    } else {
      const ni=types.indexOf('number'), ci=types.findIndex(t=>t==='category'), gi=3-ni-ci, groups=new Map(); chartRows.forEach(r=>{if(numeric(r[ni])&&isPresent(r[ci])){const k=String(r[ci]);if(!groups.has(k))groups.set(k,{x:[],y:[]});groups.get(k).x.push(r[gi]);groups.get(k).y.push(number(r[ni]));}}); sampledForPlot = chartRows.length < rows.length;
      data=[...groups].slice(0,20).map(([name,p])=>({x:p.x.map(v=>typeof v==='string'?safeText(v):v),y:p.y,mode:'markers',type:'scatter',name:safeText(name)})); if(!data.length){noData('当前三列类型无法组合成图表，请调整字段类型。');return;} layout.xaxis=axis(columns[gi]);layout.yaxis=axis(columns[ni]);
    }
    if(!data.length || (columns.length===2 && types.every(t=>t==='category'))){noData('当前字段组合没有适用图表，请调整字段类型。');return;}
    if (sampledForPlot) meta.textContent += ` · 图表抽样 ${chartRows.length.toLocaleString()} / ${rows.length.toLocaleString()} 行，统计使用全部数据`;
    layout.paper_bgcolor='#fff'; layout.plot_bgcolor='#fff'; layout.font.color='#1f2937';
    if (hasPlot) await Plotly.react(plot, data, layout, { responsive: true, displaylogo: false });
    else await Plotly.newPlot(plot, data, layout, { responsive: true, displaylogo: false });
    hasPlot = true;
  };
  select.addEventListener('change', render); legend.addEventListener('change', () => { if (hasPlot) Plotly.relayout(plot, { showlegend: legend.checked }); }); trend.addEventListener('change', render); await render();
}

export async function getReportPrint(container) {
  const copy = container.cloneNode(true); copy.querySelectorAll('.report-controls').forEach(el => el.remove());
  const originalPlots = container.querySelectorAll('.report-plot'), copiedPlots = copy.querySelectorAll('.report-plot');
  for (let i = 0; i < originalPlots.length; i++) {
    if (!originalPlots[i].data) continue;
    const url = await Plotly.toImage(originalPlots[i], { format: 'png', width: 1200, height: 700 });
    const image = document.createElement('img');
    image.src = url;
    image.alt = '数据图表';
    await image.decode();
    copiedPlots[i].replaceChildren(image);
  }
  return copy;
}

export function cleanupReport(container) {
  container.querySelectorAll('.report-plot').forEach(plot => Plotly.purge(plot));
}
