import type { AlignedCandidate } from '../shared/types.ts';

export interface SearchableParagraph {
  paragraphId: number;
  chapterIndex: number;
  chapterTitle: string;
  paraIndex: number;
  globalIndex: number;
  text: string;
}

const FRONT_MATTER_RE =
  /(?:序言|序|前言|导言|导论|译者序|出版说明|说明|目次|目录|版权|献词|题记|致谢|preface|foreword|introduction|table of contents|contents|copyright|acknowledg|editor's note|translator's note|vorwort|einleitung)/i;

export function isFrontMatterTitle(title: string): boolean {
  return FRONT_MATTER_RE.test(title.trim());
}

function romanToInt(roman: string): number | null {
  const map: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 };
  const s = roman.toUpperCase();
  if (!/^[IVXLC]+$/.test(s)) return null;
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const cur = map[s[i]];
    const next = map[s[i + 1]] || 0;
    total += cur < next ? -cur : cur;
  }
  return total > 0 && total <= 100 ? total : null;
}

function chineseNumToInt(str: string): number | null {
  const digits: Record<string, number> = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  };
  if (/^\d+$/.test(str)) return Number(str);
  if (str === '十') return 10;
  if (str.includes('十')) {
    const [tens, ones] = str.split('十');
    const t = tens ? digits[tens] : 1;
    const o = ones ? digits[ones] : 0;
    if (t === undefined || o === undefined) return null;
    return t * 10 + o;
  }
  return digits[str] ?? null;
}

/**
 * Extracts normalized chapter ordinal (e.g. "第一章" / "一、" / "Chapter I" / "I." -> 1).
 * Returns null for front-matter titles like prefaces unless they carry no chapter structure.
 */
export function extractChapterOrdinal(title: string): number | null {
  const t = title.trim();
  if (!t || isFrontMatterTitle(t)) return null;

  // Chinese: 第一章 / 第十二节 / 一、 / （二）
  let m = t.match(/^第([零〇一二两三四五六七八九十0-9]+)[章节回卷部篇]/);
  if (m) return chineseNumToInt(m[1]);

  m = t.match(/^[（(]?([一二三四五六七八九十]+)[）)、.．\s]/);
  if (m) return chineseNumToInt(m[1]);

  // English / German: Chapter I / Chapter 1 / Part II / Section 3 / I. / 1.
  m = t.match(/^(?:chapter|chap\.?|part|section|kapitel|abschnitt)\s+([0-9]+|[IVXLC]+)\b/i);
  if (m) {
    return /^\d+$/.test(m[1]) ? Number(m[1]) : romanToInt(m[1]);
  }

  m = t.match(/^([IVXLC]+)\s*[.、:\-–—]\s+\S/i);
  if (m) return romanToInt(m[1]);

  m = t.match(/^(\d{1,2})\s*[.、:\-–—]\s+\S/);
  if (m) return Number(m[1]);

  return null;
}

function extractYears(text: string): Set<string> {
  const years = text.match(/\b(?:1[5-9]\d{2}|20\d{2})\b/g) || [];
  return new Set(years);
}

function extractTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const latinMatches = text.match(/[A-Za-z][A-Za-z0-9'-]{2,}|\d{2,}/g) || [];
  for (const m of latinMatches) tokens.add(m.toLowerCase());
  const cjk = text.replace(/[^\u4e00-\u9fff]/g, '');
  for (let i = 0; i + 1 < cjk.length; i++) {
    tokens.add(cjk.slice(i, i + 2));
  }
  return tokens;
}

export function alignParagraphs(params: {
  sourceGlobalIndex: number;
  sourceTotalParagraphs: number;
  sourceText: string;
  sourceChapterTitle?: string;
  sourceParaIndex?: number;
  sourceChapterParagraphCount?: number;
  sourceBodyIndex?: number;
  sourceBodyTotal?: number;
  targetChapterIndex?: number | null;
  targetParagraphs: SearchableParagraph[];
  limit?: number;
}): AlignedCandidate[] {
  const {
    sourceGlobalIndex,
    sourceTotalParagraphs,
    sourceText,
    sourceChapterTitle = '',
    sourceParaIndex,
    sourceChapterParagraphCount,
    sourceBodyIndex,
    sourceBodyTotal,
    targetChapterIndex,
    targetParagraphs,
    limit = 3,
  } = params;
  if (targetParagraphs.length === 0) return [];

  // Group target paragraphs by chapter for chapter-level alignment & intra-chapter ratios
  const chapterMeta = new Map<
    number,
    { title: string; count: number; ordinal: number | null; frontMatter: boolean; years: Set<string> }
  >();
  for (const tp of targetParagraphs) {
    let meta = chapterMeta.get(tp.chapterIndex);
    if (!meta) {
      meta = {
        title: tp.chapterTitle,
        count: 0,
        ordinal: extractChapterOrdinal(tp.chapterTitle),
        frontMatter: isFrontMatterTitle(tp.chapterTitle),
        years: extractYears(tp.chapterTitle),
      };
      chapterMeta.set(tp.chapterIndex, meta);
    }
    meta.count++;
  }

  // Decide matched target chapter if not explicitly pinned
  let lockedChapter: number | null =
    targetChapterIndex !== undefined && targetChapterIndex !== null ? targetChapterIndex : null;

  if (lockedChapter === null && sourceChapterTitle) {
    const srcOrd = extractChapterOrdinal(sourceChapterTitle);
    const srcFront = isFrontMatterTitle(sourceChapterTitle);
    const srcYears = extractYears(sourceChapterTitle);

    if (srcOrd !== null) {
      for (const [cIdx, meta] of chapterMeta.entries()) {
        if (meta.ordinal === srcOrd) {
          lockedChapter = cIdx;
          break;
        }
      }
    } else if (srcFront && srcYears.size > 0) {
      for (const [cIdx, meta] of chapterMeta.entries()) {
        if (meta.frontMatter) {
          for (const y of srcYears) {
            if (meta.years.has(y)) {
              lockedChapter = cIdx;
              break;
            }
          }
        }
        if (lockedChapter !== null) break;
      }
    }
  }

  // Filter pool when user explicitly pinned a chapter
  const candidatePool =
    targetChapterIndex !== undefined && targetChapterIndex !== null
      ? targetParagraphs.filter((tp) => tp.chapterIndex === targetChapterIndex)
      : targetParagraphs;
  const pool = candidatePool.length > 0 ? candidatePool : targetParagraphs;

  // Build non-front-matter index map on target to avoid preface offset drift
  const targetBodyRank = new Map<number, number>();
  let targetBodyCount = 0;
  for (const tp of targetParagraphs) {
    const meta = chapterMeta.get(tp.chapterIndex);
    if (!meta?.frontMatter) {
      targetBodyRank.set(tp.paragraphId, targetBodyCount++);
    }
  }

  const globalRatio = sourceTotalParagraphs > 1 ? sourceGlobalIndex / (sourceTotalParagraphs - 1) : 0;
  const bodyRatio =
    sourceBodyIndex !== undefined && sourceBodyTotal !== undefined && sourceBodyTotal > 1
      ? Math.max(0, Math.min(1, sourceBodyIndex / (sourceBodyTotal - 1)))
      : globalRatio;
  const intraRatio =
    sourceParaIndex !== undefined && sourceChapterParagraphCount && sourceChapterParagraphCount > 1
      ? Math.max(0, Math.min(1, sourceParaIndex / (sourceChapterParagraphCount - 1)))
      : 0;

  const srcTokens = extractTokens(sourceText);
  const srcLen = Math.max(sourceText.length, 1);

  // Map paragraphId -> index in full targetParagraphs for contextBefore/contextAfter
  const fullIndexById = new Map<number, number>();
  targetParagraphs.forEach((tp, idx) => fullIndexById.set(tp.paragraphId, idx));

  const scored = pool.map((tp) => {
    const meta = chapterMeta.get(tp.chapterIndex)!;
    let posScore = 0;

    if (lockedChapter !== null) {
      if (tp.chapterIndex === lockedChapter) {
        const tgtIntraRatio = meta.count > 1 ? tp.paraIndex / (meta.count - 1) : 0;
        const ratioDiff = Math.abs(tgtIntraRatio - intraRatio);
        posScore = Math.max(0.18, (1 - Math.min(1, ratioDiff * 2.5)) * 0.65);
      } else {
        // Still allow strong keyword hits in other chapters, just lower positional prior
        posScore = 0.05;
      }
    } else if (targetBodyCount > 0 && targetBodyRank.has(tp.paragraphId) && !isFrontMatterTitle(sourceChapterTitle)) {
      const tgtBodyIdx = targetBodyRank.get(tp.paragraphId)!;
      const expected = Math.round(bodyRatio * Math.max(targetBodyCount - 1, 0));
      const radius = Math.max(20, Math.round(targetBodyCount * 0.12));
      const dist = Math.abs(tgtBodyIdx - expected);
      posScore = Math.max(0, 1 - dist / Math.max(radius, 1)) * (dist <= radius ? 0.58 : 0.12);
    } else {
      const fullIdx = fullIndexById.get(tp.paragraphId) ?? 0;
      const expected = Math.round(globalRatio * Math.max(targetParagraphs.length - 1, 0));
      const radius = Math.max(25, Math.round(targetParagraphs.length * 0.12));
      const dist = Math.abs(fullIdx - expected);
      posScore = Math.max(0, 1 - dist / Math.max(radius, 1)) * (dist <= radius ? 0.55 : 0.12);
    }

    const tgtTokens = extractTokens(tp.text);
    let overlap = 0;
    for (const tok of srcTokens) {
      if (tgtTokens.has(tok)) overlap++;
    }
    const tokenScore = srcTokens.size > 0 ? Math.min(0.38, (overlap / Math.min(srcTokens.size, 8)) * 0.38) : 0;

    // Length heuristic: English/German is roughly 1.8x-4.5x Chinese char count
    const lenRatio = tp.text.length / srcLen;
    const idealLenScore = lenRatio >= 0.4 && lenRatio <= 5.5 ? 0.08 : 0.01;
    const sizePenalty = tp.text.length < 15 ? -0.25 : 0;

    return {
      tp,
      score: Math.round((posScore + tokenScore + idealLenScore + sizePenalty) * 1000) / 1000,
    };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(({ tp, score }) => {
    const idx = fullIndexById.get(tp.paragraphId) ?? 0;
    return {
      paragraphId: tp.paragraphId,
      chapterIndex: tp.chapterIndex,
      chapterTitle: tp.chapterTitle,
      paraIndex: tp.paraIndex,
      text: tp.text,
      contextBefore: idx > 0 ? targetParagraphs[idx - 1].text : '',
      contextAfter: idx + 1 < targetParagraphs.length ? targetParagraphs[idx + 1].text : '',
      score,
    };
  });
}
