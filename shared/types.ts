export type BookFormat = 'txt' | 'md' | 'epub' | 'pdf' | 'docx' | 'html';

export type IntentTag = 'note' | 'explain' | 'logic' | 'background' | 'compare' | 'custom' | string;

export type ThreadKind = 'note' | 'ai';

export interface TextSpan {
  paragraphId: number;
  paraIndex: number;
  start: number;
  end: number;
}

export interface PdfRect {
  page: number; // 1-based page number
  x: number;    // normalized 0..1
  y: number;    // normalized 0..1
  w: number;    // normalized 0..1
  h: number;    // normalized 0..1
}

export interface AnnotationLink {
  id: string;
  kind: 'url' | 'book_ref';
  title: string;
  url?: string;
  bookId?: string;
  bookTitle?: string;
  chapterIndex?: number;
  chapterTitle?: string;
  paraIndex?: number;
  excerpt?: string;
}

export interface QuickPromptItem {
  id: string;
  label: string;
  prompt: string;
  intentTag: string;
  autoAlignOriginal?: boolean;
}

export interface GlossaryTerm {
  id: string;
  bookId: string;
  sourceTerm: string;
  targetTerm: string;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface FullTextHit {
  paragraphId: number;
  chapterIndex: number;
  chapterTitle: string;
  paraIndex: number;
  text: string;
}

export interface Book {
  id: string;
  title: string;
  author: string;
  format: BookFormat;
  language: string;
  folder: string;
  isFavorite: boolean;
  hasAsset?: boolean;
  pageCount?: number;
  pairedBookId: string | null;
  totalChapters: number;
  totalParagraphs: number;
  lastChapterIndex: number;
  lastParagraphIndex: number;
  threadCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChapterSection {
  paragraphId: number;
  paraIndex: number;
  text: string;
}

export interface ChapterSummary {
  id: number;
  bookId: string;
  chapterIndex: number;
  title: string;
  paragraphCount: number;
  threadCount: number;
  sections?: ChapterSection[];
}

export interface ParagraphAnnotation {
  id: string;
  kind: ThreadKind;
  selectedText: string;
  selectionStart: number | null;
  selectionEnd: number | null;
  intentTag: IntentTag;
  preview: string;
  isMultiParagraph?: boolean;
  isEndSegment?: boolean;
}

export interface Paragraph {
  id: number;
  bookId: string;
  chapterIndex: number;
  paraIndex: number;
  globalIndex: number;
  kind: 'heading' | 'paragraph' | 'quote';
  text: string;
  threadCount: number;
  annotations?: ParagraphAnnotation[];
}

export interface ThreadMessage {
  id: number;
  threadId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
}

export interface Thread {
  id: string;
  bookId: string;
  chapterIndex: number;
  paragraphId: number;
  paraIndex: number;
  paragraphText: string;
  kind: ThreadKind;
  noteContent: string;
  selectedText: string;
  selectionStart: number | null;
  selectionEnd: number | null;
  spans?: TextSpan[];
  links?: AnnotationLink[];
  imageDataUrl?: string | null;
  pdfRect?: PdfRect | null;
  intentTag: IntentTag;
  originalExcerpt: string | null;
  messages: ThreadMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface AlignedCandidate {
  paragraphId: number;
  chapterIndex: number;
  chapterTitle: string;
  paraIndex: number;
  text: string;
  contextBefore: string;
  contextAfter: string;
  score: number;
}

export interface ReadingMemory {
  id: string;
  title: string;
  content: string;
  tags: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export type AiProtocol = 'openai' | 'gemini';

export interface AiProviderRecord {
  id: string;
  name: string;
  protocol: AiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface PublicAiProvider {
  id: string;
  name: string;
  protocol: AiProtocol;
  baseUrl: string;
  apiKeyMasked: string;
  hasApiKey: boolean;
  model: string;
}

export interface AiSettings {
  baseUrl: string;
  apiKeyMasked: string;
  hasApiKey: boolean;
  model: string;
  systemPromptExtra: string;
  activeProviderId?: string;
  providers?: PublicAiProvider[];
}

export interface TypographyConfig {
  fontSize: number;
  lineHeight: number;
  maxWidth: number;
  fontFamily: 'serif' | 'sans';
}

export interface ShortcutConfig {
  toggleToc: string;
  openSearch: string;
  toggleSplit: string;
  toggleZen: string;
  prevChapter: string;
  nextChapter: string;
  jumpBack: string;
  toggleDrawer: string;
}

export interface BookBundleV1 {
  schema: 'moban-book-bundle';
  version: 1;
  exportedAt: string;
  book: {
    title: string;
    author: string;
    format: BookFormat;
    language: string;
    folder?: string;
    isFavorite?: boolean;
    lastChapterIndex: number;
    lastParagraphIndex: number;
  };
  chapters: Array<{
    chapterIndex: number;
    title: string;
    paragraphs: Array<{
      paraIndex: number;
      kind: 'heading' | 'paragraph' | 'quote';
      text: string;
    }>;
  }>;
  threads: Array<{
    chapterIndex: number;
    paraIndex: number;
    kind?: ThreadKind;
    noteContent?: string;
    selectedText: string;
    selectionStart?: number | null;
    selectionEnd?: number | null;
    spans?: Array<{ paraIndex: number; start: number; end: number }>;
    links?: AnnotationLink[];
    imageDataUrl?: string | null;
    pdfRect?: PdfRect | null;
    intentTag: IntentTag;
    originalExcerpt: string | null;
    createdAt: string;
    updatedAt: string;
    messages: Array<{
      role: 'user' | 'assistant';
      content: string;
      createdAt: string;
    }>;
  }>;
  glossary?: Array<{
    sourceTerm: string;
    targetTerm: string;
    note: string;
  }>;
}

export interface LibraryBackupV1 {
  schema: 'moban-library-backup';
  version: 1;
  exportedAt: string;
  includesApiKey: boolean;
  books: Array<
    BookBundleV1 & {
      originalBookId: string;
      pairedOriginalBookId: string | null;
    }
  >;
  memories: Array<{
    title: string;
    content: string;
    tags: string[];
    enabled: boolean;
    createdAt: string;
    updatedAt: string;
  }>;
  settings: Record<string, string>;
}

export interface ServerNetworkSettings {
  lanEnabled: boolean;
  port: number;
  host: string;
  lanUrls: string[];
  dbPath: string;
  isDesktop: boolean;
}
