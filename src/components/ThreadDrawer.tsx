import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  BookmarkPlus,
  Brain,
  Check,
  Columns2,
  Eye,
  Globe,
  Image as ImageIcon,
  Languages,
  Link2,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  NotebookPen,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Send,
  Settings,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AlignedCandidate,
  AnnotationLink,
  Book,
  ChapterSummary,
  IntentTag,
  Paragraph,
  PdfRect,
  PublicAiProvider,
  QuickPromptItem,
  TextSpan,
  Thread,
  ThreadKind,
} from '../../shared/types';
import { api } from '../api';
import { hasMathSyntax, renderMarkdownWithMath, renderPlainTextWithMath } from '../utils/markdown';
import { ModelPicker } from './ModelPicker';

const DEFAULT_FORMULA_SNIP_PROMPT =
  '请识别截图中的数学公式、定理或图表，先用标准 LaTeX 完整写出，再逐步拆解推导过程、各符号含义以及背后的直观理解。';

export const BUILTIN_INTENT_LABELS: Record<string, string> = {
  note: '读书笔记',
  explain: '通俗解疑',
  logic: '拆解逻辑',
  background: '时代背景',
  compare: '对照原著',
  custom: '自由提问',
};

export function getIntentLabel(tag: string, quickPrompts?: QuickPromptItem[]): string {
  const found = quickPrompts?.find((q) => q.intentTag === tag || q.id === tag);
  if (found) return found.label;
  return BUILTIN_INTENT_LABELS[tag] || tag || '问答';
}

const FALLBACK_QUICK_PROMPTS: QuickPromptItem[] = [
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

interface ThreadDrawerProps {
  bookId: string;
  bookTitle: string;
  books: Book[];
  hasPairedBook: boolean;
  paragraph: Paragraph | null;
  draftSelection: string;
  draftRange: { start: number | null; end: number | null };
  draftSpans: TextSpan[];
  draftImageDataUrl?: string | null;
  draftPdfRect?: PdfRect | null;
  draftMode: ThreadKind;
  threads: Thread[];
  activeThreadId: string | null;
  width: number;
  providers: PublicAiProvider[];
  activeProviderId: string;
  currentModel: string;
  availableModels: string[];
  modelsLoading: boolean;
  pendingExternalLink: AnnotationLink | null;
  onClearPendingLink: () => void;
  onOpenBookRef: (link: AnnotationLink, target: 'split' | 'main') => void;
  onJumpToPdfRect?: (rect: PdfRect) => void;
  onProviderChange: (providerId: string) => void;
  onModelChange: (model: string) => void;
  onRefreshModels: () => void;
  onOpenAiSettings: () => void;
  onNotify: (msg: string) => void;
  onSelectThread: (id: string | null) => void;
  onDraftModeChange: (mode: ThreadKind) => void;
  onClose: () => void;
  onThreadsChanged: () => Promise<void>;
}

export const ThreadDrawer: React.FC<ThreadDrawerProps> = ({
  bookId,
  bookTitle,
  books,
  hasPairedBook,
  paragraph,
  draftSelection,
  draftRange,
  draftSpans,
  draftImageDataUrl,
  draftPdfRect,
  draftMode,
  threads,
  activeThreadId,
  width,
  providers,
  activeProviderId,
  currentModel,
  availableModels,
  modelsLoading,
  pendingExternalLink,
  onClearPendingLink,
  onOpenBookRef,
  onJumpToPdfRect,
  onProviderChange,
  onModelChange,
  onRefreshModels,
  onOpenAiSettings,
  onNotify,
  onSelectThread,
  onDraftModeChange,
  onClose,
  onThreadsChanged,
}) => {
  // Quick prompts (customizable, persisted in SQLite)
  const [quickPrompts, setQuickPrompts] = useState<QuickPromptItem[]>(FALLBACK_QUICK_PROMPTS);
  const [editingPrompts, setEditingPrompts] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newPromptText, setNewPromptText] = useState('');
  const [newAutoAlign, setNewAutoAlign] = useState(false);

  // Active composer states
  const [selectedPromptId, setSelectedPromptId] = useState<string>('explain');
  const [input, setInput] = useState('');
  const [isDefaultPrefill, setIsDefaultPrefill] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [notePreviewMode, setNotePreviewMode] = useState(false);
  const [noteSaving, setNoteSaving] = useState(false);
  const [noteSavedFlash, setNoteSavedFlash] = useState(false);

  // Annotation hyperlinks & cross-book refs
  const [draftLinks, setDraftLinks] = useState<AnnotationLink[]>([]);
  const [addLinkMode, setAddLinkMode] = useState<'none' | 'url' | 'book_ref'>('none');
  const [linkTitle, setLinkTitle] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [refBookId, setRefBookId] = useState('');
  const [refChapters, setRefChapters] = useState<ChapterSummary[]>([]);
  const [refChapterIdx, setRefChapterIdx] = useState(0);
  const [refParagraphs, setRefParagraphs] = useState<Paragraph[]>([]);
  const [refParaIdx, setRefParaIdx] = useState(0);
  const [expandedLinkId, setExpandedLinkId] = useState<string | null>(null);

  // Streaming & alignment states
  const [streaming, setStreaming] = useState(false);
  const [streamText, setStreamText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<AlignedCandidate[]>([]);
  const [targetChapters, setTargetChapters] = useState<
    Array<{ chapterIndex: number; title: string; paragraphCount: number }>
  >([]);
  const [pinnedTargetChapter, setPinnedTargetChapter] = useState<string>('');
  const [selectedOriginal, setSelectedOriginal] = useState<string | null>(null);
  const [alignLoading, setAlignLoading] = useState(false);
  const [expandedCandidateId, setExpandedCandidateId] = useState<number | null>(null);
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const noteTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const activeThread = threads.find((t) => t.id === activeThreadId) || null;
  const currentKind: ThreadKind = activeThread ? activeThread.kind : draftMode;
  const activeQuickPrompt = quickPrompts.find((q) => q.id === selectedPromptId) || null;
  const displayedImage = activeThread ? activeThread.imageDataUrl : draftImageDataUrl || null;
  const displayedPdfRect = activeThread ? activeThread.pdfRect : draftPdfRect || null;

  useEffect(() => {
    void api
      .getQuickPrompts()
      .then((list) => {
        if (list.length > 0) setQuickPrompts(list);
      })
      .catch(() => {});
  }, []);

  // Reset draft composer when switching paragraph / selection / mode / thread
  useEffect(() => {
    setError(null);
    setCandidates([]);
    setSelectedOriginal(null);
    setPinnedTargetChapter('');
    setExpandedCandidateId(null);

    if (activeThread) {
      setNoteDraft(activeThread.noteContent || '');
      setNotePreviewMode(Boolean(activeThread.noteContent?.trim()));
      setDraftLinks(activeThread.links || []);
      setInput('');
      setIsDefaultPrefill(false);
    } else if (draftMode === 'note') {
      setNoteDraft('');
      setNotePreviewMode(false);
      setDraftLinks([]);
      setInput('');
      setIsDefaultPrefill(false);
      setTimeout(() => noteTextareaRef.current?.focus(), 30);
    } else {
      setDraftLinks([]);
      setNotePreviewMode(false);
      if (draftImageDataUrl) {
        setSelectedPromptId('formula_snip');
        setInput(DEFAULT_FORMULA_SNIP_PROMPT);
        setIsDefaultPrefill(true);
      } else {
        const first = quickPrompts[0];
        if (first) {
          setSelectedPromptId(first.id);
          setInput(first.prompt);
          setIsDefaultPrefill(true);
        } else {
          setSelectedPromptId('custom');
          setInput('');
          setIsDefaultPrefill(false);
        }
      }
    }
    setAddLinkMode('none');
  }, [paragraph?.id, draftSelection, draftImageDataUrl, draftMode, activeThreadId]);

  // Accept incoming paragraph citation from SplitReaderPane ("引用到笔记")
  useEffect(() => {
    if (!pendingExternalLink) return;
    const nextLinks = [...(activeThread?.links || draftLinks), pendingExternalLink];
    setDraftLinks(nextLinks);
    if (activeThread) {
      void api
        .updateThread(activeThread.id, { links: nextLinks })
        .then(() => onThreadsChanged())
        .catch(() => {});
    }
    onNotify(`已挂接跨书引用：${pendingExternalLink.title}`);
    onClearPendingLink();
  }, [pendingExternalLink]);

  // Load chapters/paragraphs when user opens "+ 跨书/跨章引用" picker
  useEffect(() => {
    if (addLinkMode !== 'book_ref') return;
    const initialId = refBookId || books.find((b) => b.id !== bookId)?.id || bookId;
    if (!initialId) return;
    if (!refBookId) setRefBookId(initialId);
    void (async () => {
      const chaps = await api.getChapters(initialId);
      setRefChapters(chaps);
      const ci = Math.min(refChapterIdx, Math.max(chaps.length - 1, 0));
      setRefChapterIdx(ci);
      if (chaps.length > 0) {
        const paras = await api.getChapterParagraphs(initialId, ci);
        setRefParagraphs(paras);
        setRefParaIdx(0);
      } else {
        setRefParagraphs([]);
      }
    })();
  }, [addLinkMode, refBookId]);

  const handleRefChapterChange = async (ci: number) => {
    setRefChapterIdx(ci);
    if (!refBookId) return;
    const paras = await api.getChapterParagraphs(refBookId, ci);
    setRefParagraphs(paras);
    setRefParaIdx(0);
  };

  const persistLinks = async (nextLinks: AnnotationLink[]) => {
    setDraftLinks(nextLinks);
    if (activeThread) {
      await api.updateThread(activeThread.id, { links: nextLinks });
      await onThreadsChanged();
    }
  };

  const handleAddUrlLink = async () => {
    let url = linkUrl.trim();
    if (!url) return;
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    const item: AnnotationLink = {
      id: `url-${Date.now()}`,
      kind: 'url',
      title: linkTitle.trim() || url.replace(/^https?:\/\//i, '').slice(0, 40),
      url,
    };
    await persistLinks([...draftLinks, item]);
    setLinkTitle('');
    setLinkUrl('');
    setAddLinkMode('none');
  };

  const handleAddBookRefLink = async () => {
    const b = books.find((x) => x.id === refBookId);
    const ch = refChapters[refChapterIdx];
    const pa = refParagraphs[refParaIdx];
    if (!b || !pa) return;
    const item: AnnotationLink = {
      id: `ref-${Date.now()}`,
      kind: 'book_ref',
      title: linkTitle.trim() || `${b.title} · ${ch?.title || `第 ${refChapterIdx + 1} 章`}`,
      bookId: b.id,
      bookTitle: b.title,
      chapterIndex: refChapterIdx,
      chapterTitle: ch?.title || `第 ${refChapterIdx + 1} 章`,
      paraIndex: pa.paraIndex,
      excerpt: pa.text.slice(0, 140),
    };
    await persistLinks([...draftLinks, item]);
    setLinkTitle('');
    setAddLinkMode('none');
  };

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeThread?.messages.length, streamText]);

  const fetchOriginalCandidates = async (overrideTargetChap?: string) => {
    if (!paragraph) return;
    setAlignLoading(true);
    setError(null);
    const chapStr = overrideTargetChap !== undefined ? overrideTargetChap : pinnedTargetChapter;
    const chapNum = chapStr !== '' ? Number(chapStr) : null;
    try {
      const res = await api.alignOriginal(
        bookId,
        paragraph.id,
        draftSelection || paragraph.text,
        chapNum
      );
      setCandidates(res.candidates);
      if (res.targetChapters?.length) setTargetChapters(res.targetChapters);
      if (res.candidates.length > 0) {
        const top = res.candidates[0];
        setSelectedOriginal(`[${top.chapterTitle}] ${top.text}`);
      } else {
        setSelectedOriginal(null);
      }
    } catch (e: any) {
      setError(e.message || '原著匹配失败');
    } finally {
      setAlignLoading(false);
    }
  };

  const handleSaveNote = async () => {
    if ((!paragraph && !draftPdfRect) || (!noteDraft.trim() && draftLinks.length === 0 && !draftImageDataUrl) || noteSaving) return;
    setNoteSaving(true);
    setError(null);
    try {
      if (activeThread) {
        await api.updateThread(activeThread.id, { noteContent: noteDraft.trim(), links: draftLinks });
      } else {
        const created = await api.createThread({
          bookId,
          paragraphId: paragraph?.id ?? 0,
          selectedText:
            draftSelection ||
            (draftPdfRect ? `第 ${draftPdfRect.page} 页公式/图示框选` : paragraph?.text || ''),
          selectionStart: draftRange.start,
          selectionEnd: draftRange.end,
          spans: draftSpans.length > 0 ? draftSpans : null,
          links: draftLinks.length > 0 ? draftLinks : null,
          imageDataUrl: draftImageDataUrl || null,
          pdfRect: draftPdfRect || null,
          intentTag: 'note',
          kind: 'note',
          noteContent: noteDraft.trim(),
        });
        onSelectThread(created.id);
      }
      await onThreadsChanged();
      if (noteDraft.trim()) setNotePreviewMode(true);
      setNoteSavedFlash(true);
      setTimeout(() => setNoteSavedFlash(false), 1500);
    } catch (e: any) {
      setError(e.message || '保存笔记失败');
    } finally {
      setNoteSaving(false);
    }
  };

  const handleSendAi = async (overridePrompt?: string) => {
    const fallbackPrompt =
      selectedPromptId === 'formula_snip'
        ? DEFAULT_FORMULA_SNIP_PROMPT
        : activeQuickPrompt?.prompt || '';
    const rawPrompt =
      overridePrompt !== undefined
        ? overridePrompt
        : isDefaultPrefill
          ? fallbackPrompt || input
          : input;
    const prompt = rawPrompt.trim();
    if (!prompt || (!paragraph && !draftPdfRect && !activeThread) || streaming) return;

    setError(null);
    setStreaming(true);
    setStreamText('');

    const ac = new AbortController();
    abortRef.current = ac;

    try {
      let threadId = activeThreadId;
      if (!threadId) {
        const intentTag: IntentTag =
          selectedPromptId === 'formula_snip'
            ? 'explain'
            : activeQuickPrompt?.intentTag || 'custom';
        const created = await api.createThread({
          bookId,
          paragraphId: paragraph?.id ?? 0,
          selectedText:
            draftSelection ||
            (draftPdfRect ? `第 ${draftPdfRect.page} 页公式/图示框选` : paragraph?.text || ''),
          selectionStart: draftRange.start,
          selectionEnd: draftRange.end,
          spans: draftSpans.length > 0 ? draftSpans : null,
          links: draftLinks.length > 0 ? draftLinks : null,
          imageDataUrl: draftImageDataUrl || null,
          pdfRect: draftPdfRect || null,
          intentTag,
          kind: 'ai',
          originalExcerpt: selectedOriginal,
        });
        threadId = created.id;
        onSelectThread(threadId);
        await onThreadsChanged();
      }
      setInput('');
      setIsDefaultPrefill(false);
      await api.streamThreadChat({
        threadId,
        prompt,
        providerId: activeProviderId || undefined,
        model: currentModel.trim() || undefined,
        signal: ac.signal,
        onDelta: (d) => setStreamText((prev) => prev + d),
        onDone: async () => {
          setStreamText('');
          await onThreadsChanged();
        },
      });
    } catch (e: any) {
      if (!ac.signal.aborted) {
        setError(e.message || 'AI 对话出错');
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
      await onThreadsChanged();
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
    setStreaming(false);
  };

  const handleDeleteThread = async (id: string) => {
    await api.deleteThread(id);
    if (activeThreadId === id) onSelectThread(null);
    await onThreadsChanged();
  };

  const handleAddQuickPrompt = async () => {
    if (!newLabel.trim() || !newPromptText.trim()) return;
    const item: QuickPromptItem = {
      id: `custom-${Date.now()}`,
      label: newLabel.trim(),
      intentTag: newLabel.trim(),
      prompt: newPromptText.trim(),
      autoAlignOriginal: newAutoAlign,
    };
    const next = [...quickPrompts, item];
    const saved = await api.saveQuickPrompts(next);
    setQuickPrompts(saved);
    setNewLabel('');
    setNewPromptText('');
    setNewAutoAlign(false);
  };

  const handleDeleteQuickPrompt = async (id: string) => {
    const next = quickPrompts.filter((q) => q.id !== id);
    const saved = await api.saveQuickPrompts(next);
    setQuickPrompts(saved);
    if (selectedPromptId === id) {
      setSelectedPromptId(saved[0]?.id || 'custom');
    }
  };

  const handleResetQuickPrompts = async () => {
    const saved = await api.saveQuickPrompts(FALLBACK_QUICK_PROMPTS);
    setQuickPrompts(saved);
    setSelectedPromptId(saved[0].id);
  };

  if (!paragraph && !draftPdfRect && !activeThread) return null;

  const canSendAi = Boolean(
    (isDefaultPrefill
      ? (selectedPromptId === 'formula_snip' ? DEFAULT_FORMULA_SNIP_PROMPT : activeQuickPrompt?.prompt) || input
      : input
    ).trim()
  );

  return (
    <aside
      className="flex flex-col h-full shrink-0 overflow-hidden"
      style={{
        width: `${width}px`,
        minWidth: '320px',
        maxWidth: '75vw',
        backgroundColor: 'var(--bg-surface)',
      }}
    >
      {/* Header */}
      <div
        className="flex items-center justify-between px-4 py-2.5 border-b shrink-0"
        style={{ borderColor: 'var(--border-color)' }}
      >
        <div className="flex items-center gap-2 min-w-0">
          {currentKind === 'note' ? (
            <NotebookPen className="w-4 h-4 shrink-0" style={{ color: '#c98a2e' }} />
          ) : (
            <Sparkles className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
          )}
          <span className="font-semibold text-sm truncate">
            {currentKind === 'note' ? '段内笔记' : 'AI 提问'} ·{' '}
            {(() => {
              if (displayedPdfRect) {
                return `第 ${displayedPdfRect.page} 页框选`;
              }
              const spans = activeThread?.spans || draftSpans;
              if (spans && spans.length > 1) {
                const firstIdx = spans[0].paraIndex + 1;
                const lastIdx = spans[spans.length - 1].paraIndex + 1;
                return `第 ${firstIdx}–${lastIdx} 段`;
              }
              return `第 ${(paragraph?.paraIndex ?? activeThread?.paraIndex ?? 0) + 1} 段`;
            })()}
          </span>
          <span
            className="text-xs px-1.5 py-0.5 rounded-full shrink-0"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
          >
            {threads.length} 条
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {activeThread && (
            <>
              <button
                onClick={() => {
                  onSelectThread(null);
                  onDraftModeChange('note');
                }}
                className="text-xs px-2 py-1 rounded hover:opacity-80 flex items-center gap-1 cursor-pointer"
                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
                title="在该段新建笔记"
              >
                <NotebookPen className="w-3 h-3" />
                新笔记
              </button>
              <button
                onClick={() => {
                  onSelectThread(null);
                  onDraftModeChange('ai');
                }}
                className="text-xs px-2 py-1 rounded hover:opacity-80 flex items-center gap-1 cursor-pointer"
                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
                title="在该段新建 AI 提问"
              >
                <MessageSquarePlus className="w-3 h-3" />
                新提问
              </button>
            </>
          )}
          <button
            onClick={onClose}
            className="p-1.5 rounded hover:opacity-75 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
            title="收纳侧边栏"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Mode Switcher when creating a new record */}
      {!activeThread && (
        <div
          className="flex items-center gap-1 px-4 py-2 border-b text-xs shrink-0"
          style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-page)' }}
        >
          <button
            onClick={() => onDraftModeChange('note')}
            className="flex-1 py-1.5 rounded-lg font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            style={{
              backgroundColor: draftMode === 'note' ? '#c98a2e' : 'transparent',
              color: draftMode === 'note' ? '#fff' : 'var(--text-muted)',
            }}
          >
            <NotebookPen className="w-3.5 h-3.5" />
            记笔记（纯本地）
          </button>
          <button
            onClick={() => onDraftModeChange('ai')}
            className="flex-1 py-1.5 rounded-lg font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            style={{
              backgroundColor: draftMode === 'ai' ? 'var(--accent)' : 'transparent',
              color: draftMode === 'ai' ? '#fff' : 'var(--text-muted)',
            }}
          >
            <Sparkles className="w-3.5 h-3.5" />
            向 AI 提问
          </button>
        </div>
      )}

      {/* Existing threads/notes switcher for this paragraph */}
      {threads.length > 0 && (
        <div
          className="flex items-center gap-1.5 px-4 py-2 overflow-x-auto border-b text-xs shrink-0"
          style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-page)' }}
        >
          {threads.map((t, idx) => {
            const isActive = t.id === activeThreadId;
            const isNote = t.kind === 'note';
            const activeBg = isNote ? '#c98a2e' : 'var(--accent)';
            return (
              <div
                key={t.id}
                onClick={() => onSelectThread(t.id)}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-full cursor-pointer shrink-0 border transition-colors"
                style={{
                  backgroundColor: isActive ? activeBg : 'var(--bg-surface)',
                  color: isActive ? '#fff' : 'var(--text-main)',
                  borderColor: isActive ? activeBg : 'var(--border-color)',
                }}
              >
                {isNote ? <NotebookPen className="w-3 h-3" /> : <Sparkles className="w-3 h-3" />}
                <span>
                  #{idx + 1} {isNote ? '笔记' : getIntentLabel(t.intentTag, quickPrompts)}
                </span>
                {t.messages.length > 0 && <span className="opacity-75">({t.messages.length})</span>}
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleDeleteThread(t.id);
                  }}
                  className="hover:opacity-100 opacity-65 ml-0.5 cursor-pointer"
                  title="删除此记录"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Selected quote + Formula/Region Image Snip + Original excerpt */}
      <div
        className="px-4 py-3 border-b text-xs space-y-2 max-h-64 overflow-y-auto shrink-0"
        style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-page)' }}
      >
        {displayedImage && (
          <div
            className="rounded-lg border overflow-hidden"
            style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-surface)' }}
          >
            <div
              className="flex items-center justify-between px-2.5 py-1 border-b text-[11px]"
              style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
            >
              <span className="inline-flex items-center gap-1 font-medium" style={{ color: 'var(--accent)' }}>
                <ImageIcon className="w-3 h-3" />
                {displayedPdfRect ? `PDF 第 ${displayedPdfRect.page} 页公式/图示框选` : '已附图像截图'}
              </span>
              <div className="flex items-center gap-2">
                {displayedPdfRect && onJumpToPdfRect && (
                  <button
                    type="button"
                    onClick={() => onJumpToPdfRect(displayedPdfRect)}
                    className="hover:underline cursor-pointer"
                    style={{ color: 'var(--accent)' }}
                  >
                    定位该页
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setLightboxImage(displayedImage)}
                  className="inline-flex items-center gap-0.5 hover:opacity-100 opacity-75 cursor-pointer"
                  title="查看大图"
                >
                  <Maximize2 className="w-3 h-3" />
                  放大
                </button>
              </div>
            </div>
            <div
              onClick={() => setLightboxImage(displayedImage)}
              className="p-2 flex items-center justify-center cursor-zoom-in bg-white/95"
            >
              <img
                src={displayedImage}
                alt="框选公式截图"
                className="max-h-36 max-w-full object-contain rounded"
              />
            </div>
          </div>
        )}

        {(() => {
          const quoteText = activeThread
            ? activeThread.selectedText
            : draftSelection || (displayedPdfRect ? `第 ${displayedPdfRect.page} 页公式/区域框选` : paragraph?.text || '');
          if (!quoteText) return null;
          return (
            <div
              className="pl-2.5 border-l-2 leading-relaxed reading-serif text-[13px] reading-math"
              style={{
                borderColor: currentKind === 'note' ? '#c98a2e' : 'var(--accent)',
                color: 'var(--text-main)',
              }}
            >
              {hasMathSyntax(quoteText) ? (
                <span dangerouslySetInnerHTML={{ __html: renderPlainTextWithMath(quoteText) }} />
              ) : (
                quoteText
              )}
            </div>
          );
        })()}

        {/* Original book alignment bar (chapter-aware) */}
        {!activeThread && draftMode === 'ai' && hasPairedBook && (
          <div className="pt-1 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span style={{ color: 'var(--text-muted)' }}>原著对照片段</span>
              <div className="flex items-center gap-1.5">
                {targetChapters.length > 0 && (
                  <select
                    value={pinnedTargetChapter}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPinnedTargetChapter(val);
                      void fetchOriginalCandidates(val);
                    }}
                    className="h-6 px-1.5 rounded border text-[11px] max-w-[130px] truncate outline-none"
                    style={{
                      borderColor: 'var(--border-color)',
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-main)',
                    }}
                    title="指定原著目标章节（自动匹配默认防序言偏移）"
                  >
                    <option value="">自动对齐章节</option>
                    {targetChapters.map((c) => (
                      <option key={c.chapterIndex} value={String(c.chapterIndex)}>
                        {c.title}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  onClick={() => void fetchOriginalCandidates()}
                  disabled={alignLoading}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded cursor-pointer shrink-0"
                  style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                >
                  {alignLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <Languages className="w-3 h-3" />}
                  {candidates.length > 0 ? '重新匹配' : '匹配原著'}
                </button>
              </div>
            </div>
            {candidates.length > 0 && (
              <div className="space-y-1">
                {candidates.map((c) => {
                  const val = `[${c.chapterTitle}] ${c.text}`;
                  const chosen = selectedOriginal === val;
                  const expanded = expandedCandidateId === c.paragraphId;
                  return (
                    <div
                      key={c.paragraphId}
                      onClick={() => setSelectedOriginal(chosen ? null : val)}
                      className="p-2 rounded border cursor-pointer leading-snug"
                      style={{
                        borderColor: chosen ? 'var(--accent)' : 'var(--border-color)',
                        backgroundColor: chosen ? 'var(--accent-soft)' : 'var(--bg-surface)',
                      }}
                    >
                      <div className="flex justify-between items-center text-[11px] mb-0.5" style={{ color: 'var(--text-muted)' }}>
                        <span className="truncate max-w-[65%]">{c.chapterTitle}</span>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedCandidateId(expanded ? null : c.paragraphId);
                            }}
                            className="underline cursor-pointer"
                            style={{ color: 'var(--accent)' }}
                          >
                            {expanded ? '收起' : '看邻段'}
                          </button>
                          <span>匹配度 {Math.round(c.score * 100)}%</span>
                        </div>
                      </div>
                      {expanded && c.contextBefore && (
                        <div className="text-[11px] opacity-65 mb-1 pb-1 border-b" style={{ borderColor: 'var(--border-color)' }}>
                          {c.contextBefore}
                        </div>
                      )}
                      <div className={expanded ? '' : 'line-clamp-3'}>{c.text}</div>
                      {expanded && c.contextAfter && (
                        <div className="text-[11px] opacity-65 mt-1 pt-1 border-t" style={{ borderColor: 'var(--border-color)' }}>
                          {c.contextAfter}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {activeThread?.originalExcerpt && (
          <div
            className="p-2 rounded border text-[12px] leading-relaxed"
            style={{
              borderColor: 'var(--border-color)',
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--text-muted)',
            }}
          >
            <div className="font-medium mb-0.5" style={{ color: 'var(--accent)' }}>
              已附原著原文：
            </div>
            {activeThread.originalExcerpt}
          </div>
        )}
      </div>

      {/* Body Area: Note Editor AND/OR Quick Prompts + AI Conversation */}
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
        {/* Local Note Editor with Markdown Preview & Clickable Links */}
        {(currentKind === 'note' || (activeThread && activeThread.noteContent.trim())) && (
          <div
            className="rounded-xl border p-3 space-y-2"
            style={{ backgroundColor: 'var(--bg-page)', borderColor: '#c98a2e66' }}
          >
            <div className="flex items-center justify-between text-xs gap-2">
              <span className="font-medium flex items-center gap-1.5" style={{ color: '#c98a2e' }}>
                <NotebookPen className="w-3.5 h-3.5" />
                我的笔记（支持 Markdown 与外链）
              </span>
              <div className="flex items-center gap-1.5">
                {noteDraft.trim() && (
                  <button
                    type="button"
                    onClick={() => setNotePreviewMode((v) => !v)}
                    className="px-2 py-1 rounded-lg text-[11px] border inline-flex items-center gap-1 cursor-pointer"
                    style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
                  >
                    {notePreviewMode ? <Pencil className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    {notePreviewMode ? '编辑' : '预览'}
                  </button>
                )}
                {!notePreviewMode && (
                  <button
                    onClick={() => void handleSaveNote()}
                    disabled={(!noteDraft.trim() && draftLinks.length === 0) || noteSaving}
                    className="px-2.5 py-1 rounded-lg text-[11px] text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    style={{ backgroundColor: '#c98a2e' }}
                  >
                    {noteSavedFlash ? <Check className="w-3 h-3" /> : <Save className="w-3 h-3" />}
                    {noteSavedFlash ? '已保存' : activeThread ? '更新笔记' : '保存笔记'}
                  </button>
                )}
              </div>
            </div>

            {notePreviewMode && noteDraft.trim() ? (
              <div
                className="md-body text-sm leading-relaxed"
                onClick={(e) => {
                  const anchor = (e.target as HTMLElement).closest('a');
                  if (anchor) {
                    const href = anchor.getAttribute('href');
                    if (href && /^https?:\/\//i.test(href)) {
                      e.preventDefault();
                      window.open(href, '_blank', 'noopener,noreferrer');
                    }
                  }
                }}
                dangerouslySetInnerHTML={{ __html: renderMarkdownWithMath(noteDraft) }}
              />
            ) : (
              <textarea
                ref={noteTextareaRef}
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void handleSaveNote();
                  }
                }}
                rows={activeThread && activeThread.messages.length > 0 ? 3 : 5}
                placeholder="写下你的批注与思考，支持 Markdown [学者解说](https://...)…（Ctrl+Enter 保存）"
                className="w-full bg-transparent outline-none text-sm leading-relaxed resize-y"
                style={{ color: 'var(--text-main)' }}
              />
            )}
          </div>
        )}

        {/* Expandable Hyperlinks & Cross-Book Citations Card */}
        <div
          className="rounded-xl border p-3 space-y-2 text-xs"
          style={{ backgroundColor: 'var(--bg-page)', borderColor: 'var(--border-color)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
              <Link2 className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              关联引用与超链接（{draftLinks.length}）
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setAddLinkMode(addLinkMode === 'book_ref' ? 'none' : 'book_ref')}
                className="px-2 py-0.5 rounded border text-[11px] inline-flex items-center gap-1 cursor-pointer"
                style={{
                  borderColor: addLinkMode === 'book_ref' ? 'var(--accent)' : 'var(--border-color)',
                  color: addLinkMode === 'book_ref' ? 'var(--accent)' : 'var(--text-main)',
                  backgroundColor: addLinkMode === 'book_ref' ? 'var(--accent-soft)' : 'var(--bg-surface)',
                }}
                title="链接到本书其他章节或书库中另一本原著/评注书的对应段落"
              >
                <BookOpen className="w-3 h-3" />
                + 跨书引用
              </button>
              <button
                type="button"
                onClick={() => setAddLinkMode(addLinkMode === 'url' ? 'none' : 'url')}
                className="px-2 py-0.5 rounded border text-[11px] inline-flex items-center gap-1 cursor-pointer"
                style={{
                  borderColor: addLinkMode === 'url' ? 'var(--accent)' : 'var(--border-color)',
                  color: addLinkMode === 'url' ? 'var(--accent)' : 'var(--text-main)',
                  backgroundColor: addLinkMode === 'url' ? 'var(--accent-soft)' : 'var(--bg-surface)',
                }}
                title="添加互联网学者解说或参考网页链接"
              >
                <Globe className="w-3 h-3" />
                + 网页
              </button>
            </div>
          </div>

          {/* Add URL form */}
          {addLinkMode === 'url' && (
            <div className="p-2.5 rounded-lg border space-y-1.5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}>
              <input
                value={linkTitle}
                onChange={(e) => setLinkTitle(e.target.value)}
                placeholder="链接标题（如：斯坦福哲学百科 - 异化词条）"
                className="w-full px-2 py-1 rounded border bg-transparent outline-none text-xs"
                style={{ borderColor: 'var(--border-color)' }}
              />
              <div className="flex gap-1.5">
                <input
                  value={linkUrl}
                  spellCheck={false}
                  onChange={(e) => setLinkUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleAddUrlLink();
                  }}
                  placeholder="https://..."
                  className="flex-1 min-w-0 px-2 py-1 rounded border bg-transparent outline-none text-xs font-mono"
                  style={{ borderColor: 'var(--border-color)' }}
                />
                <button
                  type="button"
                  onClick={() => void handleAddUrlLink()}
                  disabled={!linkUrl.trim()}
                  className="px-2.5 py-1 rounded text-white text-xs cursor-pointer disabled:opacity-40"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  添加
                </button>
              </div>
            </div>
          )}

          {/* Add Cross-Book / Cross-Chapter Reference form */}
          {addLinkMode === 'book_ref' && (
            <div className="p-2.5 rounded-lg border space-y-1.5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                也可直接在右侧分屏窗格中悬停任意段落点「引用到笔记」一键挂入
              </div>
              <select
                value={refBookId}
                onChange={(e) => {
                  setRefBookId(e.target.value);
                  setRefChapterIdx(0);
                }}
                className="w-full px-2 py-1 rounded border text-xs outline-none"
                style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-page)', color: 'var(--text-main)' }}
              >
                {books.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.title}
                  </option>
                ))}
              </select>
              <select
                value={refChapterIdx}
                onChange={(e) => void handleRefChapterChange(Number(e.target.value))}
                className="w-full px-2 py-1 rounded border text-xs outline-none"
                style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-page)', color: 'var(--text-main)' }}
              >
                {refChapters.map((c) => (
                  <option key={c.id} value={c.chapterIndex}>
                    {c.title}
                  </option>
                ))}
              </select>
              <select
                value={refParaIdx}
                onChange={(e) => setRefParaIdx(Number(e.target.value))}
                className="w-full px-2 py-1 rounded border text-xs outline-none"
                style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-page)', color: 'var(--text-main)' }}
              >
                {refParagraphs.map((p, idx) => (
                  <option key={p.id} value={idx}>
                    第 {p.paraIndex + 1} 段：{p.text.slice(0, 38)}
                    {p.text.length > 38 ? '…' : ''}
                  </option>
                ))}
              </select>
              <div className="flex gap-1.5">
                <input
                  value={linkTitle}
                  onChange={(e) => setLinkTitle(e.target.value)}
                  placeholder="自定义引用说明（可选）"
                  className="flex-1 min-w-0 px-2 py-1 rounded border bg-transparent outline-none text-xs"
                  style={{ borderColor: 'var(--border-color)' }}
                />
                <button
                  type="button"
                  onClick={() => void handleAddBookRefLink()}
                  disabled={refParagraphs.length === 0}
                  className="px-2.5 py-1 rounded text-white text-xs cursor-pointer disabled:opacity-40"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  挂接
                </button>
              </div>
            </div>
          )}

          {/* Rendered Hyperlink / Citation Cards */}
          {draftLinks.length === 0 && addLinkMode === 'none' ? (
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              暂无引用。可挂接网页解说，或跨书链接到评注书/原著对应段落（点击直接分屏对照打开）。
            </div>
          ) : (
            <div className="space-y-1.5">
              {draftLinks.map((lk) => {
                const isExpanded = expandedLinkId === lk.id;
                return (
                  <div
                    key={lk.id}
                    className="p-2 rounded-lg border space-y-1"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      {lk.kind === 'url' ? (
                        <button
                          type="button"
                          onClick={() => lk.url && window.open(lk.url, '_blank', 'noopener,noreferrer')}
                          className="flex-1 min-w-0 text-left inline-flex items-center gap-1.5 cursor-pointer hover:underline"
                          style={{ color: 'var(--accent)' }}
                          title={lk.url}
                        >
                          <Globe className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate font-medium">{lk.title}</span>
                          <ArrowUpRight className="w-3 h-3 shrink-0" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onOpenBookRef(lk, 'split')}
                          className="flex-1 min-w-0 text-left inline-flex items-center gap-1.5 cursor-pointer hover:underline"
                          style={{ color: 'var(--accent)' }}
                          title="点击在右侧分屏窗口精准打开此段对照"
                        >
                          <Columns2 className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate font-medium">
                            {lk.title}（§{(lk.paraIndex ?? 0) + 1}）
                          </span>
                        </button>
                      )}

                      <div className="flex items-center gap-0.5 shrink-0">
                        {lk.kind === 'book_ref' && (
                          <>
                            <button
                              type="button"
                              onClick={() => setExpandedLinkId(isExpanded ? null : lk.id)}
                              className="text-[10.5px] px-1.5 py-0.5 rounded cursor-pointer"
                              style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
                            >
                              {isExpanded ? '收起' : '摘录'}
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenBookRef(lk, 'main')}
                              className="p-1 opacity-70 hover:opacity-100 cursor-pointer"
                              title="在主阅读窗口跳转至此段"
                            >
                              <ArrowUpRight className="w-3 h-3" />
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => void persistLinks(draftLinks.filter((x) => x.id !== lk.id))}
                          className="p-1 opacity-55 hover:opacity-100 cursor-pointer"
                          title="移除此链接"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                    {lk.kind === 'book_ref' && isExpanded && lk.excerpt && (
                      <div
                        className="text-[11.5px] leading-relaxed pl-2 border-l-2 reading-serif"
                        style={{ borderColor: 'var(--accent)', color: 'var(--text-muted)' }}
                      >
                        {lk.excerpt}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Customizable Quick Replies (shown when creating AI question) */}
        {!activeThread && draftMode === 'ai' && !streaming && (
          <div className="space-y-2.5 pt-1">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                快捷提问（点击设为预设，未点输入栏直接发）：
              </span>
              <button
                type="button"
                onClick={() => setEditingPrompts((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded cursor-pointer"
                style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
              >
                <Pencil className="w-3 h-3" />
                {editingPrompts ? '完成' : '自定义'}
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {quickPrompts.map((qp) => {
                const isSelected = selectedPromptId === qp.id;
                return (
                  <div
                    key={qp.id}
                    className="inline-flex items-center rounded-full border text-xs overflow-hidden"
                    style={{
                      backgroundColor: isSelected ? 'var(--accent)' : 'var(--bg-page)',
                      color: isSelected ? '#fff' : 'var(--text-main)',
                      borderColor: isSelected ? 'var(--accent)' : 'var(--border-color)',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPromptId(qp.id);
                        setInput(qp.prompt);
                        setIsDefaultPrefill(true);
                        if (qp.autoAlignOriginal && hasPairedBook) {
                          void fetchOriginalCandidates();
                        }
                      }}
                      className="px-2.5 py-1 cursor-pointer"
                      title={qp.prompt}
                    >
                      {qp.label}
                    </button>
                    {editingPrompts && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteQuickPrompt(qp.id)}
                        className="pr-2 pl-0.5 py-1 opacity-75 hover:opacity-100 cursor-pointer"
                        title="删除此快捷提问"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                );
              })}

              <button
                type="button"
                onClick={() => {
                  setSelectedPromptId('custom');
                  setInput('');
                  setIsDefaultPrefill(false);
                  textareaRef.current?.focus();
                }}
                className="text-xs px-2.5 py-1 rounded-full border cursor-pointer"
                style={{
                  backgroundColor: selectedPromptId === 'custom' ? 'var(--accent)' : 'var(--bg-page)',
                  color: selectedPromptId === 'custom' ? '#fff' : 'var(--text-main)',
                  borderColor: selectedPromptId === 'custom' ? 'var(--accent)' : 'var(--border-color)',
                }}
              >
                自由提问
              </button>
            </div>

            {/* Inline editor to add / reset custom quick prompts */}
            {editingPrompts && (
              <div
                className="p-3 rounded-xl border space-y-2 text-xs"
                style={{ backgroundColor: 'var(--bg-page)', borderColor: 'var(--border-color)' }}
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium">新增快捷提问条目</span>
                  <button
                    type="button"
                    onClick={() => void handleResetQuickPrompts()}
                    className="inline-flex items-center gap-1 text-[11px] opacity-75 hover:opacity-100 cursor-pointer"
                    style={{ color: 'var(--accent)' }}
                  >
                    <RotateCcw className="w-3 h-3" />
                    恢复默认
                  </button>
                </div>
                <input
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder="标签名（如：批判反思 / 术语溯源）"
                  className="w-full px-2.5 py-1.5 rounded-lg border bg-transparent outline-none text-xs"
                  style={{ borderColor: 'var(--border-color)' }}
                />
                <textarea
                  value={newPromptText}
                  onChange={(e) => setNewPromptText(e.target.value)}
                  rows={2}
                  placeholder="点击该条目时默认发送给 AI 的提示词…"
                  className="w-full px-2.5 py-1.5 rounded-lg border bg-transparent outline-none text-xs resize-none"
                  style={{ borderColor: 'var(--border-color)' }}
                />
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-[11px] cursor-pointer" style={{ color: 'var(--text-muted)' }}>
                    <input
                      type="checkbox"
                      checked={newAutoAlign}
                      onChange={(e) => setNewAutoAlign(e.target.checked)}
                    />
                    自动匹配对照原著
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleAddQuickPrompt()}
                    disabled={!newLabel.trim() || !newPromptText.trim()}
                    className="px-2.5 py-1 rounded-lg text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    style={{ backgroundColor: 'var(--accent)' }}
                  >
                    <Plus className="w-3 h-3" />
                    添加
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* AI Conversation Messages */}
        {activeThread?.messages.map((m) => (
          <div
            key={m.id}
            className={`rounded-xl px-3.5 py-2.5 text-[13.5px] ${m.role === 'user' ? 'ml-6' : 'mr-2'}`}
            style={{
              backgroundColor: m.role === 'user' ? 'var(--accent-soft)' : 'var(--bg-page)',
              border: `1px solid ${m.role === 'user' ? 'transparent' : 'var(--border-color)'}`,
            }}
          >
            <div className="flex items-center justify-between gap-2 text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
              <span>{m.role === 'user' ? '我' : 'AI 陪读'}</span>
              {m.role === 'assistant' && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={async () => {
                      const prev = (activeThread.noteContent || '').trim();
                      const nextNote = prev ? `${prev}\n\n---\n${m.content}` : m.content;
                      await api.updateThread(activeThread.id, { noteContent: nextNote });
                      setNoteDraft(nextNote);
                      await onThreadsChanged();
                      onNotify('已将 AI 回复存为本段笔记');
                    }}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:opacity-100 opacity-75 cursor-pointer"
                    style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
                    title="将这条 AI 回答保存/追加为本段本地笔记"
                  >
                    <BookmarkPlus className="w-3 h-3" style={{ color: '#c98a2e' }} />
                    存为笔记
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const excerpt = activeThread.selectedText.slice(0, 22).replace(/\s+/g, ' ');
                      await api.createMemory({
                        title: `《${bookTitle}》${excerpt}${activeThread.selectedText.length > 22 ? '…' : ''}`,
                        content: m.content.slice(0, 800),
                        tags: [bookTitle, '陪读沉淀'],
                        enabled: true,
                      });
                      onNotify('已沉淀至全局读书记忆');
                    }}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:opacity-100 opacity-75 cursor-pointer"
                    style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-main)' }}
                    title="将这条精华洞察存入全局读书记忆"
                  >
                    <Brain className="w-3 h-3" style={{ color: 'var(--accent)' }} />
                    存记忆
                  </button>
                </div>
              )}
            </div>
            {m.role === 'assistant' ? (
              <div
                className="md-body"
                dangerouslySetInnerHTML={{ __html: renderMarkdownWithMath(m.content) }}
              />
            ) : hasMathSyntax(m.content) ? (
              <div
                className="leading-relaxed reading-math whitespace-pre-wrap"
                dangerouslySetInnerHTML={{ __html: renderPlainTextWithMath(m.content) }}
              />
            ) : (
              <div className="whitespace-pre-wrap leading-relaxed">{m.content}</div>
            )}
          </div>
        ))}

        {streaming && (
          <div
            className="rounded-xl px-3.5 py-2.5 text-[13.5px] mr-2 border"
            style={{ backgroundColor: 'var(--bg-page)', borderColor: 'var(--border-color)' }}
          >
            <div className="flex items-center gap-1.5 text-[11px] font-medium mb-1" style={{ color: 'var(--accent)' }}>
              <Loader2 className="w-3 h-3 animate-spin" />
              AI 正在思考并流式输出…
            </div>
            {streamText ? (
              <div
                className="md-body"
                dangerouslySetInnerHTML={{ __html: renderMarkdownWithMath(streamText) }}
              />
            ) : null}
          </div>
        )}

        {error && (
          <div className="p-2.5 rounded-lg text-xs border border-red-400/50 bg-red-500/10 text-red-600 dark:text-red-400">
            {error}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Bottom AI Composer with built-in ModelPicker & AI Settings Gear */}
      {(draftMode === 'ai' || Boolean(activeThread)) && (
        <div className="p-3 border-t shrink-0 space-y-2" style={{ borderColor: 'var(--border-color)' }}>
          <div
            className="rounded-xl border p-2 space-y-1.5"
            style={{ backgroundColor: 'var(--bg-page)', borderColor: 'var(--border-color)' }}
          >
            <textarea
              ref={textareaRef}
              value={input}
              onFocus={() => {
                if (isDefaultPrefill) {
                  setInput('');
                  setIsDefaultPrefill(false);
                }
              }}
              onChange={(e) => {
                setIsDefaultPrefill(false);
                setInput(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSendAi();
                }
              }}
              rows={2}
              placeholder={
                activeThread
                  ? activeThread.kind === 'note' && activeThread.messages.length === 0
                    ? '也可以就此段笔记直接向 AI 提问… (Enter 发送)'
                    : '继续追问这一段… (Enter 发送，Shift+Enter 换行)'
                  : '输入你想问这段的问题…（未点击输入栏直接点发送将使用预设提问）'
              }
              className="w-full bg-transparent resize-none outline-none text-sm leading-relaxed"
              style={{ color: isDefaultPrefill ? 'var(--text-muted)' : 'var(--text-main)' }}
            />

            {/* Inline bottom toolbar: Provider switcher + Model selector + Gear button + Send */}
            <div className="flex items-center justify-between gap-1.5 pt-1 border-t" style={{ borderColor: 'var(--border-color)' }}>
              <div className="flex items-center gap-1 min-w-0 flex-1">
                {providers.length > 0 && (
                  <select
                    value={activeProviderId}
                    onChange={(e) => onProviderChange(e.target.value)}
                    className="h-7 px-1.5 rounded-lg border text-[11px] max-w-[110px] truncate outline-none shrink-0 cursor-pointer"
                    style={{
                      borderColor: 'var(--border-color)',
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-main)',
                    }}
                    title="快速切换 AI 提供商（可在右侧齿轮中新增 Gemini 等预设）"
                  >
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                )}
                <ModelPicker
                  value={currentModel}
                  models={availableModels}
                  loading={modelsLoading}
                  placement="up"
                  compact
                  onChange={onModelChange}
                  onSelect={onModelChange}
                  onRefresh={onRefreshModels}
                />
                <button
                  type="button"
                  onClick={onOpenAiSettings}
                  className="p-1.5 rounded-lg border hover:opacity-80 cursor-pointer shrink-0"
                  style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
                  title="管理 AI 提供商（添加 Gemini / DeepSeek / 自定义中转等）"
                >
                  <Settings className="w-3.5 h-3.5" />
                </button>
              </div>

              {streaming ? (
                <button
                  onClick={handleStop}
                  className="p-2 rounded-lg text-white cursor-pointer shrink-0"
                  style={{ backgroundColor: '#b91c1c' }}
                  title="停止生成"
                >
                  <Square className="w-3.5 h-3.5" />
                </button>
              ) : (
                <button
                  onClick={() => void handleSendAi()}
                  disabled={!canSendAi}
                  className="px-3 py-1.5 rounded-lg text-xs text-white inline-flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-40"
                  style={{ backgroundColor: 'var(--accent)' }}
                  title={isDefaultPrefill ? '直接发送预设提问' : '发送'}
                >
                  <Send className="w-3.5 h-3.5" />
                  发送
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Lightbox modal for inspecting cropped formula image */}
      {lightboxImage && (
        <div
          onClick={() => setLightboxImage(null)}
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-6 cursor-zoom-out"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-[90vw] max-h-[85vh] bg-white rounded-xl p-3 shadow-2xl"
          >
            <button
              type="button"
              onClick={() => setLightboxImage(null)}
              className="absolute -top-3 -right-3 w-7 h-7 rounded-full bg-black/80 text-white flex items-center justify-center cursor-pointer"
              title="关闭"
            >
              <X className="w-4 h-4" />
            </button>
            <img
              src={lightboxImage}
              alt="放大公式截图"
              className="max-w-[85vw] max-h-[78vh] object-contain rounded"
            />
          </div>
        </div>
      )}
    </aside>
  );
};
