// tests/ink.test.mjs — 纯逻辑单元测试（node --test tests/）。
// 覆盖：自然排序、文件名清理、编码判定、分章与兜底切块、字数权重、EPUB 路径 / 图片分类、
// 漫画条目过滤、备份校验与统计归一、高亮拆分。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  naturalCompare, naturalSort, isJunkEntry, isComicImage, cleanTitle, pct, clamp,
  bytesToSize, fmtDuration, highlightParts, isZipBytes, dateKey, dayKeyOffset,
} from '../js/util.js';
import {
  CHAPTER_RE, decodeBuffer, normalizeText, extractMeta, splitChapters, chunkByLength,
  parseTxtBuffer, charPrefix, paragraphsOf,
} from '../js/txt.js';
import { resolveHref, classifyImageSrc, filterAttrs, dirOf, looksLikeEpub } from '../js/epub.js';
import { filterComicEntries } from '../js/comic.js';

/* ---------- 自然排序 ---------- */

test('自然排序：page2 < page10，第2话 < 第10话', () => {
  assert.ok(naturalCompare('page2.png', 'page10.png') < 0);
  assert.ok(naturalCompare('第2话.jpg', '第10话.jpg') < 0);
  assert.ok(naturalCompare('a/2.png', 'a/10.png') < 0);
  assert.ok(naturalCompare('A.png', 'a.png') === 0);
  const list = ['p10.jpg', 'p2.jpg', 'p1.jpg', 'p21.jpg', 'p3.jpg'];
  assert.deepEqual(naturalSort(list), ['p1.jpg', 'p2.jpg', 'p3.jpg', 'p10.jpg', 'p21.jpg']);
});

test('自然排序稳定：等价键保持原顺序', () => {
  const a = { k: 'x2', i: 1 }, b = { k: 'X2', i: 2 };
  const out = naturalSort([a, b], (o) => o.k);
  assert.deepEqual(out.map((o) => o.i), [1, 2]);
});

/* ---------- 条目过滤 ---------- */

test('漫画条目过滤：忽略 __MACOSX、隐藏文件、Thumbs.db 与非图片', () => {
  const paths = [
    'Ch1/__MACOSX/._001.jpg', '__MACOSX/Ch1/001.jpg', '.DS_Store', 'Thumbs.db',
    'Ch1/._002.jpg', 'Ch1/page2.jpg', 'Ch1/page10.PNG', 'Ch1/readme.txt', 'Ch1/page1.webp', 'Ch1/page3.gif', 'Ch1/page4.jpeg',
  ];
  assert.ok(isJunkEntry('__MACOSX/Ch1/001.jpg'));
  assert.ok(isJunkEntry('.DS_Store'));
  assert.ok(!isJunkEntry('Ch1/page2.jpg'));
  assert.ok(isComicImage('Ch1/page10.PNG'));
  assert.ok(!isComicImage('Ch1/readme.txt'));
  const out = filterComicEntries(paths);
  assert.deepEqual(out, ['Ch1/page1.webp', 'Ch1/page2.jpg', 'Ch1/page3.gif', 'Ch1/page4.jpeg', 'Ch1/page10.PNG']);
});

/* ---------- 文件名清理 ---------- */

test('文件名清理：去扩展名、下划线转空格、压缩空白', () => {
  assert.equal(cleanTitle('我的_漫画 第01话.cbz'), '我的 漫画 第01话');
  assert.equal(cleanTitle('纸上的灯.txt'), '纸上的灯');
  assert.equal(cleanTitle('a__b___c.epub'), 'a b c');
  assert.equal(cleanTitle('  hello  world.ZIP'), 'hello world');
});

/* ---------- 编码判定 ---------- */

test('编码判定：UTF-8 BOM / UTF-16LE / GBK 回退', () => {
  const utf8bom = new Uint8Array([0xEF, 0xBB, 0xBF, ...new TextEncoder().encode('你好，墨页')]);
  const r1 = decodeBuffer(utf8bom);
  assert.equal(r1.encoding, 'utf-8-bom');
  assert.equal(r1.text, '你好，墨页');

  const txt = '第一篇章测试';
  const le = Buffer.from(txt, 'utf16le');
  const withBom = new Uint8Array([0xFF, 0xFE, ...le]);
  const r2 = decodeBuffer(withBom);
  assert.equal(r2.encoding, 'utf-16le');
  assert.equal(r2.text, txt);

  // GBK 字节：\xC4\xE3\xBA\xC3 = 你好（不能被严格 UTF-8 解码）
  const gbk = new Uint8Array([0xC4, 0xE3, 0xBA, 0xC3]);
  const r3 = decodeBuffer(gbk);
  assert.equal(r3.encoding, 'gb18030');
  assert.equal(r3.text, '你好');
});

test('文本规范化：换行统一、连续空行压缩、行首尾去空白', () => {
  const s = normalizeText('  第一行  \r\n\r\n\r\n\r\n  第二行\t\r\n\r\n\r\n第三行');
  assert.ok(!s.includes('\r'));
  assert.ok(!/\n{4,}/.test(s));
  assert.equal(s.split('\n')[0], '第一行');
});

/* ---------- 章节 ---------- */

test('章节正则命中常见标题', () => {
  for (const s of ['第一章 旧书店', '第12回 归途', '序章', '引子', '楔子', '番外 小记', '尾声']) {
    assert.ok(CHAPTER_RE.test(s), `应命中：${s}`);
  }
  assert.ok(!CHAPTER_RE.test('他翻开了第一章，看见一行小字。'));
  assert.ok(!CHAPTER_RE.test('这是普通的一句话'));
});

test('自动分章：按标题行切分，偏移正确', () => {
  const text = '第一章 开始\n这是第一章的第一段。\n这是第二段。\n\n第二章 继续\n第二章的正文。\n\n第三章 结束\n最后一段。';
  const chapters = splitChapters(text);
  assert.equal(chapters.length, 3);
  assert.equal(chapters[0].title, '第一章 开始');
  assert.equal(chapters[1].title, '第二章 继续');
  assert.equal(chapters[2].title, '第三章 结束');
  assert.equal(text.slice(chapters[0].start, chapters[0].end).trim(), '这是第一章的第一段。\n这是第二段。');
  assert.equal(text.slice(chapters[1].start, chapters[1].end).trim(), '第二章的正文。');
  assert.ok(chapters.every((c) => c.chars > 0));
});

test('无章节标题：按约 4000 字兜底切块，优先段落边界', () => {
  const para = '这是一段没有章节标题的散文文字。'.repeat(20) + '\n'; // 约 320 字
  const text = para.repeat(30); // 约 9600 字
  const chapters = splitChapters(text);
  assert.ok(chapters.length >= 2);
  assert.equal(chapters[0].title, '第 1 节');
  assert.equal(chapters[1].title, '第 2 节');
  for (let i = 0; i < chapters.length; i++) {
    const c = chapters[i];
    assert.ok(c.chars <= 4400, `章节不应远超 4000 字：${c.chars}`);
    if (i < chapters.length - 1) assert.ok(c.chars > 2000, '非末章应接近 4000 字');
  }
});

test('短文兜底：全文 < 4000 字且无标题 → 单章「正文」', () => {
  const chapters = chunkByLength('很短的一篇散文，没有章节标题。', 4000);
  assert.equal(chapters.length, 1);
  assert.equal(chapters[0].title, '正文');
  assert.equal(chapters[0].chars, '很短的一篇散文，没有章节标题。'.length);
});

test('元数据识别：前 3 行的书名 / 作者行被提取并从正文移除', () => {
  const raw = '书名：纸上的灯\n作者：墨页\n\n第一章 旧书店\n正文开始。\n第二章 归途\n继续。';
  const { meta, body } = extractMeta(raw);
  assert.equal(meta.title, '纸上的灯');
  assert.equal(meta.author, '墨页');
  assert.ok(body.startsWith('第一章 旧书店'));
  const parsed = parseTxtBuffer(new TextEncoder().encode(raw).buffer, 'fallback.txt');
  assert.equal(parsed.title, '纸上的灯');
  assert.equal(parsed.author, '墨页');
  assert.equal(parsed.chapters.length, 2);
  assert.equal(parsed.chapterCount, 2);
});

test('字数权重：charPrefix 累计正确，据此计算全书比例', () => {
  const chapters = [{ chars: 100 }, { chars: 300 }, { chars: 100 }];
  const prefix = charPrefix(chapters);
  assert.deepEqual(prefix, [0, 100, 400, 500]);
  const total = prefix[prefix.length - 1];
  // 第 2 章（索引 1）读完 150 字 → (100 + 150) / 500 = 0.5
  const ratio = (prefix[1] + 150) / total;
  assert.equal(ratio, 0.5);
  assert.equal(pct(ratio), 50);
  assert.equal(pct(0.376), 38);
});

/* ---------- EPUB 纯规则 ---------- */

test('EPUB 路径解析：相对目录、../、/ 开头与 query/fragment', () => {
  assert.equal(dirOf('OEBPS/Text/ch1.xhtml'), 'OEBPS/Text');
  assert.equal(resolveHref('OEBPS/Text', '../Images/pic.jpg'), 'OEBPS/Images/pic.jpg');
  assert.equal(resolveHref('OEBPS', './cover.png#frag'), 'OEBPS/cover.png');
  assert.equal(resolveHref('', '/root/a.png?x=1'), 'root/a.png');
  assert.equal(resolveHref('OEBPS/Text', 'ch2.xhtml'), 'OEBPS/Text/ch2.xhtml');
});

test('图片地址分类：远程 / data / 本地 / 空', () => {
  assert.equal(classifyImageSrc('https://example.com/a.jpg').type, 'remote');
  assert.equal(classifyImageSrc('http://example.com/a.jpg').type, 'remote');
  assert.equal(classifyImageSrc('//cdn.example.com/a.jpg').type, 'remote');
  assert.equal(classifyImageSrc('data:image/png;base64,AAAA').type, 'data');
  assert.equal(classifyImageSrc('Images/a.jpg').type, 'local');
  assert.equal(classifyImageSrc('').type, 'empty');
});

test('属性白名单：仅 img 保留 src/alt；表格保留 colspan/rowspan；on* 与 style 一律丢弃', () => {
  const imgAttrs = filterAttrs('img', [
    { name: 'src', value: 'a.jpg' }, { name: 'alt', value: '图' }, { name: 'onerror', value: 'x()' },
    { name: 'style', value: 'color:red' }, { name: 'class', value: 'c' },
  ]);
  assert.deepEqual(imgAttrs.map((a) => a.name).sort(), ['alt', 'src']);
  const td = filterAttrs('td', [{ name: 'colspan', value: '2' }, { name: 'rowspan', value: '3' }, { name: 'onclick', value: 'x' }, { name: 'id', value: 'a' }]);
  assert.deepEqual(td.map((a) => a.name).sort(), ['colspan', 'rowspan']);
  const p = filterAttrs('p', [{ name: 'class', value: 'x' }, { name: 'dir', value: 'rtl' }, { name: 'id', value: 'p1' }]);
  assert.deepEqual(p, []);
});

test('EPUB 嗅探：含 container.xml 或 mimetype 判定', () => {
  assert.equal(looksLikeEpub({ 'META-INF/container.xml': new Uint8Array(1) }), true);
  assert.equal(looksLikeEpub({ 'mimetype': new TextEncoder().encode('application/epub+zip') }), true);
  assert.equal(looksLikeEpub({ 'a.txt': new Uint8Array(1) }), false);
});

/* ---------- 备份校验与统计 ---------- */

test('备份校验：非本应用或版本过新均报错；合法备份通过', async () => {
  const { validateBackup, normalizeStats, backupKey } = await import('../js/backup.js');
  assert.throws(() => validateBackup(null), /损坏/);
  assert.throws(() => validateBackup({ app: 'other', version: 1, books: [] }), /不是墨页的备份/);
  assert.throws(() => validateBackup({ app: 'inkleaf', version: 99, books: [] }), /版本过新/);
  assert.throws(() => validateBackup({ app: 'inkleaf', version: 1 }), /缺少书籍记录/);
  const ok = validateBackup({ app: 'inkleaf', version: 1, books: [] });
  assert.equal(ok.version, 1);
  const stats = normalizeStats({ daily: { '2026-12-24': 95, bad: 5, '2026-12-23': 999999 }, totalSeconds: 120 });
  assert.deepEqual(stats.daily, { '2026-12-24': 95, '2026-12-23': 86400 });
  assert.equal(stats.totalSeconds, 120);
  assert.equal(backupKey('txt', '纸上的灯', 1234), 'txt\u0000纸上的灯\u00001234');
  assert.notEqual(backupKey('txt', '纸上的灯', 1234), backupKey('epub', '纸上的灯', 1234));
});

/* ---------- 杂项工具 ---------- */

test('格式化与高亮工具', () => {
  assert.equal(clamp(5, 0, 3), 3);
  assert.equal(bytesToSize(1024), '1.0 KB');
  assert.ok(fmtDuration(90).includes('1'));
  const parts = highlightParts('纸上的灯与纸上的人', '纸上');
  assert.equal(parts.filter((p) => p.hit).length, 2);
  assert.equal(parts.map((p) => p.t).join(''), '纸上的灯与纸上的人');
  assert.equal(isZipBytes(new Uint8Array([0x50, 0x4B, 0x03, 0x04])), true);
  assert.equal(isZipBytes(new Uint8Array([1, 2, 3, 4])), false);
  assert.match(dateKey(), /^\d{4}-\d{2}-\d{2}$/);
  assert.notEqual(dayKeyOffset(0), dayKeyOffset(-1));
  assert.deepEqual(paragraphsOf('a\n\nb\n'), ['a', '', 'b']);
});
