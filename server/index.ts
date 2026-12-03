import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ReaderDB } from './db.ts';
import { parseDocx, parseEpub, parseHtml, parseMarkdown, parsePdf, parseTxt } from './parsers.ts';
import { alignParagraphs, isFrontMatterTitle } from './aligner.ts';
import {
  activateProvider,
  buildReadingSystemPrompt,
  createProvider,
  deleteProvider,
  ensureProviders,
  fetchProviderModels,
  getEffectiveAiConfig,
  getPublicAiSettings,
  loadEnvLocal,
  parseImageDataUrl,
  streamChatCompletion,
  toPublicProvider,
  updateProvider,
  type ChatMessageInput,
} from './ai.ts';
import type { BookBundleV1, IntentTag, LibraryBackupV1, ServerNetworkSettings } from '../shared/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROJECT_ROOT = path.resolve(__dirname, '..');

export interface ReaderServerOptions {
  port?: number;
  dbPath?: string;
  distDir?: string;
  envSearchDirs?: string[];
  isDesktop?: boolean;
  defaultLanEnabled?: boolean;
}

export interface ReaderServerHandle {
  server: http.Server;
  db: ReaderDB;
  getPort: () => number;
  getHost: () => string;
  getNetworkSettings: () => ServerNetworkSettings;
  restartListen: (lanEnabled: boolean) => Promise<ServerNetworkSettings>;
  close: () => Promise<void>;
}

function getLanUrls(port: number): string[] {
  const urls: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    if (!list) continue;
    for (const addr of list) {
      if (addr.family === 'IPv4' && !addr.internal) {
        urls.push(`http://${addr.address}:${port}`);
      }
    }
  }
  return urls;
}

function loadMergedEnv(dirs: string[]): Record<string, string> {
  const merged: Record<string, string> = {};
  // Load in reverse so earlier dirs have higher precedence
  for (const dir of [...dirs].reverse()) {
    Object.assign(merged, loadEnvLocal(dir));
  }
  return merged;
}

function sanitizeFilename(name: string): string {
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'moban-export';
}

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(body);
}

function sendDownload(
  res: http.ServerResponse,
  filename: string,
  contentType: string,
  content: string | Buffer
) {
  const encoded = encodeURIComponent(filename);
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, '_');
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`,
    'Access-Control-Allow-Origin': '*',
  });
  res.end(content);
}

async function readJsonBody(req: http.IncomingMessage, maxBytes = 80 * 1024 * 1024): Promise<any> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error('请求体超过 80MB 限制');
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf-8');
  return raw ? JSON.parse(raw) : {};
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

export async function createReaderServer(options: ReaderServerOptions = {}): Promise<ReaderServerHandle> {
  const envDirs = options.envSearchDirs?.length ? options.envSearchDirs : [DEFAULT_PROJECT_ROOT];
  const envDefaults = loadMergedEnv(envDirs);
  const requestedPort = options.port ?? Number(process.env.PORT || envDefaults.PORT || 3847);
  const dbPath = options.dbPath || process.env.AI_READER_DB || path.join(DEFAULT_PROJECT_ROOT, 'data', 'ai-reader.db');
  const distDir = path.resolve(options.distDir || path.join(DEFAULT_PROJECT_ROOT, 'dist'));
  const isDesktop = Boolean(options.isDesktop);

  const db = new ReaderDB(dbPath);

  const savedLan = db.getSetting('server_lan_enabled');
  let lanEnabled =
    savedLan !== null
      ? savedLan === '1'
      : options.defaultLanEnabled ?? true;
  let currentHost = lanEnabled ? '0.0.0.0' : '127.0.0.1';
  let actualPort = requestedPort;

  const getNetworkSettings = (): ServerNetworkSettings => ({
    lanEnabled,
    port: actualPort,
    host: currentHost,
    lanUrls: lanEnabled ? getLanUrls(actualPort) : [],
    dbPath,
    isDesktop,
  });

  function tryServeStatic(reqPath: string, res: http.ServerResponse): boolean {
    if (!fs.existsSync(distDir)) return false;
    const clean = reqPath === '/' ? '/index.html' : reqPath;
    const resolved = path.resolve(distDir, '.' + clean);
    if (!resolved.startsWith(distDir)) return false;
    const target =
      fs.existsSync(resolved) && fs.statSync(resolved).isFile()
        ? resolved
        : path.join(distDir, 'index.html');
    if (!fs.existsSync(target)) return false;
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(target).pipe(res);
    return true;
  }

  let restartInFlight: Promise<ServerNetworkSettings> | null = null;

  const listenOn = (host: string, port: number): Promise<number> =>
    new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address();
        const boundPort = typeof addr === 'object' && addr ? addr.port : port;
        resolve(boundPort);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });

  const restartListen = async (nextLanEnabled: boolean): Promise<ServerNetworkSettings> => {
    if (restartInFlight) return restartInFlight;
    restartInFlight = (async () => {
      lanEnabled = nextLanEnabled;
      db.setSetting('server_lan_enabled', lanEnabled ? '1' : '0');
      const nextHost = lanEnabled ? '0.0.0.0' : '127.0.0.1';
      if (nextHost === currentHost && server.listening) {
        return getNetworkSettings();
      }
      if (server.listening) {
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections?.();
        });
      }
      currentHost = nextHost;
      actualPort = await listenOn(currentHost, actualPort);
      return getNetworkSettings();
    })().finally(() => {
      restartInFlight = null;
    });
    return restartInFlight;
  };

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,HEAD,POST,PATCH,PUT,DELETE,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Range',
        'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length',
      });
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = url.pathname;
    const method = req.method || 'GET';

    try {
      if (pathname === '/api/health' && method === 'GET') {
        return sendJson(res, 200, { ok: true, ...getNetworkSettings() });
      }

      // Network / LAN settings
      if (pathname === '/api/network' && method === 'GET') {
        return sendJson(res, 200, { network: getNetworkSettings() });
      }
      if (pathname === '/api/network' && method === 'PUT') {
        const body = await readJsonBody(req);
        const nextLan = Boolean(body.lanEnabled);
        lanEnabled = nextLan;
        db.setSetting('server_lan_enabled', nextLan ? '1' : '0');
        const nextHost = nextLan ? '0.0.0.0' : '127.0.0.1';
        const preview: ServerNetworkSettings = {
          lanEnabled: nextLan,
          port: actualPort,
          host: nextHost,
          lanUrls: nextLan ? getLanUrls(actualPort) : [],
          dbPath,
          isDesktop,
        };
        res.on('finish', () => {
          void restartListen(nextLan).catch((err) => {
            console.error('[ai-reader] Failed to restart listener:', err);
          });
        });
        return sendJson(res, 200, { network: preview });
      }

      // Books
      if (pathname === '/api/books' && method === 'GET') {
        return sendJson(res, 200, { books: db.listBooks() });
      }

      if (pathname === '/api/books/import' && method === 'POST') {
        const body = await readJsonBody(req);
        const filename = String(body.filename || 'untitled.txt');
        const lower = filename.toLowerCase();
        const ext = path.extname(lower);

        // Support importing .moban.json book bundle directly from unified import button
        if (lower.endsWith('.moban.json') || ext === '.json') {
          const text = body.base64
            ? Buffer.from(String(body.base64), 'base64').toString('utf-8')
            : String(body.text || '');
          const parsedJson = JSON.parse(text);
          if (parsedJson?.schema === 'moban-book-bundle') {
            const book = db.importBookBundle(parsedJson as BookBundleV1);
            return sendJson(res, 201, { book });
          }
          return sendJson(res, 400, { error: '该 JSON 文件不是有效的墨伴单书阅读包（.moban.json）' });
        }

        let parsed;
        let pdfBuffer: Buffer | null = null;
        if (ext === '.epub') {
          if (!body.base64) return sendJson(res, 400, { error: 'EPUB 导入需要 base64 内容' });
          parsed = await parseEpub(filename, Buffer.from(String(body.base64), 'base64'));
        } else if (ext === '.pdf') {
          if (!body.base64) return sendJson(res, 400, { error: 'PDF 导入需要 base64 内容' });
          pdfBuffer = Buffer.from(String(body.base64), 'base64');
          parsed = await parsePdf(filename, pdfBuffer);
        } else if (ext === '.docx') {
          if (!body.base64) return sendJson(res, 400, { error: 'DOCX 导入需要 base64 内容' });
          parsed = await parseDocx(filename, Buffer.from(String(body.base64), 'base64'));
        } else if (ext === '.html' || ext === '.htm') {
          const text = body.base64
            ? Buffer.from(String(body.base64), 'base64').toString('utf-8')
            : String(body.text || '');
          parsed = parseHtml(filename, text);
        } else if (ext === '.md' || ext === '.markdown') {
          const text = body.base64
            ? Buffer.from(String(body.base64), 'base64').toString('utf-8')
            : String(body.text || '');
          parsed = parseMarkdown(filename, text);
        } else {
          const text = body.base64
            ? Buffer.from(String(body.base64), 'base64').toString('utf-8')
            : String(body.text || '');
          parsed = parseTxt(filename, text);
        }
        let book = db.importBook(parsed);
        if (pdfBuffer) {
          db.saveBookAsset(book.id, '.pdf', pdfBuffer);
          book = db.getBook(book.id) || book;
        }
        if (typeof body.folder === 'string' && body.folder.trim()) {
          const updated = db.updateBook(book.id, { folder: body.folder.trim() });
          return sendJson(res, 201, { book: updated || book });
        }
        return sendJson(res, 201, { book });
      }

      if (pathname === '/api/books/import-bundle' && method === 'POST') {
        const body = await readJsonBody(req);
        const bundle = (body.bundle || body) as BookBundleV1;
        const book = db.importBookBundle(bundle);
        return sendJson(res, 201, { book });
      }

      // Binary original book asset (e.g. PDF) with HTTP Range (206 Partial Content) streaming
      const assetMatch = pathname.match(/^\/api\/books\/([^/]+)\/asset$/);
      if (assetMatch && (method === 'GET' || method === 'HEAD')) {
        const asset = db.getBookAsset(assetMatch[1]);
        if (!asset) return sendJson(res, 404, { error: '该书未保存原始文件资产' });

        const total = asset.size;
        const baseHeaders: Record<string, string | number> = {
          'Content-Type': asset.mimeType,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, max-age=3600',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length',
        };

        const rangeHeader = req.headers.range;
        if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader.trim())) {
          const [startStr, endStr] = rangeHeader.trim().replace(/^bytes=/i, '').split('-');
          let start = startStr === '' ? Math.max(0, total - Number(endStr)) : Number(startStr);
          let end = endStr === '' ? total - 1 : Number(endStr);
          if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start >= total || start > end) {
            res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${total}` });
            res.end();
            return;
          }
          end = Math.min(end, total - 1);
          const chunkSize = end - start + 1;
          res.writeHead(206, {
            ...baseHeaders,
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Content-Length': chunkSize,
          });
          if (method === 'HEAD') {
            res.end();
            return;
          }
          if (asset.filePath) {
            fs.createReadStream(asset.filePath, { start, end }).pipe(res);
          } else if (asset.buffer) {
            res.end(asset.buffer.subarray(start, end + 1));
          } else {
            res.end();
          }
          return;
        }

        res.writeHead(200, {
          ...baseHeaders,
          'Content-Length': total,
        });
        if (method === 'HEAD') {
          res.end();
          return;
        }
        if (asset.filePath) {
          fs.createReadStream(asset.filePath).pipe(res);
        } else if (asset.buffer) {
          res.end(asset.buffer);
        } else {
          res.end();
        }
        return;
      }

      // Single book export: bundle (.moban.json) & notes (.md)
      const exportBundleMatch = pathname.match(/^\/api\/books\/([^/]+)\/export\/bundle$/);
      if (exportBundleMatch && method === 'GET') {
        const bundle = db.exportBookBundle(exportBundleMatch[1]);
        if (!bundle) return sendJson(res, 404, { error: '书籍不存在' });
        const fname = `${sanitizeFilename(bundle.book.title)}.moban.json`;
        return sendDownload(res, fname, 'application/json; charset=utf-8', JSON.stringify(bundle, null, 2));
      }

      const exportMdMatch = pathname.match(/^\/api\/books\/([^/]+)\/export\/markdown$/);
      if (exportMdMatch && method === 'GET') {
        const exported = db.exportBookMarkdown(exportMdMatch[1]);
        if (!exported) return sendJson(res, 404, { error: '书籍不存在' });
        const fname = `${sanitizeFilename(exported.title)}-陪读笔记.md`;
        return sendDownload(res, fname, 'text/markdown; charset=utf-8', exported.markdown);
      }

      // Full library backup & restore
      if (pathname === '/api/backup/export' && method === 'GET') {
        const includeApiKey = url.searchParams.get('includeApiKey') === '1';
        const backup = db.exportLibraryBackup({ includeApiKey });
        const stamp = new Date().toISOString().slice(0, 10);
        const fname = `moban-backup-${stamp}.moban-backup.json`;
        return sendDownload(res, fname, 'application/json; charset=utf-8', JSON.stringify(backup, null, 2));
      }

      if (pathname === '/api/backup/restore' && method === 'POST') {
        const body = await readJsonBody(req);
        const backup = (body.backup || body) as LibraryBackupV1;
        const mode: 'merge' | 'replace' = body.mode === 'replace' ? 'replace' : 'merge';

        // Automatic local snapshot before restore for safety
        let snapshotPath: string | null = null;
        if (dbPath !== ':memory:' && fs.existsSync(dbPath)) {
          db.checkpoint();
          const stamp = new Date().toISOString().replace(/[:.]/g, '-');
          snapshotPath = `${dbPath}.bak-${stamp}`;
          fs.copyFileSync(dbPath, snapshotPath);
        }

        const result = db.restoreLibraryBackup(backup, mode);
        return sendJson(res, 200, { ok: true, ...result, snapshotPath });
      }

      // Folders / Collections
      if (pathname === '/api/folders' && method === 'GET') {
        return sendJson(res, 200, { folders: db.getCustomFolders() });
      }
      if (pathname === '/api/folders' && method === 'PUT') {
        const body = await readJsonBody(req);
        if (!Array.isArray(body.folders)) return sendJson(res, 400, { error: 'folders 必须为数组' });
        return sendJson(res, 200, { folders: db.saveCustomFolders(body.folders) });
      }
      if (pathname === '/api/folders/rename' && method === 'POST') {
        const body = await readJsonBody(req);
        const folders = db.renameFolder(String(body.oldName || ''), String(body.newName || ''));
        return sendJson(res, 200, { folders });
      }

      const bookMatch = pathname.match(/^\/api\/books\/([^/]+)$/);
      if (bookMatch && method === 'GET') {
        const book = db.getBook(bookMatch[1]);
        if (!book) return sendJson(res, 404, { error: '书籍不存在' });
        return sendJson(res, 200, { book });
      }
      if (bookMatch && method === 'PATCH') {
        const body = await readJsonBody(req);
        const book = db.updateBook(bookMatch[1], body);
        if (!book) return sendJson(res, 404, { error: '书籍不存在' });
        return sendJson(res, 200, { book });
      }
      if (bookMatch && method === 'DELETE') {
        const ok = db.deleteBook(bookMatch[1]);
        return sendJson(res, ok ? 200 : 404, { ok });
      }

      // Chapters & Paragraphs
      const chapsMatch = pathname.match(/^\/api\/books\/([^/]+)\/chapters$/);
      if (chapsMatch && method === 'GET') {
        return sendJson(res, 200, { chapters: db.getChapters(chapsMatch[1]) });
      }

      const chapParaMatch = pathname.match(/^\/api\/books\/([^/]+)\/chapters\/(\d+)$/);
      if (chapParaMatch && method === 'GET') {
        const bookId = chapParaMatch[1];
        const chapterIndex = Number(chapParaMatch[2]);
        const paragraphs = db.getChapterParagraphs(bookId, chapterIndex);
        return sendJson(res, 200, { paragraphs });
      }

      // Full-text search across book paragraphs
      const searchMatch = pathname.match(/^\/api\/books\/([^/]+)\/search$/);
      if (searchMatch && method === 'GET') {
        const q = url.searchParams.get('q') || '';
        const hits = db.searchParagraphs(searchMatch[1], q, 100);
        return sendJson(res, 200, { hits });
      }

      // Per-book Glossary / Terminology
      const glossaryBookMatch = pathname.match(/^\/api\/books\/([^/]+)\/glossary$/);
      if (glossaryBookMatch && method === 'GET') {
        return sendJson(res, 200, { terms: db.listGlossary(glossaryBookMatch[1]) });
      }
      if (glossaryBookMatch && method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.sourceTerm || !body.targetTerm) {
          return sendJson(res, 400, { error: '原词和译名不能为空' });
        }
        const term = db.createGlossaryTerm({
          bookId: glossaryBookMatch[1],
          sourceTerm: String(body.sourceTerm),
          targetTerm: String(body.targetTerm),
          note: typeof body.note === 'string' ? body.note : '',
        });
        return sendJson(res, 201, { term });
      }
      const glossaryItemMatch = pathname.match(/^\/api\/glossary\/([^/]+)$/);
      if (glossaryItemMatch && method === 'PATCH') {
        const body = await readJsonBody(req);
        const term = db.updateGlossaryTerm(glossaryItemMatch[1], body);
        if (!term) return sendJson(res, 404, { error: '术语不存在' });
        return sendJson(res, 200, { term });
      }
      if (glossaryItemMatch && method === 'DELETE') {
        const ok = db.deleteGlossaryTerm(glossaryItemMatch[1]);
        return sendJson(res, ok ? 200 : 404, { ok });
      }

      // Align with paired original book (chapter-aware & preface-drift resistant)
      const alignMatch = pathname.match(/^\/api\/books\/([^/]+)\/align$/);
      if (alignMatch && method === 'POST') {
        const bookId = alignMatch[1];
        const book = db.getBook(bookId);
        if (!book) return sendJson(res, 404, { error: '书籍不存在' });
        if (!book.pairedBookId) return sendJson(res, 400, { error: '尚未绑定对照原著，请先在顶栏绑定原著电子书' });
        const body = await readJsonBody(req);
        const para = db.getParagraphById(Number(body.paragraphId));
        if (!para || para.bookId !== bookId) return sendJson(res, 404, { error: '段落不存在' });

        const sourceChapters = db.getChapters(bookId);
        const srcChapter = sourceChapters.find((c) => c.chapterIndex === para.chapterIndex);
        let sourceBodyIndex = 0;
        let sourceBodyTotal = 0;
        for (const c of sourceChapters) {
          if (isFrontMatterTitle(c.title)) continue;
          if (c.chapterIndex < para.chapterIndex) sourceBodyIndex += c.paragraphCount;
          else if (c.chapterIndex === para.chapterIndex) sourceBodyIndex += para.paraIndex;
          sourceBodyTotal += c.paragraphCount;
        }

        const targetChapters = db.getChapters(book.pairedBookId).map((c) => ({
          chapterIndex: c.chapterIndex,
          title: c.title,
          paragraphCount: c.paragraphCount,
        }));
        const targetParas = db.getAllSearchableParagraphs(book.pairedBookId);
        const pinnedChapter =
          body.targetChapterIndex !== undefined && body.targetChapterIndex !== null && body.targetChapterIndex !== ''
            ? Number(body.targetChapterIndex)
            : null;

        const candidates = alignParagraphs({
          sourceGlobalIndex: para.globalIndex,
          sourceTotalParagraphs: book.totalParagraphs,
          sourceText: String(body.selectedText || para.text),
          sourceChapterTitle: srcChapter?.title || '',
          sourceParaIndex: para.paraIndex,
          sourceChapterParagraphCount: srcChapter?.paragraphCount || 1,
          sourceBodyIndex,
          sourceBodyTotal,
          targetChapterIndex: pinnedChapter,
          targetParagraphs: targetParas,
          limit: 4,
        });
        return sendJson(res, 200, { candidates, targetChapters });
      }

      // Threads
      const bookThreadsMatch = pathname.match(/^\/api\/books\/([^/]+)\/threads$/);
      if (bookThreadsMatch && method === 'GET') {
        const bookId = bookThreadsMatch[1];
        const paragraphId = url.searchParams.get('paragraphId');
        const chapterIndex = url.searchParams.get('chapterIndex');
        const tag = url.searchParams.get('tag') || undefined;
        const query = url.searchParams.get('q') || undefined;
        const threads = db.listThreads(bookId, {
          paragraphId: paragraphId ? Number(paragraphId) : undefined,
          chapterIndex: chapterIndex !== null && chapterIndex !== '' ? Number(chapterIndex) : undefined,
          tag,
          query,
        });
        return sendJson(res, 200, { threads });
      }

      if (pathname === '/api/threads' && method === 'POST') {
        const body = await readJsonBody(req);
        const thread = db.createThread({
          bookId: String(body.bookId),
          paragraphId: typeof body.paragraphId === 'number' ? body.paragraphId : Number(body.paragraphId || 0),
          selectedText: String(body.selectedText || ''),
          intentTag: (body.intentTag || (body.kind === 'note' ? 'note' : 'explain')) as IntentTag,
          originalExcerpt: body.originalExcerpt ? String(body.originalExcerpt) : null,
          kind: body.kind === 'note' ? 'note' : 'ai',
          noteContent: typeof body.noteContent === 'string' ? body.noteContent : '',
          selectionStart: typeof body.selectionStart === 'number' ? body.selectionStart : null,
          selectionEnd: typeof body.selectionEnd === 'number' ? body.selectionEnd : null,
          spans: Array.isArray(body.spans) ? body.spans : null,
          links: Array.isArray(body.links) ? body.links : null,
          imageDataUrl: typeof body.imageDataUrl === 'string' ? body.imageDataUrl : null,
          pdfRect: body.pdfRect && typeof body.pdfRect === 'object' ? body.pdfRect : null,
        });
        return sendJson(res, 201, { thread });
      }

      const threadMatch = pathname.match(/^\/api\/threads\/([^/]+)$/);
      if (threadMatch && method === 'GET') {
        const thread = db.getThread(threadMatch[1]);
        if (!thread) return sendJson(res, 404, { error: '对话串不存在' });
        return sendJson(res, 200, { thread });
      }
      if (threadMatch && method === 'PATCH') {
        const body = await readJsonBody(req);
        const thread = db.updateThread(threadMatch[1], {
          noteContent: typeof body.noteContent === 'string' ? body.noteContent : undefined,
          kind: body.kind === 'note' || body.kind === 'ai' ? body.kind : undefined,
          intentTag: typeof body.intentTag === 'string' ? body.intentTag : undefined,
          originalExcerpt: body.originalExcerpt !== undefined ? body.originalExcerpt : undefined,
          links: Array.isArray(body.links) ? body.links : undefined,
          imageDataUrl: body.imageDataUrl !== undefined ? body.imageDataUrl : undefined,
          pdfRect: body.pdfRect !== undefined ? body.pdfRect : undefined,
        });
        if (!thread) return sendJson(res, 404, { error: '记录不存在' });
        return sendJson(res, 200, { thread });
      }
      if (threadMatch && method === 'DELETE') {
        const ok = db.deleteThread(threadMatch[1]);
        return sendJson(res, ok ? 200 : 404, { ok });
      }

      // Custom Quick Prompts
      if (pathname === '/api/quick-prompts' && method === 'GET') {
        return sendJson(res, 200, { prompts: db.getQuickPrompts() });
      }
      if (pathname === '/api/quick-prompts' && method === 'PUT') {
        const body = await readJsonBody(req);
        if (!Array.isArray(body.prompts)) return sendJson(res, 400, { error: 'prompts 必须为数组' });
        return sendJson(res, 200, { prompts: db.saveQuickPrompts(body.prompts) });
      }

      // SSE Streaming Chat on a Thread
      const chatMatch = pathname.match(/^\/api\/threads\/([^/]+)\/chat$/);
      if (chatMatch && method === 'POST') {
        const threadId = chatMatch[1];
        const thread = db.getThread(threadId);
        if (!thread) return sendJson(res, 404, { error: '对话串不存在' });
        const book = db.getBook(thread.bookId);
        const para = db.getParagraphById(thread.paragraphId);
        if (!book || !para) return sendJson(res, 404, { error: '书籍或段落不存在' });

        const body = await readJsonBody(req);
        const userPrompt = String(body.prompt || '').trim();
        if (!userPrompt) return sendJson(res, 400, { error: '提问内容不能为空' });

        db.addMessage(threadId, 'user', userPrompt);

        const updatedThread = db.getThread(threadId)!;
        const surroundingContext = db.getSurroundingContext(book.id, para.globalIndex, 2);
        const memories = db.listMemories();
        const glossary = db.listGlossary(book.id);
        const requestedProviderId =
          typeof body.providerId === 'string' && body.providerId.trim() ? body.providerId.trim() : undefined;
        const cfg = getEffectiveAiConfig(db, envDefaults, requestedProviderId);
        const activeModel = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : cfg.model;

        const threadImg = parseImageDataUrl(
          typeof body.imageDataUrl === 'string' && body.imageDataUrl.trim()
            ? body.imageDataUrl
            : thread.imageDataUrl
        );

        const systemPrompt = buildReadingSystemPrompt({
          bookTitle: book.title,
          author: book.author,
          surroundingContext,
          selectedText: thread.selectedText,
          originalExcerpt: thread.originalExcerpt,
          hasImageAttachment: Boolean(threadImg),
          memories,
          glossary,
          extraPrompt: cfg.systemPromptExtra,
        });

        let attachedThreadImg = false;
        const chatMessages: ChatMessageInput[] = [
          { role: 'system', content: systemPrompt },
          ...updatedThread.messages.map((m) => {
            if (threadImg && !attachedThreadImg && m.role === 'user') {
              attachedThreadImg = true;
              return { role: m.role, content: m.content, images: [threadImg] };
            }
            return { role: m.role, content: m.content };
          }),
        ];

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*',
        });

        const ac = new AbortController();
        req.on('close', () => ac.abort());

        try {
          const reply = await streamChatCompletion({
            protocol: cfg.protocol,
            baseUrl: cfg.baseUrl,
            apiKey: cfg.apiKey,
            model: activeModel,
            sessionId: threadId,
            messages: chatMessages,
            signal: ac.signal,
            onToken: (delta) => {
              res.write(`data: ${JSON.stringify({ type: 'delta', delta })}\n\n`);
            },
          });
          const saved = db.addMessage(threadId, 'assistant', reply || '(模型未返回内容)');
          res.write(`data: ${JSON.stringify({ type: 'done', message: saved })}\n\n`);
        } catch (err: any) {
          if (!ac.signal.aborted) {
            res.write(`data: ${JSON.stringify({ type: 'error', error: String(err?.message || err) })}\n\n`);
          }
        } finally {
          res.end();
        }
        return;
      }

      // Reading Memories
      if (pathname === '/api/memories' && method === 'GET') {
        return sendJson(res, 200, { memories: db.listMemories() });
      }
      if (pathname === '/api/memories' && method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.title || !body.content) return sendJson(res, 400, { error: '标题和内容不能为空' });
        const memory = db.createMemory(body);
        return sendJson(res, 201, { memory });
      }
      const memMatch = pathname.match(/^\/api\/memories\/([^/]+)$/);
      if (memMatch && method === 'PATCH') {
        const body = await readJsonBody(req);
        const memory = db.updateMemory(memMatch[1], body);
        if (!memory) return sendJson(res, 404, { error: '记忆不存在' });
        return sendJson(res, 200, { memory });
      }
      if (memMatch && method === 'DELETE') {
        const ok = db.deleteMemory(memMatch[1]);
        return sendJson(res, ok ? 200 : 404, { ok });
      }

      // AI Providers Management (Multi-provider presets + OpenAI & native Gemini protocols)
      if (pathname === '/api/providers' && method === 'GET') {
        const state = ensureProviders(db, envDefaults);
        return sendJson(res, 200, {
          providers: state.providers.map(toPublicProvider),
          activeProviderId: state.activeProviderId,
          systemPromptExtra: db.getSetting('ai_system_prompt_extra') || '',
        });
      }
      if (pathname === '/api/providers' && method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.baseUrl) return sendJson(res, 400, { error: 'Base URL 不能为空' });
        const created = createProvider(db, envDefaults, {
          name: String(body.name || ''),
          protocol: body.protocol === 'gemini' ? 'gemini' : 'openai',
          baseUrl: String(body.baseUrl),
          apiKey: typeof body.apiKey === 'string' ? body.apiKey : '',
          model: String(body.model || ''),
          activate: body.activate !== false,
        });
        return sendJson(res, 201, created);
      }
      const provActivateMatch = pathname.match(/^\/api\/providers\/([^/]+)\/activate$/);
      if (provActivateMatch && method === 'POST') {
        const resAct = activateProvider(db, envDefaults, provActivateMatch[1]);
        if (!resAct) return sendJson(res, 404, { error: '提供商不存在' });
        return sendJson(res, 200, {
          providers: resAct.providers,
          activeProviderId: resAct.activeProviderId,
          settings: getPublicAiSettings(db, envDefaults),
        });
      }
      const provTestMatch = pathname.match(/^\/api\/providers\/([^/]+)\/test$/);
      if (provTestMatch && method === 'POST') {
        const state = ensureProviders(db, envDefaults);
        const found = state.providers.find((p) => p.id === provTestMatch[1]);
        if (!found) return sendJson(res, 404, { error: '提供商不存在' });
        const t0 = Date.now();
        const result = await fetchProviderModels(found);
        return sendJson(res, 200, { ...result, latencyMs: Date.now() - t0 });
      }
      const provMatch = pathname.match(/^\/api\/providers\/([^/]+)$/);
      if (provMatch && method === 'PATCH') {
        const body = await readJsonBody(req);
        const updated = updateProvider(db, envDefaults, provMatch[1], {
          name: typeof body.name === 'string' ? body.name : undefined,
          protocol: body.protocol === 'gemini' || body.protocol === 'openai' ? body.protocol : undefined,
          baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : undefined,
          apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
          clearApiKey: Boolean(body.clearApiKey),
          model: typeof body.model === 'string' ? body.model : undefined,
        });
        if (!updated) return sendJson(res, 404, { error: '提供商不存在' });
        return sendJson(res, 200, updated);
      }
      if (provMatch && method === 'DELETE') {
        const deleted = deleteProvider(db, envDefaults, provMatch[1]);
        if (!deleted) return sendJson(res, 404, { error: '提供商不存在' });
        return sendJson(res, 200, deleted);
      }

      // Settings & Models (fully synced with active provider)
      if (pathname === '/api/settings' && method === 'GET') {
        return sendJson(res, 200, { settings: getPublicAiSettings(db, envDefaults) });
      }
      if (pathname === '/api/settings' && method === 'PUT') {
        const body = await readJsonBody(req);
        const state = ensureProviders(db, envDefaults);
        updateProvider(db, envDefaults, state.activeProviderId, {
          baseUrl: typeof body.baseUrl === 'string' && body.baseUrl.trim() ? body.baseUrl.trim() : undefined,
          apiKey: typeof body.apiKey === 'string' && body.apiKey.trim() ? body.apiKey.trim() : undefined,
          model: typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined,
        });
        if (typeof body.systemPromptExtra === 'string') {
          db.setSetting('ai_system_prompt_extra', body.systemPromptExtra);
        }
        return sendJson(res, 200, { settings: getPublicAiSettings(db, envDefaults) });
      }
      if (pathname === '/api/models' && method === 'GET') {
        const providerId = url.searchParams.get('providerId') || undefined;
        const cfg = getEffectiveAiConfig(db, envDefaults, providerId);
        const fetched = await fetchProviderModels(cfg);
        return sendJson(res, 200, { models: fetched.models, ok: fetched.ok, error: fetched.error });
      }

      // Serve static frontend in production
      if (method === 'GET' && !pathname.startsWith('/api/')) {
        if (tryServeStatic(pathname, res)) return;
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err: any) {
      sendJson(res, 500, { error: String(err?.message || err) });
    }
  });

  // Listen with automatic fallback to ephemeral port if requested port is busy in desktop mode
  try {
    actualPort = await listenOn(currentHost, requestedPort);
  } catch (err: any) {
    if (isDesktop && err?.code === 'EADDRINUSE' && requestedPort !== 0) {
      actualPort = await listenOn(currentHost, 0);
    } else {
      db.close();
      throw err;
    }
  }

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    if (server.listening) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    }
    db.checkpoint();
    db.close();
  };

  return {
    server,
    db,
    getPort: () => actualPort,
    getHost: () => currentHost,
    getNetworkSettings,
    restartListen,
    close,
  };
}

// Direct CLI entry
const isMain =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  createReaderServer()
    .then((handle) => {
      const info = handle.getNetworkSettings();
      console.log(
        `[ai-reader] Server listening on http://127.0.0.1:${info.port} (host=${info.host}, lan=${info.lanEnabled})`
      );
      const shutdown = () => {
        void handle.close().finally(() => process.exit(0));
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('[ai-reader] Failed to start server:', err);
      process.exit(1);
    });
}
