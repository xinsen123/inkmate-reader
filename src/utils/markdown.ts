import katex from 'katex';
import { marked } from 'marked';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Guard against plain currency ranges like "$100 and $200" or "$50.5 USD" being treated as inline math.
 */
function looksLikeCurrency(inner: string): boolean {
  const trimmed = inner.trim();
  if (!trimmed) return true;
  // Pure currency / sentence fragment between two dollar prices: starts with digits, contains spaces/words, no math operators
  if (/^\d[\d,.]*(?:\s|$)/.test(trimmed) && !/[\\^_=<>{}+\-*/|()]/.test(trimmed)) {
    return true;
  }
  return false;
}

function renderKatexSafe(expr: string, displayMode: boolean): string {
  try {
    const html = katex.renderToString(expr.trim(), {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      trust: false,
    });
    return displayMode ? `<div class="katex-block-wrap">${html}</div>` : html;
  } catch {
    return displayMode
      ? `<pre class="katex-fallback">$$${escapeHtml(expr)}$$</pre>`
      : `<code class="katex-fallback">$${escapeHtml(expr)}$</code>`;
  }
}

/**
 * Protect fenced/inline code spans, extract and render LaTeX math via KaTeX,
 * run marked for Markdown, then restore rendered math HTML cleanly.
 * Protects LaTeX underscores (_) and backslashes (\\) from being mangled by Markdown.
 */
export function renderMarkdownWithMath(markdown: string): string {
  if (!markdown) return '';

  const codePlaceholders: string[] = [];
  const mathPlaceholders: string[] = [];

  const holdCode = (raw: string) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(raw);
    return `INKMATECODEPLACEHOLDER${idx}END`;
  };

  const holdMath = (expr: string, displayMode: boolean) => {
    const idx = mathPlaceholders.length;
    mathPlaceholders.push(renderKatexSafe(expr, displayMode));
    return displayMode
      ? `\n\nINKMATEMATHBLOCK${idx}END\n\n`
      : `INKMATEMATHINLINE${idx}END`;
  };

  let src = markdown;

  // 1. Protect fenced code blocks (```...``` or ~~~...~~~)
  src = src.replace(/(^|\n)(```|~~~)[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g, (m) => holdCode(m));

  // 2. Protect inline code spans (`...`)
  src = src.replace(/(`+)([^`\n]+?)\1/g, (m) => holdCode(m));

  // 3. Block display math: $$ ... $$
  src = src.replace(/(?<!\\)\$\$([\s\S]+?)(?<!\\)\$\$/g, (full, expr: string) => {
    if (!expr.trim()) return full;
    return holdMath(expr, true);
  });

  // 4. Block display math: \[ ... \]
  src = src.replace(/\\\[([\s\S]+?)\\\]/g, (full, expr: string) => {
    if (!expr.trim()) return full;
    return holdMath(expr, true);
  });

  // 5. Inline math: \( ... \)
  src = src.replace(/\\\((.+?)\\\)/g, (full, expr: string) => {
    if (!expr.trim()) return full;
    return holdMath(expr, false);
  });

  // 6. Inline math: $ ... $ (single line, non-empty, not starting/ending with space, not currency)
  src = src.replace(/(?<![\\$])\$(?!\s)((?:\\\$|[^$\n])+?)(?<!\s)(?<!\\)\$(?!\d)/g, (full, expr: string) => {
    if (looksLikeCurrency(expr)) return full;
    return holdMath(expr, false);
  });

  // 7. Restore raw code blocks/spans before passing to marked
  src = src.replace(/INKMATECODEPLACEHOLDER(\d+)END/g, (_, i) => codePlaceholders[Number(i)] || '');

  // 8. Parse Markdown
  let html = marked.parse(src, { async: false }) as string;

  // 9. Restore rendered KaTeX math HTML (unwrap <p> around standalone display blocks)
  html = html.replace(/<p>\s*INKMATEMATHBLOCK(\d+)END\s*<\/p>/g, (_, i) => mathPlaceholders[Number(i)] || '');
  html = html.replace(/INKMATEMATHBLOCK(\d+)END/g, (_, i) => mathPlaceholders[Number(i)] || '');
  html = html.replace(/INKMATEMATHINLINE(\d+)END/g, (_, i) => mathPlaceholders[Number(i)] || '');

  return html;
}

/**
 * Quick detector to check whether a book paragraph contains LaTeX math expressions.
 */
export function hasMathSyntax(text: string): boolean {
  if (!text) return false;
  if (/(?<!\\)\$\$[\s\S]+?(?<!\\)\$\$/.test(text)) return true;
  if (/\\\[[\s\S]+?\\\]/.test(text)) return true;
  if (/\\\(.+?\\\)/.test(text)) return true;
  const m = text.match(/(?<![\\$])\$(?!\s)((?:\\\$|[^$\n])+?)(?<!\s)(?<!\\)\$(?!\d)/);
  if (m && !looksLikeCurrency(m[1])) return true;
  return false;
}

/**
 * Render plain text paragraph with inline/block LaTeX math (XSS-safe HTML escaping for non-math text).
 */
export function renderPlainTextWithMath(text: string): string {
  if (!text) return '';
  const mathPlaceholders: string[] = [];
  const holdMath = (expr: string, displayMode: boolean) => {
    const idx = mathPlaceholders.length;
    mathPlaceholders.push(renderKatexSafe(expr, displayMode));
    return `INKMATEPLAINMATH${idx}END`;
  };

  let src = text;
  src = src.replace(/(?<!\\)\$\$([\s\S]+?)(?<!\\)\$\$/g, (full, expr: string) =>
    expr.trim() ? holdMath(expr, true) : full
  );
  src = src.replace(/\\\[([\s\S]+?)\\\]/g, (full, expr: string) =>
    expr.trim() ? holdMath(expr, true) : full
  );
  src = src.replace(/\\\((.+?)\\\)/g, (full, expr: string) =>
    expr.trim() ? holdMath(expr, false) : full
  );
  src = src.replace(/(?<![\\$])\$(?!\s)((?:\\\$|[^$\n])+?)(?<!\s)(?<!\\)\$(?!\d)/g, (full, expr: string) => {
    if (looksLikeCurrency(expr)) return full;
    return holdMath(expr, false);
  });

  let escaped = escapeHtml(src);
  escaped = escaped.replace(/INKMATEPLAINMATH(\d+)END/g, (_, i) => mathPlaceholders[Number(i)] || '');
  return escaped;
}

/**
 * Extract clean text from a browser DOM Selection Range containing KaTeX elements,
 * replacing each rendered `.katex` node with its canonical LaTeX source (`$...$` / `$$...$$`)
 * instead of KaTeX's duplicated MathML + HTML text nodes.
 */
export function extractSelectionWithLatex(range: Range): string {
  const frag = range.cloneContents();
  const katexNodes = frag.querySelectorAll('.katex-display, .katex');
  katexNodes.forEach((node) => {
    if (!node.parentNode) return;
    const isDisplay = node.classList.contains('katex-display');
    const ann = node.querySelector('annotation[encoding="application/x-tex"]');
    const tex = ann?.textContent?.trim();
    if (tex) {
      const replacement = document.createTextNode(isDisplay ? `$$${tex}$$` : `$${tex}$`);
      node.parentNode.replaceChild(replacement, node);
    }
  });
  return (frag.textContent || '').replace(/\s+\n/g, '\n').trim();
}
