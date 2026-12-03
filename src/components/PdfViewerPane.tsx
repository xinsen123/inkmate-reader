import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  ChevronLeft,
  ChevronRight,
  Contrast,
  Crop,
  Loader2,
  Maximize,
  NotebookPen,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { PdfRect, Thread, ThreadKind } from '../../shared/types';
import { api } from '../api';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfSnipResult {
  imageDataUrl: string;
  pdfRect: PdfRect;
  mode: ThreadKind;
}

interface PdfViewerPaneProps {
  bookId: string;
  bookTitle: string;
  dark: boolean;
  threads: Thread[];
  activeThreadId: string | null;
  jumpTarget: { page: number; seq: number } | null;
  onSnipAction: (snip: PdfSnipResult) => void;
  onSelectPdfThread: (thread: Thread) => void;
  onPageChange?: (page: number, totalPages: number) => void;
}

interface PageProps {
  pdfDoc: any;
  pageNumber: number;
  scale: number;
  shouldRender: boolean;
  snipMode: boolean;
  nightInvert: boolean;
  annotations: Thread[];
  activeThreadId: string | null;
  defaultAspect: number;
  baseWidth: number;
  onCompleteSnip: (payload: {
    page: number;
    rect: PdfRect;
    imageDataUrl: string;
    anchorClient: { x: number; y: number };
  }) => void;
  onSelectThread: (thread: Thread) => void;
  registerPageEl: (page: number, el: HTMLDivElement | null) => void;
}

const PdfPageView: React.FC<PageProps> = React.memo(
  ({
    pdfDoc,
    pageNumber,
    scale,
    shouldRender,
    snipMode,
    nightInvert,
    annotations,
    activeThreadId,
    defaultAspect,
    baseWidth,
    onCompleteSnip,
    onSelectThread,
    registerPageEl,
  }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const wrapRef = useRef<HTMLDivElement | null>(null);
    const [dims, setDims] = useState<{ w: number; h: number }>({
      w: Math.round(baseWidth * scale),
      h: Math.round(baseWidth * scale * defaultAspect),
    });
    const [rendered, setRendered] = useState(false);

    // Drag-to-snip local rectangle (normalized 0..1)
    const [dragBox, setDragBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
    const dragStartRef = useRef<{ x: number; y: number } | null>(null);

    useEffect(() => {
      setDims((prev) => {
        const expectedW = Math.round(baseWidth * scale);
        if (Math.abs(prev.w - expectedW) > 1 && !rendered) {
          return { w: expectedW, h: Math.round(expectedW * defaultAspect) };
        }
        return prev;
      });
    }, [baseWidth, scale, defaultAspect, rendered]);

    useEffect(() => {
      let cancelled = false;
      let renderTask: any = null;

      const canvas = canvasRef.current;
      if (!shouldRender) {
        // Release GPU/RAM bitmap when outside render window
        if (canvas && (canvas.width > 0 || canvas.height > 0)) {
          canvas.width = 0;
          canvas.height = 0;
        }
        setRendered(false);
        return;
      }

      void (async () => {
        try {
          const page = await pdfDoc.getPage(pageNumber);
          if (cancelled) return;
          const viewport = page.getViewport({ scale });
          const cssW = Math.round(viewport.width);
          const cssH = Math.round(viewport.height);
          setDims({ w: cssW, h: cssH });

          if (!canvas) return;
          const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 2), 2.5);
          const hiViewport = page.getViewport({ scale: scale * dpr });
          canvas.width = Math.round(hiViewport.width);
          canvas.height = Math.round(hiViewport.height);
          const ctx = canvas.getContext('2d', { alpha: false });
          if (!ctx) return;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          renderTask = page.render({ canvasContext: ctx, viewport: hiViewport });
          await renderTask.promise;
          if (!cancelled) setRendered(true);
        } catch (err: any) {
          if (err?.name !== 'RenderingCancelledException' && !cancelled) {
            // Keep placeholder quietly on transient cancel
          }
        }
      })();

      return () => {
        cancelled = true;
        try {
          renderTask?.cancel();
        } catch {}
      };
    }, [pdfDoc, pageNumber, scale, shouldRender]);

    const getNormalizedPos = (e: React.MouseEvent): { x: number; y: number } | null => {
      const el = wrapRef.current;
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      return {
        x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
        y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
      };
    };

    const handleMouseDown = (e: React.MouseEvent) => {
      if (e.button !== 0) return;
      if (!snipMode && !e.altKey) return;
      if (!rendered) return;
      e.preventDefault();
      const pos = getNormalizedPos(e);
      if (!pos) return;
      dragStartRef.current = pos;
      setDragBox({ x: pos.x, y: pos.y, w: 0, h: 0 });
    };

    const handleMouseMove = (e: React.MouseEvent) => {
      if (!dragStartRef.current) return;
      e.preventDefault();
      const pos = getNormalizedPos(e);
      if (!pos) return;
      const sx = dragStartRef.current.x;
      const sy = dragStartRef.current.y;
      setDragBox({
        x: Math.min(sx, pos.x),
        y: Math.min(sy, pos.y),
        w: Math.abs(pos.x - sx),
        h: Math.abs(pos.y - sy),
      });
    };

    const finalizeDrag = (e: React.MouseEvent) => {
      if (!dragStartRef.current) return;
      const start = dragStartRef.current;
      dragStartRef.current = null;
      const pos = getNormalizedPos(e) || start;
      const box = {
        x: Math.min(start.x, pos.x),
        y: Math.min(start.y, pos.y),
        w: Math.abs(pos.x - start.x),
        h: Math.abs(pos.y - start.y),
      };
      setDragBox(null);

      // Ignore tiny accidental clicks
      if (box.w < 0.02 || box.h < 0.012) return;

      const srcCanvas = canvasRef.current;
      if (!srcCanvas || srcCanvas.width === 0 || srcCanvas.height === 0) return;

      const sx = Math.max(0, Math.floor(box.x * srcCanvas.width));
      const sy = Math.max(0, Math.floor(box.y * srcCanvas.height));
      const sw = Math.max(16, Math.min(srcCanvas.width - sx, Math.ceil(box.w * srcCanvas.width)));
      const sh = Math.max(16, Math.min(srcCanvas.height - sy, Math.ceil(box.h * srcCanvas.height)));

      // Add crisp white margin around cropped formula for cleaner multimodal OCR
      const pad = 12;
      const out = document.createElement('canvas');
      out.width = sw + pad * 2;
      out.height = sh + pad * 2;
      const octx = out.getContext('2d');
      if (!octx) return;
      octx.fillStyle = '#ffffff';
      octx.fillRect(0, 0, out.width, out.height);
      octx.drawImage(srcCanvas, sx, sy, sw, sh, pad, pad, sw, sh);

      let dataUrl = out.toDataURL('image/png');
      if (dataUrl.length > 1_400_000) {
        dataUrl = out.toDataURL('image/jpeg', 0.9);
      }

      onCompleteSnip({
        page: pageNumber,
        rect: { page: pageNumber, x: box.x, y: box.y, w: box.w, h: box.h },
        imageDataUrl: dataUrl,
        anchorClient: { x: e.clientX, y: e.clientY },
      });
    };

    return (
      <div
        ref={(el) => {
          wrapRef.current = el;
          registerPageEl(pageNumber, el);
        }}
        data-pdf-page={pageNumber}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={finalizeDrag}
        onMouseLeave={(e) => {
          if (dragStartRef.current) finalizeDrag(e);
        }}
        className={`relative mx-auto rounded-lg shadow-md border overflow-hidden select-none ${
          snipMode ? 'cursor-crosshair' : ''
        }`}
        style={{
          width: `${dims.w}px`,
          height: `${dims.h}px`,
          borderColor: 'var(--border-color)',
          backgroundColor: '#ffffff',
        }}
      >
        <canvas
          ref={canvasRef}
          className="block w-full h-full"
          style={{
            filter: nightInvert ? 'invert(0.88) hue-rotate(180deg) contrast(0.95)' : undefined,
          }}
        />

        {!rendered && (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-stone-400">
            第 {pageNumber} 页
          </div>
        )}

        {/* Saved normalized PDF annotations overlay */}
        {annotations.map((th) => {
          const r = th.pdfRect;
          if (!r) return null;
          const isNote = th.kind === 'note';
          const isActive = th.id === activeThreadId;
          const color = isNote ? '#c98a2e' : 'var(--accent)';
          return (
            <div
              key={th.id}
              role="button"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onSelectThread(th);
              }}
              className="absolute rounded transition-all cursor-pointer group/ann"
              style={{
                left: `${r.x * 100}%`,
                top: `${r.y * 100}%`,
                width: `${r.w * 100}%`,
                height: `${r.h * 100}%`,
                border: `1.5px ${isNote ? 'solid' : 'dashed'} ${color}`,
                backgroundColor: isActive
                  ? isNote
                    ? 'rgba(201, 138, 46, 0.22)'
                    : 'rgba(166, 75, 42, 0.18)'
                  : isNote
                    ? 'rgba(201, 138, 46, 0.08)'
                    : 'rgba(166, 75, 42, 0.07)',
                boxShadow: isActive ? `0 0 0 2px ${color}44` : undefined,
              }}
              title={`${isNote ? '[图注]' : '[AI 公式问答]'} ${th.noteContent || th.selectedText}`}
            >
              <span
                className="absolute -top-2.5 -right-2.5 w-5 h-5 rounded-full flex items-center justify-center shadow text-white"
                style={{ backgroundColor: color }}
              >
                {isNote ? <NotebookPen className="w-2.5 h-2.5" /> : <Sparkles className="w-2.5 h-2.5" />}
              </span>
            </div>
          );
        })}

        {/* Active drag selection box */}
        {dragBox && (
          <div
            className="absolute pointer-events-none rounded"
            style={{
              left: `${dragBox.x * 100}%`,
              top: `${dragBox.y * 100}%`,
              width: `${dragBox.w * 100}%`,
              height: `${dragBox.h * 100}%`,
              border: '2px solid var(--accent)',
              backgroundColor: 'rgba(166, 75, 42, 0.14)',
            }}
          />
        )}

        {/* Subtle page number corner badge */}
        <div className="absolute bottom-2 right-2.5 px-2 py-0.5 rounded bg-black/45 text-white text-[10px] font-mono pointer-events-none">
          {pageNumber}
        </div>
      </div>
    );
  }
);

export const PdfViewerPane: React.FC<PdfViewerPaneProps> = ({
  bookId,
  bookTitle,
  dark,
  threads,
  activeThreadId,
  jumpTarget,
  onSnipAction,
  onSelectPdfThread,
  onPageChange,
}) => {
  const [pdfDoc, setPdfDoc] = useState<any>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [scale, setScale] = useState(1.25);
  const [baseWidth, setBaseWidth] = useState(612);
  const [defaultAspect, setDefaultAspect] = useState(1.414);
  const [snipMode, setSnipMode] = useState(false);
  const [nightInvert, setNightInvert] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [pendingSnip, setPendingSnip] = useState<{
    page: number;
    rect: PdfRect;
    imageDataUrl: string;
    anchorClient: { x: number; y: number };
  } | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const lastSnipTsRef = useRef(0);

  // Load PDF document via HTTP 206 Range streaming and deterministically destroy on unmount/book switch
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setPdfDoc(null);
    setNumPages(0);
    setCurrentPage(1);
    setPageInput('1');
    setPendingSnip(null);

    const loadingTask = pdfjsLib.getDocument({
      url: api.getBookAssetUrl(bookId),
      rangeChunkSize: 65536,
      disableAutoFetch: false,
    });

    void loadingTask.promise
      .then(async (doc) => {
        if (cancelled) {
          await loadingTask.destroy();
          return;
        }
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        try {
          const p1 = await doc.getPage(1);
          const vp = p1.getViewport({ scale: 1 });
          if (!cancelled && vp.width > 0 && vp.height > 0) {
            setBaseWidth(vp.width);
            setDefaultAspect(vp.height / vp.width);
            // Auto fit container width nicely
            const containerW = scrollRef.current?.clientWidth || 840;
            const idealScale = Math.min(1.6, Math.max(0.85, (containerW - 88) / vp.width));
            setScale(Number(idealScale.toFixed(2)));
          }
        } catch {}
        if (!cancelled) setLoading(false);
      })
      .catch((err: any) => {
        if (!cancelled) {
          setLoadError(String(err?.message || 'PDF 加载失败'));
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
      void loadingTask.destroy().catch(() => {});
    };
  }, [bookId]);

  const registerPageEl = useCallback((page: number, el: HTMLDivElement | null) => {
    if (el) pageElsRef.current.set(page, el);
    else pageElsRef.current.delete(page);
  }, []);

  // Track visible page via IntersectionObserver
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || numPages === 0) return;
    const ratios = new Map<number, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const p = Number((entry.target as HTMLElement).dataset.pdfPage);
          if (!Number.isFinite(p)) continue;
          if (entry.isIntersecting) ratios.set(p, entry.intersectionRatio);
          else ratios.delete(p);
        }
        if (ratios.size === 0) return;
        let bestPage = currentPage;
        let bestRatio = -1;
        for (const [p, r] of ratios.entries()) {
          if (r > bestRatio) {
            bestRatio = r;
            bestPage = p;
          }
        }
        setCurrentPage(bestPage);
        setPageInput(String(bestPage));
        onPageChange?.(bestPage, numPages);
      },
      { root, threshold: [0.1, 0.35, 0.6, 0.85] }
    );

    for (const el of pageElsRef.current.values()) {
      observer.observe(el);
    }
    return () => observer.disconnect();
  }, [numPages, pdfDoc]);

  const scrollToPage = useCallback(
    (page: number) => {
      const clamped = Math.max(1, Math.min(numPages || 1, Math.floor(page)));
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      const el = pageElsRef.current.get(clamped);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    },
    [numPages]
  );

  // External jump target (e.g., clicking "定位该页" in ThreadDrawer)
  useEffect(() => {
    if (!jumpTarget || numPages === 0) return;
    scrollToPage(jumpTarget.page);
  }, [jumpTarget?.seq, jumpTarget?.page, numPages, scrollToPage]);

  // Group saved PDF annotations by page number
  const annotationsByPage = useMemo(() => {
    const map = new Map<number, Thread[]>();
    for (const th of threads) {
      if (!th.pdfRect) continue;
      const p = th.pdfRect.page;
      let list = map.get(p);
      if (!list) {
        list = [];
        map.set(p, list);
      }
      list.push(th);
    }
    return map;
  }, [threads]);

  const fitToWidth = () => {
    const containerW = scrollRef.current?.clientWidth || 840;
    const ideal = Math.min(2.2, Math.max(0.6, (containerW - 88) / baseWidth));
    setScale(Number(ideal.toFixed(2)));
  };

  return (
    <div
      className="flex-1 flex flex-col overflow-hidden min-w-0 relative"
      style={{ backgroundColor: 'var(--bg-subtle)' }}
      onClick={() => {
        if (pendingSnip && Date.now() - lastSnipTsRef.current > 300) {
          setPendingSnip(null);
        }
      }}
    >
      {/* PDF Toolbar */}
      <div
        className="px-3 py-1.5 border-b flex items-center justify-between gap-2 text-xs shrink-0 select-none flex-wrap"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
      >
        {/* Page navigation */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={currentPage <= 1}
            onClick={() => scrollToPage(currentPage - 1)}
            className="p-1 rounded border cursor-pointer disabled:opacity-35"
            style={{ borderColor: 'var(--border-color)' }}
            title="上一页"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const parsed = Number(pageInput);
              if (Number.isFinite(parsed)) scrollToPage(parsed);
            }}
            className="flex items-center gap-1"
          >
            <input
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              className="w-11 px-1.5 py-0.5 text-center rounded border text-xs font-mono outline-none"
              style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-page)' }}
              aria-label="当前页码"
            />
            <span className="font-mono" style={{ color: 'var(--text-muted)' }}>
              / {numPages || '…'}
            </span>
          </form>
          <button
            type="button"
            disabled={currentPage >= numPages}
            onClick={() => scrollToPage(currentPage + 1)}
            className="p-1 rounded border cursor-pointer disabled:opacity-35"
            style={{ borderColor: 'var(--border-color)' }}
            title="下一页"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Formula Snip Action (Hero feature) */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setSnipMode((v) => !v);
              setPendingSnip(null);
            }}
            className="px-2.5 py-1 rounded-lg border inline-flex items-center gap-1.5 font-medium cursor-pointer transition-colors"
            style={{
              backgroundColor: snipMode ? 'var(--accent)' : 'var(--accent-soft)',
              borderColor: 'var(--accent)',
              color: snipMode ? '#fff' : 'var(--accent)',
            }}
            title="开启后直接拖拽框选任意公式、定理或图表发送给 AI（日常也可按住 Alt 键随时拉框）"
          >
            <Crop className="w-3.5 h-3.5" />
            {snipMode ? '框选公式中（松手截取）' : '框选公式识图'}
          </button>
          <span className="hidden xl:inline text-[11px]" style={{ color: 'var(--text-muted)' }}>
            提示：按住 Alt + 拖拽亦可随时框选
          </span>
        </div>

        {/* Zoom & Night Invert */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setScale((s) => Number(Math.max(0.55, s - 0.15).toFixed(2)))}
            className="p-1 rounded border cursor-pointer"
            style={{ borderColor: 'var(--border-color)' }}
            title="缩小"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="w-11 text-center font-mono text-[11px]">{Math.round(scale * 100)}%</span>
          <button
            type="button"
            onClick={() => setScale((s) => Number(Math.min(2.5, s + 0.15).toFixed(2)))}
            className="p-1 rounded border cursor-pointer"
            style={{ borderColor: 'var(--border-color)' }}
            title="放大"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={fitToWidth}
            className="p-1 rounded border cursor-pointer"
            style={{ borderColor: 'var(--border-color)' }}
            title="适应窗口宽度"
          >
            <Maximize className="w-3.5 h-3.5" />
          </button>
          {dark && (
            <button
              type="button"
              onClick={() => setNightInvert((v) => !v)}
              className="p-1 rounded border cursor-pointer"
              style={{
                borderColor: nightInvert ? 'var(--accent)' : 'var(--border-color)',
                backgroundColor: nightInvert ? 'var(--accent-soft)' : 'transparent',
                color: nightInvert ? 'var(--accent)' : 'var(--text-main)',
              }}
              title="夜间扫描件反色护眼（不影响截图识图清晰度）"
            >
              <Contrast className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable PDF Pages Viewport (windowed canvas rendering: currentPage ± 2) */}
      <div ref={scrollRef} className="flex-1 overflow-auto py-6 px-4 space-y-5">
        {loading && (
          <div className="flex items-center justify-center gap-2 py-20 text-sm" style={{ color: 'var(--text-muted)' }}>
            <Loader2 className="w-4 h-4 animate-spin" />
            正在加载《{bookTitle}》原版 PDF 页面…
          </div>
        )}
        {loadError && (
          <div className="max-w-md mx-auto mt-16 p-4 rounded-xl border text-xs text-center space-y-2 bg-red-500/10 border-red-400/50 text-red-600 dark:text-red-400">
            <div className="font-semibold">原版 PDF 加载失败</div>
            <div>{loadError}</div>
          </div>
        )}
        {!loading &&
          !loadError &&
          pdfDoc &&
          Array.from({ length: numPages }, (_, idx) => {
            const pNo = idx + 1;
            const inWindow = Math.abs(pNo - currentPage) <= 2;
            return (
              <PdfPageView
                key={`${bookId}-p${pNo}`}
                pdfDoc={pdfDoc}
                pageNumber={pNo}
                scale={scale}
                shouldRender={inWindow}
                snipMode={snipMode}
                nightInvert={dark && nightInvert}
                annotations={annotationsByPage.get(pNo) || []}
                activeThreadId={activeThreadId}
                defaultAspect={defaultAspect}
                baseWidth={baseWidth}
                onCompleteSnip={(payload) => {
                  lastSnipTsRef.current = Date.now();
                  setPendingSnip(payload);
                }}
                onSelectThread={onSelectPdfThread}
                registerPageEl={registerPageEl}
              />
            );
          })}
      </div>

      {/* Floating Snip Action Popover */}
      {pendingSnip && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="fixed z-40 rounded-2xl border shadow-2xl p-2.5 space-y-2 w-72"
          style={{
            left: Math.min(Math.max(pendingSnip.anchorClient.x - 140, 16), window.innerWidth - 304),
            top: Math.min(Math.max(pendingSnip.anchorClient.y + 10, 64), window.innerHeight - 230),
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--accent)',
          }}
        >
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium" style={{ color: 'var(--accent)' }}>
              已截取第 {pendingSnip.page} 页区域
            </span>
            <button
              type="button"
              onClick={() => setPendingSnip(null)}
              className="p-0.5 rounded opacity-70 hover:opacity-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="p-1.5 rounded-lg border bg-white flex items-center justify-center max-h-32 overflow-hidden">
            <img
              src={pendingSnip.imageDataUrl}
              alt="截取预览"
              className="max-h-28 max-w-full object-contain"
            />
          </div>
          <div className="flex items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => {
                onSnipAction({
                  imageDataUrl: pendingSnip.imageDataUrl,
                  pdfRect: pendingSnip.rect,
                  mode: 'note',
                });
                setPendingSnip(null);
              }}
              className="flex-1 py-1.5 rounded-lg border inline-flex items-center justify-center gap-1 font-medium cursor-pointer"
              style={{ borderColor: '#c98a2e', color: '#c98a2e' }}
            >
              <NotebookPen className="w-3.5 h-3.5" />
              记图注
            </button>
            <button
              type="button"
              onClick={() => {
                onSnipAction({
                  imageDataUrl: pendingSnip.imageDataUrl,
                  pdfRect: pendingSnip.rect,
                  mode: 'ai',
                });
                setPendingSnip(null);
              }}
              className="flex-1 py-1.5 rounded-lg text-white inline-flex items-center justify-center gap-1 font-medium cursor-pointer"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <Sparkles className="w-3.5 h-3.5" />
              识图问 AI
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
