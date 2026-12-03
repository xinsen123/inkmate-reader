import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookMarked,
  Brain,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  FileText,
  Filter,
  Languages,
  List,
  Maximize2,
  Minimize2,
  Moon,
  NotebookPen,
  Package,
  Search,
  Settings,
  Sparkles,
  Sun,
  Type,
  Upload,
} from 'lucide-react';
import type {
  AnnotationLink,
  Book,
  ChapterSummary,
  Paragraph,
  PdfRect,
  PublicAiProvider,
  ShortcutConfig,
  TextSpan,
  Thread,
  ThreadKind,
  TypographyConfig,
} from '../shared/types';
import { api } from './api';
import { ThreadDrawer } from './components/ThreadDrawer';
import { AllNotesModal, MemoryModal, SettingsModal } from './components/SidePanels';
import { TocSidebar, type LeftSidebarTab } from './components/TocSidebar';
import { SplitReaderPane } from './components/SplitReaderPane';
import { PdfViewerPane } from './components/PdfViewerPane';
import { LibraryView, type ShelfFilter } from './components/LibraryView';
import { buildAnnotatedSegments } from './utils/highlight';
import { extractSelectionWithLatex, hasMathSyntax, renderPlainTextWithMath } from './utils/markdown';
import {
  DEFAULT_TYPOGRAPHY,
  loadShortcuts,
  loadTypography,
  matchesShortcut,
  saveShortcuts,
  saveTypography,
} from './utils/shortcuts';

function readStoredNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const v = Number(localStorage.getItem(key));
    if (Number.isFinite(v) && v >= min && v <= max) return v;
  } catch {}
  return fallback;
}

function getCharOffsetWithin(container: Element, targetNode: Node, targetOffset: number): number {
  const r = document.createRange();
  r.selectNodeContents(container);
  r.setEnd(targetNode, targetOffset);
  return r.toString().length;
}

export default function App() {
  const [dark, setDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem('moban_dark') === '1';
    } catch {
      return false;
    }
  });
  const [books, setBooks] = useState<Book[]>([]);
  const [folders, setFolders] = useState<string[]>([]);
  const [shelfFilter, setShelfFilter] = useState<ShelfFilter>('__all__');
  const [pendingExternalLink, setPendingExternalLink] = useState<AnnotationLink | null>(null);
  const [activeBook, setActiveBook] = useState<Book | null>(null);
  const [chapters, setChapters] = useState<ChapterSummary[]>([]);
  const [chapterIndex, setChapterIndex] = useState(0);
  const [paragraphs, setParagraphs] = useState<Paragraph[]>([]);
  const [activeParaIndex, setActiveParaIndex] = useState(0);

  // Typography, Zen mode, KaTeX math rendering & customizable shortcuts
  const [typography, setTypography] = useState<TypographyConfig>(() => loadTypography());
  const [renderMathInText, setRenderMathInText] = useState<boolean>(() => {
    try {
      return localStorage.getItem('moban_render_math') !== '0';
    } catch {
      return true;
    }
  });
  const [showTypography, setShowTypography] = useState(false);
  const [zenMode, setZenMode] = useState(false);
  const [shortcuts, setShortcuts] = useState<ShortcutConfig>(() => loadShortcuts());

  // PDF Native Canvas View & Multimodal Snipping state
  const [readerViewMode, setReaderViewMode] = useState<'text' | 'pdf'>('text');
  const [bookThreads, setBookThreads] = useState<Thread[]>([]);
  const [pdfJumpTarget, setPdfJumpTarget] = useState<{ page: number; seq: number } | null>(null);
  const [draftImageDataUrl, setDraftImageDataUrl] = useState<string | null>(null);
  const [draftPdfRect, setDraftPdfRect] = useState<PdfRect | null>(null);

  // Navigation back-stack (for Alt+Left jump back after TOC/Search jumps)
  const [navHistory, setNavHistory] = useState<Array<{ chapterIndex: number; paraIndex: number }>>([]);

  // Shared AI provider & model state (used by inline switcher in ThreadDrawer & SettingsModal)
  const [providers, setProviders] = useState<PublicAiProvider[]>([]);
  const [activeProviderId, setActiveProviderId] = useState('');
  const [currentModel, setCurrentModel] = useState('');
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);

  // Resizable & collapsible sidebars + VS Code activity tab
  const [showToc, setShowToc] = useState(true);
  const [leftTab, setLeftTab] = useState<LeftSidebarTab>('toc');
  const [tocWidth, setTocWidth] = useState(() => readStoredNumber('moban_toc_width', 268, 190, 460));
  const [drawerWidth, setDrawerWidth] = useState(() => readStoredNumber('moban_drawer_width', 430, 320, 680));
  const [splitPercent, setSplitPercent] = useState(() => readStoredNumber('moban_split_pct', 46, 28, 68));
  const [resizingSide, setResizingSide] = useState<'left' | 'right' | 'split' | null>(null);

  // Split comparative reading pane (VS Code style)
  const [splitPane, setSplitPane] = useState<{
    bookId: string;
    chapterIndex: number;
    targetParaIndex: number | null;
  } | null>(null);

  const [importing, setImporting] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Thread / Note drawer state (supports multi-paragraph selection!)
  const [selectedPara, setSelectedPara] = useState<Paragraph | null>(null);
  const [selectedParaIds, setSelectedParaIds] = useState<number[]>([]);
  const [paraThreads, setParaThreads] = useState<Thread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [draftSelection, setDraftSelection] = useState('');
  const [draftRange, setDraftRange] = useState<{ start: number | null; end: number | null }>({
    start: null,
    end: null,
  });
  const [draftSpans, setDraftSpans] = useState<TextSpan[]>([]);
  const [draftMode, setDraftMode] = useState<ThreadKind>('ai');
  const [flashParaId, setFlashParaId] = useState<number | null>(null);

  // Floating selection toolbar (笔记 + 提问)
  const [floatMenu, setFloatMenu] = useState<{
    x: number;
    y: number;
    para: Paragraph;
    text: string;
    start: number | null;
    end: number | null;
    spans: TextSpan[];
  } | null>(null);

  // Modals & UI states
  const [showAllNotes, setShowAllNotes] = useState(false);
  const [showMemories, setShowMemories] = useState(false);
  const [settingsModalTab, setSettingsModalTab] = useState<'ai' | 'data' | 'shortcuts' | null>(null);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const readerScrollRef = useRef<HTMLDivElement | null>(null);
  const centerSplitAreaRef = useRef<HTMLDivElement | null>(null);
  const dragDepthRef = useRef(0);
  const restoringScrollRef = useRef(false);
  const saveProgressTimerRef = useRef<number | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try {
      localStorage.setItem('moban_dark', dark ? '1' : '0');
    } catch {}
  }, [dark]);

  const updateTypography = (patch: Partial<TypographyConfig>) => {
    setTypography((prev) => {
      const next = { ...prev, ...patch };
      saveTypography(next);
      return next;
    });
  };

  const updateShortcuts = (next: ShortcutConfig) => {
    setShortcuts(next);
    saveShortcuts(next);
  };

  const loadModelState = async (overrideProviderId?: string) => {
    setModelsLoading(true);
    try {
      const pRes = await api.listProviders();
      setProviders(pRes.providers);
      const targetId = overrideProviderId || pRes.activeProviderId;
      setActiveProviderId(targetId);
      const active = pRes.providers.find((p) => p.id === targetId) || pRes.providers[0];
      if (active) {
        setCurrentModel(active.model);
        const ms = await api.listModels(active.id).catch(() => (active.model ? [active.model] : []));
        setAvailableModels(ms);
      }
    } finally {
      setModelsLoading(false);
    }
  };

  const handleQuickProviderChange = async (providerId: string) => {
    if (!providerId) return;
    setModelsLoading(true);
    try {
      const res = await api.activateProvider(providerId);
      setProviders(res.providers);
      setActiveProviderId(res.activeProviderId);
      setCurrentModel(res.settings.model);
      const ms = await api.listModels(res.activeProviderId).catch(() => [res.settings.model]);
      setAvailableModels(ms);
      const picked = res.providers.find((p) => p.id === res.activeProviderId);
      if (picked) showToast(`已切换至 ${picked.name} (${res.settings.model || '请选模型'})`);
    } finally {
      setModelsLoading(false);
    }
  };

  const handleQuickModelChange = (nextModel: string) => {
    setCurrentModel(nextModel);
    if (nextModel.trim() && activeProviderId) {
      void api.updateProvider(activeProviderId, { model: nextModel.trim() }).catch(() => {});
    } else if (nextModel.trim()) {
      void api.saveSettings({ model: nextModel.trim() }).catch(() => {});
    }
  };

  // Global drag-overlay cleanup guards
  useEffect(() => {
    const clearDrag = () => {
      dragDepthRef.current = 0;
      setDragOver(false);
    };
    const onVisChange = () => {
      if (document.hidden) clearDrag();
    };
    window.addEventListener('blur', clearDrag);
    window.addEventListener('dragend', clearDrag);
    window.addEventListener('drop', clearDrag);
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      window.removeEventListener('blur', clearDrag);
      window.removeEventListener('dragend', clearDrag);
      window.removeEventListener('drop', clearDrag);
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, []);

  // Sidebar / Split-pane drag-to-resize mouse listeners
  useEffect(() => {
    if (!resizingSide) return;
    document.body.classList.add('select-none');
    const onMove = (e: MouseEvent) => {
      if (resizingSide === 'left') {
        const next = Math.min(460, Math.max(190, e.clientX));
        setTocWidth(next);
        try {
          localStorage.setItem('moban_toc_width', String(Math.round(next)));
        } catch {}
      } else if (resizingSide === 'right') {
        const next = Math.min(680, Math.max(320, window.innerWidth - e.clientX));
        setDrawerWidth(next);
        try {
          localStorage.setItem('moban_drawer_width', String(Math.round(next)));
        } catch {}
      } else if (resizingSide === 'split' && centerSplitAreaRef.current) {
        const rect = centerSplitAreaRef.current.getBoundingClientRect();
        if (rect.width > 0) {
          const rightPct = ((rect.right - e.clientX) / rect.width) * 100;
          const clamped = Math.min(68, Math.max(28, rightPct));
          setSplitPercent(clamped);
          try {
            localStorage.setItem('moban_split_pct', String(Math.round(clamped)));
          } catch {}
        }
      }
    };
    const onUp = () => {
      setResizingSide(null);
      document.body.classList.remove('select-none');
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.classList.remove('select-none');
    };
  }, [resizingSide]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2600);
  };

  const refreshBooks = async () => {
    const [list, fList] = await Promise.all([api.listBooks(), api.listFolders().catch(() => [])]);
    setBooks(list);
    setFolders(fList);
    if (activeBook) {
      const updated = list.find((b) => b.id === activeBook.id) || null;
      setActiveBook(updated);
    }
  };

  useEffect(() => {
    void refreshBooks();
    void loadModelState();
  }, []);

  const scrollToParagraphIndex = (paras: Paragraph[], targetParaIdx: number, highlight = false) => {
    const clamped = Math.max(0, Math.min(targetParaIdx, Math.max(paras.length - 1, 0)));
    const target = paras.find((p) => p.paraIndex === clamped) || paras[clamped];
    setActiveParaIndex(clamped);
    if (!target) {
      readerScrollRef.current?.scrollTo({ top: 0 });
      return;
    }
    restoringScrollRef.current = true;
    requestAnimationFrame(() => {
      setTimeout(() => {
        const el = document.getElementById(`para-${target.id}`);
        if (el) {
          el.scrollIntoView({ behavior: 'auto', block: 'start' });
          if (highlight && clamped > 0) {
            setFlashParaId(target.id);
            setTimeout(() => setFlashParaId(null), 1500);
          }
        } else {
          readerScrollRef.current?.scrollTo({ top: 0 });
        }
        setTimeout(() => {
          restoringScrollRef.current = false;
        }, 450);
      }, 40);
    });
  };

  const openBook = async (book: Book, targetChapter?: number, targetPara?: number) => {
    const freshBooks = await api.listBooks();
    setBooks(freshBooks);
    const fresh = freshBooks.find((b) => b.id === book.id) || book;

    setActiveBook(fresh);
    setSelectedPara(null);
    setSelectedParaIds([]);
    setActiveThreadId(null);
    setDraftImageDataUrl(null);
    setDraftPdfRect(null);
    setFloatMenu(null);
    setNavHistory([]);
    setSplitPane(null);
    setPdfJumpTarget(null);

    const preferPdf = fresh.format === 'pdf' && Boolean(fresh.hasAsset);
    setReaderViewMode(preferPdf ? 'pdf' : 'text');

    const [chaps, allThs] = await Promise.all([
      api.getChapters(fresh.id),
      preferPdf ? api.listThreads(fresh.id).catch(() => []) : Promise.resolve([]),
    ]);
    setChapters(chaps);
    setBookThreads(allThs);
    const idx = targetChapter ?? Math.min(fresh.lastChapterIndex, Math.max(chaps.length - 1, 0));
    setChapterIndex(idx);
    const paras = await api.getChapterParagraphs(fresh.id, idx);
    setParagraphs(paras);

    const resumePara = targetPara ?? (targetChapter === undefined ? fresh.lastParagraphIndex : 0);
    if (!preferPdf) {
      scrollToParagraphIndex(paras, resumePara, resumePara > 0);
      if (targetChapter === undefined && (idx > 0 || resumePara > 0)) {
        showToast(`已定位至上次阅读位置：第 ${idx + 1} 章 · 第 ${resumePara + 1} 段`);
      }
    }
  };

  const switchChapter = async (idx: number, targetPara = 0, pushHistory = true) => {
    if (!activeBook || idx < 0 || idx >= chapters.length) return;
    if (readerViewMode === 'pdf' && activeBook.format === 'pdf' && activeBook.hasAsset) {
      const m = chapters[idx]?.title?.match(/第\s*(\d+)/);
      if (m) {
        setChapterIndex(idx);
        setPdfJumpTarget({ page: Number(m[1]), seq: Date.now() });
        return;
      }
    }
    if (pushHistory && (idx !== chapterIndex || Math.abs(targetPara - activeParaIndex) > 3)) {
      setNavHistory((prev) => [...prev.slice(-19), { chapterIndex, paraIndex: activeParaIndex }]);
    }
    setFloatMenu(null);
    if (idx === chapterIndex && paragraphs.length > 0) {
      scrollToParagraphIndex(paragraphs, targetPara, targetPara > 0);
      await api.updateBook(activeBook.id, { lastChapterIndex: idx, lastParagraphIndex: targetPara });
      return;
    }
    setChapterIndex(idx);
    const paras = await api.getChapterParagraphs(activeBook.id, idx);
    setParagraphs(paras);
    scrollToParagraphIndex(paras, targetPara, targetPara > 0);
    await api.updateBook(activeBook.id, { lastChapterIndex: idx, lastParagraphIndex: targetPara });
  };

  const jumpBack = async () => {
    if (navHistory.length === 0) {
      showToast('没有可回跳的上一个位置');
      return;
    }
    const prev = navHistory[navHistory.length - 1];
    setNavHistory((h) => h.slice(0, -1));
    await switchChapter(prev.chapterIndex, prev.paraIndex, false);
    showToast(`已回到 第 ${prev.chapterIndex + 1} 章 · 第 ${prev.paraIndex + 1} 段`);
  };

  const toggleSplitView = () => {
    if (!activeBook) return;
    if (splitPane) {
      setSplitPane(null);
      return;
    }
    // Default to paired original book if bound, otherwise open same book for cross-chapter comparison
    const defaultBookId = activeBook.pairedBookId || activeBook.id;
    setSplitPane({
      bookId: defaultBookId,
      chapterIndex: defaultBookId === activeBook.id ? chapterIndex : 0,
      targetParaIndex: null,
    });
  };

  // Global customizable keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        dragDepthRef.current = 0;
        setDragOver(false);
        setFloatMenu(null);
        setShowTypography(false);
        if (zenMode) setZenMode(false);
        return;
      }
      if (!activeBook || settingsModalTab !== null) return;
      const target = e.target as HTMLElement | null;
      const inEditable =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if (matchesShortcut(e, shortcuts.openSearch)) {
        e.preventDefault();
        setShowToc(true);
        setLeftTab('search');
        return;
      }
      if (matchesShortcut(e, shortcuts.toggleToc)) {
        e.preventDefault();
        setShowToc((v) => !v);
        return;
      }
      if (matchesShortcut(e, shortcuts.toggleSplit)) {
        e.preventDefault();
        toggleSplitView();
        return;
      }
      if (matchesShortcut(e, shortcuts.toggleZen)) {
        e.preventDefault();
        setZenMode((v) => !v);
        return;
      }
      if (matchesShortcut(e, shortcuts.toggleDrawer)) {
        e.preventDefault();
        if (selectedPara) {
          setSelectedPara(null);
          setSelectedParaIds([]);
        } else if (paragraphs[activeParaIndex]) {
          void openParagraphDrawer(paragraphs[activeParaIndex], { mode: 'ai', openFirstExisting: true });
        }
        return;
      }
      if (inEditable) return;
      if (matchesShortcut(e, shortcuts.prevChapter)) {
        e.preventDefault();
        void switchChapter(chapterIndex - 1);
      } else if (matchesShortcut(e, shortcuts.nextChapter)) {
        e.preventDefault();
        void switchChapter(chapterIndex + 1);
      } else if (matchesShortcut(e, shortcuts.jumpBack)) {
        e.preventDefault();
        void jumpBack();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeBook, settingsModalTab, shortcuts, zenMode, chapterIndex, activeParaIndex, paragraphs, selectedPara, splitPane, navHistory]);

  // Track topmost visible paragraph with IntersectionObserver
  useEffect(() => {
    const root = readerScrollRef.current;
    if (!activeBook || !root || paragraphs.length === 0) return;

    const visibleMap = new Map<number, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const pIdx = Number((entry.target as HTMLElement).dataset.paraIndex);
          if (!Number.isFinite(pIdx)) continue;
          if (entry.isIntersecting) visibleMap.set(pIdx, entry.boundingClientRect.top);
          else visibleMap.delete(pIdx);
        }
        if (restoringScrollRef.current || visibleMap.size === 0) return;
        let topIdx = activeParaIndex;
        let bestTop = Infinity;
        for (const [pIdx, rectTop] of visibleMap.entries()) {
          if (rectTop < bestTop) {
            bestTop = rectTop;
            topIdx = pIdx;
          }
        }
        setActiveParaIndex(topIdx);
        if (saveProgressTimerRef.current) window.clearTimeout(saveProgressTimerRef.current);
        const bookId = activeBook.id;
        const chapIdx = chapterIndex;
        saveProgressTimerRef.current = window.setTimeout(() => {
          void api.updateBook(bookId, { lastChapterIndex: chapIdx, lastParagraphIndex: topIdx }).catch(() => {});
        }, 650);
      },
      { root, rootMargin: '0px 0px -65% 0px', threshold: 0.01 }
    );

    for (const p of paragraphs) {
      const el = document.getElementById(`para-${p.id}`);
      if (el) observer.observe(el);
    }

    return () => {
      observer.disconnect();
      if (saveProgressTimerRef.current) window.clearTimeout(saveProgressTimerRef.current);
    };
  }, [activeBook?.id, chapterIndex, paragraphs]);

  const refreshCurrentParagraphThreads = async (para?: Paragraph | null) => {
    const target = para ?? selectedPara;
    if (!activeBook) return;
    const [paras, chaps, allThs] = await Promise.all([
      api.getChapterParagraphs(activeBook.id, chapterIndex),
      api.getChapters(activeBook.id),
      activeBook.format === 'pdf' ? api.listThreads(activeBook.id).catch(() => []) : Promise.resolve(bookThreads),
    ]);
    setParagraphs(paras);
    setChapters(chaps);
    if (activeBook.format === 'pdf') {
      setBookThreads(allThs);
    }
    if (readerViewMode === 'pdf' && (draftPdfRect || activeThreadId)) {
      const targetPage =
        draftPdfRect?.page || allThs.find((t) => t.id === activeThreadId)?.pdfRect?.page;
      if (targetPage) {
        setParaThreads(allThs.filter((t) => t.pdfRect?.page === targetPage));
      } else if (target) {
        const list = await api.listThreads(activeBook.id, { paragraphId: target.id });
        setParaThreads(list);
      }
    } else if (target) {
      const list = await api.listThreads(activeBook.id, { paragraphId: target.id });
      setParaThreads(list);
    }
    await refreshBooks();
  };

  const openPdfSnipDrawer = (snip: { imageDataUrl: string; pdfRect: PdfRect; mode: ThreadKind }) => {
    if (!activeBook) return;
    setFloatMenu(null);
    setDraftImageDataUrl(snip.imageDataUrl);
    setDraftPdfRect(snip.pdfRect);
    setDraftSelection(`第 ${snip.pdfRect.page} 页公式/图示框选`);
    setDraftRange({ start: null, end: null });
    setDraftSpans([]);
    setDraftMode(snip.mode);
    setActiveThreadId(null);
    setSelectedPara(paragraphs[0] || null);
    setSelectedParaIds([]);
    setParaThreads(bookThreads.filter((t) => t.pdfRect?.page === snip.pdfRect.page));
  };

  const openPdfThreadDrawer = (thread: Thread) => {
    if (!activeBook) return;
    setFloatMenu(null);
    setDraftImageDataUrl(null);
    setDraftPdfRect(null);
    setDraftMode(thread.kind);
    setActiveThreadId(thread.id);
    const samePage = thread.pdfRect
      ? bookThreads.filter((t) => t.pdfRect?.page === thread.pdfRect?.page)
      : [thread];
    setParaThreads(samePage.some((t) => t.id === thread.id) ? samePage : [thread, ...samePage]);
    const matchedPara = paragraphs.find((p) => p.id === thread.paragraphId) || paragraphs[0] || null;
    setSelectedPara(matchedPara);
    setSelectedParaIds([]);
  };

  const openParagraphDrawer = async (
    para: Paragraph,
    options?: {
      selText?: string;
      start?: number | null;
      end?: number | null;
      spans?: TextSpan[];
      mode?: ThreadKind;
      openThreadId?: string | null;
      openFirstExisting?: boolean;
    }
  ) => {
    if (!activeBook) return;
    setFloatMenu(null);
    setDraftImageDataUrl(null);
    setDraftPdfRect(null);
    setSelectedPara(para);
    setDraftSelection(options?.selText ?? para.text);
    setDraftRange({ start: options?.start ?? null, end: options?.end ?? null });
    const nextSpans = options?.spans || [];
    setDraftSpans(nextSpans);
    setSelectedParaIds(nextSpans.length > 0 ? nextSpans.map((sp) => sp.paragraphId) : [para.id]);
    setDraftMode(options?.mode ?? 'ai');

    const list = await api.listThreads(activeBook.id, { paragraphId: para.id });
    setParaThreads(list);
    let chosen: Thread | null = null;
    if (options?.openThreadId) {
      chosen = list.find((t) => t.id === options.openThreadId) || null;
    } else if (options?.openFirstExisting && list.length > 0) {
      chosen = list[0];
    }
    if (chosen) {
      setActiveThreadId(chosen.id);
      if (chosen.spans && chosen.spans.length > 0) {
        setSelectedParaIds(chosen.spans.map((sp) => sp.paragraphId));
      }
    } else {
      setActiveThreadId(null);
    }
  };

  // Extract clean body-only text and exact multi-paragraph spans (never includes "问 AI" badges)
  const captureCleanSelection = (clientPos?: { x: number; y: number }) => {
    if (resizingSide) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setFloatMenu(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const bodyNodes = Array.from(document.querySelectorAll<HTMLElement>('[data-para-text]')).filter((el) =>
      range.intersectsNode(el)
    );
    if (bodyNodes.length === 0) {
      setFloatMenu(null);
      return;
    }

    const firstEl = bodyNodes[0];
    const firstParaId = Number(firstEl.dataset.paraId);
    const anchorPara = paragraphs.find((p) => p.id === firstParaId);
    if (!anchorPara) {
      setFloatMenu(null);
      return;
    }

    const hasMathNode = bodyNodes.some((el) => el.dataset.mathPara === 'true');
    const spans: TextSpan[] = [];
    const parts: string[] = [];

    if (hasMathNode) {
      const extracted = extractSelectionWithLatex(range);
      if (extracted.length < 2) {
        setFloatMenu(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      const x = clientPos?.x ?? rect.left + rect.width / 2;
      const y = clientPos ? clientPos.y - 12 : rect.top - 48;
      setFloatMenu({
        x: Math.min(Math.max(x, 120), window.innerWidth - 120),
        y: Math.max(y, 58),
        para: anchorPara,
        text: extracted,
        start: null,
        end: null,
        spans: [],
      });
      return;
    }

    bodyNodes.forEach((el, idx) => {
      const pid = Number(el.dataset.paraId);
      const pObj = paragraphs.find((p) => p.id === pid);
      if (!pObj) return;
      const rawStart =
        idx === 0 && el.contains(range.startContainer)
          ? getCharOffsetWithin(el, range.startContainer, range.startOffset)
          : 0;
      const rawEnd =
        idx === bodyNodes.length - 1 && el.contains(range.endContainer)
          ? getCharOffsetWithin(el, range.endContainer, range.endOffset)
          : pObj.text.length;
      const s = Math.max(0, Math.min(rawStart, rawEnd));
      const e = Math.min(pObj.text.length, Math.max(rawStart, rawEnd));
      const slice = pObj.text.slice(s, e);
      const trimmed = slice.trim();
      if (!trimmed) return;
      const lead = slice.indexOf(trimmed);
      const exactStart = s + Math.max(0, lead);
      const exactEnd = exactStart + trimmed.length;
      spans.push({ paragraphId: pObj.id, paraIndex: pObj.paraIndex, start: exactStart, end: exactEnd });
      parts.push(trimmed);
    });

    const cleanText = parts.join('\n\n');
    if (cleanText.length < 2 || spans.length === 0) {
      setFloatMenu(null);
      return;
    }

    const rect = range.getBoundingClientRect();
    const x = clientPos?.x ?? rect.left + rect.width / 2;
    const y = clientPos ? clientPos.y - 12 : rect.top - 48;
    setFloatMenu({
      x: Math.min(Math.max(x, 120), window.innerWidth - 120),
      y: Math.max(y, 58),
      para: anchorPara,
      text: cleanText,
      start: spans[0].start,
      end: spans[0].end,
      spans,
    });
  };

  const handleImportFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setImporting(true);
    const targetFolder =
      !activeBook && shelfFilter !== '__all__' && shelfFilter !== '__fav__' && shelfFilter !== '__uncat__'
        ? shelfFilter
        : '';
    try {
      let lastBook: Book | null = null;
      for (const f of Array.from(files)) {
        lastBook = await api.importBookFile(f, targetFolder);
      }
      await refreshBooks();
      if (lastBook) {
        showToast(
          targetFolder ? `已导入《${lastBook.title}》到「${targetFolder}」` : `已导入《${lastBook.title}》`
        );
        if (!activeBook) await openBook(lastBook);
      }
    } catch (e: any) {
      showToast(`导入失败：${e.message || e}`);
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleOpenBookRef = async (link: AnnotationLink, target: 'split' | 'main') => {
    if (link.kind !== 'book_ref' || !link.bookId) return;
    const targetChap = link.chapterIndex ?? 0;
    const targetPara = link.paraIndex ?? 0;
    if (target === 'split') {
      setSplitPane({
        bookId: link.bookId,
        chapterIndex: targetChap,
        targetParaIndex: targetPara,
      });
      return;
    }
    if (activeBook && link.bookId === activeBook.id) {
      await switchChapter(targetChap, targetPara, true);
    } else {
      const targetBook = books.find((b) => b.id === link.bookId);
      if (targetBook) {
        await openBook(targetBook, targetChap, targetPara);
      } else {
        showToast('找不到引用的目标书籍（可能已被删除）');
      }
    }
  };

  const handlePairBook = async (pairedBookId: string) => {
    if (!activeBook) return;
    const updated = await api.updateBook(activeBook.id, { pairedBookId: pairedBookId || null });
    setActiveBook(updated);
    await refreshBooks();
    showToast(pairedBookId ? '已绑定对照原著' : '已取消原著绑定');
  };

  const handleJumpToThread = async (thread: Thread) => {
    if (!activeBook) return;
    if (thread.pdfRect && activeBook.format === 'pdf' && activeBook.hasAsset) {
      setReaderViewMode('pdf');
      const allThs = await api.listThreads(activeBook.id).catch(() => bookThreads);
      setBookThreads(allThs);
      openPdfThreadDrawer(thread);
      setPdfJumpTarget({ page: thread.pdfRect.page, seq: Date.now() });
      return;
    }
    setReaderViewMode('text');
    setNavHistory((prev) => [...prev.slice(-19), { chapterIndex, paraIndex: activeParaIndex }]);
    let paras = paragraphs;
    if (thread.chapterIndex !== chapterIndex) {
      setChapterIndex(thread.chapterIndex);
      paras = await api.getChapterParagraphs(activeBook.id, thread.chapterIndex);
      setParagraphs(paras);
    }
    const targetPara = paras.find((p) => p.id === thread.paragraphId);
    if (targetPara) {
      setSelectedPara(targetPara);
      setSelectedParaIds(
        thread.spans && thread.spans.length > 0 ? thread.spans.map((sp) => sp.paragraphId) : [targetPara.id]
      );
      setDraftMode(thread.kind);
      const list = await api.listThreads(activeBook.id, { paragraphId: targetPara.id });
      setParaThreads(list);
      setActiveThreadId(thread.id);
      setFlashParaId(targetPara.id);
      setTimeout(() => {
        document.getElementById(`para-${targetPara.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
      setTimeout(() => setFlashParaId(null), 1800);
    }
  };

  const isFileDrag = (e: React.DragEvent) => Array.from(e.dataTransfer?.types || []).includes('Files');

  // Reading progress percentage for top thin progress bar
  const chapterProgressPct =
    paragraphs.length > 1 ? Math.min(100, Math.round((activeParaIndex / (paragraphs.length - 1)) * 100)) : 100;

  return (
    <div
      className="h-full flex flex-col overflow-hidden relative"
      onClick={() => {
        if (showExportMenu) setShowExportMenu(false);
        if (showTypography) setShowTypography(false);
      }}
      onDragEnter={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setDragOver(true);
      }}
      onDragOver={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!isFileDrag(e)) return;
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragOver(false);
      }}
      onDrop={(e) => {
        dragDepthRef.current = 0;
        setDragOver(false);
        if (!isFileDrag(e)) return;
        e.preventDefault();
        void handleImportFiles(e.dataTransfer.files);
      }}
    >
      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".txt,.md,.markdown,.epub,.pdf,.docx,.html,.htm,.json,.moban.json"
        multiple
        className="hidden"
        onChange={(e) => void handleImportFiles(e.target.files)}
      />

      {dragOver && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center pointer-events-none"
          style={{ backgroundColor: 'rgba(139, 92, 46, 0.14)', backdropFilter: 'blur(2px)' }}
        >
          <div
            className="px-6 py-4 rounded-2xl border-2 border-dashed text-sm font-medium shadow-lg"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--accent)', color: 'var(--accent)' }}
          >
            松手即可导入电子书（.epub / .pdf / .docx / .html / .txt / .md）或单书阅读包（.moban.json）
          </div>
        </div>
      )}

      {/* Zen mode exit floating pill */}
      {zenMode && activeBook && (
        <button
          type="button"
          onClick={() => setZenMode(false)}
          className="fixed top-3 right-4 z-40 px-3 py-1.5 rounded-full text-xs border shadow-md flex items-center gap-1.5 opacity-35 hover:opacity-100 transition-opacity cursor-pointer select-none"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-color)', color: 'var(--text-main)' }}
          title={`退出专注模式 (${shortcuts.toggleZen} 或 Esc)`}
        >
          <Minimize2 className="w-3.5 h-3.5" />
          退出专注
        </button>
      )}

      {/* Top navigation bar (hidden in Zen mode) */}
      {!zenMode && (
        <header
          className="h-13 px-4 flex items-center justify-between border-b shrink-0 gap-2 select-none"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={() => {
                setActiveBook(null);
                setSplitPane(null);
              }}
              className="flex items-center gap-2 font-semibold text-sm cursor-pointer hover:opacity-80 shrink-0"
              style={{ color: 'var(--accent)' }}
            >
              <BookMarked className="w-5 h-5" />
              <span>墨伴</span>
            </button>

            {activeBook && (
              <>
                <span style={{ color: 'var(--border-color)' }}>/</span>
                <button
                  onClick={() => setShowToc((v) => !v)}
                  className="p-1.5 rounded-lg hover:opacity-80 cursor-pointer"
                  style={{ backgroundColor: showToc ? 'var(--accent-soft)' : 'transparent' }}
                  title={`开关左侧栏 (${shortcuts.toggleToc})`}
                >
                  <List className="w-4 h-4" />
                </button>
                <button
                  onClick={() => {
                    setShowToc(true);
                    setLeftTab('search');
                  }}
                  className="p-1.5 rounded-lg hover:opacity-80 cursor-pointer"
                  style={{ backgroundColor: showToc && leftTab === 'search' ? 'var(--accent-soft)' : 'transparent' }}
                  title={`全书全文检索 (${shortcuts.openSearch})`}
                >
                  <Search className="w-4 h-4" />
                </button>
                {navHistory.length > 0 && (
                  <button
                    onClick={() => void jumpBack()}
                    className="p-1.5 rounded-lg hover:opacity-80 cursor-pointer"
                    style={{ color: 'var(--accent)' }}
                    title={`回跳至上一个阅读位置 (${shortcuts.jumpBack})`}
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                )}
                <span className="text-sm font-medium truncate max-w-[180px]">{activeBook.title}</span>

                {/* Pair original book selector */}
                <div className="hidden lg:flex items-center gap-1.5 ml-1 text-xs shrink-0">
                  <Languages className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                  <select
                    value={activeBook.pairedBookId || ''}
                    onChange={(e) => void handlePairBook(e.target.value)}
                    className="h-7 px-2 rounded-lg border outline-none text-xs w-[170px] truncate whitespace-nowrap"
                    style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-page)', color: 'var(--text-main)' }}
                    title="绑定一本原著电子书用于对照核译"
                  >
                    <option value="">未绑定对照原著</option>
                    {books
                      .filter((b) => b.id !== activeBook.id)
                      .map((b) => (
                        <option key={b.id} value={b.id}>
                          原著：{b.title}
                        </option>
                      ))}
                  </select>
                </div>
              </>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {activeBook && (
              <>
                {activeBook.format === 'pdf' && activeBook.hasAsset && (
                  <div
                    className="inline-flex items-center rounded-lg border p-0.5 text-xs shrink-0"
                    style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-page)' }}
                    title="在原版 PDF 排版画布与重排文本流之间切换"
                  >
                    <button
                      type="button"
                      onClick={async () => {
                        setReaderViewMode('pdf');
                        const list = await api.listThreads(activeBook.id).catch(() => []);
                        setBookThreads(list);
                      }}
                      className="px-2 py-1 rounded-md cursor-pointer transition-colors"
                      style={{
                        backgroundColor: readerViewMode === 'pdf' ? 'var(--accent)' : 'transparent',
                        color: readerViewMode === 'pdf' ? '#fff' : 'var(--text-muted)',
                      }}
                    >
                      原版画布
                    </button>
                    <button
                      type="button"
                      onClick={() => setReaderViewMode('text')}
                      className="px-2 py-1 rounded-md cursor-pointer transition-colors"
                      style={{
                        backgroundColor: readerViewMode === 'text' ? 'var(--accent)' : 'transparent',
                        color: readerViewMode === 'text' ? '#fff' : 'var(--text-muted)',
                      }}
                    >
                      文本流
                    </button>
                  </div>
                )}

                <button
                  onClick={toggleSplitView}
                  className="px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-1.5 border cursor-pointer"
                  style={{
                    borderColor: splitPane ? 'var(--accent)' : 'var(--border-color)',
                    backgroundColor: splitPane ? 'var(--accent-soft)' : 'var(--bg-page)',
                    color: splitPane ? 'var(--accent)' : 'var(--text-main)',
                  }}
                  title={`左右双栏对照阅读 (${shortcuts.toggleSplit})`}
                >
                  <Columns2 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">分屏</span>
                </button>

                {/* Typography Aa popover */}
                <div className="relative" onClick={(e) => e.stopPropagation()}>
                  <button
                    onClick={() => setShowTypography((v) => !v)}
                    className="p-2 rounded-lg border cursor-pointer"
                    style={{
                      borderColor: showTypography ? 'var(--accent)' : 'var(--border-color)',
                      backgroundColor: showTypography ? 'var(--accent-soft)' : 'transparent',
                    }}
                    title="排版与字号微调"
                  >
                    <Type className="w-4 h-4" />
                  </button>
                  {showTypography && (
                    <div
                      className="absolute right-0 mt-1.5 w-64 rounded-xl border shadow-xl p-3.5 z-40 text-xs space-y-3"
                      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
                    >
                      <div className="flex items-center justify-between font-medium">
                        <span>阅读排版设置</span>
                        <button
                          type="button"
                          onClick={() => updateTypography(DEFAULT_TYPOGRAPHY)}
                          className="text-[11px] cursor-pointer"
                          style={{ color: 'var(--accent)' }}
                        >
                          重置
                        </button>
                      </div>
                      <div className="space-y-1">
                        <div className="flex justify-between" style={{ color: 'var(--text-muted)' }}>
                          <span>字号</span>
                          <span className="font-mono">{typography.fontSize}px</span>
                        </div>
                        <input
                          type="range"
                          min={14}
                          max={24}
                          step={0.5}
                          value={typography.fontSize}
                          onChange={(e) => updateTypography({ fontSize: Number(e.target.value) })}
                          className="w-full accent-[var(--accent)]"
                        />
                      </div>
                      <div className="space-y-1">
                        <div className="flex justify-between" style={{ color: 'var(--text-muted)' }}>
                          <span>行距</span>
                          <span className="font-mono">{typography.lineHeight.toFixed(2)}</span>
                        </div>
                        <input
                          type="range"
                          min={1.5}
                          max={2.4}
                          step={0.05}
                          value={typography.lineHeight}
                          onChange={(e) => updateTypography({ lineHeight: Number(e.target.value) })}
                          className="w-full accent-[var(--accent)]"
                        />
                      </div>
                      <div className="space-y-1">
                        <div className="flex justify-between" style={{ color: 'var(--text-muted)' }}>
                          <span>正文栏宽</span>
                          <span className="font-mono">{typography.maxWidth}px</span>
                        </div>
                        <input
                          type="range"
                          min={520}
                          max={920}
                          step={20}
                          value={typography.maxWidth}
                          onChange={(e) => updateTypography({ maxWidth: Number(e.target.value) })}
                          className="w-full accent-[var(--accent)]"
                        />
                      </div>
                      <div className="flex gap-1.5">
                        {(['serif', 'sans'] as const).map((f) => (
                          <button
                            key={f}
                            type="button"
                            onClick={() => updateTypography({ fontFamily: f })}
                            className="flex-1 py-1 rounded-lg border cursor-pointer"
                            style={{
                              borderColor: typography.fontFamily === f ? 'var(--accent)' : 'var(--border-color)',
                              backgroundColor: typography.fontFamily === f ? 'var(--accent-soft)' : 'transparent',
                              color: typography.fontFamily === f ? 'var(--accent)' : 'var(--text-main)',
                            }}
                          >
                            {f === 'serif' ? '宋体衬线' : '黑体无衬线'}
                          </button>
                        ))}
                      </div>
                      <label
                        className="flex items-center justify-between pt-2 border-t cursor-pointer"
                        style={{ borderColor: 'var(--border-color)', color: 'var(--text-main)' }}
                      >
                        <span>正文公式渲染 (KaTeX)</span>
                        <input
                          type="checkbox"
                          checked={renderMathInText}
                          onChange={(e) => {
                            const next = e.target.checked;
                            setRenderMathInText(next);
                            try {
                              localStorage.setItem('moban_render_math', next ? '1' : '0');
                            } catch {}
                          }}
                        />
                      </label>
                    </div>
                  )}
                </div>

                <button
                  onClick={() => setZenMode(true)}
                  className="p-2 rounded-lg border cursor-pointer"
                  style={{ borderColor: 'var(--border-color)' }}
                  title={`Zen 专注阅读模式 (${shortcuts.toggleZen})`}
                >
                  <Maximize2 className="w-4 h-4" />
                </button>

                <button
                  onClick={() => setShowAllNotes(true)}
                  className="px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-1.5 border cursor-pointer"
                  style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-page)' }}
                >
                  <Filter className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                  笔记与问答 ({activeBook.threadCount || 0})
                </button>

                <div className="relative" onClick={(e) => e.stopPropagation()}>
                  <button
                    onClick={() => setShowExportMenu((v) => !v)}
                    className="px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-1.5 border cursor-pointer"
                    style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-page)' }}
                    title="导出本书或陪读笔记"
                  >
                    <Download className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                    导出
                  </button>
                  {showExportMenu && (
                    <div
                      className="absolute right-0 mt-1.5 w-52 rounded-xl border shadow-xl py-1.5 z-40 text-xs"
                      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
                    >
                      <a
                        href={api.getExportBookBundleUrl(activeBook.id)}
                        download
                        onClick={() => setShowExportMenu(false)}
                        className="flex items-center gap-2 px-3 py-2 hover:opacity-80"
                      >
                        <Package className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                        <div>
                          <div className="font-medium">导出单书阅读包</div>
                          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            .moban.json（含原文、段评与术语）
                          </div>
                        </div>
                      </a>
                      <a
                        href={api.getExportBookMarkdownUrl(activeBook.id)}
                        download
                        onClick={() => setShowExportMenu(false)}
                        className="flex items-center gap-2 px-3 py-2 hover:opacity-80"
                      >
                        <FileText className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                        <div>
                          <div className="font-medium">导出陪读笔记</div>
                          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            Markdown 格式（.md）
                          </div>
                        </div>
                      </a>
                    </div>
                  )}
                </div>
              </>
            )}
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={importing}
              className="px-2.5 py-1.5 rounded-lg text-xs text-white flex items-center gap-1.5 cursor-pointer"
              style={{ backgroundColor: 'var(--accent)' }}
              title="支持 .epub / .txt / .md / .moban.json"
            >
              <Upload className="w-3.5 h-3.5" />
              {importing ? '导入中…' : '导入'}
            </button>
            <button
              onClick={() => setShowMemories(true)}
              className="p-2 rounded-lg border cursor-pointer"
              style={{ borderColor: 'var(--border-color)' }}
              title="全局读书记忆"
            >
              <Brain className="w-4 h-4" />
            </button>
            <button
              onClick={() => setSettingsModalTab('ai')}
              className="p-2 rounded-lg border cursor-pointer"
              style={{ borderColor: 'var(--border-color)' }}
              title="设置（AI 接口、局域网、备份、快捷键）"
            >
              <Settings className="w-4 h-4" />
            </button>
            <button
              onClick={() => setDark((d) => !d)}
              className="p-2 rounded-lg border cursor-pointer"
              style={{ borderColor: 'var(--border-color)' }}
              title="切换宣纸/暗墨主题"
            >
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </header>
      )}

      {/* Top thin reading progress indicator */}
      {activeBook && (
        <div className="h-[2px] w-full shrink-0" style={{ backgroundColor: 'var(--bg-subtle)' }}>
          <div
            className="h-full transition-all duration-300"
            style={{ width: `${chapterProgressPct}%`, backgroundColor: 'var(--accent)' }}
          />
        </div>
      )}

      {/* Main content: Library with Folders OR Reader Workbench */}
      {!activeBook ? (
        <LibraryView
          books={books}
          folders={folders}
          activeFilter={shelfFilter}
          onSelectFilter={setShelfFilter}
          onOpenBook={(b) => void openBook(b)}
          onImportClick={() => fileInputRef.current?.click()}
          onBooksChanged={refreshBooks}
          onFoldersChanged={setFolders}
          onNotify={showToast}
        />
      ) : (
        <div className="flex-1 flex overflow-hidden relative">
          {/* Left VS Code Activity Sidebar (TOC / Search / Glossary) */}
          {showToc && !zenMode && (
            <>
              <TocSidebar
                bookId={activeBook.id}
                bookTitle={activeBook.title}
                chapters={chapters}
                chapterIndex={chapterIndex}
                activeParaIndex={activeParaIndex}
                activeTab={leftTab}
                onTabChange={setLeftTab}
                width={tocWidth}
                onSelectChapter={(ci, pi) => void switchChapter(ci, pi ?? 0)}
                onOpenInSplit={(ci, pi) =>
                  setSplitPane({
                    bookId: activeBook.id,
                    chapterIndex: ci,
                    targetParaIndex: pi ?? 0,
                  })
                }
                onCollapse={() => setShowToc(false)}
              />
              <div
                className={`resize-handle ${resizingSide === 'left' ? 'dragging' : ''}`}
                onMouseDown={() => setResizingSide('left')}
                title="拖拽调整左侧栏宽度"
              />
            </>
          )}

          {/* Center Area: Primary Reader (Native PDF Canvas OR Reflowable Text) + Optional Split Reader */}
          <div ref={centerSplitAreaRef} className="flex-1 flex overflow-hidden min-w-0">
            {readerViewMode === 'pdf' && activeBook.format === 'pdf' && activeBook.hasAsset ? (
              <PdfViewerPane
                bookId={activeBook.id}
                bookTitle={activeBook.title}
                dark={dark}
                threads={bookThreads}
                activeThreadId={activeThreadId}
                jumpTarget={pdfJumpTarget}
                onSnipAction={(snip) => openPdfSnipDrawer(snip)}
                onSelectPdfThread={(th) => openPdfThreadDrawer(th)}
              />
            ) : (
            <div
              ref={readerScrollRef}
              onClick={() => {
                const sel = window.getSelection()?.toString().trim();
                if (!sel) setFloatMenu(null);
              }}
              onMouseUp={() => captureCleanSelection()}
              onContextMenu={(e) => {
                const sel = window.getSelection();
                if (sel && !sel.isCollapsed && sel.toString().trim().length >= 2) {
                  e.preventDefault();
                  captureCleanSelection({ x: e.clientX, y: e.clientY });
                }
              }}
              className="flex-1 overflow-y-auto px-6 sm:px-10 py-10 min-w-0"
            >
              <article className="mx-auto" style={{ maxWidth: `${typography.maxWidth}px` }}>
                <div className="mb-8 pb-4 border-b" style={{ borderColor: 'var(--border-color)' }}>
                  <div className="text-xs mb-1.5" style={{ color: 'var(--text-muted)' }}>
                    {activeBook.title} · 第 {chapterIndex + 1} / {chapters.length} 章 · 本章进度 {chapterProgressPct}%
                  </div>
                  <h1 className="text-2xl font-bold reading-serif">{chapters[chapterIndex]?.title || '正文'}</h1>
                </div>

                <div className="space-y-4">
                  {paragraphs.map((p) => {
                    const isSelected = selectedParaIds.includes(p.id) || selectedPara?.id === p.id;
                    const hasThreads = p.threadCount > 0;
                    const isFlashing = flashParaId === p.id;
                    const paraHasMath = renderMathInText && hasMathSyntax(p.text);
                    const segments = buildAnnotatedSegments(p.text, p.annotations);

                    return (
                      <div
                        id={`para-${p.id}`}
                        data-para-index={p.paraIndex}
                        key={p.id}
                        className={`group relative rounded-lg px-3.5 py-2 transition-colors ${isFlashing ? 'para-flash' : ''}`}
                        style={{
                          borderLeft: isSelected ? '3px solid var(--highlight-border)' : '3px solid transparent',
                          backgroundColor: isSelected ? 'var(--accent-soft)' : 'transparent',
                        }}
                      >
                        <div
                          data-para-text="true"
                          data-para-id={p.id}
                          data-math-para={paraHasMath ? 'true' : undefined}
                          className={`${typography.fontFamily === 'serif' ? 'reading-serif' : ''} ${paraHasMath ? 'reading-math' : ''}`}
                          style={
                            p.kind === 'heading'
                              ? { fontSize: `${typography.fontSize + 1.5}px`, fontWeight: 700, marginTop: '0.5rem' }
                              : p.kind === 'quote'
                                ? {
                                    fontSize: `${Math.max(13, typography.fontSize - 1.5)}px`,
                                    lineHeight: typography.lineHeight,
                                    fontStyle: 'italic',
                                    opacity: 0.9,
                                    paddingLeft: '0.75rem',
                                    borderLeft: '2px solid var(--border-color)',
                                  }
                                : { fontSize: `${typography.fontSize}px`, lineHeight: typography.lineHeight }
                          }
                        >
                          {segments.map((seg, sIdx) => {
                            const segHasMath = paraHasMath && hasMathSyntax(seg.text);
                            const renderSegContent = () =>
                              segHasMath ? (
                                <span dangerouslySetInnerHTML={{ __html: renderPlainTextWithMath(seg.text) }} />
                              ) : (
                                seg.text
                              );
                            if (seg.annotations.length === 0) {
                              return <React.Fragment key={sIdx}>{renderSegContent()}</React.Fragment>;
                            }
                            const hasNote = seg.annotations.some((a) => a.kind === 'note');
                            const hasAi = seg.annotations.some((a) => a.kind === 'ai');
                            const hlClass =
                              hasNote && hasAi ? 'hl-both' : hasNote ? 'hl-note' : 'hl-ai';
                            const primaryAnn = seg.annotations[seg.annotations.length - 1];
                            const tip = seg.annotations
                              .map((a) => `${a.kind === 'note' ? '[笔记]' : '[AI]'} ${a.preview || '点击查看详情'}`)
                              .join('\n');

                            return (
                              <React.Fragment key={sIdx}>
                                <span
                                  className={`hl-mark ${hlClass}`}
                                  title={tip}
                                  onClick={(e) => {
                                    if (window.getSelection()?.toString().trim()) return;
                                    e.stopPropagation();
                                    void openParagraphDrawer(p, {
                                      selText: primaryAnn.selectedText,
                                      mode: primaryAnn.kind,
                                      openThreadId: primaryAnn.id,
                                    });
                                  }}
                                >
                                  {renderSegContent()}
                                </span>
                                {seg.endingAnnotations.map((endAnn) => (
                                  <span
                                    key={endAnn.id}
                                    role="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void openParagraphDrawer(p, {
                                        selText: endAnn.selectedText,
                                        mode: endAnn.kind,
                                        openThreadId: endAnn.id,
                                      });
                                    }}
                                    className="select-none inline-flex items-center justify-center align-super ml-0.5 w-4 h-4 rounded-full cursor-pointer transition-transform hover:scale-110"
                                    style={{
                                      backgroundColor:
                                        endAnn.kind === 'note' ? 'rgba(201, 138, 46, 0.18)' : 'var(--accent-soft)',
                                      color: endAnn.kind === 'note' ? '#c98a2e' : 'var(--accent)',
                                      userSelect: 'none',
                                    }}
                                    title={`${endAnn.kind === 'note' ? '[笔记]' : '[AI 问答]'} ${endAnn.preview || '点击查看'}`}
                                  >
                                    {endAnn.kind === 'note' ? (
                                      <NotebookPen className="w-2.5 h-2.5" />
                                    ) : (
                                      <Sparkles className="w-2.5 h-2.5" />
                                    )}
                                  </span>
                                ))}
                              </React.Fragment>
                            );
                          })}
                        </div>

                        {/* Subtle hover-only quick action in top-right corner (never occupies reading column width) */}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void openParagraphDrawer(p, {
                              selText: p.text,
                              mode: 'ai',
                              openFirstExisting: hasThreads,
                            });
                          }}
                          className="select-none absolute -right-1 top-1.5 opacity-0 group-hover:opacity-65 hover:!opacity-100 p-1 rounded-full cursor-pointer transition-opacity"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            color: 'var(--text-muted)',
                            border: '1px solid var(--border-color)',
                            userSelect: 'none',
                          }}
                          title={hasThreads ? '查看本段笔记/问答或继续提问' : '对整段发起 AI 提问'}
                        >
                          <Sparkles className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>

                {/* Chapter footer navigation */}
                <div
                  className="flex items-center justify-between gap-2 mt-12 pt-6 border-t text-sm select-none"
                  style={{ borderColor: 'var(--border-color)' }}
                >
                  <button
                    disabled={chapterIndex <= 0}
                    onClick={() => void switchChapter(chapterIndex - 1)}
                    className="px-3 py-1.5 rounded-xl border flex items-center gap-1 cursor-pointer disabled:opacity-35 whitespace-nowrap shrink-0"
                    style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-surface)' }}
                  >
                    <ChevronLeft className="w-4 h-4 shrink-0" />
                    上一章
                  </button>
                  <span className="text-xs whitespace-nowrap shrink-0 font-mono" style={{ color: 'var(--text-muted)' }}>
                    {chapterIndex + 1} / {chapters.length}
                  </span>
                  <button
                    disabled={chapterIndex >= chapters.length - 1}
                    onClick={() => void switchChapter(chapterIndex + 1)}
                    className="px-3 py-1.5 rounded-xl border flex items-center gap-1 cursor-pointer disabled:opacity-35 whitespace-nowrap shrink-0"
                    style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-surface)' }}
                  >
                    下一章
                    <ChevronRight className="w-4 h-4 shrink-0" />
                  </button>
                </div>
              </article>
            </div>
            )}

            {/* Optional Right Comparative Split Pane */}
            {splitPane && (
              <>
                <div
                  className={`resize-handle ${resizingSide === 'split' ? 'dragging' : ''}`}
                  onMouseDown={() => setResizingSide('split')}
                  title="拖拽调整左右对比窗口比例"
                />
                <SplitReaderPane
                  books={books}
                  bookId={splitPane.bookId}
                  chapterIndex={splitPane.chapterIndex}
                  targetParaIndex={splitPane.targetParaIndex}
                  typography={typography}
                  widthPercent={splitPercent}
                  canAttachLink={Boolean(selectedPara)}
                  onAttachParagraphLink={(link) => setPendingExternalLink(link)}
                  onChangeBook={(newId) =>
                    setSplitPane({ bookId: newId, chapterIndex: 0, targetParaIndex: null })
                  }
                  onChangeChapter={(newChap) =>
                    setSplitPane((prev) =>
                      prev ? { ...prev, chapterIndex: newChap, targetParaIndex: null } : null
                    )
                  }
                  onClose={() => setSplitPane(null)}
                />
              </>
            )}
          </div>

          {/* Slimmed Floating Selection / Context Toolbar: 笔记 + 提问 */}
          {floatMenu && (
            <div
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => e.stopPropagation()}
              className="fixed z-30 -translate-x-1/2 flex items-center gap-1 px-1.5 py-1 rounded-full shadow-lg border text-xs select-none"
              style={{
                left: floatMenu.x,
                top: floatMenu.y,
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--accent)',
              }}
            >
              <button
                type="button"
                onClick={() =>
                  void openParagraphDrawer(floatMenu.para, {
                    selText: floatMenu.text,
                    start: floatMenu.start,
                    end: floatMenu.end,
                    spans: floatMenu.spans,
                    mode: 'note',
                  })
                }
                className="px-3 py-1 rounded-full hover:opacity-85 cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap font-medium"
                style={{ color: '#c98a2e' }}
              >
                <NotebookPen className="w-3.5 h-3.5" />
                笔记
              </button>
              <span className="w-px h-3.5" style={{ backgroundColor: 'var(--border-color)' }} />
              <button
                type="button"
                onClick={() =>
                  void openParagraphDrawer(floatMenu.para, {
                    selText: floatMenu.text,
                    start: floatMenu.start,
                    end: floatMenu.end,
                    spans: floatMenu.spans,
                    mode: 'ai',
                  })
                }
                className="px-3 py-1 rounded-full hover:opacity-90 cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap font-medium text-white"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                <Sparkles className="w-3.5 h-3.5" />
                提问
              </button>
            </div>
          )}

          {/* Right Resizable Note & AI Thread Drawer */}
          {(selectedPara || draftPdfRect || activeThreadId) && !zenMode && (
            <>
              <div
                className={`resize-handle ${resizingSide === 'right' ? 'dragging' : ''}`}
                onMouseDown={() => setResizingSide('right')}
                title="拖拽调整侧边栏宽度"
              />
              <ThreadDrawer
                bookId={activeBook.id}
                bookTitle={activeBook.title}
                books={books}
                hasPairedBook={Boolean(activeBook.pairedBookId)}
                paragraph={selectedPara}
                draftSelection={draftSelection}
                draftRange={draftRange}
                draftSpans={draftSpans}
                draftImageDataUrl={draftImageDataUrl}
                draftPdfRect={draftPdfRect}
                draftMode={draftMode}
                threads={paraThreads}
                activeThreadId={activeThreadId}
                width={drawerWidth}
                providers={providers}
                activeProviderId={activeProviderId}
                currentModel={currentModel}
                availableModels={availableModels}
                modelsLoading={modelsLoading}
                pendingExternalLink={pendingExternalLink}
                onClearPendingLink={() => setPendingExternalLink(null)}
                onOpenBookRef={(lk, target) => void handleOpenBookRef(lk, target)}
                onJumpToPdfRect={(rect) => {
                  if (activeBook.format === 'pdf' && activeBook.hasAsset) {
                    setReaderViewMode('pdf');
                    setPdfJumpTarget({ page: rect.page, seq: Date.now() });
                  }
                }}
                onProviderChange={(pid) => void handleQuickProviderChange(pid)}
                onModelChange={handleQuickModelChange}
                onRefreshModels={() => void loadModelState(activeProviderId)}
                onOpenAiSettings={() => setSettingsModalTab('ai')}
                onNotify={showToast}
                onSelectThread={(id) => {
                  setActiveThreadId(id);
                  const hit = paraThreads.find((t) => t.id === id);
                  if (hit?.spans && hit.spans.length > 0) {
                    setSelectedParaIds(hit.spans.map((sp) => sp.paragraphId));
                  } else if (selectedPara && !hit?.pdfRect) {
                    setSelectedParaIds([selectedPara.id]);
                  }
                }}
                onDraftModeChange={setDraftMode}
                onClose={() => {
                  setSelectedPara(null);
                  setSelectedParaIds([]);
                  setActiveThreadId(null);
                  setDraftImageDataUrl(null);
                  setDraftPdfRect(null);
                }}
                onThreadsChanged={() => refreshCurrentParagraphThreads()}
              />
            </>
          )}
        </div>
      )}

      {/* Modals */}
      {showAllNotes && activeBook && (
        <AllNotesModal
          bookId={activeBook.id}
          onJumpToThread={(th) => void handleJumpToThread(th)}
          onClose={() => setShowAllNotes(false)}
        />
      )}
      {showMemories && <MemoryModal onClose={() => setShowMemories(false)} />}
      {settingsModalTab && (
        <SettingsModal
          initialTab={settingsModalTab}
          shortcuts={shortcuts}
          onShortcutsChange={updateShortcuts}
          onSettingsSaved={(s, ms) => {
            if (s.providers) setProviders(s.providers);
            if (s.activeProviderId) setActiveProviderId(s.activeProviderId);
            setCurrentModel(s.model);
            setAvailableModels(ms);
          }}
          onClose={() => setSettingsModalTab(null)}
          onDataChanged={async () => {
            setActiveBook(null);
            setSplitPane(null);
            await refreshBooks();
          }}
        />
      )}

      {/* Toast */}
      {toast && (
        <div
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full text-xs text-white shadow-lg select-none"
          style={{ backgroundColor: 'var(--accent)' }}
        >
          {toast}
        </div>
      )}
    </div>
  );
}
