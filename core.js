// Songlist Studio 核心逻辑：不依赖 DOM，浏览器和 Node（测试）共用。
(function (root) {
  'use strict';

  const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  const clone = x => JSON.parse(JSON.stringify(x));
  const MAX_TEXT_BYTES = 20 * 1024 * 1024;
  const RATING_CLASSES = ['PST', 'PRS', 'FTR', 'BYD', 'ETR'];

  // ───────────────────────── 严格 JSON 解析 ─────────────────────────

  class JsonProblem extends Error {
    constructor(text, pos, reason, suggestion, source) {
      super(reason);
      this.name = 'JsonProblem';
      this.text = text;
      this.pos = pos;
      this.reason = reason;
      this.suggestion = suggestion;
      this.source = source;
      const prefix = text.slice(0, pos).split('\n');
      this.line = prefix.length;
      this.column = prefix.at(-1).length + 1;
    }
  }

  // 自写解析器：各浏览器给出一致的错误位置，并拒绝重复键、非法数字。
  // options.sequence=true 时允许顶层是逗号分隔的多个值（子表片段 {..},{..}），返回数组。
  function strictJSON(text, source = '当前输入', options = {}) {
    let p = text.charCodeAt(0) === 0xfeff ? 1 : 0;

    const fail = (reason, suggestion, pos = p) => {
      const c = text[pos];
      if (c && '“”‘’'.includes(c)) suggestion += '\n请将字符串界定符换成英文双引号 "。';
      if (c && '，：｛｝［］'.includes(c)) suggestion += '\n请使用英文结构标点 , : { } [ ]。';
      if (text.slice(pos, pos + 2) === '//' || text.slice(pos, pos + 2) === '/*') suggestion += '\nJSON 不支持注释，请移除注释文字。';
      if (pos >= text.length) suggestion += '\n已到达文件末尾，请检查缺少的值、引号或闭合括号。';
      throw new JsonProblem(text, pos, reason, suggestion, source);
    };

    function ws() {
      while (/[\t\n\r ]/.test(text[p] || '\0')) p++;
    }

    function string() {
      const start = p++;
      while (p < text.length) {
        const c = text[p++];
        if (c === '"') return JSON.parse(text.slice(start, p));
        if (c.charCodeAt(0) < 32) fail('字符串中含未转义的换行或控制字符。', '字符串内换行写为 \\n，制表符写为 \\t。', p - 1);
        if (c === '\\') {
          const esc = text[p++];
          if (esc === 'u') {
            if (!/^[0-9a-fA-F]{4}$/.test(text.slice(p, p + 4))) fail('Unicode 转义格式不完整。', '\\u 后需要 4 个十六进制字符，例如 \\u4e2d；也可直接填写中文。', p - 2);
            p += 4;
          } else if (!esc || !'"\\/bfnrt'.includes(esc)) {
            fail('字符串中出现非法转义。', 'JSON 支持 \\n、\\t、\\"、\\\\ 等转义。路径可使用 /。', p - 2);
          }
        }
      }
      fail('字符串缺少结束双引号。', '补全英文双引号。字符串内的双引号需要写为 \\"。', start);
    }

    function value(depth = 0) {
      ws();
      if (depth > 150) fail('JSON 嵌套层级过深。', 'songlist 通常只需数层结构，请检查意外重复的括号。');
      const c = text[p];
      if (c === '"') return string();

      if (c === '{') {
        p++; ws();
        const result = {}, keys = new Set();
        if (text[p] === '}') { p++; return result; }
        while (true) {
          ws();
          const at = p;
          if (text[p] !== '"') fail('对象字段名缺失或未使用英文双引号。', '例如："id": "example"。检查上一字段后的逗号。');
          const key = string();
          if (keys.has(key)) fail(`字段 "${key}" 重复。`, '同一个对象内每个字段只能出现一次，请保留正确的值并删除重复字段。', at);
          keys.add(key); ws();
          if (text[p] !== ':') fail('字段名后缺少英文冒号。', '例如："id" "example" 改为 "id": "example"。');
          p++;
          const v = value(depth + 1);
          // defineProperty 让 "__proto__" 这类键成为普通自有属性，避免原型污染。
          Object.defineProperty(result, key, { value: v, enumerable: true, configurable: true, writable: true });
          ws();
          if (text[p] === '}') { p++; return result; }
          if (text[p] !== ',') fail('字段之间缺少逗号，或对象缺少闭合括号。', '检查当前位置和上一字段。字段之间加英文逗号，最后使用 } 闭合。');
          const comma = p++; ws();
          if (text[p] === '}') fail('对象最后一个字段后有多余逗号。', '删除 } 前的逗号，例如 {"id":"x",} 改为 {"id":"x"}。', comma);
        }
      }

      if (c === '[') {
        p++; ws();
        const result = [];
        if (text[p] === ']') { p++; return result; }
        while (true) {
          result.push(value(depth + 1)); ws();
          if (text[p] === ']') { p++; return result; }
          if (text[p] !== ',') fail('数组项目之间缺少逗号，或数组缺少闭合括号。', '曲目对象之间需要英文逗号，数组最后使用 ] 闭合。');
          const comma = p++; ws();
          if (text[p] === ']') fail('数组最后一个项目后有多余逗号。', '删除 ] 前的逗号，例如 [1,2,] 改为 [1,2]。', comma);
        }
      }

      for (const [word, v] of [['true', true], ['false', false], ['null', null]]) {
        if (text.startsWith(word, p)) { p += word.length; return v; }
      }

      const match = text.slice(p, p + 400).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
      if (match) {
        const at = p;
        p += match[0].length;
        const n = Number(match[0]);
        if (!Number.isFinite(n) || (Number.isInteger(n) && !Number.isSafeInteger(n))) {
          fail('数值超出浏览器可精确表示的范围。', '检查是否输入了过长的整数；文本标识请使用字符串，避免精度丢失。', at);
        }
        return n;
      }
      fail('当前位置缺少合法的 JSON 值。', '检查空冒号、重复逗号、非法数值。布尔值写为 true/false，空值写为 null。');
    }

    if (options.sequence) {
      const items = [value()];
      ws();
      while (text[p] === ',') {
        p++; ws();
        if (p >= text.length) break;
        items.push(value()); ws();
      }
      if (p < text.length) fail('片段之间缺少逗号，或存在多余内容。', '多个曲目对象之间用英文逗号分隔，例如 {"id":"a"},{"id":"b"}。');
      return items;
    }

    const result = value(); ws();
    if (p < text.length) fail('完整 JSON 后存在额外内容。', '总表保留一个顶层对象：{"songs":[曲目1,曲目2]}。请检查多余对象、逗号或说明文字。');
    return result;
  }

  function formatError(e) {
    if (!(e instanceof JsonProblem)) return e.message || String(e);
    const lines = e.text.split('\n'), rows = [];
    for (let i = Math.max(0, e.line - 3); i < Math.min(lines.length, e.line + 2); i++) {
      const line = lines[i].replace(/\r$/, '');
      const offset = i === e.line - 1 ? Math.max(0, e.column - 81) : 0;
      const prefix = offset ? '…' : '';
      rows.push(`${String(i + 1).padStart(5)} | ${prefix}${line.slice(offset, offset + 240).replace(/\t/g, '    ')}${line.length > offset + 240 ? '…' : ''}`);
      if (i === e.line - 1) {
        const pad = line.slice(offset, e.column - 1).replace(/\t/g, '    ').length + prefix.length;
        rows.push('      | ' + ' '.repeat(pad) + '^ 检测位置');
      }
    }
    return `JSON 语法错误\n文件：${e.source}\n位置：第 ${e.line} 行，第 ${e.column} 列（从 1 开始）\n\n附近原文：\n${rows.join('\n')}\n\n可能原因：${e.reason}\n修改建议：${e.suggestion}\n\n真正的错误可能位于上一字段或上一行。修正后再次检查，可继续定位后续错误。`;
  }

  // ───────────────────────── songlist 读取与合并 ─────────────────────────

  // 主表：必须是 {"songs":[...]}。
  // 子表（child=true）还接受：单曲对象、多个曲目对象片段 {..},{..}、曲目数组、末尾多余逗号。
  function parseSonglist(text, child = false, source = '当前输入') {
    const notes = [];
    let data;
    if (child) {
      if (/,\s*$/.test(text)) {
        text = text.replace(/,(\s*)$/, '$1');
        notes.push('已去除子表片段的末尾逗号');
      }
      const items = strictJSON(text, source, { sequence: true });
      if (items.length > 1) {
        data = { songs: items };
        notes.push(`已将 ${items.length} 个曲目片段合并为 songs 数组`);
      } else {
        data = items[0];
        if (Array.isArray(data)) {
          data = { songs: data };
          notes.push('已将曲目数组包装为 songs 对象');
        } else if (object(data) && typeof data.id === 'string' && !Object.hasOwn(data, 'songs')) {
          data = { songs: [data] };
          notes.push('已将单曲对象包装为 songs 数组');
        }
      }
    } else {
      data = strictJSON(text, source);
    }
    if (!object(data) || !Array.isArray(data.songs)) throw new Error('顶层必须是包含 songs 数组的对象。示例：{"songs": [...]}');
    if (data.songs.some(s => !object(s))) throw new Error('songs 数组中的每一项都应是曲目对象。');
    return { data, notes };
  }

  // 追加子表。ID 忽略大小写去重；子表有缺失 id 时整体不合并（原子操作）。
  function merge(data, child) {
    const result = clone(data);
    const ids = new Set(result.songs.filter(s => typeof s.id === 'string').map(s => s.id.toLowerCase()));
    const skipped = [], added = [];
    for (const song of child.songs) {
      if (typeof song.id !== 'string' || !song.id.trim()) throw new Error('子表存在缺失或空白 id。本次子表未合并。');
      const key = song.id.toLowerCase();
      if (ids.has(key)) skipped.push(song.id);
      else { ids.add(key); added.push(clone(song)); }
    }
    result.songs.push(...added);
    return { data: result, added: added.length, skipped };
  }

  // ───────────────────────── 字段检查 ─────────────────────────

  const UNSAFE_ID = s =>
    typeof s !== 'string' || !s.trim() ||
    /[<>:"/\\|?*\x00-\x1f]/.test(s) || /[. ]$/.test(s) || /^\.{1,2}$/.test(s) ||
    /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(s);

  function validate(data) {
    const issues = [], seen = new Map();
    const add = (level, index, field, message) => issues.push({ level, index, field, message });
    if (!object(data) || !Array.isArray(data.songs)) return [{ level: 'error', index: null, field: 'songs', message: '顶层缺少 songs 数组' }];
    if (!data.songs.length) add('warning', null, 'songs', '曲目表为空');

    data.songs.forEach((s, i) => {
      if (!object(s)) { add('error', i, '', '曲目必须是对象'); return; }

      for (const k of ['id', 'title_localized', 'bpm', 'bpm_base', 'set', 'side', 'bg', 'difficulties']) {
        if (!Object.hasOwn(s, k)) add('error', i, k, `缺少字段 ${k}`);
      }
      if (UNSAFE_ID(s.id)) add('error', i, 'id', 'id 应为非空、安全的 Windows 文件夹名');
      if (typeof s.id === 'string') {
        const key = s.id.toLowerCase();
        if (seen.has(key)) add('error', i, 'id', `重复 ID；首次出现在第 ${seen.get(key) + 1} 首（忽略大小写）`);
        else seen.set(key, i);
        if (s.id !== s.id.trim()) add('warning', i, 'id', 'id 含首尾空白');
      }

      if (!object(s.title_localized) || typeof s.title_localized.en !== 'string' || !s.title_localized.en.trim()) {
        add('error', i, 'title_localized.en', '需要非空曲名，允许中文及 Unicode 符号');
      } else if (Object.values(s.title_localized).some(v => typeof v !== 'string')) {
        add('error', i, 'title_localized', '本地化曲名应为字符串');
      }
      if (!Object.hasOwn(s, 'artist')) add('warning', i, 'artist', '缺少 artist；请确认 artist_localized 与游戏版本兼容');

      for (const k of ['artist', 'bpm', 'set', 'bg', 'bg_inverse', 'purchase', 'version']) {
        if (Object.hasOwn(s, k) && typeof s[k] !== 'string') add('error', i, k, `${k} 应为字符串`);
      }
      for (const k of ['set', 'bg', 'bg_inverse']) {
        if (typeof s[k] === 'string' && !s[k].trim()) add('warning', i, k, `${k} 为空，请确认配置`);
      }
      if (typeof s.bpm_base !== 'number' || !Number.isFinite(s.bpm_base) || s.bpm_base <= 0) {
        add('warning', i, 'bpm_base', 'bpm_base 应为正数；特殊占位曲目可人工确认');
      }
      if (!Number.isInteger(s.side) || s.side < 0 || s.side > 3) add('error', i, 'side', 'side 应为整数 0~3');

      for (const k of ['audioPreview', 'audioPreviewEnd', 'date']) {
        if (!Object.hasOwn(s, k)) add('warning', i, k, `缺少 ${k}`);
        else if (!Number.isSafeInteger(s[k]) || s[k] < 0) add('error', i, k, `${k} 应为非负整数`);
      }
      if (typeof s.audioPreview === 'number' && typeof s.audioPreviewEnd === 'number' && s.audioPreviewEnd <= s.audioPreview) {
        add('warning', i, 'audioPreviewEnd', '预览结束时间应大于开始时间，单位为毫秒');
      }
      for (const k of ['remote_dl', 'world_unlock', 'ratingPlus']) {
        if (Object.hasOwn(s, k) && typeof s[k] !== 'boolean') add('error', i, k, `${k} 应为 true 或 false`);
      }

      if (!Array.isArray(s.difficulties) || !s.difficulties.length) { add('error', i, 'difficulties', 'difficulties 应为非空数组'); return; }
      const classes = new Set();
      s.difficulties.forEach((d, j) => {
        const field = `difficulties[${j}]`;
        if (!object(d)) { add('error', i, field, '难度项应为对象'); return; }
        if (!Number.isInteger(d.ratingClass) || d.ratingClass < 0 || d.ratingClass > 4) add('error', i, field + '.ratingClass', 'ratingClass 应为 0~4：PST / PRS / FTR / BYD / ETR');
        else if (classes.has(d.ratingClass)) add('error', i, field + '.ratingClass', 'ratingClass 重复');
        else classes.add(d.ratingClass);
        if (!Number.isInteger(d.rating)) add('error', i, field + '.rating', 'rating 应为整数，加号通过 ratingPlus 表示');
        else if (d.rating < -1) add('warning', i, field + '.rating', '等级小于 -1，请确认特殊占位值');
        for (const k of ['chartDesigner', 'jacketDesigner']) {
          if (typeof d[k] !== 'string') add('error', i, field + '.' + k, `${k} 应为字符串，允许空字符串`);
        }
        for (const k of ['ratingPlus', 'legacy11']) {
          if (Object.hasOwn(d, k) && typeof d[k] !== 'boolean') add('error', i, field + '.' + k, `${k} 应为 true 或 false`);
        }
      });
    });
    return issues;
  }

  // ───────────────────────── 资源检查 ─────────────────────────

  // files 中每项需要 path（zip 条目）或 webkitRelativePath（文件夹选择），以及 size。
  // 曲目目录按目录名匹配 id，可位于任意层级（Charts/<id>、songs/<id>、<id> 等）。
  function resourceCheck(data, files) {
    const issues = [];
    const add = (i, k, m) => issues.push({ level: 'warning', index: i, field: k, message: m });
    const paths = new Map();      // 完整路径 → 文件
    const dirsByName = new Map(); // 目录名 → [以 / 结尾的目录路径]
    const backgrounds = new Set(); // 位于 bg 目录下的图片文件名（去扩展名）

    for (const f of files) {
      const path = String(f.path ?? f.webkitRelativePath ?? f.name).replace(/\\/g, '/');
      paths.set(path, f);
      const parts = path.split('/');
      for (let k = 1; k < parts.length; k++) {
        const name = parts[k - 1], dir = parts.slice(0, k).join('/') + '/';
        const list = dirsByName.get(name) || [];
        if (!list.includes(dir)) list.push(dir);
        dirsByName.set(name, list);
      }
      const file = parts.at(-1), ext = file.match(/\.(jpe?g|png)$/i);
      if (ext && parts.slice(0, -1).includes('bg')) backgrounds.add(file.slice(0, -ext[0].length));
    }

    const hasSongFiles = dir => ['base.ogg', 'base.jpg', '0.aff', '1.aff', '2.aff', '3.aff', '4.aff'].some(n => paths.has(dir + n));

    data.songs.forEach((s, i) => {
      if (!object(s) || typeof s.id !== 'string' || /[\/\\]/.test(s.id)) return;
      const candidates = dirsByName.get(s.id) || [];
      const base = candidates.find(hasSongFiles) || candidates[0];
      if (!base) {
        add(i, 'resources', `所选资源中未找到曲目目录 ${s.id}/`);
      } else {
        for (const name of ['base.ogg', 'base.jpg', 'base_256.jpg']) {
          const f = paths.get(base + name);
          if (!f) add(i, 'resources', `缺少 ${name}，请确认难度专用资源`);
          else if (!f.size) add(i, 'resources', `${name} 是空文件`);
        }
        if (Array.isArray(s.difficulties)) {
          for (const d of s.difficulties) {
            if (object(d) && Number.isInteger(d.ratingClass) && d.ratingClass >= 0 && d.ratingClass <= 4 && d.rating > 0 && !paths.has(base + d.ratingClass + '.aff')) {
              add(i, 'resources', `缺少 ${d.ratingClass}.aff；占位难度请人工确认`);
            }
          }
        }
      }
      for (const k of ['bg', 'bg_inverse']) {
        if (typeof s[k] !== 'string' || !s[k].trim()) continue;
        const inSongDir = base && ['.jpg', '.png', '.jpeg'].some(ext => paths.has(base + s[k] + ext));
        if (!backgrounds.has(s[k]) && !inSongDir) add(i, k, `所选资源中未找到背景 ${s[k]}`);
      }
    });
    return issues;
  }

  // ───────────────────────── 排序与移动 ─────────────────────────

  const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });
  const titleOf = s => (object(s.title_localized) && typeof s.title_localized.en === 'string' ? s.title_localized.en : undefined);
  const artistOf = s => (typeof s.artist === 'string' ? s.artist : object(s.artist_localized) && typeof s.artist_localized.en === 'string' ? s.artist_localized.en : undefined);

  const SORTS = {
    id: { label: 'ID', get: s => s.id, type: 'text' },
    title: { label: '曲名', get: titleOf, type: 'text' },
    artist: { label: '艺术家', get: artistOf, type: 'text' },
    set: { label: '曲包 set', get: s => s.set, type: 'text' },
    'date-desc': { label: '日期（新→旧）', get: s => s.date, type: 'number', desc: true },
    'date-asc': { label: '日期（旧→新）', get: s => s.date, type: 'number' },
    bpm: { label: 'bpm_base', get: s => s.bpm_base, type: 'number' },
  };

  // 稳定排序；缺失或类型不符的值统一排在末尾，保持原有相对顺序。
  function sortSongs(songs, key) {
    const sort = SORTS[key];
    if (!sort) throw new Error(`未知的排序方式：${key}`);
    const valid = v => (sort.type === 'number' ? typeof v === 'number' && Number.isFinite(v) : typeof v === 'string' && v !== '');
    return songs
      .map((song, index) => ({ song, index, v: sort.get(song) }))
      .sort((a, b) => {
        const va = valid(a.v), vb = valid(b.v);
        if (va !== vb) return va ? -1 : 1;
        let c = 0;
        if (va) c = sort.type === 'number' ? a.v - b.v : collator.compare(a.v, b.v);
        if (sort.desc) c = -c;
        return c || a.index - b.index;
      })
      .map(x => x.song);
  }

  // 把选中的曲目整体上移或下移一位；被选中的相邻曲目一起移动。
  function moveSongs(songs, selected, direction) {
    const list = songs.slice();
    const flags = songs.map((_, i) => selected.has(i));
    const step = direction < 0 ? -1 : 1;
    const order = [...list.keys()];
    if (step > 0) order.reverse();
    for (const i of order) {
      const j = i + step;
      if (!flags[i] || j < 0 || j >= list.length || flags[j]) continue;
      [list[i], list[j]] = [list[j], list[i]];
      [flags[i], flags[j]] = [flags[j], flags[i]];
    }
    const next = new Set();
    flags.forEach((f, i) => { if (f) next.add(i); });
    return { songs: list, selected: next };
  }

  // ───────────────────────── 带路径位置的 JSON 序列化 ─────────────────────────

  // 输出与 JSON.stringify(value, null, 2) 完全一致，同时记录每个字段在文本中的起止位置，
  // 例如 paths.get('difficulties[0].rating') → [start, end]，用于“问题跳转”时选中对应字段。
  function stringifyWithPaths(value, indent = 2) {
    let out = '';
    const paths = new Map();
    const pad = depth => ' '.repeat(depth * indent);
    const write = (v, depth, path) => {
      if (Array.isArray(v)) {
        if (!v.length) { out += '[]'; return; }
        out += '[\n';
        v.forEach((x, i) => {
          out += pad(depth + 1);
          const p = `${path}[${i}]`, start = out.length;
          write(x, depth + 1, p);
          paths.set(p, [start, out.length]);
          out += i < v.length - 1 ? ',\n' : '\n';
        });
        out += pad(depth) + ']';
      } else if (object(v)) {
        const keys = Object.keys(v);
        if (!keys.length) { out += '{}'; return; }
        out += '{\n';
        keys.forEach((k, i) => {
          out += pad(depth + 1);
          const p = path ? `${path}.${k}` : k, start = out.length;
          out += JSON.stringify(k) + ': ';
          write(v[k], depth + 1, p);
          paths.set(p, [start, out.length]);
          out += i < keys.length - 1 ? ',\n' : '\n';
        });
        out += pad(depth) + '}';
      } else {
        out += JSON.stringify(v);
      }
    };
    write(value, 0, '');
    return { text: out, paths };
  }

  // 找到字段的位置；字段不存在时（例如“缺少字段 bpm”）逐级退回父路径。
  function locateField(paths, field) {
    let f = field;
    while (f) {
      if (paths.has(f)) return paths.get(f);
      const cut = Math.max(f.lastIndexOf('.'), f.lastIndexOf('['));
      if (cut <= 0) break;
      f = f.slice(0, cut);
    }
    return null;
  }

  // ───────────────────────── zip 读取 ─────────────────────────

  // 只读中央目录和需要的条目，不会把整个 zip 读进内存（带音频的谱面包可能上百 MB）。
  // 解压使用浏览器自带的 DecompressionStream('deflate-raw')，无第三方依赖。
  const readBytes = async (blob, start, end) => new Uint8Array(await blob.slice(start, end).arrayBuffer());

  function decodeName(bytes, utf8Flag) {
    if (utf8Flag) return new TextDecoder('utf-8').decode(bytes);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { return new TextDecoder('gb18030').decode(bytes); } // Windows 中文系统打包的 zip 常用 GBK 文件名
  }

  async function readZip(blob) {
    const tailLen = Math.min(blob.size, 65557);
    const tail = await readBytes(blob, blob.size - tailLen, blob.size);
    const tv = new DataView(tail.buffer);
    let e = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tv.getUint32(i, true) === 0x06054b50) { e = i; break; }
    }
    if (e < 0) throw new Error('不是有效的 zip 文件，或文件已损坏。');
    const count = tv.getUint16(e + 10, true), cdSize = tv.getUint32(e + 12, true), cdOffset = tv.getUint32(e + 16, true);
    if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('暂不支持 ZIP64 格式（超过 4 GB 或条目过多的压缩包）。请解压后选择 songlist 文件。');

    const cd = await readBytes(blob, cdOffset, cdOffset + cdSize);
    const v = new DataView(cd.buffer);
    const entries = [];
    let p = 0;
    for (let n = 0; n < count; n++) {
      if (p + 46 > cd.length || v.getUint32(p, true) !== 0x02014b50) throw new Error('zip 中央目录损坏。');
      const flags = v.getUint16(p + 8, true), method = v.getUint16(p + 10, true);
      const compressedSize = v.getUint32(p + 20, true), size = v.getUint32(p + 24, true);
      const nameLen = v.getUint16(p + 28, true), extraLen = v.getUint16(p + 30, true), commentLen = v.getUint16(p + 32, true);
      const offset = v.getUint32(p + 42, true);
      const name = decodeName(cd.subarray(p + 46, p + 46 + nameLen), flags & 0x800).replace(/\\/g, '/');
      entries.push({ name, path: name, size, compressedSize, method, flags, offset, dir: name.endsWith('/') });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  async function zipEntryBytes(blob, entry) {
    if (entry.flags & 1) throw new Error(`${entry.name} 已加密，无法读取。`);
    const head = await readBytes(blob, entry.offset, entry.offset + 30);
    const hv = new DataView(head.buffer);
    if (hv.getUint32(0, true) !== 0x04034b50) throw new Error('zip 条目头损坏。');
    const start = entry.offset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
    const data = blob.slice(start, start + entry.compressedSize);
    if (entry.method === 0) return new Uint8Array(await data.arrayBuffer());
    if (entry.method === 8) {
      const stream = data.stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    throw new Error(`不支持的 zip 压缩方式（${entry.method}），请改用标准 zip 或解压后导入。`);
  }

  // 候选 songlist：文件名为 songlist 或 songlist.json，排除 macOS 附加目录；浅层路径优先。
  function songlistEntries(entries) {
    return entries
      .filter(e => !e.dir && !/(^|\/)__MACOSX\//.test(e.name) && /(^|\/)songlist(\.json)?$/i.test(e.name))
      .sort((a, b) => a.name.split('/').length - b.name.split('/').length || a.name.localeCompare(b.name));
  }

  const isZipHeader = bytes => bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

  // ───────────────────────── 编码识别 ─────────────────────────

  function decodeText(buffer) {
    const bytes = new Uint8Array(buffer);
    let encoding = 'utf-8';
    if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
    if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
    try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); }
    catch {
      try { return new TextDecoder('gb18030', { fatal: true }).decode(bytes); }
      catch { throw new Error('无法识别文件编码，请使用 UTF-8。'); }
    }
  }

  const api = {
    JsonProblem, strictJSON, parseSonglist, formatError, validate, merge, resourceCheck,
    sortSongs, moveSongs, SORTS, titleOf, artistOf, RATING_CLASSES,
    stringifyWithPaths, locateField,
    readZip, zipEntryBytes, songlistEntries, isZipHeader, decodeText, MAX_TEXT_BYTES,
    clone, object,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SonglistCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
