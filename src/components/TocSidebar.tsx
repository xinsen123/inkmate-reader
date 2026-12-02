import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookA,
  ChevronDown,
  ChevronRight,
  Columns2,
  Crosshair,
  FolderMinus,
  ListTree,
  Loader2,
  PanelLeftClose,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { ChapterSection, ChapterSummary, FullTextHit, GlossaryTerm } from '../../shared/types';
import { api } from '../api';

export type LeftSidebarTab = 'toc' | 'search' | 'glossary';

interface ChapterTreeNode {
  chapter: ChapterSummary;
  children: ChapterSummary[];
}

interface TocGroup {
  id: string;
  label: string;
  nodes: ChapterTreeNode[];
}

const FRONT_RE =
  /(?:序言|序|前言|导言|导论|译者序|出版说明|说明|目次|目录|版权|献词|preface|foreword|introduction|vorwort)/i;
const PART_RE =
  /^(?:第[零一二三四五六七八九十百0-9]+[卷部编篇]|part\s+[0-9ivxlcdm]+|book\s+[0-9ivxlcdm]+)/i;
const MAJOR_CHAPTER_RE =
  /^(?:第[零一二三四五六七八九十百0-9]+[章节回]|chapter\s+[0-9ivxlcdm]+|[一二三四五六七八九十]+[、.．\s]|[IVXLC]+\s*[.、:\-–—])/i;
const SUB_CHAPTER_RE =
  /^(?:[0-9]{1,2}\s*[.．、）)]\s*\S|[0-9]+\.[0-9]+|[（(][一二三四五六七八九十0-9]+[）)]|第[零一二三四五六七八九十0-9]+节)/;

function nestSubChapters(list: ChapterSummary[]): ChapterTreeNode[] {
  const nodes: ChapterTreeNode[] = [];
  let lastMajor: ChapterTreeNode | null = null;
  const hasMajor = list.some((c) => MAJOR_CHAPTER_RE.test(c.title.trim()));

  for (const c of list) {
    const title = c.title.trim();
    const isMajor = MAJOR_CHAPTER_RE.test(title);
    const isSub = SUB_CHAPTER_RE.test(title) && !isMajor;

    if (hasMajor && isSub && lastMajor) {
      lastMajor.children.push(c);
    } else {
      const node: ChapterTreeNode = { chapter: c, children: [] };
      nodes.push(node);
      if (isMajor) {
        lastMajor = node;
      } else {
        lastMajor = null;
      }
    }
  }
  return nodes;
}

function buildTocGroups(chapters: ChapterSummary[], bookTitle: string): { grouped: boolean; groups: TocGroup[] } {
  if (chapters.length === 0) return { grouped: false, groups: [] };

  // Case 1: Explicit Part / Book dividers
  if (chapters.some((c) => PART_RE.test(c.title.trim()))) {
    const rawGroups: Array<{ id: string; label: string; chapters: ChapterSummary[] }> = [];
    let current = { id: 'group-intro', label: '序言与前置', chapters: [] as ChapterSummary[] };
    for (const c of chapters) {
      if (PART_RE.test(c.title.trim())) {
        if (current.chapters.length > 0) rawGroups.push(current);
        current = { id: `part-${c.chapterIndex}`, label: c.title, chapters: [c] };
      } else {
        current.chapters.push(c);
      }
    }
    if (current.chapters.length > 0) rawGroups.push(current);
    if (rawGroups.length > 1) {
      return {
        grouped: true,
        groups: rawGroups.map((g) => ({
          id: g.id,
          label: `${g.label}（${g.chapters.length}）`,
          nodes: nestSubChapters(g.chapters),
        })),
      };
    }
  }

  // Case 2: Group leading cover + prefaces separately from main chapters
  // Important: cover chapter (index 0 matching bookTitle or very few paragraphs) must NOT break preface detection!
  const frontChapters: ChapterSummary[] = [];
  const bodyChapters: ChapterSummary[] = [];
  let reachedBody = false;

  for (let i = 0; i < chapters.length; i++) {
    const c = chapters[i];
    const t = c.title.trim();
    const isCoverLike =
      i === 0 &&
      !MAJOR_CHAPTER_RE.test(t) &&
      (t === bookTitle.trim() || c.paragraphCount <= 3 || (chapters[1] && FRONT_RE.test(chapters[1].title.trim())));
    if (!reachedBody && (FRONT_RE.test(t) || isCoverLike)) {
      frontChapters.push(c);
    } else {
      reachedBody = true;
      bodyChapters.push(c);
    }
  }

  if (frontChapters.length >= 2 && bodyChapters.length >= 1) {
    return {
      grouped: true,
      groups: [
        {
          id: 'group-front',
          label: `序言与导读（${frontChapters.length}）`,
          nodes: nestSubChapters(frontChapters),
        },
        {
          id: 'group-body',
          label: `正文章节（${bodyChapters.length}）`,
          nodes: nestSubChapters(bodyChapters),
        },
      ],
    };
  }

  return {
    grouped: false,
    groups: [{ id: 'group-all', label: '全部章节', nodes: nestSubChapters(chapters) }],
  };
}

function highlightQueryParts(text: string, q: string): Array<{ text: string; hit: boolean }> {
  const terms = q
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (terms.length === 0) return [{ text, hit: false }];
  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const re = new RegExp(`(${escaped})`, 'gi');
  const out: Array<{ text: string; hit: boolean }> = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), hit: false });
    out.push({ text: m[0], hit: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), hit: false });
  return out;
}

interface TocSidebarProps {
  bookId: string;
  bookTitle: string;
  chapters: ChapterSummary[];
  chapterIndex: number;
  activeParaIndex: number;
  activeTab: LeftSidebarTab;
  onTabChange: (tab: LeftSidebarTab) => void;
  width: number;
  onSelectChapter: (chapterIndex: number, targetParaIndex?: number) => void;
  onOpenInSplit: (chapterIndex: number, targetParaIndex?: number) => void;
  onCollapse: () => void;
}

export const TocSidebar: React.FC<TocSidebarProps> = ({
  bookId,
  bookTitle,
  chapters,
  chapterIndex,
  activeParaIndex,
  activeTab,
  onTabChange,
  width,
  onSelectChapter,
  onOpenInSplit,
  onCollapse,
}) => {
  const { grouped, groups } = useMemo(() => buildTocGroups(chapters, bookTitle), [chapters, bookTitle]);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [expandedChapters, setExpandedChapters] = useState<Set<number>>(new Set());
  const activeItemRef = useRef<HTMLButtonElement | null>(null);

  // Full-text search states
  const [searchQ, setSearchQ] = useState('');
  const [searchHits, setSearchHits] = useState<FullTextHit[]>([]);
  const [searching, setSearching] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Per-book Glossary states
  const [terms, setTerms] = useState<GlossaryTerm[]>([]);
  const [sourceTerm, setSourceTerm] = useState('');
  const [targetTerm, setTargetTerm] = useState('');
  const [termNote, setTermNote] = useState('');

  // Auto-expand groups & parent chapter whenever current chapter changes
  useEffect(() => {
    const activeGroup = groups.find((g) =>
      g.nodes.some(
        (n) => n.chapter.chapterIndex === chapterIndex || n.children.some((ch) => ch.chapterIndex === chapterIndex)
      )
    );
    if (activeGroup) {
      setExpandedGroups((prev) => {
        if (prev.has(activeGroup.id)) return prev;
        return new Set(prev).add(activeGroup.id);
      });
      const parentNode = activeGroup.nodes.find(
        (n) => n.chapter.chapterIndex === chapterIndex || n.children.some((ch) => ch.chapterIndex === chapterIndex)
      );
      if (parentNode) {
        setExpandedChapters((prev) => {
          const next = new Set(prev);
          next.add(parentNode.chapter.chapterIndex);
          next.add(chapterIndex);
          return next;
        });
      }
    }
  }, [chapterIndex, groups]);

  useEffect(() => {
    if (activeTab === 'search') {
      setTimeout(() => searchInputRef.current?.focus(), 30);
    } else if (activeTab === 'glossary') {
      void api.listGlossary(bookId).then(setTerms).catch(() => {});
    }
  }, [activeTab, bookId]);

  useEffect(() => {
    if (activeTab !== 'search') return;
    const trimmed = searchQ.trim();
    if (!trimmed) {
      setSearchHits([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const list = await api.searchParagraphs(bookId, trimmed);
        setSearchHits(list);
      } finally {
        setSearching(false);
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [bookId, searchQ, activeTab]);

  const activeSectionParaIndex = useMemo(() => {
    const curChap = chapters.find((c) => c.chapterIndex === chapterIndex);
    const secs = curChap?.sections || [];
    let currentSec: ChapterSection | null = null;
    for (const s of secs) {
      if (s.paraIndex <= activeParaIndex) currentSec = s;
      else break;
    }
    return currentSec?.paraIndex ?? null;
  }, [chapters, chapterIndex, activeParaIndex]);

  const toggleGroup = (id: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleChapter = (ci: number) => {
    setExpandedChapters((prev) => {
      const next = new Set(prev);
      if (next.has(ci)) next.delete(ci);
      else next.add(ci);
      return next;
    });
  };

  const collapseAll = () => {
    setExpandedChapters(new Set());
    if (grouped) {
      setExpandedGroups(new Set());
    }
  };

  const locateCurrent = () => {
    const activeGroup = groups.find((g) =>
      g.nodes.some(
        (n) => n.chapter.chapterIndex === chapterIndex || n.children.some((ch) => ch.chapterIndex === chapterIndex)
      )
    );
    if (activeGroup) {
      setExpandedGroups((prev) => new Set(prev).add(activeGroup.id));
      const parentNode = activeGroup.nodes.find(
        (n) => n.chapter.chapterIndex === chapterIndex || n.children.some((ch) => ch.chapterIndex === chapterIndex)
      );
      if (parentNode) {
        setExpandedChapters((prev) => {
          const next = new Set(prev);
          next.add(parentNode.chapter.chapterIndex);
          next.add(chapterIndex);
          return next;
        });
      }
    }
    setTimeout(() => {
      activeItemRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 40);
  };

  const handleAddTerm = async () => {
    if (!sourceTerm.trim() || !targetTerm.trim()) return;
    await api.createGlossaryTerm(bookId, {
      sourceTerm: sourceTerm.trim(),
      targetTerm: targetTerm.trim(),
      note: termNote.trim(),
    });
    setSourceTerm('');
    setTargetTerm('');
    setTermNote('');
    setTerms(await api.listGlossary(bookId));
  };

  const renderChapterLeaf = (c: ChapterSummary, depth: number, childChapters: ChapterSummary[] = []) => {
    const isCurrentChap = c.chapterIndex === chapterIndex;
    const sections = c.sections || [];
    const hasChildren = childChapters.length > 0 || sections.length > 0;
    const isExpanded = expandedChapters.has(c.chapterIndex);
    const padLeft = depth === 0 ? 4 : depth === 1 ? 14 : 24;

    return (
      <div key={c.id} className="select-none">
        <div
          className="flex items-center gap-1 rounded-lg pr-1.5 transition-colors"
          style={{
            paddingLeft: `${padLeft}px`,
            backgroundColor:
              isCurrentChap && activeSectionParaIndex === null ? 'var(--accent-soft)' : 'transparent',
            color: isCurrentChap ? 'var(--accent)' : 'var(--text-main)',
          }}
        >
          {hasChildren ? (
            <button
              type="button"
              onClick={() => toggleChapter(c.chapterIndex)}
              className="p-1 rounded hover:opacity-80 cursor-pointer shrink-0"
              style={{ color: 'var(--text-muted)' }}
              title={isExpanded ? '折叠子级' : '展开子级'}
            >
              {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </button>
          ) : (
            <span className="w-5 shrink-0" />
          )}

          <button
            ref={isCurrentChap && activeSectionParaIndex === null ? activeItemRef : undefined}
            type="button"
            onClick={() => onSelectChapter(c.chapterIndex)}
            className="flex-1 text-left py-1.5 text-xs flex items-center justify-between gap-1.5 min-w-0 cursor-pointer"
            style={{ fontWeight: isCurrentChap ? 600 : 400 }}
            title={`${c.title}（${c.paragraphCount} 段）`}
          >
            <span className="truncate">{c.title}</span>
            <span className="flex items-center gap-1 shrink-0">
              {isCurrentChap && (
                <span
                  className="text-[10px] px-1 rounded font-mono opacity-85"
                  style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--accent)' }}
                >
                  §{activeParaIndex + 1}/{c.paragraphCount}
                </span>
              )}
              {c.threadCount > 0 && (
                <span
                  className="text-[10px] px-1.5 py-0.5 rounded-full"
                  style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--accent)' }}
                >
                  {c.threadCount}
                </span>
              )}
            </span>
          </button>
        </div>

        {hasChildren && isExpanded && (
          <div
            className="mt-0.5 mb-1 border-l space-y-0.5"
            style={{ marginLeft: `${padLeft + 11}px`, paddingLeft: '6px', borderColor: 'var(--border-color)' }}
          >
            {sections.map((sec) => {
              const isCurrentSec = isCurrentChap && activeSectionParaIndex === sec.paraIndex;
              return (
                <button
                  key={sec.paragraphId}
                  ref={isCurrentSec ? activeItemRef : undefined}
                  type="button"
                  onClick={() => onSelectChapter(c.chapterIndex, sec.paraIndex)}
                  className="w-full text-left px-2 py-1 rounded-md text-[11.5px] flex items-center justify-between gap-1.5 cursor-pointer transition-colors"
                  style={{
                    backgroundColor: isCurrentSec ? 'var(--accent-soft)' : 'transparent',
                    color: isCurrentSec ? 'var(--accent)' : 'var(--text-muted)',
                    fontWeight: isCurrentSec ? 600 : 400,
                  }}
                  title={sec.text}
                >
                  <span className="truncate">{sec.text}</span>
                  <span className="text-[10px] opacity-60 shrink-0 font-mono">p.{sec.paraIndex + 1}</span>
                </button>
              );
            })}
            {childChapters.map((sub) => renderChapterLeaf(sub, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside
      className="flex flex-col shrink-0 overflow-hidden select-none"
      style={{
        width: `${width}px`,
        minWidth: '190px',
        maxWidth: '480px',
        backgroundColor: 'var(--bg-surface)',
      }}
    >
      {/* VS Code style Activity Tabs */}
      <div
        className="px-2 py-1.5 border-b flex items-center justify-between gap-1 shrink-0"
        style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-page)' }}
      >
        <div className="flex items-center gap-0.5 text-xs">
          {(
            [
              { id: 'toc', label: '目录', icon: ListTree },
              { id: 'search', label: '搜索', icon: Search },
              { id: 'glossary', label: '术语', icon: BookA },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onTabChange(t.id)}
                className="px-2 py-1 rounded-md flex items-center gap-1 cursor-pointer transition-colors"
                style={{
                  backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                  color: active ? 'var(--accent)' : 'var(--text-muted)',
                  fontWeight: active ? 600 : 400,
                }}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-0.5 shrink-0" style={{ color: 'var(--text-muted)' }}>
          {activeTab === 'toc' && (
            <>
              <button
                type="button"
                onClick={locateCurrent}
                className="p-1 rounded hover:opacity-80 cursor-pointer"
                title="定位到当前阅读位置"
              >
                <Crosshair className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={collapseAll}
                className="p-1 rounded hover:opacity-80 cursor-pointer"
                title="折叠全部目录层级"
              >
                <FolderMinus className="w-3.5 h-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onCollapse}
            className="p-1 rounded hover:opacity-80 cursor-pointer"
            title="收纳左侧边栏"
          >
            <PanelLeftClose className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Tab 1: Multi-level Collapsible TOC */}
      {activeTab === 'toc' && (
        <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
          {grouped
            ? groups.map((g) => {
                const open = expandedGroups.has(g.id);
                const containsActive = g.nodes.some(
                  (n) =>
                    n.chapter.chapterIndex === chapterIndex ||
                    n.children.some((ch) => ch.chapterIndex === chapterIndex)
                );
                return (
                  <div key={g.id} className="mb-1">
                    <button
                      type="button"
                      onClick={() => toggleGroup(g.id)}
                      className="w-full flex items-center gap-1 px-1.5 py-1.5 rounded-lg text-[11.5px] font-semibold cursor-pointer transition-colors"
                      style={{
                        color: containsActive ? 'var(--accent)' : 'var(--text-muted)',
                      }}
                    >
                      {open ? (
                        <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span className="truncate">{g.label}</span>
                    </button>
                    {open && (
                      <div className="space-y-0.5">
                        {g.nodes.map((n) => renderChapterLeaf(n.chapter, 1, n.children))}
                      </div>
                    )}
                  </div>
                );
              })
            : groups[0]?.nodes.map((n) => renderChapterLeaf(n.chapter, 0, n.children))}
        </div>
      )}

      {/* Tab 2: Full-Text Search (with Split-Pane Open) */}
      {activeTab === 'search' && (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="p-2.5 border-b space-y-1.5" style={{ borderColor: 'var(--border-color)' }}>
            <div
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border"
              style={{ backgroundColor: 'var(--bg-page)', borderColor: 'var(--border-color)' }}
            >
              <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
              <input
                ref={searchInputRef}
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="全书正文检索（支持空格多词）…"
                className="flex-1 min-w-0 bg-transparent outline-none text-xs select-text"
              />
              {searchQ && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQ('');
                    setSearchHits([]);
                    searchInputRef.current?.focus();
                  }}
                  className="p-0.5 cursor-pointer opacity-70 hover:opacity-100"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <div className="text-[11px] flex items-center justify-between" style={{ color: 'var(--text-muted)' }}>
              <span>
                {searching ? '检索中…' : searchQ.trim() ? `命中 ${searchHits.length} 段` : '点击跳转，或点右侧图标分屏对照'}
              </span>
              {searching && <Loader2 className="w-3 h-3 animate-spin" />}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
            {!searching && searchQ.trim() && searchHits.length === 0 && (
              <div className="text-xs text-center py-8" style={{ color: 'var(--text-muted)' }}>
                未找到包含「{searchQ}」的段落
              </div>
            )}
            {searchHits.map((hit) => (
              <div
                key={hit.paragraphId}
                onClick={() => onSelectChapter(hit.chapterIndex, hit.paraIndex)}
                className="group p-2.5 rounded-xl border cursor-pointer hover:opacity-95 transition-opacity space-y-1"
                style={{ backgroundColor: 'var(--bg-page)', borderColor: 'var(--border-color)' }}
              >
                <div className="flex items-center justify-between gap-1 text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  <span className="truncate font-medium">
                    {hit.chapterTitle} · §{hit.paraIndex + 1}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenInSplit(hit.chapterIndex, hit.paraIndex);
                    }}
                    className="p-1 rounded hover:opacity-100 opacity-70 cursor-pointer shrink-0 inline-flex items-center gap-0.5"
                    style={{ color: 'var(--accent)', backgroundColor: 'var(--accent-soft)' }}
                    title="在右侧分屏窗口打开此段进行对比阅读"
                  >
                    <Columns2 className="w-3 h-3" />
                  </button>
                </div>
                <div className="text-xs leading-relaxed line-clamp-3 reading-serif">
                  {highlightQueryParts(hit.text, searchQ).map((part, i) =>
                    part.hit ? (
                      <mark
                        key={i}
                        className="rounded px-0.5"
                        style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)', fontWeight: 600 }}
                      >
                        {part.text}
                      </mark>
                    ) : (
                      <React.Fragment key={i}>{part.text}</React.Fragment>
                    )
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tab 3: Per-Book Core Glossary / Terminology */}
      {activeTab === 'glossary' && (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="p-2.5 border-b space-y-1.5" style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-page)' }}>
            <div className="text-[11px] leading-snug" style={{ color: 'var(--text-muted)' }}>
              本书专属术语/译名表，向 AI 提问时自动注入防译名漂移。
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <input
                value={sourceTerm}
                onChange={(e) => setSourceTerm(e.target.value)}
                placeholder="原词 (如 habitus)"
                spellCheck={false}
                className="px-2 py-1 rounded-lg border text-xs bg-transparent outline-none select-text"
                style={{ borderColor: 'var(--border-color)' }}
              />
              <input
                value={targetTerm}
                onChange={(e) => setTargetTerm(e.target.value)}
                placeholder="统一译名 (如 惯习)"
                className="px-2 py-1 rounded-lg border text-xs bg-transparent outline-none select-text"
                style={{ borderColor: 'var(--border-color)' }}
              />
            </div>
            <div className="flex gap-1.5">
              <input
                value={termNote}
                onChange={(e) => setTermNote(e.target.value)}
                placeholder="简注（可选）"
                className="flex-1 min-w-0 px-2 py-1 rounded-lg border text-xs bg-transparent outline-none select-text"
                style={{ borderColor: 'var(--border-color)' }}
              />
              <button
                type="button"
                onClick={() => void handleAddTerm()}
                disabled={!sourceTerm.trim() || !targetTerm.trim()}
                className="px-2.5 py-1 rounded-lg text-xs text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 shrink-0"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                <Plus className="w-3 h-3" />
                添加
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
            {terms.length === 0 ? (
              <div className="text-xs text-center py-8" style={{ color: 'var(--text-muted)' }}>
                暂无本书术语记录。遇到高频核心概念可随手记在这里。
              </div>
            ) : (
              terms.map((t) => (
                <div
                  key={t.id}
                  className="p-2.5 rounded-xl border flex items-start justify-between gap-2"
                  style={{ backgroundColor: 'var(--bg-page)', borderColor: 'var(--border-color)' }}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-medium break-all">
                      <span className="font-mono" style={{ color: 'var(--accent)' }}>
                        {t.sourceTerm}
                      </span>{' '}
                      → <span>{t.targetTerm}</span>
                    </div>
                    {t.note && (
                      <div className="text-[11px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                        {t.note}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await api.deleteGlossaryTerm(t.id);
                      setTerms(await api.listGlossary(bookId));
                    }}
                    className="p-1 opacity-60 hover:opacity-100 cursor-pointer shrink-0"
                    title="删除术语"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </aside>
  );
};
