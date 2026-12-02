import type { ParagraphAnnotation } from '../../shared/types';

export interface TextSegment {
  text: string;
  start: number;
  end: number;
  annotations: ParagraphAnnotation[];
  endingAnnotations: ParagraphAnnotation[];
}

/**
 * Splits a paragraph's plain text into non-overlapping segments annotated with matching
 * notes / AI threads, gracefully handling exact selection offsets, repeated words,
 * overlapping intervals, multi-paragraph tail badges, and legacy records without stored offsets.
 */
export function buildAnnotatedSegments(
  text: string,
  annotations: ParagraphAnnotation[] = []
): TextSegment[] {
  if (!text) return [];
  if (!annotations || annotations.length === 0) {
    return [{ text, start: 0, end: text.length, annotations: [], endingAnnotations: [] }];
  }

  interface Span {
    start: number;
    end: number;
    ann: ParagraphAnnotation;
  }

  const spans: Span[] = [];
  for (const ann of annotations) {
    let start = ann.selectionStart;
    let end = ann.selectionEnd;

    if (
      typeof start === 'number' &&
      typeof end === 'number' &&
      start >= 0 &&
      end > start &&
      end <= text.length
    ) {
      spans.push({ start, end, ann });
      continue;
    }

    const sel = (ann.selectedText || '').trim();
    if (!sel) continue;

    const idx = text.indexOf(sel);
    if (idx >= 0) {
      spans.push({ start: idx, end: idx + sel.length, ann });
      continue;
    }

    const firstLine = sel.split(/\r?\n/)[0]?.trim();
    if (firstLine && firstLine.length >= 2) {
      const idx2 = text.indexOf(firstLine);
      if (idx2 >= 0) {
        spans.push({ start: idx2, end: idx2 + firstLine.length, ann });
        continue;
      }
    }

    spans.push({ start: 0, end: text.length, ann });
  }

  if (spans.length === 0) {
    return [{ text, start: 0, end: text.length, annotations: [], endingAnnotations: [] }];
  }

  const boundaries = new Set<number>([0, text.length]);
  for (const sp of spans) {
    boundaries.add(sp.start);
    boundaries.add(sp.end);
  }
  const sorted = Array.from(boundaries).sort((a, b) => a - b);

  const segments: TextSegment[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const segStart = sorted[i];
    const segEnd = sorted[i + 1];
    if (segEnd <= segStart) continue;
    const active = spans
      .filter((sp) => sp.start <= segStart && sp.end >= segEnd)
      .map((sp) => sp.ann);
    const ending = spans
      .filter((sp) => sp.end === segEnd && sp.ann.isEndSegment !== false)
      .map((sp) => sp.ann);
    segments.push({
      text: text.slice(segStart, segEnd),
      start: segStart,
      end: segEnd,
      annotations: active,
      endingAnnotations: ending,
    });
  }
  return segments;
}
