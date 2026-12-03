import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AnnotationLink,
  Book,
  BookBundleV1,
  ChapterSection,
  ChapterSummary,
  FullTextHit,
  GlossaryTerm,
  IntentTag,
  LibraryBackupV1,
  Paragraph,
  ParagraphAnnotation,
  PdfRect,
  QuickPromptItem,
  ReadingMemory,
  TextSpan,
  Thread,
  ThreadKind,
  ThreadMessage,
} from '../shared/types.ts';

export const DEFAULT_QUICK_PROMPTS: QuickPromptItem[] = [
  {
    id: 'explain',
    label: '通俗解疑',
    intentTag: 'explain',
    prompt: '请用清晰通俗的话解释这段内容的核心意思，点出关键概念。',
  },
  {
    id: 'logic',
    label: '拆解逻辑',
    intentTag: 'logic',
    prompt: '请帮我理清这段文字的论证逻辑、隐含前提以及它在上下文中的作用。',
  },
  {
    id: 'background',
    label: '时代背景',
    intentTag: 'background',
    prompt: '请补充这段内容涉及的时代背景、学术脉络或延伸知识点。',
  },
  {
    id: 'compare',
    label: '对照原著',
    intentTag: 'compare',
    prompt: '请结合原著片段与译文逐句对照，指出译本哪里传神、哪里存在歧义或生硬，并帮我准确理解原意。',
    autoAlignOriginal: true,
  },
];
import type { ParsedBook } from './parsers.ts';
import type { SearchableParagraph } from './aligner.ts';

const MAX_IMAGE_DATA_URL_LEN = 4 * 1024 * 1024; // 4MB safety cap

function sanitizeImageDataUrl(val?: string | null): string | null {
  if (!val || typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed.startsWith('data:image/')) return null;
  if (trimmed.length > MAX_IMAGE_DATA_URL_LEN) {
    throw new Error('截图体积过大（超过 4MB 限制），请缩小框选范围');
  }
  return trimmed;
}

function sanitizePdfRect(rect?: PdfRect | null): PdfRect | null {
  if (!rect || typeof rect !== 'object') return null;
  const page = Number(rect.page);
  const x = Number(rect.x);
  const y = Number(rect.y);
  const w = Number(rect.w);
  const h = Number(rect.h);
  if (!Number.isFinite(page) || page < 1) return null;
  if (![x, y, w, h].every((v) => Number.isFinite(v))) return null;
  return {
    page: Math.floor(page),
    x: Math.max(0, Math.min(1, x)),
    y: Math.max(0, Math.min(1, y)),
    w: Math.max(0.002, Math.min(1, w)),
    h: Math.max(0.002, Math.min(1, h)),
  };
}

export class ReaderDB {
  private db: DatabaseSync;
  private assetsDir: string | null;
  private memAssets = new Map<string, { buffer: Buffer; mimeType: string }>();

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      const resolved = path.resolve(dbPath);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      this.assetsDir = path.join(path.dirname(resolved), 'assets');
    } else {
      this.assetsDir = null;
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
    this.migrateSchema();
  }

  private migrateSchema() {
    const cols = this.db.prepare(`PRAGMA table_info(threads)`).all() as Array<{ name: string }>;
    const names = new Set(cols.map((c) => c.name));
    if (!names.has('kind')) {
      this.db.exec(`ALTER TABLE threads ADD COLUMN kind TEXT NOT NULL DEFAULT 'ai';`);
    }
    if (!names.has('note_content')) {
      this.db.exec(`ALTER TABLE threads ADD COLUMN note_content TEXT NOT NULL DEFAULT '';`);
    }
    if (!names.has('selection_start')) {
      this.db.exec(`ALTER TABLE threads ADD COLUMN selection_start INTEGER;`);
    }
    if (!names.has('selection_end')) {
      this.db.exec(`ALTER TABLE threads ADD COLUMN selection_end INTEGER;`);
    }
    if (!names.has('spans_json')) {
      this.db.exec(`ALTER TABLE threads ADD COLUMN spans_json TEXT;`);
    }
    if (!names.has('links_json')) {
      this.db.exec(`ALTER TABLE threads ADD COLUMN links_json TEXT;`);
    }
    if (!names.has('image_data_url')) {
      this.db.exec(`ALTER TABLE threads ADD COLUMN image_data_url TEXT;`);
    }
    if (!names.has('pdf_rect_json')) {
      this.db.exec(`ALTER TABLE threads ADD COLUMN pdf_rect_json TEXT;`);
    }
    const bookCols = this.db.prepare(`PRAGMA table_info(books)`).all() as Array<{ name: string }>;
    const bookColNames = new Set(bookCols.map((c) => c.name));
    if (!bookColNames.has('folder')) {
      this.db.exec(`ALTER TABLE books ADD COLUMN folder TEXT NOT NULL DEFAULT '';`);
    }
    if (!bookColNames.has('is_favorite')) {
      this.db.exec(`ALTER TABLE books ADD COLUMN is_favorite INTEGER NOT NULL DEFAULT 0;`);
    }
    if (!bookColNames.has('asset_path')) {
      this.db.exec(`ALTER TABLE books ADD COLUMN asset_path TEXT NOT NULL DEFAULT '';`);
    }
    if (!bookColNames.has('page_count')) {
      this.db.exec(`ALTER TABLE books ADD COLUMN page_count INTEGER NOT NULL DEFAULT 0;`);
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS book_glossary (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        source_term TEXT NOT NULL,
        target_term TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_glossary_book ON book_glossary(book_id);
    `);
  }

  close() {
    this.db.close();
  }

  checkpoint() {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // ignore on in-memory db
    }
  }

  private initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS books (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        format TEXT NOT NULL,
        language TEXT NOT NULL,
        paired_book_id TEXT REFERENCES books(id) ON DELETE SET NULL,
        total_chapters INTEGER NOT NULL,
        total_paragraphs INTEGER NOT NULL,
        last_chapter_index INTEGER NOT NULL DEFAULT 0,
        last_paragraph_index INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chapters (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        chapter_index INTEGER NOT NULL,
        title TEXT NOT NULL,
        paragraph_count INTEGER NOT NULL,
        UNIQUE(book_id, chapter_index)
      );

      CREATE TABLE IF NOT EXISTS paragraphs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        chapter_index INTEGER NOT NULL,
        para_index INTEGER NOT NULL,
        global_index INTEGER NOT NULL,
        kind TEXT NOT NULL,
        text TEXT NOT NULL,
        UNIQUE(book_id, chapter_index, para_index)
      );
      CREATE INDEX IF NOT EXISTS idx_paragraphs_book_chap ON paragraphs(book_id, chapter_index);

      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        chapter_index INTEGER NOT NULL,
        paragraph_id INTEGER NOT NULL REFERENCES paragraphs(id) ON DELETE CASCADE,
        para_index INTEGER NOT NULL,
        selected_text TEXT NOT NULL,
        intent_tag TEXT NOT NULL DEFAULT 'explain',
        original_excerpt TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_threads_book ON threads(book_id, chapter_index);
      CREATE INDEX IF NOT EXISTS idx_threads_para ON threads(paragraph_id);

      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id, id);

      CREATE TABLE IF NOT EXISTS reading_memories (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  }

  importBook(parsed: ParsedBook): Book {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const totalChapters = parsed.chapters.length;
    const totalParagraphs = parsed.chapters.reduce((sum, c) => sum + c.paragraphs.length, 0);

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO books (id, title, author, format, language, paired_book_id, total_chapters, total_paragraphs, page_count, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          parsed.title,
          parsed.author,
          parsed.format,
          parsed.language,
          totalChapters,
          totalParagraphs,
          parsed.pageCount ?? 0,
          now,
          now
        );

      const insChap = this.db.prepare(
        `INSERT INTO chapters (book_id, chapter_index, title, paragraph_count) VALUES (?, ?, ?, ?)`
      );
      const insPara = this.db.prepare(
        `INSERT INTO paragraphs (book_id, chapter_index, para_index, global_index, kind, text) VALUES (?, ?, ?, ?, ?, ?)`
      );

      let globalIndex = 0;
      for (let cIdx = 0; cIdx < parsed.chapters.length; cIdx++) {
        const ch = parsed.chapters[cIdx];
        insChap.run(id, cIdx, ch.title, ch.paragraphs.length);
        for (let pIdx = 0; pIdx < ch.paragraphs.length; pIdx++) {
          const p = ch.paragraphs[pIdx];
          insPara.run(id, cIdx, pIdx, globalIndex++, p.kind, p.text);
        }
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return this.getBook(id)!;
  }

  listBooks(): Book[] {
    const rows = this.db
      .prepare(
        `SELECT b.*, (SELECT COUNT(*) FROM threads t WHERE t.book_id = b.id) AS thread_count
         FROM books b ORDER BY b.updated_at DESC`
      )
      .all() as Record<string, unknown>[];
    return rows.map(this.mapBook);
  }

  getBook(id: string): Book | null {
    const row = this.db
      .prepare(
        `SELECT b.*, (SELECT COUNT(*) FROM threads t WHERE t.book_id = b.id) AS thread_count
         FROM books b WHERE b.id = ?`
      )
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapBook(row) : null;
  }

  updateBook(
    id: string,
    patch: {
      pairedBookId?: string | null;
      lastChapterIndex?: number;
      lastParagraphIndex?: number;
      title?: string;
      folder?: string;
      isFavorite?: boolean;
    }
  ): Book | null {
    const existing = this.getBook(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const pairedBookId = patch.pairedBookId !== undefined ? patch.pairedBookId : existing.pairedBookId;
    const lastChapterIndex = patch.lastChapterIndex ?? existing.lastChapterIndex;
    const lastParagraphIndex = patch.lastParagraphIndex ?? existing.lastParagraphIndex;
    const title = patch.title ?? existing.title;
    const folder = patch.folder !== undefined ? patch.folder.trim() : existing.folder;
    const isFavorite = patch.isFavorite !== undefined ? (patch.isFavorite ? 1 : 0) : existing.isFavorite ? 1 : 0;
    this.db
      .prepare(
        `UPDATE books SET paired_book_id = ?, last_chapter_index = ?, last_paragraph_index = ?, title = ?, folder = ?, is_favorite = ?, updated_at = ? WHERE id = ?`
      )
      .run(pairedBookId, lastChapterIndex, lastParagraphIndex, title, folder, isFavorite, now, id);
    return this.getBook(id);
  }

  getCustomFolders(): string[] {
    const raw = this.getSetting('custom_folders_json');
    const set = new Set<string>();
    if (raw) {
      try {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          for (const f of arr) {
            const name = String(f || '').trim();
            if (name) set.add(name);
          }
        }
      } catch {}
    }
    const rows = this.db.prepare(`SELECT DISTINCT folder FROM books WHERE folder != ''`).all() as Array<{ folder: string }>;
    for (const r of rows) {
      if (r.folder?.trim()) set.add(r.folder.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }

  saveCustomFolders(folders: string[]): string[] {
    const cleaned = Array.from(new Set(folders.map((f) => String(f || '').trim()).filter(Boolean)));
    this.setSetting('custom_folders_json', JSON.stringify(cleaned));
    return this.getCustomFolders();
  }

  renameFolder(oldName: string, newName: string): string[] {
    const from = oldName.trim();
    const to = newName.trim();
    if (!from) return this.getCustomFolders();
    this.db.prepare(`UPDATE books SET folder = ? WHERE folder = ?`).run(to, from);
    const existing = this.getCustomFolders().filter((f) => f !== from);
    if (to) existing.push(to);
    return this.saveCustomFolders(existing);
  }

  saveBookAsset(bookId: string, ext: string, buffer: Buffer): string {
    const cleanExt = ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
    const relPath = `books/${bookId}${cleanExt}`;
    const mimeType = cleanExt === '.pdf' ? 'application/pdf' : 'application/octet-stream';
    if (this.assetsDir) {
      const fullPath = path.resolve(this.assetsDir, relPath);
      if (!fullPath.startsWith(this.assetsDir)) {
        throw new Error('非法的资产存储路径');
      }
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, buffer);
    } else {
      this.memAssets.set(relPath, { buffer: Buffer.from(buffer), mimeType });
    }
    this.db.prepare(`UPDATE books SET asset_path = ? WHERE id = ?`).run(relPath, bookId);
    return relPath;
  }

  getBookAsset(
    bookId: string
  ): { filePath?: string; buffer?: Buffer; size: number; mimeType: string } | null {
    const row = this.db.prepare(`SELECT asset_path, format FROM books WHERE id = ?`).get(bookId) as
      | { asset_path?: string; format?: string }
      | undefined;
    const relPath = String(row?.asset_path || '').trim();
    if (!relPath) return null;
    const mimeType = relPath.endsWith('.pdf') || row?.format === 'pdf' ? 'application/pdf' : 'application/octet-stream';

    if (this.assetsDir) {
      const fullPath = path.resolve(this.assetsDir, relPath);
      if (!fullPath.startsWith(this.assetsDir)) return null;
      if (!fs.existsSync(fullPath)) return null;
      const stat = fs.statSync(fullPath);
      return { filePath: fullPath, size: stat.size, mimeType };
    }
    const mem = this.memAssets.get(relPath);
    if (!mem) return null;
    return { buffer: mem.buffer, size: mem.buffer.length, mimeType: mem.mimeType };
  }

  private removeAssetRelPath(relPath: string) {
    if (!relPath) return;
    if (this.assetsDir) {
      const fullPath = path.resolve(this.assetsDir, relPath);
      if (fullPath.startsWith(this.assetsDir) && fs.existsSync(fullPath)) {
        try {
          fs.unlinkSync(fullPath);
        } catch {
          // ignore cleanup failure
        }
      }
    } else {
      this.memAssets.delete(relPath);
    }
  }

  findAnchorParagraphForPage(bookId: string, page: number): Paragraph | null {
    const safePage = Math.max(1, Math.floor(page));
    // 1. Exact heading match `第 N 页`
    const headingRow = this.db
      .prepare(`SELECT id FROM paragraphs WHERE book_id = ? AND text = ? ORDER BY global_index ASC LIMIT 1`)
      .get(bookId, `第 ${safePage} 页`) as { id?: number } | undefined;
    if (headingRow?.id) return this.getParagraphById(Number(headingRow.id));

    // 2. Match chapter title range `第 A–B 页` or `第 N 页`
    const chaps = this.getChapters(bookId);
    for (const ch of chaps) {
      const rangeMatch = ch.title.match(/第\s*(\d+)\s*[–-]\s*(\d+)\s*页/);
      if (rangeMatch) {
        const s = Number(rangeMatch[1]);
        const e = Number(rangeMatch[2]);
        if (safePage >= s && safePage <= e) {
          const paras = this.getChapterParagraphs(bookId, ch.chapterIndex);
          if (paras.length > 0) return paras[0];
        }
      }
      const singleMatch = ch.title.match(/第\s*(\d+)\s*页/);
      if (singleMatch && Number(singleMatch[1]) === safePage) {
        const paras = this.getChapterParagraphs(bookId, ch.chapterIndex);
        if (paras.length > 0) return paras[0];
      }
    }

    // 3. Fallback to proportional or first paragraph
    const firstRow = this.db
      .prepare(`SELECT id FROM paragraphs WHERE book_id = ? ORDER BY global_index ASC LIMIT 1`)
      .get(bookId) as { id?: number } | undefined;
    return firstRow?.id ? this.getParagraphById(Number(firstRow.id)) : null;
  }

  deleteBook(id: string): boolean {
    const row = this.db.prepare(`SELECT asset_path FROM books WHERE id = ?`).get(id) as
      | { asset_path?: string }
      | undefined;
    const assetPath = String(row?.asset_path || '').trim();
    const res = this.db.prepare(`DELETE FROM books WHERE id = ?`).run(id);
    if (Number(res.changes) > 0 && assetPath) {
      this.removeAssetRelPath(assetPath);
    }
    return Number(res.changes) > 0;
  }

  getChapters(bookId: string): ChapterSummary[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.book_id, c.chapter_index, c.title, c.paragraph_count,
                (SELECT COUNT(*) FROM threads t WHERE t.book_id = c.book_id AND t.chapter_index = c.chapter_index) AS thread_count
         FROM chapters c WHERE c.book_id = ? ORDER BY c.chapter_index ASC`
      )
      .all(bookId) as Record<string, unknown>[];

    // Batch fetch intra-chapter headings for multi-level collapsible TOC (zero N+1)
    const headingRows = this.db
      .prepare(
        `SELECT id, chapter_index, para_index, text
         FROM paragraphs
         WHERE book_id = ? AND kind = 'heading'
         ORDER BY chapter_index ASC, para_index ASC`
      )
      .all(bookId) as Record<string, unknown>[];

    const sectionsByChap = new Map<number, ChapterSection[]>();
    for (const hr of headingRows) {
      const ci = Number(hr.chapter_index);
      let list = sectionsByChap.get(ci);
      if (!list) {
        list = [];
        sectionsByChap.set(ci, list);
      }
      list.push({
        paragraphId: Number(hr.id),
        paraIndex: Number(hr.para_index),
        text: String(hr.text),
      });
    }

    return rows.map((r) => {
      const ci = Number(r.chapter_index);
      return {
        id: Number(r.id),
        bookId: String(r.book_id),
        chapterIndex: ci,
        title: String(r.title),
        paragraphCount: Number(r.paragraph_count),
        threadCount: Number(r.thread_count),
        sections: sectionsByChap.get(ci) || [],
      };
    });
  }

  getChapterParagraphs(bookId: string, chapterIndex: number): Paragraph[] {
    const rows = this.db
      .prepare(
        `SELECT p.id, p.book_id, p.chapter_index, p.para_index, p.global_index, p.kind, p.text,
                (SELECT COUNT(*) FROM threads t WHERE t.paragraph_id = p.id) AS thread_count
         FROM paragraphs p WHERE p.book_id = ? AND p.chapter_index = ? ORDER BY p.para_index ASC`
      )
      .all(bookId, chapterIndex) as Record<string, unknown>[];

    // Batch fetch annotations (notes & AI threads, including multi-paragraph spans) for this chapter
    const annRows = this.db
      .prepare(
        `SELECT t.id, t.paragraph_id, t.kind, t.selected_text, t.selection_start, t.selection_end, t.spans_json, t.intent_tag, t.note_content,
                (SELECT m.content FROM messages m WHERE m.thread_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_msg
         FROM threads t
         WHERE t.book_id = ? AND t.chapter_index = ?
         ORDER BY t.created_at ASC`
      )
      .all(bookId, chapterIndex) as Record<string, unknown>[];

    const annsByPara = new Map<number, ParagraphAnnotation[]>();
    const pushAnn = (pid: number, ann: ParagraphAnnotation) => {
      let list = annsByPara.get(pid);
      if (!list) {
        list = [];
        annsByPara.set(pid, list);
      }
      list.push(ann);
    };

    for (const ar of annRows) {
      const kind = (String(ar.kind || 'ai') === 'note' ? 'note' : 'ai') as ThreadKind;
      const noteText = String(ar.note_content || '').trim();
      const lastMsg = String(ar.last_msg || '').trim();
      const preview = (kind === 'note' ? noteText : lastMsg || noteText).replace(/[*_`#>\s]+/g, ' ').slice(0, 80);

      let parsedSpans: TextSpan[] | null = null;
      if (ar.spans_json) {
        try {
          const arr = JSON.parse(String(ar.spans_json));
          if (Array.isArray(arr) && arr.length > 0) parsedSpans = arr as TextSpan[];
        } catch {}
      }

      if (parsedSpans && parsedSpans.length > 0) {
        const isMulti = parsedSpans.length > 1;
        parsedSpans.forEach((sp, spIdx) => {
          pushAnn(Number(sp.paragraphId), {
            id: String(ar.id),
            kind,
            selectedText: String(ar.selected_text || ''),
            selectionStart: Number(sp.start),
            selectionEnd: Number(sp.end),
            intentTag: String(ar.intent_tag || 'explain'),
            preview,
            isMultiParagraph: isMulti,
            isEndSegment: spIdx === parsedSpans!.length - 1,
          });
        });
      } else {
        pushAnn(Number(ar.paragraph_id), {
          id: String(ar.id),
          kind,
          selectedText: String(ar.selected_text || ''),
          selectionStart: ar.selection_start !== null && ar.selection_start !== undefined ? Number(ar.selection_start) : null,
          selectionEnd: ar.selection_end !== null && ar.selection_end !== undefined ? Number(ar.selection_end) : null,
          intentTag: String(ar.intent_tag || 'explain'),
          preview,
          isMultiParagraph: false,
          isEndSegment: true,
        });
      }
    }

    return rows.map((r) => {
      const pid = Number(r.id);
      const anns = annsByPara.get(pid) || [];
      return {
        id: pid,
        bookId: String(r.book_id),
        chapterIndex: Number(r.chapter_index),
        paraIndex: Number(r.para_index),
        globalIndex: Number(r.global_index),
        kind: String(r.kind) as Paragraph['kind'],
        text: String(r.text),
        threadCount: Math.max(Number(r.thread_count), anns.length),
        annotations: anns,
      };
    });
  }

  getParagraphById(paragraphId: number): Paragraph | null {
    const r = this.db
      .prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM threads t WHERE t.paragraph_id = p.id) AS thread_count
         FROM paragraphs p WHERE p.id = ?`
      )
      .get(paragraphId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: Number(r.id),
      bookId: String(r.book_id),
      chapterIndex: Number(r.chapter_index),
      paraIndex: Number(r.para_index),
      globalIndex: Number(r.global_index),
      kind: String(r.kind) as Paragraph['kind'],
      text: String(r.text),
      threadCount: Number(r.thread_count),
    };
  }

  getAllSearchableParagraphs(bookId: string): SearchableParagraph[] {
    const rows = this.db
      .prepare(
        `SELECT p.id AS paragraph_id, p.chapter_index, c.title AS chapter_title, p.para_index, p.global_index, p.text
         FROM paragraphs p
         JOIN chapters c ON c.book_id = p.book_id AND c.chapter_index = p.chapter_index
         WHERE p.book_id = ?
         ORDER BY p.global_index ASC`
      )
      .all(bookId) as Record<string, unknown>[];
    return rows.map((r) => ({
      paragraphId: Number(r.paragraph_id),
      chapterIndex: Number(r.chapter_index),
      chapterTitle: String(r.chapter_title),
      paraIndex: Number(r.para_index),
      globalIndex: Number(r.global_index),
      text: String(r.text),
    }));
  }

  getSurroundingContext(bookId: string, globalIndex: number, radius = 2): string {
    const rows = this.db
      .prepare(
        `SELECT global_index, text FROM paragraphs
         WHERE book_id = ? AND global_index BETWEEN ? AND ?
         ORDER BY global_index ASC`
      )
      .all(bookId, globalIndex - radius, globalIndex + radius) as Record<string, unknown>[];
    return rows
      .map((r) => (Number(r.global_index) === globalIndex ? `【当前选中段】${r.text}` : String(r.text)))
      .join('\n\n');
  }

  createThread(input: {
    bookId: string;
    paragraphId?: number;
    selectedText: string;
    intentTag: IntentTag;
    originalExcerpt?: string | null;
    kind?: ThreadKind;
    noteContent?: string;
    selectionStart?: number | null;
    selectionEnd?: number | null;
    spans?: TextSpan[] | null;
    links?: AnnotationLink[] | null;
    imageDataUrl?: string | null;
    pdfRect?: PdfRect | null;
  }): Thread {
    const cleanPdfRect = sanitizePdfRect(input.pdfRect);
    const para =
      input.paragraphId && input.paragraphId > 0
        ? this.getParagraphById(input.paragraphId)
        : cleanPdfRect
          ? this.findAnchorParagraphForPage(input.bookId, cleanPdfRect.page)
          : null;
    if (!para || para.bookId !== input.bookId) {
      throw new Error('找不到对应的段落锚点');
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const kind: ThreadKind = input.kind === 'note' ? 'note' : 'ai';
    const noteContent = String(input.noteContent ?? '');
    const selectedText =
      input.selectedText.trim() ||
      (cleanPdfRect ? `第 ${cleanPdfRect.page} 页公式/区域截图` : para.text);
    let selStart = input.selectionStart ?? null;
    let selEnd = input.selectionEnd ?? null;
    if (selStart === null && !cleanPdfRect && selectedText && selectedText !== para.text) {
      const idx = para.text.indexOf(selectedText);
      if (idx >= 0) {
        selStart = idx;
        selEnd = idx + selectedText.length;
      }
    }
    const spansJson =
      Array.isArray(input.spans) && input.spans.length > 0
        ? JSON.stringify(
            input.spans.map((sp) => ({
              paragraphId: Number(sp.paragraphId),
              paraIndex: Number(sp.paraIndex),
              start: Number(sp.start),
              end: Number(sp.end),
            }))
          )
        : null;
    const linksJson =
      Array.isArray(input.links) && input.links.length > 0 ? JSON.stringify(input.links) : null;
    const imageDataUrl = sanitizeImageDataUrl(input.imageDataUrl);
    const pdfRectJson = cleanPdfRect ? JSON.stringify(cleanPdfRect) : null;

    this.db
      .prepare(
        `INSERT INTO threads (id, book_id, chapter_index, paragraph_id, para_index, selected_text, intent_tag, original_excerpt, kind, note_content, selection_start, selection_end, spans_json, links_json, image_data_url, pdf_rect_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.bookId,
        para.chapterIndex,
        para.id,
        para.paraIndex,
        selectedText,
        input.intentTag,
        input.originalExcerpt ?? null,
        kind,
        noteContent,
        selStart,
        selEnd,
        spansJson,
        linksJson,
        imageDataUrl,
        pdfRectJson,
        now,
        now
      );
    return this.getThread(id)!;
  }

  updateThread(
    id: string,
    patch: {
      noteContent?: string;
      kind?: ThreadKind;
      intentTag?: IntentTag;
      originalExcerpt?: string | null;
      links?: AnnotationLink[];
      imageDataUrl?: string | null;
      pdfRect?: PdfRect | null;
    }
  ): Thread | null {
    const existing = this.getThread(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const nextKind = patch.kind ?? existing.kind;
    const nextNote = patch.noteContent !== undefined ? patch.noteContent : existing.noteContent;
    const nextTag = patch.intentTag ?? existing.intentTag;
    const nextOrig = patch.originalExcerpt !== undefined ? patch.originalExcerpt : existing.originalExcerpt;
    const nextLinks = patch.links !== undefined ? patch.links : existing.links || [];
    const linksJson = nextLinks.length > 0 ? JSON.stringify(nextLinks) : null;
    const nextImage =
      patch.imageDataUrl !== undefined ? sanitizeImageDataUrl(patch.imageDataUrl) : (existing.imageDataUrl ?? null);
    const nextPdfRect =
      patch.pdfRect !== undefined ? sanitizePdfRect(patch.pdfRect) : (existing.pdfRect ?? null);
    const pdfRectJson = nextPdfRect ? JSON.stringify(nextPdfRect) : null;
    this.db
      .prepare(
        `UPDATE threads SET kind = ?, note_content = ?, intent_tag = ?, original_excerpt = ?, links_json = ?, image_data_url = ?, pdf_rect_json = ?, updated_at = ? WHERE id = ?`
      )
      .run(nextKind, nextNote, nextTag, nextOrig, linksJson, nextImage, pdfRectJson, now, id);
    return this.getThread(id);
  }

  getThread(id: string): Thread | null {
    const r = this.db
      .prepare(
        `SELECT t.*, p.text AS paragraph_text
         FROM threads t JOIN paragraphs p ON p.id = t.paragraph_id
         WHERE t.id = ?`
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    const msgs = this.db
      .prepare(`SELECT * FROM messages WHERE thread_id = ? ORDER BY id ASC`)
      .all(id) as Record<string, unknown>[];
    return this.mapThread(r, msgs);
  }

  listThreads(
    bookId: string,
    filters?: { paragraphId?: number; chapterIndex?: number; tag?: string; query?: string }
  ): Thread[] {
    const conds = ['t.book_id = ?'];
    const args: (string | number)[] = [bookId];

    if (filters?.paragraphId !== undefined) {
      conds.push(`(t.paragraph_id = ? OR t.spans_json LIKE ?)`);
      args.push(filters.paragraphId, `%"paragraphId":${filters.paragraphId},%`);
    }
    if (filters?.chapterIndex !== undefined) {
      conds.push('t.chapter_index = ?');
      args.push(filters.chapterIndex);
    }
    if (filters?.tag && filters.tag !== 'all') {
      conds.push('t.intent_tag = ?');
      args.push(filters.tag);
    }

    const rows = this.db
      .prepare(
        `SELECT t.*, p.text AS paragraph_text
         FROM threads t JOIN paragraphs p ON p.id = t.paragraph_id
         WHERE ${conds.join(' AND ')}
         ORDER BY t.chapter_index ASC, t.para_index ASC, t.updated_at DESC`
      )
      .all(...args) as Record<string, unknown>[];

    const threads = rows.map((r) => {
      const msgs = this.db
        .prepare(`SELECT * FROM messages WHERE thread_id = ? ORDER BY id ASC`)
        .all(String(r.id)) as Record<string, unknown>[];
      return this.mapThread(r, msgs);
    });

    if (filters?.query?.trim()) {
      const q = filters.query.trim().toLowerCase();
      return threads.filter(
        (th) =>
          th.selectedText.toLowerCase().includes(q) ||
          th.paragraphText.toLowerCase().includes(q) ||
          th.noteContent.toLowerCase().includes(q) ||
          (th.originalExcerpt || '').toLowerCase().includes(q) ||
          th.messages.some((m) => m.content.toLowerCase().includes(q))
      );
    }
    return threads;
  }

  addMessage(threadId: string, role: 'user' | 'assistant', content: string): ThreadMessage {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(`INSERT INTO messages (thread_id, role, content, created_at) VALUES (?, ?, ?, ?)`)
      .run(threadId, role, content, now);
    this.db.prepare(`UPDATE threads SET updated_at = ? WHERE id = ?`).run(now, threadId);
    return {
      id: Number(res.lastInsertRowid),
      threadId,
      role,
      content,
      createdAt: now,
    };
  }

  deleteThread(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM threads WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  listMemories(): ReadingMemory[] {
    const rows = this.db
      .prepare(`SELECT * FROM reading_memories ORDER BY updated_at DESC`)
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      content: String(r.content),
      tags: JSON.parse(String(r.tags_json || '[]')),
      enabled: Boolean(r.enabled),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  createMemory(input: { title: string; content: string; tags?: string[]; enabled?: boolean }): ReadingMemory {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const tags = input.tags ?? [];
    const enabled = input.enabled !== false ? 1 : 0;
    this.db
      .prepare(
        `INSERT INTO reading_memories (id, title, content, tags_json, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.title.trim(), input.content.trim(), JSON.stringify(tags), enabled, now, now);
    return this.listMemories().find((m) => m.id === id)!;
  }

  updateMemory(
    id: string,
    patch: { title?: string; content?: string; tags?: string[]; enabled?: boolean }
  ): ReadingMemory | null {
    const cur = this.listMemories().find((m) => m.id === id);
    if (!cur) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE reading_memories SET title = ?, content = ?, tags_json = ?, enabled = ?, updated_at = ? WHERE id = ?`
      )
      .run(
        patch.title !== undefined ? patch.title.trim() : cur.title,
        patch.content !== undefined ? patch.content.trim() : cur.content,
        JSON.stringify(patch.tags !== undefined ? patch.tags : cur.tags),
        (patch.enabled !== undefined ? patch.enabled : cur.enabled) ? 1 : 0,
        now,
        id
      );
    return this.listMemories().find((m) => m.id === id) || null;
  }

  deleteMemory(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM reading_memories WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  searchParagraphs(bookId: string, query: string, limit = 80): FullTextHit[] {
    const terms = query
      .trim()
      .split(/\s+/)
      .filter((t) => t.length > 0);
    if (terms.length === 0) return [];
    const conds = ['p.book_id = ?'];
    const args: (string | number)[] = [bookId];
    for (const t of terms) {
      conds.push('LOWER(p.text) LIKE ?');
      args.push(`%${t.toLowerCase()}%`);
    }
    args.push(limit);
    const rows = this.db
      .prepare(
        `SELECT p.id AS paragraph_id, p.chapter_index, c.title AS chapter_title, p.para_index, p.text
         FROM paragraphs p
         JOIN chapters c ON c.book_id = p.book_id AND c.chapter_index = p.chapter_index
         WHERE ${conds.join(' AND ')}
         ORDER BY p.global_index ASC
         LIMIT ?`
      )
      .all(...args) as Record<string, unknown>[];
    return rows.map((r) => ({
      paragraphId: Number(r.paragraph_id),
      chapterIndex: Number(r.chapter_index),
      chapterTitle: String(r.chapter_title),
      paraIndex: Number(r.para_index),
      text: String(r.text),
    }));
  }

  listGlossary(bookId: string): GlossaryTerm[] {
    const rows = this.db
      .prepare(`SELECT * FROM book_glossary WHERE book_id = ? ORDER BY updated_at DESC`)
      .all(bookId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      bookId: String(r.book_id),
      sourceTerm: String(r.source_term),
      targetTerm: String(r.target_term),
      note: String(r.note || ''),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  createGlossaryTerm(input: { bookId: string; sourceTerm: string; targetTerm: string; note?: string }): GlossaryTerm {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO book_glossary (id, book_id, source_term, target_term, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.bookId, input.sourceTerm.trim(), input.targetTerm.trim(), String(input.note || '').trim(), now, now);
    return this.listGlossary(input.bookId).find((g) => g.id === id)!;
  }

  updateGlossaryTerm(
    id: string,
    patch: { sourceTerm?: string; targetTerm?: string; note?: string }
  ): GlossaryTerm | null {
    const row = this.db.prepare(`SELECT * FROM book_glossary WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(`UPDATE book_glossary SET source_term = ?, target_term = ?, note = ?, updated_at = ? WHERE id = ?`)
      .run(
        patch.sourceTerm !== undefined ? patch.sourceTerm.trim() : String(row.source_term),
        patch.targetTerm !== undefined ? patch.targetTerm.trim() : String(row.target_term),
        patch.note !== undefined ? patch.note.trim() : String(row.note || ''),
        now,
        id
      );
    return this.listGlossary(String(row.book_id)).find((g) => g.id === id) || null;
  }

  deleteGlossaryTerm(id: string): boolean {
    const res = this.db.prepare(`DELETE FROM book_glossary WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  getSetting(key: string): string | null {
    const row = this.db.prepare(`SELECT value FROM settings WHERE key = ?`).get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : null;
  }

  setSetting(key: string, value: string) {
    this.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      )
      .run(key, value);
  }

  listSettings(): Record<string, string> {
    const rows = this.db.prepare(`SELECT key, value FROM settings`).all() as Array<{ key: string; value: string }>;
    const out: Record<string, string> = {};
    for (const r of rows) out[r.key] = r.value;
    return out;
  }

  getQuickPrompts(): QuickPromptItem[] {
    const raw = this.getSetting('quick_prompts_json');
    if (!raw) return DEFAULT_QUICK_PROMPTS;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed
          .filter((x) => x && typeof x.label === 'string' && typeof x.prompt === 'string')
          .map((x) => ({
            id: String(x.id || crypto.randomUUID()),
            label: String(x.label).trim(),
            prompt: String(x.prompt).trim(),
            intentTag: String(x.intentTag || x.id || 'custom'),
            autoAlignOriginal: Boolean(x.autoAlignOriginal),
          }));
      }
    } catch {
      // fallback to default
    }
    return DEFAULT_QUICK_PROMPTS;
  }

  saveQuickPrompts(items: QuickPromptItem[]): QuickPromptItem[] {
    const cleaned = items
      .filter((x) => x && String(x.label || '').trim() && String(x.prompt || '').trim())
      .map((x) => ({
        id: String(x.id || crypto.randomUUID()),
        label: String(x.label).trim(),
        prompt: String(x.prompt).trim(),
        intentTag: String(x.intentTag || x.id || 'custom'),
        autoAlignOriginal: Boolean(x.autoAlignOriginal),
      }));
    this.setSetting('quick_prompts_json', JSON.stringify(cleaned));
    return this.getQuickPrompts();
  }

  exportBookBundle(bookId: string): BookBundleV1 | null {
    const book = this.getBook(bookId);
    if (!book) return null;
    const chaps = this.getChapters(bookId);
    const paraRows = this.db
      .prepare(
        `SELECT chapter_index, para_index, kind, text FROM paragraphs
         WHERE book_id = ? ORDER BY chapter_index ASC, para_index ASC`
      )
      .all(bookId) as Record<string, unknown>[];

    const parasByChap = new Map<number, Array<{ paraIndex: number; kind: Paragraph['kind']; text: string }>>();
    for (const r of paraRows) {
      const ci = Number(r.chapter_index);
      let list = parasByChap.get(ci);
      if (!list) {
        list = [];
        parasByChap.set(ci, list);
      }
      list.push({
        paraIndex: Number(r.para_index),
        kind: String(r.kind) as Paragraph['kind'],
        text: String(r.text),
      });
    }

    const threads = this.listThreads(bookId);
    const glossary = this.listGlossary(bookId);
    return {
      schema: 'moban-book-bundle',
      version: 1,
      exportedAt: new Date().toISOString(),
      book: {
        title: book.title,
        author: book.author,
        format: book.format,
        language: book.language,
        folder: book.folder,
        isFavorite: book.isFavorite,
        lastChapterIndex: book.lastChapterIndex,
        lastParagraphIndex: book.lastParagraphIndex,
      },
      chapters: chaps.map((c) => ({
        chapterIndex: c.chapterIndex,
        title: c.title,
        paragraphs: parasByChap.get(c.chapterIndex) || [],
      })),
      threads: threads.map((t) => ({
        chapterIndex: t.chapterIndex,
        paraIndex: t.paraIndex,
        kind: t.kind,
        noteContent: t.noteContent,
        selectedText: t.selectedText,
        selectionStart: t.selectionStart,
        selectionEnd: t.selectionEnd,
        spans: t.spans?.map((sp) => ({ paraIndex: sp.paraIndex, start: sp.start, end: sp.end })),
        links: t.links,
        imageDataUrl: t.imageDataUrl ?? null,
        pdfRect: t.pdfRect ?? null,
        intentTag: t.intentTag,
        originalExcerpt: t.originalExcerpt,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        messages: t.messages.map((m) => ({
          role: m.role,
          content: m.content,
          createdAt: m.createdAt,
        })),
      })),
      glossary: glossary.map((g) => ({
        sourceTerm: g.sourceTerm,
        targetTerm: g.targetTerm,
        note: g.note,
      })),
    };
  }

  importBookBundle(bundle: BookBundleV1): Book {
    if (!bundle || bundle.schema !== 'moban-book-bundle' || bundle.version !== 1 || !bundle.book) {
      throw new Error('无效的墨伴单书阅读包格式（需要 moban-book-bundle v1）');
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const chapters = Array.isArray(bundle.chapters) ? bundle.chapters : [];
    const totalChapters = chapters.length;
    const totalParagraphs = chapters.reduce((sum, c) => sum + (c.paragraphs?.length || 0), 0);

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO books (id, title, author, format, language, folder, is_favorite, paired_book_id, total_chapters, total_paragraphs, last_chapter_index, last_paragraph_index, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          String(bundle.book.title || '未命名书籍'),
          String(bundle.book.author || '未知作者'),
          bundle.book.format || 'txt',
          String(bundle.book.language || 'zh'),
          String(bundle.book.folder || ''),
          bundle.book.isFavorite ? 1 : 0,
          totalChapters,
          totalParagraphs,
          Number(bundle.book.lastChapterIndex || 0),
          Number(bundle.book.lastParagraphIndex || 0),
          now,
          now
        );

      const insChap = this.db.prepare(
        `INSERT INTO chapters (book_id, chapter_index, title, paragraph_count) VALUES (?, ?, ?, ?)`
      );
      const insPara = this.db.prepare(
        `INSERT INTO paragraphs (book_id, chapter_index, para_index, global_index, kind, text) VALUES (?, ?, ?, ?, ?, ?)`
      );

      const paraIdMap = new Map<string, number>();
      let globalIndex = 0;
      for (let cIdx = 0; cIdx < chapters.length; cIdx++) {
        const ch = chapters[cIdx];
        const chIndex = typeof ch.chapterIndex === 'number' ? ch.chapterIndex : cIdx;
        const paras = Array.isArray(ch.paragraphs) ? ch.paragraphs : [];
        insChap.run(id, chIndex, String(ch.title || `第 ${cIdx + 1} 章`), paras.length);
        for (let pIdx = 0; pIdx < paras.length; pIdx++) {
          const p = paras[pIdx];
          const paIndex = typeof p.paraIndex === 'number' ? p.paraIndex : pIdx;
          const res = insPara.run(id, chIndex, paIndex, globalIndex++, p.kind || 'paragraph', String(p.text || ''));
          paraIdMap.set(`${chIndex}:${paIndex}`, Number(res.lastInsertRowid));
        }
      }

      const insThread = this.db.prepare(
        `INSERT INTO threads (id, book_id, chapter_index, paragraph_id, para_index, selected_text, intent_tag, original_excerpt, kind, note_content, selection_start, selection_end, spans_json, links_json, image_data_url, pdf_rect_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const insMsg = this.db.prepare(
        `INSERT INTO messages (thread_id, role, content, created_at) VALUES (?, ?, ?, ?)`
      );

      for (const th of bundle.threads || []) {
        const paraId = paraIdMap.get(`${th.chapterIndex}:${th.paraIndex}`);
        if (!paraId) continue;
        const threadId = crypto.randomUUID();
        const mappedSpans: TextSpan[] | null = Array.isArray(th.spans)
          ? th.spans
              .map((sp) => {
                const pid = paraIdMap.get(`${th.chapterIndex}:${sp.paraIndex}`);
                return pid ? { paragraphId: pid, paraIndex: sp.paraIndex, start: sp.start, end: sp.end } : null;
              })
              .filter((x): x is TextSpan => x !== null)
          : null;
        const linksJson =
          Array.isArray(th.links) && th.links.length > 0 ? JSON.stringify(th.links) : null;
        const imageDataUrl = sanitizeImageDataUrl(th.imageDataUrl);
        const cleanRect = sanitizePdfRect(th.pdfRect);
        const pdfRectJson = cleanRect ? JSON.stringify(cleanRect) : null;

        insThread.run(
          threadId,
          id,
          th.chapterIndex,
          paraId,
          th.paraIndex,
          String(th.selectedText || ''),
          th.intentTag || (th.kind === 'note' ? 'note' : 'explain'),
          th.originalExcerpt ?? null,
          th.kind === 'note' ? 'note' : 'ai',
          String(th.noteContent || ''),
          typeof th.selectionStart === 'number' ? th.selectionStart : null,
          typeof th.selectionEnd === 'number' ? th.selectionEnd : null,
          mappedSpans && mappedSpans.length > 0 ? JSON.stringify(mappedSpans) : null,
          linksJson,
          imageDataUrl,
          pdfRectJson,
          th.createdAt || now,
          th.updatedAt || now
        );
        for (const m of th.messages || []) {
          insMsg.run(threadId, m.role === 'assistant' ? 'assistant' : 'user', String(m.content || ''), m.createdAt || now);
        }
      }

      if (Array.isArray(bundle.glossary) && bundle.glossary.length > 0) {
        const insGloss = this.db.prepare(
          `INSERT INTO book_glossary (id, book_id, source_term, target_term, note, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        );
        for (const g of bundle.glossary) {
          if (!g.sourceTerm || !g.targetTerm) continue;
          insGloss.run(crypto.randomUUID(), id, String(g.sourceTerm), String(g.targetTerm), String(g.note || ''), now, now);
        }
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return this.getBook(id)!;
  }

  exportBookMarkdown(bookId: string): { title: string; markdown: string } | null {
    const book = this.getBook(bookId);
    if (!book) return null;
    const chapters = this.getChapters(bookId);
    const chapMap = new Map<number, string>(chapters.map((c) => [c.chapterIndex, c.title]));
    const threads = this.listThreads(bookId);

    const intentNames: Record<string, string> = {
      note: '读书笔记',
      explain: '通俗解疑',
      logic: '拆解逻辑',
      background: '时代背景',
      compare: '对照原著',
      custom: '自由提问',
    };

    const lines: string[] = [
      `# 《${book.title}》陪读笔记`,
      '',
      `- 作者：${book.author}`,
      `- 导出时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
      `- 共计记录：${threads.length} 条`,
      '',
      '---',
      '',
    ];

    if (threads.length === 0) {
      lines.push('> 本书暂无段内笔记或 AI 对话记录。');
    } else {
      let lastChap = -1;
      for (const th of threads) {
        if (th.chapterIndex !== lastChap) {
          lastChap = th.chapterIndex;
          const chapTitle = chapMap.get(th.chapterIndex) || `第 ${th.chapterIndex + 1} 章`;
          lines.push(`## ${chapTitle}`, '');
        }
        const tagLabel = th.kind === 'note' ? '笔记' : intentNames[th.intentTag] || th.intentTag;
        const pageSuffix = th.pdfRect ? ` · PDF 第 ${th.pdfRect.page} 页框选` : '';
        lines.push(`### 第 ${th.paraIndex + 1} 段 · ${tagLabel}${pageSuffix}`, '');
        lines.push(`> ${th.selectedText.replace(/\r?\n/g, '\n> ')}`, '');
        if (th.imageDataUrl) {
          lines.push(`*（已附带原版 PDF 公式/区域截图，完整图片保存在 .moban.json 阅读包中）*`, '');
        }
        if (th.noteContent.trim()) {
          lines.push(`**我的笔记：**`, '', th.noteContent.trim(), '');
        }
        if (th.links && th.links.length > 0) {
          lines.push(`**关联参考链接：**`, '');
          for (const lk of th.links) {
            if (lk.kind === 'url' && lk.url) {
              lines.push(`- [${lk.title || lk.url}](${lk.url})`);
            } else if (lk.kind === 'book_ref') {
              lines.push(
                `- 《${lk.bookTitle || ''}》${lk.chapterTitle || ''} 第 ${(lk.paraIndex ?? 0) + 1} 段：${lk.title || lk.excerpt || ''}`
              );
            }
          }
          lines.push('');
        }
        if (th.originalExcerpt) {
          lines.push(`**对照原著原文：**`, '');
          lines.push(`> ${th.originalExcerpt.replace(/\r?\n/g, '\n> ')}`, '');
        }
        for (const m of th.messages) {
          if (m.role === 'user') {
            lines.push(`**问：** ${m.content}`, '');
          } else {
            lines.push(`**AI 陪读：**`, '', m.content, '');
          }
        }
        lines.push('---', '');
      }
    }

    return { title: book.title, markdown: lines.join('\n') };
  }

  exportLibraryBackup(options?: { includeApiKey?: boolean }): LibraryBackupV1 {
    const includeApiKey = Boolean(options?.includeApiKey);
    const allBooks = this.listBooks();
    const bookBundles = allBooks.map((b) => {
      const bundle = this.exportBookBundle(b.id)!;
      return {
        ...bundle,
        originalBookId: b.id,
        pairedOriginalBookId: b.pairedBookId,
      };
    });
    const memories = this.listMemories().map((m) => ({
      title: m.title,
      content: m.content,
      tags: m.tags,
      enabled: m.enabled,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
    }));
    const settings = this.listSettings();
    if (!includeApiKey) {
      delete settings.ai_api_key;
      if (settings.ai_providers_json) {
        try {
          const arr = JSON.parse(settings.ai_providers_json);
          if (Array.isArray(arr)) {
            settings.ai_providers_json = JSON.stringify(
              arr.map((p: any) => ({ ...p, apiKey: '' }))
            );
          }
        } catch {
          delete settings.ai_providers_json;
        }
      }
    }

    return {
      schema: 'moban-library-backup',
      version: 1,
      exportedAt: new Date().toISOString(),
      includesApiKey: includeApiKey,
      books: bookBundles,
      memories,
      settings,
    };
  }

  restoreLibraryBackup(
    backup: LibraryBackupV1,
    mode: 'merge' | 'replace' = 'merge'
  ): { booksImported: number; memoriesImported: number } {
    if (!backup || backup.schema !== 'moban-library-backup' || backup.version !== 1) {
      throw new Error('无效的墨伴全库备份文件（需要 moban-library-backup v1）');
    }

    if (mode === 'replace') {
      const oldAssets = this.db
        .prepare(`SELECT asset_path FROM books WHERE asset_path != ''`)
        .all() as Array<{ asset_path: string }>;
      this.db.exec('BEGIN');
      try {
        this.db.exec('DELETE FROM messages; DELETE FROM threads; DELETE FROM paragraphs; DELETE FROM chapters; DELETE FROM books; DELETE FROM reading_memories;');
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
      for (const a of oldAssets) {
        this.removeAssetRelPath(a.asset_path);
      }
    }

    const idMap = new Map<string, string>();
    let booksImported = 0;
    for (const b of backup.books || []) {
      const imported = this.importBookBundle(b);
      if (b.originalBookId) idMap.set(b.originalBookId, imported.id);
      booksImported++;
    }

    // Restore paired_book_id links between imported books
    for (const b of backup.books || []) {
      if (b.originalBookId && b.pairedOriginalBookId) {
        const newId = idMap.get(b.originalBookId);
        const newPairedId = idMap.get(b.pairedOriginalBookId);
        if (newId && newPairedId) {
          this.updateBook(newId, { pairedBookId: newPairedId });
        }
      }
    }

    let memoriesImported = 0;
    for (const m of backup.memories || []) {
      if (!m.title || !m.content) continue;
      this.createMemory({
        title: m.title,
        content: m.content,
        tags: Array.isArray(m.tags) ? m.tags : [],
        enabled: m.enabled !== false,
      });
      memoriesImported++;
    }

    if (backup.settings && typeof backup.settings === 'object') {
      for (const [k, v] of Object.entries(backup.settings)) {
        if (k === 'ai_api_key' && !backup.includesApiKey) continue;
        if (typeof v === 'string') {
          this.setSetting(k, v);
        }
      }
    }

    return { booksImported, memoriesImported };
  }

  private mapBook = (r: Record<string, unknown>): Book => ({
    id: String(r.id),
    title: String(r.title),
    author: String(r.author),
    format: String(r.format) as Book['format'],
    language: String(r.language),
    folder: String(r.folder || ''),
    isFavorite: Boolean(r.is_favorite),
    hasAsset: Boolean(r.asset_path),
    pageCount: Number(r.page_count || 0),
    pairedBookId: r.paired_book_id ? String(r.paired_book_id) : null,
    totalChapters: Number(r.total_chapters),
    totalParagraphs: Number(r.total_paragraphs),
    lastChapterIndex: Number(r.last_chapter_index),
    lastParagraphIndex: Number(r.last_paragraph_index),
    threadCount: r.thread_count !== undefined ? Number(r.thread_count) : undefined,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  });

  private mapThread = (r: Record<string, unknown>, msgs: Record<string, unknown>[]): Thread => ({
    id: String(r.id),
    bookId: String(r.book_id),
    chapterIndex: Number(r.chapter_index),
    paragraphId: Number(r.paragraph_id),
    paraIndex: Number(r.para_index),
    paragraphText: String(r.paragraph_text),
    kind: (String(r.kind || 'ai') === 'note' ? 'note' : 'ai') as ThreadKind,
    noteContent: String(r.note_content || ''),
    selectedText: String(r.selected_text),
    selectionStart:
      r.selection_start !== null && r.selection_start !== undefined ? Number(r.selection_start) : null,
    selectionEnd:
      r.selection_end !== null && r.selection_end !== undefined ? Number(r.selection_end) : null,
    spans: (() => {
      if (!r.spans_json) return undefined;
      try {
        const arr = JSON.parse(String(r.spans_json));
        return Array.isArray(arr) ? (arr as TextSpan[]) : undefined;
      } catch {
        return undefined;
      }
    })(),
    links: (() => {
      if (!r.links_json) return [];
      try {
        const arr = JSON.parse(String(r.links_json));
        return Array.isArray(arr) ? (arr as AnnotationLink[]) : [];
      } catch {
        return [];
      }
    })(),
    imageDataUrl: r.image_data_url ? String(r.image_data_url) : null,
    pdfRect: (() => {
      if (!r.pdf_rect_json) return null;
      try {
        return sanitizePdfRect(JSON.parse(String(r.pdf_rect_json)) as PdfRect);
      } catch {
        return null;
      }
    })(),
    intentTag: String(r.intent_tag) as IntentTag,
    originalExcerpt: r.original_excerpt ? String(r.original_excerpt) : null,
    messages: msgs.map((m) => ({
      id: Number(m.id),
      threadId: String(m.thread_id),
      role: String(m.role) as 'user' | 'assistant',
      content: String(m.content),
      createdAt: String(m.created_at),
    })),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  });
}
