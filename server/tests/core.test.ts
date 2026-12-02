import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import JSZip from 'jszip';
import { parseEpub, parseMarkdown, parseTxt } from '../parsers.ts';
import { alignParagraphs, extractChapterOrdinal } from '../aligner.ts';
import { ReaderDB } from '../db.ts';
import { createReaderServer } from '../index.ts';
import { buildReadingSystemPrompt } from '../ai.ts';
import { buildAnnotatedSegments } from '../../src/utils/highlight.ts';

test('parseTxt splits Chinese chapters and paragraphs cleanly', () => {
  const sample = `第一章 导论\n这是第一段内容。\n这是第二段内容。\n\n第二章 深入\n另一章的第一段。`;
  const book = parseTxt('测试书.txt', sample);
  assert.equal(book.title, '测试书');
  assert.equal(book.language, 'zh');
  assert.equal(book.chapters.length, 2);
  assert.equal(book.chapters[0].title, '第一章 导论');
  assert.equal(book.chapters[0].paragraphs.length, 2);
  assert.equal(book.chapters[1].paragraphs[0].text, '另一章的第一段。');
});

test('parseMarkdown extracts headings, paragraphs and blockquotes', () => {
  const md = `# 书名测试\n\n## 第一节\n\n普通段落一。\n\n> 引用段落内容。\n\n## 第二节\n\n普通段落二。`;
  const book = parseMarkdown('demo.md', md);
  assert.equal(book.title, '书名测试');
  assert.equal(book.chapters.length, 2);
  assert.equal(book.chapters[0].paragraphs[1].kind, 'quote');
  assert.equal(book.chapters[0].paragraphs[1].text, '引用段落内容。');
});

test('parseEpub reads valid zip-based epub archive', async () => {
  const zip = new JSZip();
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`
  );
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Minimal EPUB</dc:title><dc:creator>Test Author</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`
  );
  zip.file(
    'OEBPS/ch1.xhtml',
    `<html><body><h1>Chapter 1</h1><p>First paragraph of the EPUB.</p><p>Second paragraph with Weber 1905.</p></body></html>`
  );
  const buf = await zip.generateAsync({ type: 'nodebuffer' });
  const book = await parseEpub('minimal.epub', buf);
  assert.equal(book.title, 'Minimal EPUB');
  assert.equal(book.author, 'Test Author');
  assert.equal(book.chapters.length, 1);
  assert.equal(book.chapters[0].paragraphs.length, 3);
});

test('alignParagraphs matches translated paragraph to closest original passage', () => {
  const target = [
    { paragraphId: 1, chapterIndex: 0, chapterTitle: 'Ch1', paraIndex: 0, globalIndex: 0, text: 'Introduction to sociology and modern thought.' },
    { paragraphId: 2, chapterIndex: 0, chapterTitle: 'Ch1', paraIndex: 1, globalIndex: 1, text: 'Max Weber published The Protestant Ethic in 1905 to analyze capitalism.' },
    { paragraphId: 3, chapterIndex: 0, chapterTitle: 'Ch1', paraIndex: 2, globalIndex: 2, text: 'Later scholars debated this thesis across Europe.' },
  ];
  const res = alignParagraphs({
    sourceGlobalIndex: 1,
    sourceTotalParagraphs: 3,
    sourceText: '马克斯·韦伯（Max Weber）在 1905 年发表了《新教伦理与资本主义精神》。',
    targetParagraphs: target,
  });
  assert.equal(res[0].paragraphId, 2);
});

test('ReaderDB supports full lifecycle: import, thread, messages, filter, memory', () => {
  const tmpDb = path.join(os.tmpdir(), `ai-reader-test-${Date.now()}.db`);
  const db = new ReaderDB(tmpDb);
  try {
    const book = db.importBook(parseTxt('样本.txt', '第一章 开始\n第一段测试文字。\n第二段关于自由意志。'));
    const paras = db.getChapterParagraphs(book.id, 0);
    assert.equal(paras.length, 2);

    const thread = db.createThread({
      bookId: book.id,
      paragraphId: paras[1].id,
      selectedText: '自由意志',
      intentTag: 'logic',
    });
    db.addMessage(thread.id, 'user', '这段逻辑怎么理解？');
    db.addMessage(thread.id, 'assistant', '这里是清晰拆解。');

    const filtered = db.listThreads(book.id, { tag: 'logic', query: '清晰拆解' });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].messages.length, 2);

    const mem = db.createMemory({ title: '阅读偏好', content: '喜欢历史脉络', tags: ['社科'] });
    assert.equal(db.listMemories().length, 1);
    db.deleteMemory(mem.id);
    assert.equal(db.listMemories().length, 0);

    assert.equal(db.deleteBook(book.id), true);
  } finally {
    db.close();
    if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb);
  }
});

test('Book bundle (.moban.json) round-trip preserves chapters, paragraphs and thread anchors', () => {
  const tmpDb = path.join(os.tmpdir(), `ai-reader-bundle-${Date.now()}.db`);
  const db = new ReaderDB(tmpDb);
  try {
    const src = db.importBook(parseTxt('导读样书.txt', '第一章 起点\n甲段内容。\n乙段讨论理性主义。\n\n第二章 延伸\n丙段总结。'));
    const paras = db.getChapterParagraphs(src.id, 0);
    const th = db.createThread({
      bookId: src.id,
      paragraphId: paras[1].id,
      selectedText: '理性主义',
      intentTag: 'compare',
      originalExcerpt: '[Ch1] Rationalism in modern thought.',
    });
    db.addMessage(th.id, 'user', '核对一下译文');
    db.addMessage(th.id, 'assistant', '译文贴合原意。');

    const bundle = db.exportBookBundle(src.id);
    assert.ok(bundle);
    assert.equal(bundle.schema, 'moban-book-bundle');
    assert.equal(bundle.chapters.length, 2);
    assert.equal(bundle.threads.length, 1);

    const md = db.exportBookMarkdown(src.id);
    assert.ok(md);
    assert.match(md.markdown, /《导读样书》陪读笔记/);
    assert.match(md.markdown, /理性主义/);
    assert.match(md.markdown, /Rationalism in modern thought/);
    assert.match(md.markdown, /译文贴合原意/);

    const imported = db.importBookBundle(bundle);
    assert.notEqual(imported.id, src.id);
    assert.equal(imported.totalChapters, 2);
    assert.equal(imported.totalParagraphs, 3);

    const importedThreads = db.listThreads(imported.id);
    assert.equal(importedThreads.length, 1);
    assert.equal(importedThreads[0].chapterIndex, 0);
    assert.equal(importedThreads[0].paraIndex, 1);
    assert.equal(importedThreads[0].messages.length, 2);
    assert.equal(importedThreads[0].originalExcerpt, '[Ch1] Rationalism in modern thought.');
  } finally {
    db.close();
    for (const s of ['', '-wal', '-shm']) {
      if (fs.existsSync(tmpDb + s)) fs.unlinkSync(tmpDb + s);
    }
  }
});

test('Full library backup redacts API key by default and restores paired books + memories', () => {
  const tmpDb = path.join(os.tmpdir(), `ai-reader-backup-${Date.now()}.db`);
  const db = new ReaderDB(tmpDb);
  try {
    const orig = db.importBook(parseTxt('Original.txt', 'Chapter 1\nHello world.'));
    const trans = db.importBook(parseTxt('译本.txt', '第一章\n你好世界。'));
    db.updateBook(trans.id, { pairedBookId: orig.id });
    db.createMemory({ title: '测试记忆', content: '偏好简明风格', tags: ['风格'] });
    db.setSetting('ai_api_key', 'sk-secret-do-not-leak');
    db.setSetting('ai_model', 'deepseek-v4.1-flash');

    const backup = db.exportLibraryBackup({ includeApiKey: false });
    assert.equal(backup.schema, 'moban-library-backup');
    assert.equal(backup.settings.ai_api_key, undefined);
    assert.equal(backup.settings.ai_model, 'deepseek-v4.1-flash');

    const res = db.restoreLibraryBackup(backup, 'replace');
    assert.equal(res.booksImported, 2);
    assert.equal(res.memoriesImported, 1);

    const books = db.listBooks();
    assert.equal(books.length, 2);
    const restoredTrans = books.find((b) => b.title === '译本');
    const restoredOrig = books.find((b) => b.title === 'Original');
    assert.ok(restoredTrans && restoredOrig);
    assert.equal(restoredTrans.pairedBookId, restoredOrig.id);
    assert.equal(db.listMemories().length, 1);
  } finally {
    db.close();
    for (const s of ['', '-wal', '-shm']) {
      if (fs.existsSync(tmpDb + s)) fs.unlinkSync(tmpDb + s);
    }
  }
});

test('createReaderServer serves health, toggles LAN listener, and closes cleanly', async () => {
  const tmpDb = path.join(os.tmpdir(), `ai-reader-srv-${Date.now()}.db`);
  const handle = await createReaderServer({
    port: 0,
    dbPath: tmpDb,
    isDesktop: true,
    defaultLanEnabled: false,
  });
  try {
    const port = handle.getPort();
    assert.ok(port > 0);
    assert.equal(handle.getHost(), '127.0.0.1');

    const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as any;
    assert.equal(health.ok, true);
    assert.equal(health.lanEnabled, false);

    const switched = await handle.restartListen(true);
    assert.equal(switched.lanEnabled, true);
    assert.equal(switched.host, '0.0.0.0');
  } finally {
    await handle.close();
    for (const s of ['', '-wal', '-shm']) {
      if (fs.existsSync(tmpDb + s)) fs.unlinkSync(tmpDb + s);
    }
  }
});

test('alignParagraphs resists preface drift via chapter ordinal alignment', () => {
  assert.equal(extractChapterOrdinal('一、资产者和无产者'), 1);
  assert.equal(extractChapterOrdinal('Chapter I. Bourgeois and Proletarians'), 1);
  assert.equal(extractChapterOrdinal('1883年德文版序言'), null);

  // Target English book has NO prefaces, Chapter I starts at paragraph 0
  const target = [
    {
      paragraphId: 101,
      chapterIndex: 0,
      chapterTitle: 'Chapter I. Bourgeois and Proletarians',
      paraIndex: 0,
      globalIndex: 0,
      text: 'A spectre is haunting Europe — the spectre of communism. All the powers of old Europe have entered into a holy alliance.',
    },
    ...Array.from({ length: 40 }, (_, i) => ({
      paragraphId: 102 + i,
      chapterIndex: 0,
      chapterTitle: 'Chapter I. Bourgeois and Proletarians',
      paraIndex: i + 1,
      globalIndex: i + 1,
      text: `Middle body paragraph number ${i + 1} discussing modern bourgeois industry and commerce.`,
    })),
  ];

  // Chinese book has 100 preface paragraphs before Chapter 1 starts -> global ratio is ~0.5
  const res = alignParagraphs({
    sourceGlobalIndex: 100,
    sourceTotalParagraphs: 200,
    sourceText: '一个幽灵，共产主义的幽灵，在欧洲游荡。为了对这个幽灵进行神圣的围剿，旧欧洲的一切势力都联合起来了。',
    sourceChapterTitle: '一、资产者和无产者',
    sourceParaIndex: 0,
    sourceChapterParagraphCount: 40,
    sourceBodyIndex: 0,
    sourceBodyTotal: 100,
    targetParagraphs: target,
    limit: 3,
  });
  assert.equal(res[0].paragraphId, 101);
});

test('Local notes, exact selection offsets, batch annotations, and custom quick prompts persist', () => {
  const tmpDb = path.join(os.tmpdir(), `ai-reader-notes-${Date.now()}.db`);
  const db = new ReaderDB(tmpDb);
  try {
    const book = db.importBook(parseTxt('批注测试.txt', '第一章 导论\n自由是必然的认识，自由也是实践的起点。'));
    const paras = db.getChapterParagraphs(book.id, 0);
    const p = paras[0];

    const note = db.createThread({
      bookId: book.id,
      paragraphId: p.id,
      selectedText: '自由',
      selectionStart: 9,
      selectionEnd: 11,
      intentTag: 'note',
      kind: 'note',
      noteContent: '第二次出现的“自由”更强调实践维度。',
    });
    assert.equal(note.kind, 'note');
    assert.equal(note.selectionStart, 9);
    assert.equal(note.selectionEnd, 11);

    const updated = db.updateThread(note.id, { noteContent: '修改后的本地批注内容。' });
    assert.equal(updated?.noteContent, '修改后的本地批注内容。');

    const parasWithAnns = db.getChapterParagraphs(book.id, 0);
    assert.equal(parasWithAnns[0].annotations?.length, 1);
    assert.equal(parasWithAnns[0].annotations?.[0].kind, 'note');
    assert.equal(parasWithAnns[0].annotations?.[0].selectionStart, 9);

    // Round-trip through .moban.json preserves note & offsets
    const bundle = db.exportBookBundle(book.id)!;
    const reimported = db.importBookBundle(bundle);
    const reThreads = db.listThreads(reimported.id);
    assert.equal(reThreads[0].kind, 'note');
    assert.equal(reThreads[0].noteContent, '修改后的本地批注内容。');
    assert.equal(reThreads[0].selectionStart, 9);

    // Custom quick prompts
    assert.equal(db.getQuickPrompts().length, 4);
    const savedPrompts = db.saveQuickPrompts([
      ...db.getQuickPrompts(),
      { id: 'critique', label: '批判反思', intentTag: '批判反思', prompt: '请从批判视角提出两个反驳问题。' },
    ]);
    assert.equal(savedPrompts.length, 5);
    assert.equal(db.getQuickPrompts().length, 5);
  } finally {
    db.close();
    for (const s of ['', '-wal', '-shm']) {
      if (fs.existsSync(tmpDb + s)) fs.unlinkSync(tmpDb + s);
    }
  }
});

test('buildAnnotatedSegments handles repeated words and overlapping note + AI spans', () => {
  const text = '自由是必然的认识，自由也是实践的起点。';
  const segs = buildAnnotatedSegments(text, [
    {
      id: 'n1',
      kind: 'note',
      selectedText: '自由',
      selectionStart: 9,
      selectionEnd: 11,
      intentTag: 'note',
      preview: '第二个自由',
    },
    {
      id: 'a1',
      kind: 'ai',
      selectedText: '自由也是实践',
      selectionStart: 9,
      selectionEnd: 15,
      intentTag: 'explain',
      preview: '解释实践',
    },
  ]);
  const overlap = segs.find((s) => s.text === '自由' && s.start === 9);
  assert.ok(overlap);
  assert.equal(overlap.annotations.length, 2);
  const firstFree = segs.find((s) => s.start === 0);
  assert.equal(firstFree?.annotations.length, 0);
});

test('Multi-paragraph spans annotate all covered paragraphs and survive .moban.json round-trip', () => {
  const tmpDb = path.join(os.tmpdir(), `ai-reader-multi-${Date.now()}.db`);
  const db = new ReaderDB(tmpDb);
  try {
    const book = db.importBook(
      parseTxt('跨段测试.txt', '第一章 开始\n第一段前半句与后半句。\n第二段整段被选中。\n第三段开头部分与尾巴。')
    );
    const paras = db.getChapterParagraphs(book.id, 0);
    assert.equal(paras.length, 3);

    const thread = db.createThread({
      bookId: book.id,
      paragraphId: paras[0].id,
      selectedText: '后半句。\n\n第二段整段被选中。\n\n第三段开头部分',
      selectionStart: 6,
      selectionEnd: 10,
      spans: [
        { paragraphId: paras[0].id, paraIndex: 0, start: 6, end: 10 },
        { paragraphId: paras[1].id, paraIndex: 1, start: 0, end: paras[1].text.length },
        { paragraphId: paras[2].id, paraIndex: 2, start: 0, end: 7 },
      ],
      intentTag: 'note',
      kind: 'note',
      noteContent: '跨三段的整体批注',
    });

    const refreshed = db.getChapterParagraphs(book.id, 0);
    assert.equal(refreshed[0].annotations?.length, 1);
    assert.equal(refreshed[1].annotations?.length, 1);
    assert.equal(refreshed[2].annotations?.length, 1);
    assert.equal(refreshed[0].annotations?.[0].isEndSegment, false);
    assert.equal(refreshed[1].annotations?.[0].isEndSegment, false);
    assert.equal(refreshed[2].annotations?.[0].isEndSegment, true);
    assert.equal(refreshed[2].annotations?.[0].selectionEnd, 7);

    // Clicking paragraph 2 or 3 resolves back to the same multi-paragraph thread
    const fromP2 = db.listThreads(book.id, { paragraphId: paras[1].id });
    assert.equal(fromP2.length, 1);
    assert.equal(fromP2[0].id, thread.id);

    // Survives export & re-import with remapped paragraphIds
    const bundle = db.exportBookBundle(book.id)!;
    const imported = db.importBookBundle(bundle);
    const impParas = db.getChapterParagraphs(imported.id, 0);
    assert.equal(impParas[0].annotations?.length, 1);
    assert.equal(impParas[1].annotations?.length, 1);
    assert.equal(impParas[2].annotations?.length, 1);
  } finally {
    db.close();
    for (const s of ['', '-wal', '-shm']) {
      if (fs.existsSync(tmpDb + s)) fs.unlinkSync(tmpDb + s);
    }
  }
});

test('Full-text search and per-book glossary prompt injection work end-to-end', () => {
  const tmpDb = path.join(os.tmpdir(), `ai-reader-search-${Date.now()}.db`);
  const db = new ReaderDB(tmpDb);
  try {
    const book = db.importBook(
      parseTxt('社科样书.txt', '第一章 场域\n布尔迪厄提出了惯习与场域概念。\n\n第二章 资本\n文化资本在教育中不断再生产。')
    );

    const hits = db.searchParagraphs(book.id, '惯习 场域');
    assert.equal(hits.length, 1);
    assert.equal(hits[0].chapterIndex, 0);
    assert.match(hits[0].text, /布尔迪厄/);

    const term = db.createGlossaryTerm({
      bookId: book.id,
      sourceTerm: 'habitus',
      targetTerm: '惯习',
      note: '性情倾向系统',
    });
    assert.equal(db.listGlossary(book.id).length, 1);

    const prompt = buildReadingSystemPrompt({
      bookTitle: book.title,
      author: book.author,
      surroundingContext: '上下文',
      selectedText: '选段',
      memories: [],
      glossary: db.listGlossary(book.id),
    });
    assert.match(prompt, /habitus/);
    assert.match(prompt, /惯习/);

    const bundle = db.exportBookBundle(book.id)!;
    assert.equal(bundle.glossary?.length, 1);
    const imported = db.importBookBundle(bundle);
    assert.equal(db.listGlossary(imported.id).length, 1);
    assert.equal(db.deleteGlossaryTerm(term.id), true);
  } finally {
    db.close();
    for (const s of ['', '-wal', '-shm']) {
      if (fs.existsSync(tmpDb + s)) fs.unlinkSync(tmpDb + s);
    }
  }
});
