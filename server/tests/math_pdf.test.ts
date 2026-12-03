import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createReaderServer } from '../index.ts';
import {
  buildGeminiPayload,
  buildOpenAiPayloadMessages,
  parseImageDataUrl,
} from '../ai.ts';
import {
  hasMathSyntax,
  renderMarkdownWithMath,
  renderPlainTextWithMath,
} from '../../src/utils/markdown.ts';

/**
 * Build a minimal valid 1-page PDF buffer with zero text items (simulates scanned/image-only math PDF).
 */
function buildMinimalScannedPdfBuffer(): Buffer {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >>\nendobj\n',
    '4 0 obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj\n',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

// Tiny valid 1x1 PNG data URL
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('KaTeX Markdown engine renders inline/block math while protecting code and currency', () => {
  const md = [
    '欧拉公式为 $e^{i\\pi} + 1 = 0$，高斯积分如下：',
    '',
    '$$\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}$$',
    '',
    '也支持括号形式 \\(a_n = b_n + c_n\\) 与块级：',
    '',
    '\\[\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}\\]',
    '',
    '代码块里的 `$HOME` 和 `awk $1` 不应渲染，价格在 $100 到 $200 之间也不应触发。',
  ].join('\n');

  const html = renderMarkdownWithMath(md);
  assert.ok(html.includes('class="katex"'), 'should render KaTeX spans');
  assert.ok(html.includes('katex-block-wrap'), 'should wrap block display math');
  assert.ok(html.includes('<code>$HOME</code>'), 'inline code $HOME must stay intact');
  assert.ok(html.includes('<code>awk $1</code>'), 'inline code awk $1 must stay intact');
  assert.ok(html.includes('$100 到 $200'), 'plain currency must not be converted to math');

  // Partial streaming / broken LaTeX must never throw
  const broken = renderMarkdownWithMath('推导到一半：$\\frac{1}{x + ');
  assert.equal(typeof broken, 'string');

  // Plain text math detector & renderer
  assert.equal(hasMathSyntax('价格在 $100 到 $200 之间'), false);
  assert.equal(hasMathSyntax('令 $f(x) = x^2 + 1$ 成立'), true);
  const plainHtml = renderPlainTextWithMath('令 $x_1 + x_2 = 1$ 且 <script>alert(1)</script>');
  assert.ok(plainHtml.includes('class="katex"'));
  assert.ok(!plainHtml.includes('<script>'), 'plain text renderer must escape HTML tags');
});

test('Multimodal AI payload builders support both Gemini native inlineData and OpenAI Vision image_url', () => {
  const parsed = parseImageDataUrl(TINY_PNG_DATA_URL);
  assert.ok(parsed);
  assert.equal(parsed.mimeType, 'image/png');
  assert.equal(parseImageDataUrl('https://evil.example/a.png'), null);

  const msgs = [
    { role: 'system' as const, content: '你是数学陪读助手' },
    { role: 'user' as const, content: '请讲解这个公式', images: [parsed] },
    { role: 'assistant' as const, content: '这是一个积分恒等式。' },
    { role: 'user' as const, content: '它如何推广到高维？' },
  ];

  // Gemini native format
  const gemini = buildGeminiPayload(msgs);
  assert.equal(gemini.systemInstruction?.parts[0]?.text, '你是数学陪读助手');
  assert.equal(gemini.contents.length, 3);
  assert.equal(gemini.contents[0].parts.length, 2);
  assert.deepEqual(gemini.contents[0].parts[1], {
    inlineData: { mimeType: 'image/png', data: parsed.data },
  });
  assert.equal(gemini.contents[2].parts.length, 1);

  // OpenAI-compatible Vision format
  const openai = buildOpenAiPayloadMessages(msgs);
  assert.equal(typeof openai[0].content, 'string', 'system message remains string');
  assert.ok(Array.isArray(openai[1].content), 'image user message uses multimodal content array');
  assert.equal((openai[1].content as any)[1].type, 'image_url');
  assert.equal((openai[1].content as any)[1].image_url.url, parsed.dataUrl);
  assert.equal(typeof openai[3].content, 'string', 'text-only user turn stays plain string');
});

test('Scanned PDF import, disk asset storage, HTTP 206 Range streaming, pdfRect snip thread & cleanup', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkmate-v06-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const handle = await createReaderServer({ port: 0, dbPath, defaultLanEnabled: false });
  const base = `http://127.0.0.1:${handle.getPort()}`;

  try {
    const pdfBuf = buildMinimalScannedPdfBuffer();

    // 1. Import scanned PDF (0 text items) -> must succeed cleanly and persist raw binary asset
    const impRes = await fetch(`${base}/api/books/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'Principia_Scan.pdf',
        base64: pdfBuf.toString('base64'),
      }),
    });
    assert.equal(impRes.status, 201);
    const { book } = (await impRes.json()) as any;
    assert.equal(book.format, 'pdf');
    assert.equal(book.hasAsset, true);
    assert.equal(book.pageCount, 1);

    const expectedAssetFile = path.join(tmpDir, 'assets', 'books', `${book.id}.pdf`);
    assert.ok(fs.existsSync(expectedAssetFile), 'PDF binary must be stored on disk outside SQLite');

    // 2. HTTP 206 Partial Content Range streaming
    const rangeRes = await fetch(`${base}/api/books/${book.id}/asset`, {
      headers: { Range: 'bytes=0-15' },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('accept-ranges'), 'bytes');
    assert.ok((rangeRes.headers.get('content-range') || '').startsWith('bytes 0-15/'));
    const sliceText = await rangeRes.text();
    assert.equal(sliceText.length, 16);
    assert.ok(sliceText.startsWith('%PDF-1.4'));

    // 3. Create PDF snip thread using pdfRect (no explicit paragraphId needed -> auto page anchor)
    const thRes = await fetch(`${base}/api/threads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bookId: book.id,
        selectedText: '第 1 页公式框选',
        kind: 'note',
        intentTag: 'note',
        noteContent: '由牛顿第二定律 $F = ma$ 推导',
        imageDataUrl: TINY_PNG_DATA_URL,
        pdfRect: { page: 1, x: 0.12, y: 0.25, w: 0.45, h: 0.15 },
      }),
    });
    assert.equal(thRes.status, 201);
    const { thread } = (await thRes.json()) as any;
    assert.equal(thread.imageDataUrl, TINY_PNG_DATA_URL);
    assert.deepEqual(thread.pdfRect, { page: 1, x: 0.12, y: 0.25, w: 0.45, h: 0.15 });

    // 4. Bundle export & re-import round-trip preserves imageDataUrl and pdfRect
    const bundleRes = await fetch(`${base}/api/books/${book.id}/export/bundle`);
    assert.equal(bundleRes.status, 200);
    const bundle = (await bundleRes.json()) as any;
    assert.equal(bundle.threads[0].imageDataUrl, TINY_PNG_DATA_URL);
    assert.equal(bundle.threads[0].pdfRect.page, 1);

    const reImpRes = await fetch(`${base}/api/books/import-bundle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bundle }),
    });
    assert.equal(reImpRes.status, 201);
    const { book: book2 } = (await reImpRes.json()) as any;
    const th2Res = await fetch(`${base}/api/books/${book2.id}/threads`);
    const { threads: threads2 } = (await th2Res.json()) as any;
    assert.equal(threads2[0].imageDataUrl, TINY_PNG_DATA_URL);
    assert.equal(threads2[0].pdfRect.page, 1);

    // 5. Deleting book cleans up disk PDF binary asset cleanly (zero leftover)
    const delRes = await fetch(`${base}/api/books/${book.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    assert.equal(fs.existsSync(expectedAssetFile), false, 'PDF asset file must be deleted with book');
  } finally {
    await handle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
