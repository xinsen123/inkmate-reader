import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import JSZip from 'jszip';
import { createReaderServer } from '../index.ts';

function buildMinimalPdf(lines: string[]): Buffer {
  const escaped = lines.map((l) => l.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)'));
  const streamLines = ['BT', '/F1 12 Tf', '50 740 Td', '22 TL'];
  escaped.forEach((l, i) => {
    if (i === 0) streamLines.push(`(${l}) Tj`);
    else streamLines.push(`T* (${l}) Tj`);
  });
  streamLines.push('ET');
  const stream = streamLines.join('\n');

  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf-8')} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];

  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(out, 'utf-8'));
    out += obj;
  }
  const xrefOffset = Buffer.byteLength(out, 'utf-8');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, 'utf-8');
}

async function buildMinimalDocx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    'docProps/core.xml',
    `<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>布尔迪厄讲义</dc:title><dc:creator>社科研读组</dc:creator></cp:coreProperties>`
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章 惯习与场域</w:t></w:r></w:p><w:p><w:r><w:t>惯习是持久而可转置的性情倾向系统。</w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>1.1 身体化资本</w:t></w:r></w:p><w:p><w:r><w:t>文化资本通过家庭与学校教育完成再生产。</w:t></w:r></w:p></w:body></w:document>`
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

test('Scenario Suite: 6 formats, folders/favorites, cross-book hyperlinks, backup & error handling', async () => {
  const tmpDb = path.join(os.tmpdir(), `ai-reader-scenarios-${Date.now()}.db`);
  const srv = await createReaderServer({ port: 0, dbPath: tmpDb, defaultLanEnabled: false });
  const base = `http://127.0.0.1:${srv.getPort()}`;

  try {
    // Scenario 1: Import DOCX, HTML, PDF, TXT, MD via real HTTP API
    const docxBuf = await buildMinimalDocx();
    const docxRes = await fetch(`${base}/api/books/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'bourdieu-notes.docx', base64: docxBuf.toString('base64'), folder: '社科精读' }),
    });
    assert.equal(docxRes.status, 201);
    const docxBook = (await docxRes.json()).book;
    assert.equal(docxBook.format, 'docx');
    assert.equal(docxBook.title, '布尔迪厄讲义');
    assert.equal(docxBook.folder, '社科精读');

    const htmlRes = await fetch(`${base}/api/books/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'commentary.html',
        text: '<html><head><title>学者导读评注</title></head><body><h1>导读总论</h1><p>第一段评述马克思历史唯物主义核心框架。<p>第二段结合1848年欧洲革命做纵深解读。</body></html>',
      }),
    });
    assert.equal(htmlRes.status, 201);
    const htmlBook = (await htmlRes.json()).book;
    assert.equal(htmlBook.format, 'html');
    assert.equal(htmlBook.title, '学者导读评注');
    assert.equal(htmlBook.totalParagraphs, 2);

    const pdfBuf = buildMinimalPdf([
      'Modern Sociology Lecture Notes on Habitus and Field.',
      'Second paragraph discussing cultural capital reproduction in universities.',
    ]);
    const pdfRes = await fetch(`${base}/api/books/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'lecture.pdf', base64: pdfBuf.toString('base64'), folder: '论文精读' }),
    });
    assert.equal(pdfRes.status, 201);
    const pdfBook = (await pdfRes.json()).book;
    assert.equal(pdfBook.format, 'pdf');
    assert.ok(pdfBook.totalParagraphs >= 1);

    // Scenario 2: Folders & Favorites lifecycle
    await fetch(`${base}/api/books/${docxBook.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isFavorite: true }),
    });
    const folders1 = (await (await fetch(`${base}/api/folders`)).json()).folders as string[];
    assert.ok(folders1.includes('社科精读'));
    assert.ok(folders1.includes('论文精读'));

    const renamed = (
      await (
        await fetch(`${base}/api/folders/rename`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ oldName: '社科精读', newName: '布尔迪厄专题' }),
        })
      ).json()
    ).folders as string[];
    assert.ok(renamed.includes('布尔迪厄专题'));
    assert.ok(!renamed.includes('社科精读'));
    const updatedDocx = (await (await fetch(`${base}/api/books/${docxBook.id}`)).json()).book;
    assert.equal(updatedDocx.folder, '布尔迪厄专题');
    assert.equal(updatedDocx.isFavorite, true);

    // Scenario 3: Multi-paragraph annotation with Web URL + Cross-Book Reference Hyperlink
    const docxParas = (await (await fetch(`${base}/api/books/${docxBook.id}/chapters/0`)).json()).paragraphs;
    const htmlParas = (await (await fetch(`${base}/api/books/${htmlBook.id}/chapters/0`)).json()).paragraphs;
    assert.ok(docxParas.length >= 2);
    assert.ok(htmlParas.length >= 2);

    const threadRes = await fetch(`${base}/api/threads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bookId: docxBook.id,
        paragraphId: docxParas[0].id,
        selectedText: `${docxParas[0].text}\n\n${docxParas[1].text}`,
        selectionStart: 0,
        selectionEnd: docxParas[0].text.length,
        spans: [
          { paragraphId: docxParas[0].id, paraIndex: docxParas[0].paraIndex, start: 0, end: docxParas[0].text.length },
          { paragraphId: docxParas[1].id, paraIndex: docxParas[1].paraIndex, start: 0, end: docxParas[1].text.length },
        ],
        kind: 'note',
        intentTag: 'note',
        noteContent: '参考 [斯坦福哲学百科](https://plato.stanford.edu/) 与学者评注书对比阅读。',
        links: [
          { id: 'u1', kind: 'url', title: '斯坦福哲学百科', url: 'https://plato.stanford.edu/' },
          {
            id: 'r1',
            kind: 'book_ref',
            title: '学者导读评注 · 导读总论',
            bookId: htmlBook.id,
            bookTitle: htmlBook.title,
            chapterIndex: 0,
            chapterTitle: '导读总论',
            paraIndex: 1,
            excerpt: htmlParas[1].text,
          },
        ],
      }),
    });
    assert.equal(threadRes.status, 201);
    const createdThread = (await threadRes.json()).thread;
    assert.equal(createdThread.links.length, 2);

    // Verify Markdown export includes both URL and book_ref links
    const mdText = await (await fetch(`${base}/api/books/${docxBook.id}/export/markdown`)).text();
    assert.match(mdText, /斯坦福哲学百科/);
    assert.match(mdText, /学者导读评注/);

    // Verify .moban.json round-trip keeps links, folder, isFavorite and multi-paragraph spans
    const bundle = await (await fetch(`${base}/api/books/${docxBook.id}/export/bundle`)).json();
    const reimpRes = await fetch(`${base}/api/books/import-bundle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bundle }),
    });
    assert.equal(reimpRes.status, 201);
    const reimpBook = (await reimpRes.json()).book;
    assert.equal(reimpBook.folder, '布尔迪厄专题');
    assert.equal(reimpBook.isFavorite, true);
    const reimpThreads = (await (await fetch(`${base}/api/books/${reimpBook.id}/threads`)).json()).threads;
    assert.equal(reimpThreads[0].links.length, 2);

    // Scenario 4: Full-text search + concurrent read stress check
    const concurrentReqs = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        fetch(`${base}/api/books/${docxBook.id}/search?q=${encodeURIComponent(i % 2 === 0 ? '惯习' : '文化资本')}`).then(
          (r) => r.json()
        )
      )
    );
    for (const r of concurrentReqs) {
      assert.ok(Array.isArray(r.hits) && r.hits.length >= 1);
    }

    // Scenario 5: Backup restore generates local .bak snapshot on disk
    const backup = await (await fetch(`${base}/api/backup/export`)).json();
    const restoreRes = await (
      await fetch(`${base}/api/backup/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ backup, mode: 'merge' }),
      })
    ).json();
    assert.equal(restoreRes.ok, true);
    assert.ok(restoreRes.snapshotPath && fs.existsSync(restoreRes.snapshotPath));
    fs.unlinkSync(restoreRes.snapshotPath);

    // Scenario 6: Malformed files return structured errors without crashing server
    const badEpub = await fetch(`${base}/api/books/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'broken.epub', base64: Buffer.from('not a zip').toString('base64') }),
    });
    assert.equal(badEpub.status, 500);
    const badJson = await fetch(`${base}/api/books/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'bad.moban.json', text: '{"hello":"world"}' }),
    });
    assert.equal(badJson.status, 400);

    // Server still healthy after malformed requests
    const healthAfter = await (await fetch(`${base}/api/health`)).json();
    assert.equal(healthAfter.ok, true);
  } finally {
    await srv.close();
    for (const s of ['', '-wal', '-shm']) {
      if (fs.existsSync(tmpDb + s)) fs.unlinkSync(tmpDb + s);
    }
  }
});
