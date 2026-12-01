// Songlist Studio 界面逻辑。纯逻辑（解析、检查、排序、zip）在 core.js。
'use strict';

const C = window.SonglistCore;
const $ = id => document.getElementById(id);

const state = {
  data: null,          // 当前曲目表对象 {songs:[...]}
  original: null,      // 初始 songlist（File），供“下载初始文件”
  sourceLabel: '',     // 来源说明，如 pack.zip › songs/songlist
  history: [],         // 撤销栈，最多 30 份快照
  selected: new Set(), // 勾选的曲目下标
  active: null,        // 编辑区当前曲目下标
  mode: 'full',        // 编辑区模式：full 完整表 / song 单曲
  paths: new Map(),    // 编辑区文本中各字段的位置，用于问题跳转
  dirty: false,        // 有未下载的修改
  draft: false,        // 编辑区有未应用的修改
  files: [],           // 资源文件列表 [{path,size}]
  busy: false,
  jumpTarget: null,    // 错误弹窗中“在编辑区定位”的目标 {line,column}
};

// ───────────────────────── 通用工具 ─────────────────────────

const stamp = () => {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}_${String(d.getMilliseconds()).padStart(3, '0')}`;
};

function log(text, type = 'info', action = null) {
  const p = document.createElement('p');
  p.className = 'log-entry ' + type;
  p.textContent = text;
  if (action) {
    const b = document.createElement('button');
    b.className = 'small log-action';
    b.textContent = action.label;
    b.addEventListener('click', action.run);
    p.prepend(b);
  }
  $('log').append(p);
  return p;
}

// inEditor=true 表示出错文本就是编辑区内容，可以提供“在编辑区定位”。
function report(error, { inEditor = false } = {}) {
  const text = C.formatError(error);
  log(text, 'error').scrollIntoView({ block: 'nearest' });
  $('error-report').textContent = text;
  $('copy-state').textContent = '';
  state.jumpTarget = inEditor && error instanceof C.JsonProblem ? { line: error.line, column: error.column } : null;
  $('jump-error').hidden = !state.jumpTarget;
  if (!$('error-dialog').open) $('error-dialog').showModal();
}

function download(bytes, name, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function remember() {
  state.history.push(C.clone(state.data));
  if (state.history.length > 30) state.history.shift();
  state.dirty = true;
}

const confirmDraft = () => !state.draft || confirm('JSON 编辑区有尚未应用的修改。继续会放弃这些修改，是否继续？');

function ensureApplied() {
  if (!state.draft) return true;
  if (!confirm('先应用 JSON 编辑区的修改，再执行此操作？')) return false;
  return applyDraft();
}

const markUnchecked = () => { $('issue-count').textContent = '等待检查'; };

// ───────────────────────── 读取文件（含 zip） ─────────────────────────

async function isZip(file) {
  if (/\.zip$/i.test(file.name)) return true;
  return C.isZipHeader(new Uint8Array(await file.slice(0, 4).arrayBuffer()));
}

function chooseZipEntry(zipName, candidates) {
  return new Promise(resolve => {
    const dialog = $('zip-dialog'), list = $('zip-list');
    $('zip-text').textContent = `${zipName} 中找到 ${candidates.length} 个 songlist，请选择要导入的一个。`;
    list.replaceChildren();
    const finish = value => { dialog.onclose = null; dialog.close(); resolve(value); };
    for (const entry of candidates) {
      const b = document.createElement('button');
      b.textContent = `${entry.name}（${(entry.size / 1024).toFixed(1)} KB）`;
      b.addEventListener('click', () => finish(entry));
      list.append(b);
    }
    $('zip-cancel').onclick = () => finish(null);
    dialog.onclose = () => resolve(null); // Esc 关闭
    dialog.showModal();
    list.querySelector('button')?.focus();
  });
}

// 返回 {text, original, label, resources}；用户取消 zip 选择时返回 null。
async function readSource(file) {
  if (await isZip(file)) {
    const entries = await C.readZip(file);
    const candidates = C.songlistEntries(entries);
    if (!candidates.length) throw new Error(`${file.name} 中没有名为 songlist 或 songlist.json 的文件。`);
    const entry = candidates.length === 1 ? candidates[0] : await chooseZipEntry(file.name, candidates);
    if (!entry) return null;
    if (entry.size > C.MAX_TEXT_BYTES) throw new Error(`${entry.name} 超过 20 MB，不像是 songlist。`);
    const bytes = await C.zipEntryBytes(file, entry);
    const baseName = entry.name.split('/').pop();
    const resources = entries.filter(e => !e.dir).map(e => ({ path: e.name, size: e.size }));
    return {
      text: C.decodeText(bytes),
      original: new File([bytes], baseName),
      label: `${file.name} › ${entry.name}`,
      resources,
    };
  }
  if (file.size > C.MAX_TEXT_BYTES) throw new Error(`${file.name} 超过 20 MB，请检查是否选中了音频或压缩包。`);
  return { text: C.decodeText(await file.arrayBuffer()), original: file, label: file.name, resources: null };
}

function useResources(resources, label) {
  state.files = resources;
  $('resource-status').textContent = `资源来源：${label}，共 ${resources.length} 个文件。检查仅核对路径与空文件，音频时长及 AFF 语法需另行确认。`;
}

// ───────────────────────── 编辑区 ─────────────────────────

function editor(mode = 'full', index = null) {
  state.mode = mode;
  state.active = index;
  state.draft = false;
  const value = state.data ? (mode === 'song' ? state.data.songs[index] : state.data) : null;
  if (value) {
    const { text, paths } = C.stringifyWithPaths(value);
    $('editor').value = text;
    state.paths = paths;
  } else {
    $('editor').value = '';
    state.paths = new Map();
  }
  $('editor-label').textContent = mode === 'song'
    ? `编辑第 ${index + 1} 首 · ${state.data.songs[index].id || '无 ID'}。应用后更新当前表。`
    : '编辑完整曲目表。支持在这里修正导入文件的 JSON 错误。';
  $('draft-label').textContent = '修改后点击应用';
  highlightActive();
  renderControls();
}

function selectInEditor(start, end) {
  const ed = $('editor');
  ed.focus({ preventScroll: true });
  ed.setSelectionRange(start, end);
  const line = ed.value.slice(0, start).split('\n').length - 1;
  const lineHeight = parseFloat(getComputedStyle(ed).lineHeight) || 20;
  ed.scrollTop = Math.max(0, line * lineHeight - ed.clientHeight / 3);
  ed.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// 按行列定位：textarea 会把 \r\n 统一成 \n，直接用字符偏移会错位。
function jumpToLineColumn(line, column) {
  const lines = $('editor').value.split('\n');
  let pos = 0;
  for (let i = 0; i < Math.min(line - 1, lines.length); i++) pos += lines[i].length + 1;
  pos += column - 1;
  selectInEditor(pos, Math.min(pos + 1, $('editor').value.length));
}

function applyDraft() {
  try {
    if (state.mode === 'song') {
      const song = C.strictJSON($('editor').value, 'JSON 编辑区 / 当前曲目');
      if (!C.object(song)) throw new Error('曲目应是一个 JSON 对象。');
      remember();
      state.data.songs[state.active] = song;
    } else {
      const { data } = C.parseSonglist($('editor').value, false, 'JSON 编辑区 / 完整曲目表');
      remember();
      state.data = data;
      state.selected.clear();
    }
    const { mode, active } = state;
    buildTable();
    editor(mode, active);
    log('编辑内容已应用。', 'success');
    checkCurrent();
    return true;
  } catch (e) {
    report(e, { inEditor: true });
    return false;
  }
}

// ───────────────────────── 曲目表格 ─────────────────────────
// 只有数据变化时重建行；搜索只切换 hidden，勾选只更新复选框，大表也不卡。

const rows = [];

function buildTable() {
  rows.length = 0;
  const frag = document.createDocumentFragment();
  if (state.data) {
    state.data.songs.forEach((s, index) => {
      const title = C.titleOf(s) || '未填写曲名';
      const artist = C.artistOf(s) || '';
      const tr = document.createElement('tr');
      tr.dataset.index = index;
      tr.dataset.search = `${s.id || ''} ${title} ${artist}`.toLowerCase();

      const selectCell = document.createElement('td');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.setAttribute('aria-label', `选择 ${title}`);
      selectCell.append(cb);

      const nameCell = document.createElement('td');
      const titleButton = document.createElement('button');
      titleButton.className = 'song-title';
      titleButton.textContent = title;
      const id = document.createElement('span');
      id.className = 'song-id';
      id.textContent = s.id || '缺少 ID';
      nameCell.append(titleButton, id);

      const artistCell = document.createElement('td');
      artistCell.textContent = artist;

      const difficultyCell = document.createElement('td');
      if (Array.isArray(s.difficulties)) {
        for (const d of s.difficulties) {
          if (!C.object(d)) continue;
          const badge = document.createElement('span');
          badge.className = 'difficulty';
          badge.textContent = `${C.RATING_CLASSES[d.ratingClass] || '?'} ${d.rating ?? '?'}${d.ratingPlus === true ? '+' : ''}`;
          difficultyCell.append(badge);
        }
      }

      tr.append(selectCell, nameCell, artistCell, difficultyCell);
      rows.push({ tr, cb });
      frag.append(tr);
    });
  }
  $('songs').replaceChildren(frag);
  $('empty').hidden = !!state.original;
  $('table-wrap').hidden = !state.data;
  applyFilter();
  highlightActive();
}

function applyFilter() {
  const q = $('search').value.trim().toLowerCase();
  let visible = 0;
  for (const { tr } of rows) {
    const show = !q || tr.dataset.search.includes(q);
    tr.hidden = !show;
    if (show) visible++;
  }
  $('visible-count').textContent = state.data ? (q ? `${visible} / ${rows.length} 首` : `${rows.length} 首`) : '';
  syncSelection();
}

const visibleIndexes = () => rows.filter(r => !r.tr.hidden).map(r => Number(r.tr.dataset.index));

function syncSelection() {
  for (const [i, { cb }] of rows.entries()) cb.checked = state.selected.has(i);
  const visible = visibleIndexes();
  const all = visible.length > 0 && visible.every(i => state.selected.has(i));
  $('select-all').checked = all;
  $('select-all').indeterminate = !all && visible.some(i => state.selected.has(i));
  renderControls();
}

function highlightActive() {
  for (const [i, { tr }] of rows.entries()) tr.classList.toggle('active', state.mode === 'song' && state.active === i);
}

function openSong(index) {
  if (!confirmDraft()) return false;
  if (rows[index]?.tr.hidden) { $('search').value = ''; applyFilter(); }
  editor('song', index);
  rows[index]?.tr.scrollIntoView({ block: 'nearest' });
  return true;
}

$('songs').addEventListener('click', e => {
  const button = e.target.closest('.song-title');
  if (button) openSong(Number(button.closest('tr').dataset.index));
});
$('songs').addEventListener('change', e => {
  if (e.target.type !== 'checkbox') return;
  const index = Number(e.target.closest('tr').dataset.index);
  if (e.target.checked) state.selected.add(index);
  else state.selected.delete(index);
  syncSelection();
});
$('select-all').addEventListener('change', () => {
  for (const i of visibleIndexes()) {
    if ($('select-all').checked) state.selected.add(i);
    else state.selected.delete(i);
  }
  syncSelection();
});
let searchTimer = 0;
$('search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(applyFilter, 80); });

// ───────────────────────── 按钮状态 ─────────────────────────

function renderControls() {
  const noData = !state.data || state.busy;
  for (const id of ['load-child', 'check', 'export', 'edit-full', 'resources', 'sort-key', 'sort-apply']) $(id).disabled = noData;
  $('load-main').disabled = state.busy;
  $('download-original').disabled = !state.original;
  $('apply').disabled = !state.original || state.busy;
  $('editor').disabled = !state.original || state.busy;
  $('undo').disabled = !state.history.length || state.busy;
  $('delete').disabled = !state.selected.size || state.busy;
  $('move-up').disabled = $('move-down').disabled = !state.selected.size || state.busy;
  $('file-name').textContent = state.sourceLabel || '尚未导入';
  $('file-name').title = state.sourceLabel;
  $('song-count').textContent = state.data ? state.data.songs.length : '—';
  $('edit-state').textContent = state.draft ? '编辑区尚未应用' : state.dirty ? '有修改待下载' : state.data ? '已导入' : '等待导入';
}

// ───────────────────────── 检查与问题跳转 ─────────────────────────

function openIssue(issue) {
  if (issue.index === null) {
    if (!confirmDraft()) return;
    editor('full');
  } else if (!openSong(issue.index)) {
    return;
  }
  const range = issue.field && C.locateField(state.paths, issue.field);
  if (range) selectInEditor(range[0], range[1]);
  else $('editor').focus();
}

function checkCurrent() {
  const issues = [...C.validate(state.data), ...(state.files.length ? C.resourceCheck(state.data, state.files) : [])];
  const errors = issues.filter(i => i.level === 'error').length;
  $('issue-count').textContent = `${errors} 错误 / ${issues.length - errors} 提醒`;
  const head = log(`检查完成：${errors} 个错误，${issues.length - errors} 个提醒。`, errors ? 'error' : 'success');
  for (const issue of issues) {
    const where = issue.index === null ? '顶层' : `第 ${issue.index + 1} 首 / ${state.data.songs[issue.index]?.id || '无 ID'}`;
    const level = issue.level === 'error' ? 'error' : 'warning';
    log(`[${level === 'error' ? '错误' : '提醒'}] ${where} · ${issue.field}：${issue.message}`, level, { label: '定位', run: () => openIssue(issue) });
  }
  head.scrollIntoView({ block: 'nearest' });
  return issues;
}

// ───────────────────────── 导入与追加 ─────────────────────────

async function loadMain(file) {
  if (!file) return;
  if ((state.dirty || state.draft) && !confirm('当前内容有修改。导入新的主表会开启新会话，请先下载需要保留的结果。继续吗？')) return;
  state.busy = true;
  renderControls();
  try {
    const source = await readSource(file);
    if (!source) return;
    Object.assign(state, {
      original: source.original, sourceLabel: source.label, data: null, history: [],
      dirty: false, draft: false, files: [], mode: 'full', active: null,
    });
    state.selected.clear();
    $('search').value = '';
    $('resource-status').textContent = '选择资源文件夹（或导入 zip 谱面包）后，可进一步检查曲目目录、音频、封面、AFF 和背景是否存在。';
    markUnchecked();
    if (source.resources) useResources(source.resources, file.name);
    try {
      state.data = C.parseSonglist(source.text, false, source.label).data;
      buildTable();
      editor();
      log(`已导入 ${source.label}，共 ${state.data.songs.length} 首。初始文件可随时下载。`, 'success');
    } catch (e) {
      buildTable();
      $('editor').value = source.text;
      state.paths = new Map();
      $('editor-label').textContent = '导入文件存在问题。请在这里修改完整 JSON，再点击应用并检查。';
      $('draft-label').textContent = '修正后点击应用';
      state.draft = true;
      renderControls();
      report(e, { inEditor: e instanceof C.JsonProblem });
    }
  } catch (e) {
    report(e);
  } finally {
    state.busy = false;
    renderControls();
  }
}

async function appendChildren(files) {
  if (!state.data || !files.length || !ensureApplied()) return;
  state.busy = true;
  renderControls();
  try {
    for (const file of files) {
      try {
        const source = await readSource(file);
        if (!source) continue;
        const { data, notes } = C.parseSonglist(source.text, true, source.label);
        const result = C.merge(state.data, data);
        if (result.added) { remember(); state.data = result.data; }
        log(`${source.label}：追加 ${result.added} 首，跳过 ${result.skipped.length} 个重复 ID。`, 'success');
        if (result.skipped.length) log('重复 ID：' + result.skipped.join('、'), 'warning');
        for (const note of notes) log(note);
        if (source.resources) {
          useResources([...state.files, ...source.resources], `${state.files.length ? '多个来源' : file.name}`);
        }
      } catch (error) {
        report(error);
        break;
      }
    }
    state.selected.clear();
    buildTable();
    editor();
    markUnchecked();
  } finally {
    state.busy = false;
    renderControls();
  }
}

// ───────────────────────── 列表操作：删除、撤销、排序、移动 ─────────────────────────

function deleteSelected() {
  if (!ensureApplied() || !state.selected.size) return;
  if (!confirm(`从当前表删除所选 ${state.selected.size} 首曲目？可通过撤销恢复。`)) return;
  remember();
  const count = state.selected.size;
  state.data.songs = state.data.songs.filter((_, i) => !state.selected.has(i));
  state.selected.clear();
  buildTable();
  editor();
  markUnchecked();
  log(`已删除 ${count} 首。`);
}

function undo() {
  if (!state.history.length || !confirmDraft()) return;
  state.data = state.history.pop();
  state.selected.clear();
  state.dirty = true;
  buildTable();
  editor();
  markUnchecked();
  log('已撤销上一次曲目表操作。');
}

function applySort() {
  if (!ensureApplied()) return;
  const key = $('sort-key').value;
  const sorted = C.sortSongs(state.data.songs, key);
  if (sorted.every((s, i) => s === state.data.songs[i])) { log(`已经是按${C.SORTS[key].label}排列的顺序。`); return; }
  remember();
  state.data.songs = sorted;
  state.selected.clear();
  buildTable();
  editor();
  log(`已按${C.SORTS[key].label}重新排序，导出时按新顺序写入。可撤销。`, 'success');
}

function moveSelected(direction) {
  if (!state.selected.size || !ensureApplied()) return;
  const result = C.moveSongs(state.data.songs, state.selected, direction);
  if (result.songs.every((s, i) => s === state.data.songs[i])) return;
  remember();
  const activeSong = state.mode === 'song' ? state.data.songs[state.active] : null;
  state.data.songs = result.songs;
  state.selected = result.selected;
  if (activeSong) state.active = result.songs.indexOf(activeSong);
  buildTable();
  if (activeSong) editor('song', state.active);
  else editor();
  rows[direction < 0 ? Math.min(...state.selected) : Math.max(...state.selected)]?.tr.scrollIntoView({ block: 'nearest' });
}

function exportModified() {
  if (!ensureApplied() || !state.data) return;
  const issues = checkCurrent();
  if (issues.some(i => i.level === 'error')) { log('导出已暂停，请修正上方错误后重试。', 'error').scrollIntoView({ block: 'nearest' }); return; }
  download(JSON.stringify(state.data, null, 2) + '\n', `主songlist${stamp()}导出版`);
  state.dirty = false;
  renderControls();
  log('已请求下载修改版。使用时请将文件名改为 songlist。', 'success').scrollIntoView({ block: 'nearest' });
}

// ───────────────────────── 事件绑定 ─────────────────────────

for (const [key, sort] of Object.entries(C.SORTS)) $('sort-key').append(new Option(`按${sort.label}`, key));

$('load-main').onclick = () => $('main-file').click();
$('main-file').onchange = async e => { await loadMain(e.target.files[0]); e.target.value = ''; };
$('download-original').onclick = () => download(state.original, state.original.name);
$('load-child').onclick = () => { if (ensureApplied()) $('child-files').click(); };
$('child-files').onchange = async e => { const files = [...e.target.files]; e.target.value = ''; await appendChildren(files); };
$('editor').oninput = () => { state.draft = true; $('draft-label').textContent = '有尚未应用的修改'; renderControls(); };
$('edit-full').onclick = () => { if (confirmDraft()) editor(); };
$('apply').onclick = applyDraft;
$('delete').onclick = deleteSelected;
$('undo').onclick = undo;
$('sort-apply').onclick = applySort;
$('move-up').onclick = () => moveSelected(-1);
$('move-down').onclick = () => moveSelected(1);
$('check').onclick = () => { if (ensureApplied() && state.data) checkCurrent(); };
$('export').onclick = exportModified;
$('resources').onclick = () => $('resource-files').click();
$('resource-files').onchange = e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  useResources(files.map(f => ({ path: f.webkitRelativePath, size: f.size })), files[0].webkitRelativePath.split('/')[0] + '/');
  if (state.data) checkCurrent();
};
$('clear-log').onclick = () => $('log').replaceChildren();
$('close-error').onclick = () => $('error-dialog').close();
$('jump-error').onclick = () => {
  $('error-dialog').close();
  if (state.jumpTarget) jumpToLineColumn(state.jumpTarget.line, state.jumpTarget.column);
};
$('copy-error').onclick = async () => {
  try { await navigator.clipboard.writeText($('error-report').textContent); $('copy-state').textContent = '已复制'; }
  catch { $('copy-state').textContent = '可选中提示文字后手动复制'; }
};
$('try-demo').onclick = () => {
  const song = {
    id: 'sample_song', title_localized: { en: 'Example / 示例曲目' }, artist: 'Sample Artist',
    bpm: '160', bpm_base: 160, set: 'base', purchase: '', audioPreview: 0, audioPreviewEnd: 15000,
    side: 1, bg: 'vs_conflict', date: 1700000000, version: '1.0',
    difficulties: [{ ratingClass: 3, rating: 12, ratingPlus: true, chartDesigner: 'Sample', jacketDesigner: '' }],
  };
  loadMain(new File([JSON.stringify({ songs: [song] }, null, 2) + '\n'], '示例songlist'));
};

// 快捷键。编辑区内保留浏览器原生的 Ctrl+Z（撤销输入），只拦截 Ctrl+S。
document.addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]')) return;
  const inEditor = e.target === $('editor');
  const typing = inEditor || e.target.matches('input[type=search], input[type=text], select');
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (state.original && !state.busy) applyDraft();
  } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing) {
    e.preventDefault();
    if (!$('undo').disabled) undo();
  } else if (e.key === '/' && !typing && !mod) {
    e.preventDefault();
    $('search').focus();
    $('search').select();
  } else if (e.key === 'Escape' && e.target === $('search')) {
    $('search').value = '';
    applyFilter();
  } else if (e.key === 'Delete' && !typing && !$('delete').disabled) {
    e.preventDefault();
    deleteSelected();
  } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !inEditor && !$('move-up').disabled) {
    e.preventDefault();
    moveSelected(e.key === 'ArrowUp' ? -1 : 1);
  }
});

// 拖拽导入：未导入时第一个文件作为主表、其余作为子表；已导入时全部作为子表追加。
let dragDepth = 0;
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', e => {
  if (!hasFiles(e) || state.busy) return;
  e.preventDefault();
  if (dragDepth++ === 0) {
    $('drop-title').textContent = state.data ? '松开以追加子表' : '松开以导入主 songlist';
    $('drop-hint').textContent = state.data ? '支持 songlist 片段、JSON 和 zip，可同时拖入多个' : '支持 songlist、JSON 和 zip 谱面包；多个文件时第一个作为主表';
    $('drop-overlay').hidden = false;
  }
});
window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('dragleave', e => {
  if (!hasFiles(e)) return;
  if (--dragDepth <= 0) { dragDepth = 0; $('drop-overlay').hidden = true; }
});
window.addEventListener('drop', async e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $('drop-overlay').hidden = true;
  if (state.busy || document.querySelector('dialog[open]')) return;
  const files = [...e.dataTransfer.files].filter(f => f.size > 0 || f.type);
  if (!files.length) { log('没有可导入的文件。拖入文件夹请改用“选择资源文件夹”。', 'warning'); return; }
  if (state.data) await appendChildren(files);
  else {
    await loadMain(files[0]);
    if (state.data && files.length > 1) await appendChildren(files.slice(1));
  }
});

window.addEventListener('beforeunload', e => {
  if (state.dirty || state.draft) { e.preventDefault(); e.returnValue = ''; }
});

buildTable();
renderControls();
