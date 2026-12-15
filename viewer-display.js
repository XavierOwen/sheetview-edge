const fonts = {
  system: ['系统字体', 'system-ui, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'],
  yahei: ['微软雅黑', '"Microsoft YaHei", "PingFang SC", system-ui, sans-serif'],
  pingfang: ['苹方', '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif'],
  song: ['宋体', 'SimSun, "Songti SC", Georgia, serif'],
  mono: ['等宽字体', 'Consolas, Menlo, "Microsoft YaHei", "PingFang SC", monospace'],
};
const defaults = {
  'ui-font': 'system', 'ui-size': '14', 'data-font': 'system', 'data-size': '14',
  'row-density': 'standard', 'freeze-columns': '0', 'wrap-cells': false, crosshair: true,
  height: null,
};
const rowNumberWidth = 62;
const defaultWidth = 136;
const minWidth = 66;
const maxWidth = 840;

function readPreference(key) {
  try { return JSON.parse(localStorage.getItem(key)); }
  catch { return null; }
}

function writePreference(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch { /* Display controls still work when browser storage is unavailable. */ }
}

function bindResize(button, axis, read, change, commit, reset) {
  let drag;
  const coordinate = axis === 'x' ? 'clientX' : 'clientY';
  const decrease = axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
  const increase = axis === 'x' ? 'ArrowRight' : 'ArrowDown';
  button.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return;
    drag = { id: event.pointerId, origin: event[coordinate], size: read() };
    button.setPointerCapture(event.pointerId);
  });
  button.addEventListener('pointermove', event => {
    if (drag && drag.id === event.pointerId && event[coordinate] !== drag.origin) {
      change(drag.size + event[coordinate] - drag.origin);
      drag.moved = true;
    } else if (drag?.id === event.pointerId && drag.moved) change(drag.size);
  });
  button.addEventListener('lostpointercapture', () => {
    if (drag?.moved) commit();
    drag = null;
  });
  button.addEventListener('dblclick', () => { reset(); commit(); });
  button.addEventListener('keydown', event => {
    if (event.key === decrease || event.key === increase) {
      event.preventDefault();
      change(read() + (event.key === decrease ? -10 : 10));
      commit();
    }
  });
  // Native button activation supports Enter and Space. A mouse click only starts dragging.
  button.addEventListener('click', event => {
    if (!event.detail) { reset(); commit(); }
  });
}

export function setupDisplay($, redraw) {
  const root = document.documentElement;
  const frame = $('table-frame');
  const table = $('table');
  const dialog = $('display-dialog');
  const focusButton = $('focus-view');
  const heightButton = $('table-height');
  const settingsKey = 'sheetview-display';
  const layoutsKey = 'sheetview-column-layouts';
  const settings = { ...defaults, ...readPreference(settingsKey) };
  const storedLayouts = readPreference(layoutsKey);
  let layouts = Array.isArray(storedLayouts) ? storedLayouts : [];
  let sheetKey, columnLabels = [];
  let layout = { widths: {}, hidden: [] };
  let visible = [];
  let highlight = -1;
  let highlightedCells = [];
  let openedCell;
  let focusHeight;

  function addOptions(id, options) {
    for (const [value, label] of options) $(id).add(new Option(label, value));
  }
  for (const id of ['ui-font', 'data-font']) addOptions(id, Object.entries(fonts).map(([key, [label]]) => [key, label]));
  for (const [id, min, max] of [['ui-size', 12, 20], ['data-size', 10, 28]]) {
    for (let size = min; size <= max; size++) $(id).add(new Option(size + ' px', size));
  }
  const controls = Object.keys(defaults).filter(key => key !== 'height');
  for (const id of controls) {
    if (typeof defaults[id] === 'boolean') settings[id] = settings[id] === true;
    else if (!Array.from($(id).options).some(option => option.value === settings[id])) settings[id] = defaults[id];
    $(id).addEventListener('change', () => {
      settings[id] = typeof defaults[id] === 'boolean' ? $(id).checked : $(id).value;
      applySettings();
      saveSettings();
    });
  }

  function applySettings() {
    for (const id of controls) {
      if (typeof defaults[id] === 'boolean') $(id).checked = settings[id];
      else $(id).value = settings[id];
    }
    for (const type of ['ui', 'data']) {
      root.style.setProperty('--' + type + '-size', settings[type + '-size'] + 'px');
      root.style.setProperty('--' + type + '-font', fonts[settings[type + '-font']][1]);
    }
    frame.dataset.density = settings['row-density'];
    frame.classList.toggle('wrap-cells', settings['wrap-cells']);
    frame.classList.toggle('crosshair', settings.crosshair);
    clearHighlight();
    sizeFrame();
    freezeColumns();
  }

  function saveSettings() { writePreference(settingsKey, settings); }

  function saveLayout() {
    if (!sheetKey) return;
    layouts = [{ key: sheetKey, ...layout }, ...layouts.filter(item => item?.key !== sheetKey)].slice(0, 20);
    writePreference(layoutsKey, layouts);
  }

  function openSheet(key, count) {
    sheetKey = key;
    const saved = layouts.find(item => item?.key === key);
    const hidden = Array.isArray(saved?.hidden)
      ? [...new Set(saved.hidden.filter(index => Number.isInteger(index) && index >= 0 && index < count))]
      : [];
    layout = {
      widths: { ...saved?.widths },
      hidden: hidden.length < count ? hidden : [],
    };
    frame.scrollTop = 0;
    frame.scrollLeft = 0;
    document.body.classList.add('has-workbook');
  }

  function showing(columns) {
    return columns.map((_, index) => index).filter(index => !layout.hidden.includes(index));
  }

  function sizeFrame() {
    if (!frame.offsetWidth) return;
    const top = frame.getBoundingClientRect().top + window.scrollY;
    const free = window.innerHeight - top - frame.nextElementSibling.offsetHeight - heightButton.offsetHeight - 8;
    const available = Math.max(150, free);
    const height = document.body.classList.contains('focus-view') ? focusHeight : settings.height;
    const preferred = Number.isFinite(height) ? height : available;
    frame.style.height = Math.max(150, Math.min(available, preferred)) + 'px';
  }

  function setFocus(active) {
    document.body.classList.toggle('focus-view', active);
    focusButton.setAttribute('aria-pressed', String(active));
    focusButton.textContent = active ? '退出专注' : '专注查看';
    if (active) window.scrollTo(0, 0);
    sizeFrame();
    freezeColumns();
  }

  function width(index) {
    const saved = layout.widths[index];
    return Number.isFinite(saved) ? Math.max(minWidth, Math.min(maxWidth, Math.round(saved))) : defaultWidth;
  }

  function freezeColumns() {
    if (!visible.length) return;
    let left = rowNumberWidth;
    let count = 0;
    const maxCount = Math.min(visible.length, Number(settings['freeze-columns']));
    while (count < maxCount && left + width(visible[count]) < frame.clientWidth - 90) {
      table.style.setProperty('--sticky-' + (count + 1), left + 'px');
      left += width(visible[count++]);
    }
    table.dataset.frozen = count;
    frame.style.scrollPaddingLeft = left + 'px';
  }

  function applyWidths() {
    const cols = table.querySelectorAll('col');
    let total = rowNumberWidth;
    for (const [position, index] of visible.entries()) {
      const columnWidth = width(index);
      cols[position + 1].style.width = columnWidth + 'px';
      total += columnWidth;
    }
    table.style.width = total + 'px';
    freezeColumns();
  }

  function fitColumns(indexes) {
    const ctx = document.createElement('canvas').getContext('2d');
    const measure = (value, start) => {
      // A preview cell can be very long. Its width is capped even when the whole value is shown in the dialog.
      for (const line of value.slice(0, 600).split(/\r\n|\r|\n/)) start = Math.max(start, ctx.measureText(line).width);
      return start;
    };
    const headings = table.tHead.rows[0].cells;
    const rows = Array.from(table.tBodies[0].rows);
    const headStyle = getComputedStyle(headings[0]);
    const dataStyle = getComputedStyle(table);
    for (const index of indexes) {
      const position = visible.indexOf(index) + 1;
      ctx.font = '650 ' + headStyle.fontSize + ' ' + headStyle.fontFamily;
      const heading = measure(headings[position].querySelector('[data-sort]').textContent, 0) + 56;
      ctx.font = dataStyle.fontSize + ' ' + dataStyle.fontFamily;
      let body = 0;
      for (const row of rows) if (row.cells[position]) body = measure(row.cells[position].textContent, body);
      layout.widths[index] = Math.min(maxWidth, Math.max(minWidth, Math.ceil(Math.max(heading, body + 24))));
    }
    applyWidths();
  }

  function columnGrip(index, label) {
    const grip = document.createElement('button');
    grip.type = 'button';
    grip.className = 'column-grip';
    grip.setAttribute('aria-label', '调整 ' + label + ' 列宽，左右键微调，回车适配');
    grip.title = '拖动调宽，双击按当前页适配';
    bindResize(grip, 'x', () => width(index), value => {
      layout.widths[index] = Math.max(minWidth, Math.min(maxWidth, Math.round(value)));
      applyWidths();
    }, saveLayout, () => fitColumns([index]));
    return grip;
  }

  function renderColumns(columns, labels) {
    visible = columns;
    columnLabels = labels;
    clearHighlight();
    const group = document.createElement('colgroup');
    for (let i = 0; i <= visible.length; i++) group.append(document.createElement('col'));
    group.firstElementChild.style.width = rowNumberWidth + 'px';
    table.prepend(group);
    applyWidths();
    sizeFrame();
  }

  function columnChoices() {
    const choices = $('column-choices');
    const enabledCount = columnLabels.length - layout.hidden.length;
    choices.replaceChildren(...columnLabels.map((label, index) => {
      const item = document.createElement('label');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = !layout.hidden.includes(index);
      check.disabled = check.checked && enabledCount === 1;
      check.dataset.column = index;
      item.append(check, document.createTextNode(' ' + label));
      return item;
    }));
  }

  function clearHighlight() {
    for (const cell of highlightedCells) cell.classList.remove('cross-column');
    highlightedCells = [];
    highlight = -1;
  }

  function inspectCell(cell) {
    if (!cell?.matches('tbody td[data-data-cell]')) return;
    openedCell = cell;
    const dialog = $('cell-dialog');
    $('cell-title').textContent = '第 ' + cell.parentElement.cells[0].textContent + ' 行 · ' + columnLabels[visible[cell.cellIndex - 1]];
    $('cell-text').value = cell.textContent;
    $('copy-status').textContent = '';
    dialog.showModal();
  }

  table.addEventListener('pointerover', event => {
    if (!settings.crosshair) return;
    const cell = event.target.closest('td,th');
    const index = cell?.cellIndex ?? -1;
    if (index === highlight) return;
    clearHighlight();
    if (index <= 0) return;
    highlight = index;
    for (const row of table.rows) if (row.cells[index]) {
      row.cells[index].classList.add('cross-column');
      highlightedCells.push(row.cells[index]);
    }
  });
  table.addEventListener('pointerleave', clearHighlight);
  table.addEventListener('dblclick', event => inspectCell(event.target.closest('td[data-data-cell]')));
  $('cell-dialog').addEventListener('close', () => openedCell?.focus({ preventScroll: true }));
  $('copy-cell').addEventListener('click', async () => {
    const text = $('cell-text');
    try {
      if (!navigator.clipboard?.writeText) throw Error();
      await navigator.clipboard.writeText(text.value);
      $('copy-status').textContent = '已复制。';
    } catch {
      text.focus();
      text.select();
      let copied = false;
      try { copied = document.execCommand('copy'); } catch { /* Keep the text selected for manual copying. */ }
      $('copy-status').textContent = copied ? '已复制。' : '内容已选中，可用 Ctrl+C 或 ⌘C 复制。';
    }
  });
  frame.addEventListener('keydown', event => {
    const cell = event.target.closest('td[data-data-cell]');
    if (event.target !== frame && !cell) return;
    if (event.key === 'Enter' && cell) { inspectCell(cell); return; }
    const steps = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const [dy, dx] = steps[event.key];
    const row = cell ? cell.parentElement.sectionRowIndex + dy : 0;
    const column = cell ? cell.cellIndex + dx : 1;
    const next = table.tBodies[0]?.rows[row]?.cells[column];
    if (!next?.matches('td[data-data-cell]')) return;
    event.preventDefault();
    next.focus();
  });

  $('display-settings').addEventListener('click', () => { columnChoices(); dialog.showModal(); });
  $('column-choices').addEventListener('change', event => {
    const check = event.target;
    const index = Number(check.dataset.column);
    if (check.checked) layout.hidden = layout.hidden.filter(item => item !== index);
    else layout.hidden.push(index);
    saveLayout();
    redraw();
    columnChoices();
    const next = $('column-choices').querySelector('[data-column="' + index + '"]');
    if (!next.disabled) next.focus();
    else $('column-choices').querySelector('input:not(:disabled)')?.focus();
  });
  $('fit-columns').addEventListener('click', () => { fitColumns(visible); saveLayout(); });
  $('reset-display').addEventListener('click', () => {
    Object.assign(settings, defaults);
    focusHeight = null;
    layout = { widths: {}, hidden: [] };
    saveSettings();
    saveLayout();
    applySettings();
    redraw();
    columnChoices();
  });
  focusButton.addEventListener('click', () => setFocus(focusButton.getAttribute('aria-pressed') !== 'true'));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !document.querySelector('dialog[open]') && document.body.classList.contains('focus-view')) {
      setFocus(false);
      focusButton.focus();
    }
  });
  function changeHeight(value) {
    if (document.body.classList.contains('focus-view')) focusHeight = value;
    else settings.height = value;
    sizeFrame();
  }
  bindResize(heightButton, 'y', () => frame.offsetHeight, value => {
    changeHeight(Math.max(150, Math.min(window.innerHeight, Math.round(value))));
  }, saveSettings, () => changeHeight(null));
  window.addEventListener('resize', () => { sizeFrame(); freezeColumns(); });
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(sizeFrame);
    for (const element of document.querySelectorAll('.topbar, .status, .csv-options, .file-bar, .toolbar, .data-tools, .table-footer')) observer.observe(element);
  } else {
    document.addEventListener('toggle', sizeFrame, true);
  }
  applySettings();
  return { openSheet, showing, columnGrip, renderColumns };
}
