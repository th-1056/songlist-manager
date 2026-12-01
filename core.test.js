const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const zlib = require('node:zlib');
const C = require('./core.js');

const song = id => ({
  id, title_localized: { en: 'Σ / 中文' }, artist: 'Artist', bpm: '160', bpm_base: 160, set: 'base', side: 1,
  bg: 'vs_conflict', audioPreview: 0, audioPreviewEnd: 1000, date: 100,
  difficulties: [{ ratingClass: 3, rating: 12, ratingPlus: true, chartDesigner: '', jacketDesigner: '' }],
});

// 构造最小 zip：entries = [{name, data(Buffer), deflate?, nameBytes?, utf8?}]
function makeZip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = e.nameBytes || Buffer.from(e.name, 'utf8');
    const body = e.deflate ? zlib.deflateRawSync(e.data) : e.data;
    const flags = e.utf8 === false ? 0 : 0x800;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(e.deflate ? 8 : 0, 8); local.writeUInt32LE(zlib.crc32(e.data), 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(e.data.length, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8); central.writeUInt16LE(e.deflate ? 8 : 0, 10); central.writeUInt32LE(zlib.crc32(e.data), 16);
    central.writeUInt32LE(body.length, 20); central.writeUInt32LE(e.data.length, 24); central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return new Blob([Buffer.concat([...locals, cd, end])]);
}

test('Unicode and unknown fields survive merge without mutation', () => {
  const a = { songs: [song('one')], extra: { value: '保留' } };
  const before = JSON.stringify(a);
  const r = C.merge(a, { songs: [song('ONE'), song('two')] });
  assert.equal(r.added, 1);
  assert.deepEqual(r.skipped, ['ONE']);
  assert.equal(JSON.stringify(a), before);
  assert.deepEqual(r.data.extra, a.extra);
  assert.equal(C.validate(r.data).length, 0);
});

test('Single object and trailing fragment comma', () => {
  const r = C.parseSonglist(JSON.stringify(song('one')) + ',\n', true);
  assert.equal(r.data.songs.length, 1);
  assert.equal(r.notes.length, 2);
});

test('Child fragments: several objects, arrays, and missing comma location', () => {
  const r = C.parseSonglist(`${JSON.stringify(song('a'))},\n${JSON.stringify(song('b'))},`, true);
  assert.deepEqual(r.data.songs.map(s => s.id), ['a', 'b']);
  assert.equal(C.parseSonglist(JSON.stringify([song('x'), song('y')]), true).data.songs.length, 2);
  let err;
  try { C.parseSonglist('{"id":"a"}\n{"id":"b"}', true, 'child'); } catch (e) { err = e; }
  assert.ok(err instanceof C.JsonProblem);
  assert.equal(err.line, 2);
  assert.throws(() => C.parseSonglist('{"id":"a"},{"id":"b"}', false));
});

test('Invalid child merge is atomic', () => {
  const a = { songs: [song('one')] };
  assert.throws(() => C.merge(a, { songs: [song('two'), {}] }));
  assert.equal(a.songs.length, 1);
});

test('Syntax locations and repair advice', () => {
  const cases = [
    ['\n\n{\n"songs": [1,]\n}', 4, '多余逗号'], ['{"songs": [],}', 1, '多余逗号'], ['{"songs" []}', 1, '冒号'],
    ['{"songs": [] "a": 1}', 1, '逗号'], ['{"songs": [', 1, '文件末尾'], ['{"songs": "abc}', 1, '双引号'],
    ['{"songs":"a\\q"}', 1, '转义'], ['{“songs”:[]}', 1, '英文双引号'], ['{"songs":[]，}', 1, '英文结构标点'],
    ['{"songs":// comment\n[]}', 1, '不支持注释'], ['{"songs":[]} {}', 1, '额外内容'],
  ];
  for (const [text, line, word] of cases) {
    let err;
    try { C.parseSonglist(text, false, 'songlist.json'); } catch (e) { err = e; }
    assert.ok(err instanceof C.JsonProblem);
    assert.equal(err.line, line);
    const report = C.formatError(err);
    assert.ok(report.includes(word), report);
    assert.ok(report.includes('songlist.json'));
    assert.ok(report.includes('^ 检测位置'));
  }
});

test('Duplicate keys, unsafe numbers and non-finite constants rejected', () => {
  for (const text of ['{"songs":[],"songs":[]}', '{"x":NaN}', '{"x":Infinity}', '{"x":9007199254740993}', '{"x":1e999}']) {
    assert.throws(() => C.strictJSON(text));
  }
});

test('Prototype keys are plain own properties', () => {
  const obj = C.strictJSON('{"__proto__":{"polluted":true},"songs":[]}');
  assert.ok(Object.hasOwn(obj, '__proto__'));
  assert.equal({}.polluted, undefined);
  assert.ok(JSON.stringify(C.clone(obj)).includes('__proto__'));
});

test('Invalid fields and case-insensitive IDs report separately', () => {
  const s = song('bad');
  s.side = true;
  s.difficulties[0].ratingPlus = 'true';
  s.difficulties.push({ ...s.difficulties[0] });
  const issues = C.validate({ songs: [s, song('BAD')] });
  assert.ok(issues.filter(i => i.level === 'error').length >= 4);
  assert.ok(issues.some(i => i.field === 'id'));
});

test('Nested depth and numeric format', () => {
  assert.throws(() => C.strictJSON('['.repeat(160) + '0' + ']'.repeat(160)));
  for (const text of ['01', '-01', '1.', '[1 2]']) assert.throws(() => C.strictJSON(text));
  assert.deepEqual(C.strictJSON('{"x":[true,false,null,-1,2.5,1e2]}'), { x: [true, false, null, -1, 2.5, 100] });
});

test('Large input parses in linear time', () => {
  const big = JSON.stringify({ songs: Array.from({ length: 3000 }, (_, i) => song('s' + i)) });
  const t = Date.now();
  assert.equal(C.parseSonglist(big).data.songs.length, 3000);
  assert.ok(Date.now() - t < 2000, `解析耗时 ${Date.now() - t} ms`);
});

test('Resource folder existence and empty files', () => {
  const files = [{ webkitRelativePath: 'Project/Charts/one/base.ogg', size: 0 }];
  const issues = C.resourceCheck({ songs: [song('one')] }, files);
  assert.ok(issues.some(i => i.message.includes('空文件')));
  assert.ok(issues.some(i => i.message.includes('3.aff')));
});

test('Resource check finds song folders and backgrounds at any depth', () => {
  const files = ['pack/songs/one/base.ogg', 'pack/songs/one/base.jpg', 'pack/songs/one/base_256.jpg', 'pack/songs/one/3.aff', 'pack/img/bg/1080/vs_conflict.jpg']
    .map(path => ({ path, size: 10 }));
  assert.deepEqual(C.resourceCheck({ songs: [song('one')] }, files), []);
  const missing = C.resourceCheck({ songs: [song('two')] }, files);
  assert.ok(missing.some(i => i.message.includes('two/')));
});

test('Sorting is stable and puts missing values last', () => {
  const songs = [song('b'), song('a'), song('C'), { ...song('x'), date: undefined }, song('a2')];
  songs[0].date = 5; songs[1].date = 9; songs[2].date = 5; songs[4].date = 1;
  assert.deepEqual(C.sortSongs(songs, 'id').map(s => s.id), ['a', 'a2', 'b', 'C', 'x']);
  assert.deepEqual(C.sortSongs(songs, 'date-desc').map(s => s.id), ['a', 'b', 'C', 'a2', 'x']);
  assert.deepEqual(C.sortSongs(songs, 'date-asc').map(s => s.id), ['a2', 'b', 'C', 'a', 'x']);
  assert.equal(songs[0].id, 'b', '原数组不被修改');
});

test('Move selected songs up and down as a block', () => {
  const songs = ['a', 'b', 'c', 'd', 'e'];
  let r = C.moveSongs(songs, new Set([2, 3]), -1);
  assert.deepEqual(r.songs, ['a', 'c', 'd', 'b', 'e']);
  assert.deepEqual([...r.selected], [1, 2]);
  r = C.moveSongs(songs, new Set([0, 4]), -1);
  assert.deepEqual(r.songs, ['a', 'b', 'c', 'e', 'd'], '已在顶端的不动，其余照常上移');
  r = C.moveSongs(songs, new Set([0, 4]), 1);
  assert.deepEqual(r.songs, ['b', 'a', 'c', 'd', 'e']);
});

test('stringifyWithPaths matches JSON.stringify and locates fields', () => {
  const value = C.strictJSON('{"__proto__":{"a":1},"songs":[],"o":{},"s":"引号\\"","n":-0.5}');
  value.list = [song('one'), [1, [2]], null];
  const { text, paths } = C.stringifyWithPaths(value);
  assert.equal(text, JSON.stringify(value, null, 2));
  const s = song('one');
  const r = C.stringifyWithPaths(s);
  const [start, end] = C.locateField(r.paths, 'difficulties[0].rating');
  assert.equal(r.text.slice(start, end), '"rating": 12');
  assert.ok(r.text.slice(...C.locateField(r.paths, 'difficulties[0].missing')).startsWith('{'));
  assert.equal(C.locateField(r.paths, 'nothing'), null);
});

test('Zip: finds songlist, inflates deflate and stored entries, reads GBK names', async () => {
  const main = Buffer.from(JSON.stringify({ songs: [song('one')] }));
  const zip = makeZip([
    { name: 'pack/songs/one/base.ogg', data: Buffer.from('ogg') },
    { name: '__MACOSX/pack/songs/._songlist', data: Buffer.from('x') },
    { name: 'pack/songs/songlist', data: main, deflate: true },
    { name: 'pack/songlist.json', data: main },
    { name: '曲包/说明.txt', nameBytes: Buffer.from([0xc7, 0xfa, 0xb0, 0xfc, 0x2f, 0x61]), data: Buffer.from('a'), utf8: false },
  ]);
  const entries = await C.readZip(zip);
  assert.equal(entries.length, 5);
  assert.equal(entries[4].name, '曲包/a');
  const candidates = C.songlistEntries(entries);
  assert.deepEqual(candidates.map(e => e.name), ['pack/songlist.json', 'pack/songs/songlist']);
  for (const entry of candidates) {
    const bytes = await C.zipEntryBytes(zip, entry);
    assert.equal(C.parseSonglist(C.decodeText(bytes)).data.songs[0].id, 'one');
  }
  assert.ok(C.isZipHeader(new Uint8Array(await zip.slice(0, 4).arrayBuffer())));
  await assert.rejects(C.readZip(new Blob([main])), /zip/);
});

test('Existing real songlist parses without schema errors when available', () => {
  const path = 'F:/Arcaea Fanmade/songlist';
  if (!fs.existsSync(path)) return;
  const { data } = C.parseSonglist(fs.readFileSync(path, 'utf8'));
  assert.ok(data.songs.length >= 51);
  assert.equal(C.validate(data).filter(i => i.level === 'error').length, 0);
  assert.equal(C.stringifyWithPaths(data).text, JSON.stringify(data, null, 2));
});
