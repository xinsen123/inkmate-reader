import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Columns2, Link2, X } from 'lucide-react';
import type { AnnotationLink, Book, ChapterSummary, Paragraph, TypographyConfig } from '../../shared/types';
import { api } from '../api';
import { hasMathSyntax, renderPlainTextWithMath } from '../utils/markdown';

interface SplitReaderPaneProps {
  books: Book[];
  bookId: string;
  chapterIndex: number;
  targetParaIndex: number | null;
  typography: TypographyConfig;
  widthPercent: number;
  canAttachLink?: boolean;
  onAttachParagraphLink?: (link: AnnotationLink) => void;
  onChangeBook: (bookId: string) => void;
  onChangeChapter: (chapterIndex: number) => void;
  onClose: () => void;
}

export const SplitReaderPane: React.FC<SplitReaderPaneProps> = ({
  books,
  bookId,
  chapterIndex,
  targetParaIndex,
  typography,
  widthPercent,
  canAttachLink = false,
  onAttachParagraphLink,
  onChangeBook,
  onChangeChapter,
  onClose,
}) => {
  const [chapters, setChapters] = useState<ChapterSummary[]>([]);
  const [paragraphs, setParagraphs] = useState<Paragraph[]>([]);
  const [flashId, setFlashId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);

  const curBook = books.find((b) => b.id === bookId) || null;

  useEffect(() => {
    if (!bookId) return;
    let cancelled = false;
    void (async () => {
      const chaps = await api.getChapters(bookId);
      if (!cancelled) setChapters(chaps);
    })();
    return () => {
      cancelled = true;
    };
  }, [bookId]);

  useEffect(() => {
    if (!bookId) return;
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const paras = await api.getChapterParagraphs(bookId, chapterIndex);
        if (cancelled) return;
        setParagraphs(paras);
        if (targetParaIndex !== null && targetParaIndex >= 0) {
          const hit = paras.find((p) => p.paraIndex === targetParaIndex) || paras[targetParaIndex];
          if (hit) {
            setTimeout(() => {
              document
                .getElementById(`split-para-${hit.id}`)
                ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              setFlashId(hit.id);
              setTimeout(() => setFlashId(null), 1600);
            }, 60);
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bookId, chapterIndex, targetParaIndex]);

  return (
    <section
      className="flex flex-col h-full overflow-hidden min-w-[280px]"
      style={{
        width: `${widthPercent}%`,
        backgroundColor: 'var(--bg-page)',
      }}
    >
      {/* Split Pane Top Bar */}
      <div
        className="px-3 py-1.5 border-b flex items-center justify-between gap-2 text-xs shrink-0 select-none"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <Columns2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
          <select
            value={bookId}
            onChange={(e) => onChangeBook(e.target.value)}
            className="h-6 px-1.5 rounded border text-xs w-[44%] min-w-[80px] truncate outline-none"
            style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-page)', color: 'var(--text-main)' }}
            title="选择对比阅读的书籍"
          >
            {books.map((b) => (
              <option key={b.id} value={b.id}>
                {b.title}
              </option>
            ))}
          </select>
          <select
            value={chapterIndex}
            onChange={(e) => onChangeChapter(Number(e.target.value))}
            className="h-6 px-1.5 rounded border text-xs flex-1 min-w-[80px] truncate outline-none"
            style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-page)', color: 'var(--text-main)' }}
            title="切换对比窗口章节"
          >
            {chapters.map((c) => (
              <option key={c.id} value={c.chapterIndex}>
                {c.title}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            disabled={chapterIndex <= 0}
            onClick={() => onChangeChapter(chapterIndex - 1)}
            className="p-1 rounded hover:opacity-80 cursor-pointer disabled:opacity-30"
            title="分屏上一章"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={chapterIndex >= chapters.length - 1}
            onClick={() => onChangeChapter(chapterIndex + 1)}
            className="p-1 rounded hover:opacity-80 cursor-pointer disabled:opacity-30"
            title="分屏下一章"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:opacity-80 cursor-pointer ml-1"
            style={{ color: 'var(--text-muted)' }}
            title="关闭右侧对比窗口"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Split Pane Body */}
      <div className="flex-1 overflow-y-auto px-5 sm:px-8 py-8">
        <article className="mx-auto" style={{ maxWidth: `${typography.maxWidth}px` }}>
          <div className="mb-6 pb-3 border-b" style={{ borderColor: 'var(--border-color)' }}>
            <div className="text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
              对比窗口 · {curBook?.title} · 第 {chapterIndex + 1} / {Math.max(chapters.length, 1)} 章
            </div>
            <h2 className="text-xl font-bold reading-serif">{chapters[chapterIndex]?.title || '正文'}</h2>
          </div>

          {loading ? (
            <div className="text-xs py-10 text-center opacity-60">加载中…</div>
          ) : (
            <div className="space-y-3.5">
              {paragraphs.map((p) => (
                <div
                  id={`split-para-${p.id}`}
                  key={p.id}
                  className={`group relative rounded-lg px-2.5 py-1.5 transition-colors ${flashId === p.id ? 'para-flash' : ''}`}
                >
                  <div
                    className={`${typography.fontFamily === 'serif' ? 'reading-serif' : ''} reading-math`}
                    style={
                      p.kind === 'heading'
                        ? { fontSize: `${typography.fontSize + 1}px`, fontWeight: 700, lineHeight: 1.5 }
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
                    {hasMathSyntax(p.text) ? (
                      <span dangerouslySetInnerHTML={{ __html: renderPlainTextWithMath(p.text) }} />
                    ) : (
                      p.text
                    )}
                  </div>
                  {canAttachLink && onAttachParagraphLink && curBook && (
                    <button
                      type="button"
                      onClick={() => {
                        const chapTitle = chapters[chapterIndex]?.title || `第 ${chapterIndex + 1} 章`;
                        onAttachParagraphLink({
                          id: `ref-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                          kind: 'book_ref',
                          title: `${curBook.title} · ${chapTitle}`,
                          bookId: curBook.id,
                          bookTitle: curBook.title,
                          chapterIndex,
                          chapterTitle: chapTitle,
                          paraIndex: p.paraIndex,
                          excerpt: p.text.slice(0, 120),
                        });
                      }}
                      className="select-none absolute right-1 -top-3 opacity-0 group-hover:opacity-95 hover:!opacity-100 px-2 py-0.5 rounded-full text-[11px] inline-flex items-center gap-1 cursor-pointer shadow-sm border transition-opacity z-10"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--accent)',
                        color: 'var(--accent)',
                      }}
                      title="将此段作为超链接引用挂入左侧当前笔记/批注"
                    >
                      <Link2 className="w-3 h-3" />
                      引用到笔记
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </article>
      </div>
    </section>
  );
};
