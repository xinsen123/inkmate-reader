import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import type { BookFormat } from '../shared/types.ts';

export interface ParsedParagraph {
  kind: 'heading' | 'paragraph' | 'quote';
  text: string;
}

export interface ParsedChapter {
  title: string;
  paragraphs: ParsedParagraph[];
}

export interface ParsedBook {
  title: string;
  author: string;
  format: BookFormat;
  language: string;
  pageCount?: number;
  chapters: ParsedChapter[];
}

function detectLanguage(sample: string): string {
  const cjk = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
  const latin = (sample.match(/[A-Za-z]/g) || []).length;
  if (cjk > latin * 0.3) return 'zh';
  return 'en';
}

function cleanLine(text: string): string {
  return text.replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').trim();
}

function stripBaseName(filename: string): string {
  return filename.replace(/\.[^.]+$/, '').trim() || '未命名书籍';
}

const CHAPTER_RE =
  /^(?:第[零一二三四五六七八九十百千万0-9]+[章节回卷部篇节][^\n]{0,40}|Chapter\s+[0-9IVXLCDM]+[^\n]{0,60}|PART\s+[0-9IVXLCDM]+[^\n]{0,60}|序[言章]?|前言|引[言论]|后记|尾声|Prologue|Epilogue|Introduction|Preface)$/i;

export function parseTxt(filename: string, rawText: string): ParsedBook {
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const chapters: ParsedChapter[] = [];
  let current: ParsedChapter = { title: '正文', paragraphs: [] };
  let buffer: string[] = [];

  const flushParagraph = () => {
    if (buffer.length === 0) return;
    const text = cleanLine(buffer.join(' '));
    if (text) current.paragraphs.push({ kind: 'paragraph', text });
    buffer = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushParagraph();
      continue;
    }
    if (CHAPTER_RE.test(trimmed) && trimmed.length <= 60) {
      flushParagraph();
      if (current.paragraphs.length > 0 || chapters.length > 0) {
        if (current.paragraphs.length > 0) chapters.push(current);
      }
      current = { title: trimmed, paragraphs: [] };
      continue;
    }
    // In Chinese TXT ebooks, each non-empty line is often already a paragraph
    if (buffer.length > 0 && /[\u4e00-\u9fff]/.test(trimmed)) {
      flushParagraph();
    }
    buffer.push(trimmed);
  }
  flushParagraph();
  if (current.paragraphs.length > 0) chapters.push(current);

  if (chapters.length === 0) {
    chapters.push({ title: '正文', paragraphs: [{ kind: 'paragraph', text: '(空文档)' }] });
  }

  // If a single giant chapter has > 120 paragraphs, split into readable sections
  const finalChapters: ParsedChapter[] = [];
  for (const ch of chapters) {
    if (ch.paragraphs.length <= 160) {
      finalChapters.push(ch);
    } else {
      const chunkSize = 100;
      for (let i = 0; i < ch.paragraphs.length; i += chunkSize) {
        const part = Math.floor(i / chunkSize) + 1;
        finalChapters.push({
          title: `${ch.title} (${part})`,
          paragraphs: ch.paragraphs.slice(i, i + chunkSize),
        });
      }
    }
  }

  return {
    title: stripBaseName(filename),
    author: '未知作者',
    format: 'txt',
    language: detectLanguage(normalized.slice(0, 3000)),
    chapters: finalChapters,
  };
}

export function parseMarkdown(filename: string, rawText: string): ParsedBook {
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const chapters: ParsedChapter[] = [];
  let bookTitle = stripBaseName(filename);
  let current: ParsedChapter = { title: '导言', paragraphs: [] };
  let paraBuf: string[] = [];
  let inCode = false;
  let codeBuf: string[] = [];

  const flushPara = () => {
    if (paraBuf.length === 0) return;
    const raw = paraBuf.join('\n').trim();
    paraBuf = [];
    if (!raw) return;
    if (raw.startsWith('>')) {
      const text = raw
        .split('\n')
        .map((l) => l.replace(/^>\s?/, ''))
        .join(' ')
        .trim();
      if (text) current.paragraphs.push({ kind: 'quote', text });
    } else {
      current.paragraphs.push({ kind: 'paragraph', text: cleanLine(raw.replace(/\n+/g, ' ')) });
    }
  };

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      if (!inCode) {
        flushPara();
        inCode = true;
        codeBuf = [];
      } else {
        inCode = false;
        const code = codeBuf.join('\n').trim();
        if (code) current.paragraphs.push({ kind: 'quote', text: code });
        codeBuf = [];
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(line);
      continue;
    }

    const h1 = line.match(/^#\s+(.+)$/);
    const h2 = line.match(/^##\s+(.+)$/);
    const h3 = line.match(/^###+\s+(.+)$/);

    if (h1 && chapters.length === 0 && current.paragraphs.length === 0) {
      bookTitle = cleanLine(h1[1]);
      current.title = bookTitle;
      continue;
    }
    if (h1 || h2) {
      flushPara();
      if (current.paragraphs.length > 0) chapters.push(current);
      current = { title: cleanLine((h1 || h2)![1]), paragraphs: [] };
      continue;
    }
    if (h3) {
      flushPara();
      current.paragraphs.push({ kind: 'heading', text: cleanLine(h3[1]) });
      continue;
    }
    if (!line.trim()) {
      flushPara();
      continue;
    }
    paraBuf.push(line);
  }
  flushPara();
  if (current.paragraphs.length > 0) chapters.push(current);
  if (chapters.length === 0) {
    chapters.push({ title: bookTitle, paragraphs: [{ kind: 'paragraph', text: '(空文档)' }] });
  }

  return {
    title: bookTitle,
    author: '未知作者',
    format: 'md',
    language: detectLanguage(normalized.slice(0, 3000)),
    chapters,
  };
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function extractParagraphsFromXhtml(xhtml: string): { title: string | null; paragraphs: ParsedParagraph[] } {
  const bodyMatch = xhtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  const body = bodyMatch ? bodyMatch[1] : xhtml;
  const cleaned = body
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '');

  const paragraphs: ParsedParagraph[] = [];
  let title: string | null = null;

  const blockRe = /<(h[1-6]|p|blockquote|li|div)[^>]*>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(cleaned)) !== null) {
    const tag = match[1].toLowerCase();
    const inner = match[2];
    // Skip wrapper divs that contain nested block elements
    if (tag === 'div' && /<(p|div|h[1-6]|blockquote|ul|ol|section|article)\b/i.test(inner)) {
      continue;
    }
    const text = cleanLine(decodeHtmlEntities(inner.replace(/<[^>]+>/g, ' ')));
    if (!text) continue;
    if (tag.startsWith('h')) {
      if (!title) title = text;
      paragraphs.push({ kind: 'heading', text });
    } else if (tag === 'blockquote') {
      paragraphs.push({ kind: 'quote', text });
    } else {
      paragraphs.push({ kind: 'paragraph', text });
    }
  }

  return { title, paragraphs };
}

function resolveZipPath(baseDir: string, relPath: string): string {
  const cleanRel = decodeURIComponent(relPath.split('#')[0]);
  if (!baseDir) return cleanRel.replace(/^\/+/, '');
  const parts = `${baseDir}/${cleanRel}`.split('/');
  const stack: string[] = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') stack.pop();
    else stack.push(p);
  }
  return stack.join('/');
}

export async function parseEpub(filename: string, buffer: Buffer): Promise<ParsedBook> {
  const zip = await JSZip.loadAsync(buffer);
  const xmlParser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    removeNSPrefix: true,
  });

  const containerFile = zip.file('META-INF/container.xml');
  if (!containerFile) {
    throw new Error('无效的 EPUB 文件：缺少 META-INF/container.xml');
  }
  const containerXml = xmlParser.parse(await containerFile.async('text'));
  const rootfiles = containerXml?.container?.rootfiles?.rootfile;
  const rootfile = Array.isArray(rootfiles) ? rootfiles[0] : rootfiles;
  const opfPath: string | undefined = rootfile?.['@_full-path'];
  if (!opfPath) throw new Error('无效的 EPUB 文件：未找到 OPF 路径');

  const opfFile = zip.file(opfPath);
  if (!opfFile) throw new Error(`无效的 EPUB 文件：缺少 ${opfPath}`);
  const opfObj = xmlParser.parse(await opfFile.async('text'));
  const pkg = opfObj?.package;
  const metadata = pkg?.metadata || {};

  const pickMeta = (val: unknown): string => {
    if (!val) return '';
    if (typeof val === 'string') return val.trim();
    if (Array.isArray(val)) return pickMeta(val[0]);
    if (typeof val === 'object' && '#text' in (val as Record<string, unknown>)) {
      return String((val as Record<string, unknown>)['#text']).trim();
    }
    return '';
  };

  const title = pickMeta(metadata.title) || stripBaseName(filename);
  const author = pickMeta(metadata.creator) || '未知作者';
  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';

  const manifestItems = pkg?.manifest?.item || [];
  const manifestList = Array.isArray(manifestItems) ? manifestItems : [manifestItems];
  const idToHref = new Map<string, string>();
  for (const item of manifestList) {
    if (item?.['@_id'] && item?.['@_href']) {
      idToHref.set(String(item['@_id']), String(item['@_href']));
    }
  }

  const spineItems = pkg?.spine?.itemref || [];
  const spineList = Array.isArray(spineItems) ? spineItems : [spineItems];
  const chapters: ParsedChapter[] = [];
  let sampleText = '';

  for (let i = 0; i < spineList.length; i++) {
    const idref = spineList[i]?.['@_idref'];
    if (!idref) continue;
    const href = idToHref.get(String(idref));
    if (!href) continue;
    const fullPath = resolveZipPath(opfDir, href);
    const entry = zip.file(fullPath);
    if (!entry) continue;
    const xhtml = await entry.async('text');
    const extracted = extractParagraphsFromXhtml(xhtml);
    if (extracted.paragraphs.length === 0) continue;
    if (sampleText.length < 3000) {
      sampleText += ' ' + extracted.paragraphs.slice(0, 5).map((p) => p.text).join(' ');
    }
    chapters.push({
      title: extracted.title || `第 ${chapters.length + 1} 节`,
      paragraphs: extracted.paragraphs,
    });
  }

  if (chapters.length === 0) {
    throw new Error('EPUB 中未解析出可读文本段落');
  }

  const metaLang = pickMeta(metadata.language);
  const language = metaLang ? metaLang.slice(0, 2).toLowerCase() : detectLanguage(sampleText);

  return {
    title,
    author,
    format: 'epub',
    language,
    chapters,
  };
}

export function parseHtml(filename: string, rawHtml: string): ParsedBook {
  const titleMatch = rawHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = cleanLine(decodeHtmlEntities(titleMatch?.[1]?.replace(/<[^>]+>/g, '') || '')) || stripBaseName(filename);

  const bodyMatch = rawHtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  let body = bodyMatch ? bodyMatch[1] : rawHtml;
  body = body
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(h[1-2])\b[^>]*>([\s\S]*?)<\/\1>/gi, '\n__CHAP__$2\n')
    .replace(/<(h[3-6])\b[^>]*>([\s\S]*?)<\/\1>/gi, '\n__SUB__$2\n')
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, '\n__QUOTE__$1\n')
    .replace(/<(?:p|div|li|br|tr)\b[^>]*>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '');

  const chapters: ParsedChapter[] = [];
  let current: ParsedChapter = { title: '正文', paragraphs: [] };
  let sample = '';

  for (const rawLine of body.split(/\r?\n/)) {
    const decoded = cleanLine(decodeHtmlEntities(rawLine));
    if (!decoded) continue;
    if (decoded.startsWith('__CHAP__')) {
      const h = cleanLine(decoded.slice('__CHAP__'.length));
      if (!h) continue;
      if (current.paragraphs.length > 0) chapters.push(current);
      current = { title: h, paragraphs: [] };
    } else if (decoded.startsWith('__SUB__')) {
      const h = cleanLine(decoded.slice('__SUB__'.length));
      if (h) current.paragraphs.push({ kind: 'heading', text: h });
    } else if (decoded.startsWith('__QUOTE__')) {
      const q = cleanLine(decoded.slice('__QUOTE__'.length));
      if (q) current.paragraphs.push({ kind: 'quote', text: q });
    } else if (decoded.length >= 2) {
      current.paragraphs.push({ kind: 'paragraph', text: decoded });
      if (sample.length < 3000) sample += ' ' + decoded;
    }
  }
  if (current.paragraphs.length > 0) chapters.push(current);
  if (chapters.length === 0) {
    chapters.push({ title: '正文', paragraphs: [{ kind: 'paragraph', text: '(空文档)' }] });
  }

  return {
    title,
    author: '未知作者',
    format: 'html',
    language: detectLanguage(sample),
    chapters,
  };
}

export async function parseDocx(filename: string, buffer: Buffer): Promise<ParsedBook> {
  const zip = await JSZip.loadAsync(buffer);
  const docFile = zip.file('word/document.xml');
  if (!docFile) {
    throw new Error('无效的 DOCX 文件：缺少 word/document.xml');
  }
  const xmlParser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    removeNSPrefix: true,
    preserveOrder: false,
  });

  let title = stripBaseName(filename);
  let author = '未知作者';
  const coreFile = zip.file('docProps/core.xml');
  if (coreFile) {
    try {
      const coreObj = xmlParser.parse(await coreFile.async('text'));
      const props = coreObj?.coreProperties || {};
      if (typeof props.title === 'string' && props.title.trim()) title = props.title.trim();
      if (typeof props.creator === 'string' && props.creator.trim()) author = props.creator.trim();
    } catch {}
  }

  const docXml = await docFile.async('text');
  const pMatches = docXml.match(/<w:p\b[\s\S]*?<\/w:p>/g) || [];
  const chapters: ParsedChapter[] = [];
  let current: ParsedChapter = { title: '正文', paragraphs: [] };
  let sample = '';

  for (const pXml of pMatches) {
    const styleMatch = pXml.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/i);
    const style = (styleMatch?.[1] || '').toLowerCase();
    const texts: string[] = [];
    const tRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
    let tm: RegExpExecArray | null;
    while ((tm = tRe.exec(pXml)) !== null) {
      texts.push(decodeHtmlEntities(tm[1]));
    }
    const text = cleanLine(texts.join(''));
    if (!text) continue;
    if (sample.length < 3000) sample += ' ' + text;

    const isMajorHeading =
      /^heading1$|^title$|^1$|^标题\s*1$/i.test(style) || (CHAPTER_RE.test(text) && text.length <= 50);
    const isSubHeading = /^heading[2-6]$|^[2-6]$|^标题\s*[2-6]$/i.test(style);
    const isQuote = style.includes('quote') || style.includes('intensequote');

    if (isMajorHeading) {
      if (current.paragraphs.length > 0) chapters.push(current);
      current = { title: text, paragraphs: [] };
    } else if (isSubHeading) {
      current.paragraphs.push({ kind: 'heading', text });
    } else if (isQuote) {
      current.paragraphs.push({ kind: 'quote', text });
    } else {
      current.paragraphs.push({ kind: 'paragraph', text });
    }
  }

  if (current.paragraphs.length > 0) chapters.push(current);
  if (chapters.length === 0) {
    throw new Error('DOCX 中未解析出可读文本段落');
  }

  return {
    title,
    author,
    format: 'docx',
    language: detectLanguage(sample),
    chapters,
  };
}

export async function parsePdf(filename: string, buffer: Buffer): Promise<ParsedBook> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useWorkerFetch: false,
    verbosity: 0,
  });
  const doc = await loadingTask.promise;

  let title = stripBaseName(filename);
  let author = '未知作者';
  try {
    const meta = await doc.getMetadata();
    const info = meta?.info as Record<string, unknown> | undefined;
    if (typeof info?.Title === 'string' && info.Title.trim()) title = info.Title.trim();
    if (typeof info?.Author === 'string' && info.Author.trim()) author = info.Author.trim();
  } catch {}

  const numPages = doc.numPages;
  const pageGroups: Array<{ title: string; paragraphs: ParsedParagraph[] }> = [];
  const pagesPerGroup = numPages > 20 ? 10 : numPages > 8 ? 5 : 1;
  let sample = '';

  for (let startPage = 1; startPage <= numPages; startPage += pagesPerGroup) {
    const endPage = Math.min(numPages, startPage + pagesPerGroup - 1);
    const groupTitle = startPage === endPage ? `第 ${startPage} 页` : `第 ${startPage}–${endPage} 页`;
    const paragraphs: ParsedParagraph[] = [];

    for (let pageNo = startPage; pageNo <= endPage; pageNo++) {
      const page = await doc.getPage(pageNo);
      const tc = await page.getTextContent();
      const lines: Array<{ y: number; text: string }> = [];
      let curY: number | null = null;
      let curLine = '';

      for (const rawItem of tc.items as any[]) {
        const str = typeof rawItem?.str === 'string' ? rawItem.str : '';
        const y = Array.isArray(rawItem?.transform) ? Number(rawItem.transform[5]) : 0;
        if (curY === null) {
          curY = y;
          curLine = str;
        } else if (Math.abs(y - curY) > 4) {
          const cleaned = cleanLine(curLine);
          if (cleaned) lines.push({ y: curY, text: cleaned });
          curY = y;
          curLine = str;
        } else {
          // Join adjacent tokens on same line (add space for Latin words)
          if (curLine && str && /[A-Za-z0-9]$/.test(curLine) && /^[A-Za-z0-9]/.test(str)) {
            curLine += ' ' + str;
          } else {
            curLine += str;
          }
        }
      }
      const tail = cleanLine(curLine);
      if (tail) lines.push({ y: curY ?? 0, text: tail });

      if (lines.length === 0) continue;
      if (pagesPerGroup > 1) {
        paragraphs.push({ kind: 'heading', text: `第 ${pageNo} 页` });
      }

      // Group lines into paragraphs based on vertical gap or sentence ending
      let paraBuf = '';
      let prevY = lines[0].y;
      for (const ln of lines) {
        const gap = Math.abs(prevY - ln.y);
        const startNew =
          paraBuf.length > 0 &&
          (gap > 20 || (/[。！？.!?」”]$/.test(paraBuf) && paraBuf.length > 60));
        if (startNew) {
          const text = cleanLine(paraBuf);
          if (text) {
            paragraphs.push({ kind: 'paragraph', text });
            if (sample.length < 3000) sample += ' ' + text;
          }
          paraBuf = ln.text;
        } else {
          if (paraBuf && /[A-Za-z0-9]$/.test(paraBuf) && /^[A-Za-z0-9]/.test(ln.text)) {
            paraBuf += ' ' + ln.text;
          } else {
            paraBuf += ln.text;
          }
        }
        prevY = ln.y;
      }
      const lastPara = cleanLine(paraBuf);
      if (lastPara) {
        paragraphs.push({ kind: 'paragraph', text: lastPara });
        if (sample.length < 3000) sample += ' ' + lastPara;
      }
    }

    if (paragraphs.length > 0) {
      pageGroups.push({ title: groupTitle, paragraphs });
    }
  }

  await loadingTask.destroy();

  // Support pure scanned / image-only PDFs (e.g. classical math monographs) without failing
  if (pageGroups.length === 0) {
    if (numPages <= 0) {
      throw new Error('PDF 文件不包含任何有效页面');
    }
    for (let startPage = 1; startPage <= numPages; startPage += pagesPerGroup) {
      const endPage = Math.min(numPages, startPage + pagesPerGroup - 1);
      const groupTitle = startPage === endPage ? `第 ${startPage} 页` : `第 ${startPage}–${endPage} 页`;
      const paragraphs: ParsedParagraph[] = [];
      for (let pageNo = startPage; pageNo <= endPage; pageNo++) {
        paragraphs.push({
          kind: 'paragraph',
          text: `第 ${pageNo} 页（原版影印/图像页，建议在「原版画布」模式下阅读并使用框选工具截取公式或段落向 AI 提问）`,
        });
      }
      pageGroups.push({ title: groupTitle, paragraphs });
    }
  }

  return {
    title,
    author,
    format: 'pdf',
    language: sample ? detectLanguage(sample) : 'zh',
    pageCount: numPages,
    chapters: pageGroups,
  };
}
