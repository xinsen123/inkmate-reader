import type { ShortcutConfig, TypographyConfig } from '../../shared/types';

export const DEFAULT_SHORTCUTS: ShortcutConfig = {
  toggleToc: 'Ctrl+B',
  openSearch: 'Ctrl+Shift+F',
  toggleSplit: 'Ctrl+\\',
  toggleZen: 'Alt+Z',
  prevChapter: 'Alt+[',
  nextChapter: 'Alt+]',
  jumpBack: 'Alt+ArrowLeft',
  toggleDrawer: 'Ctrl+J',
};

export const SHORTCUT_LABELS: Record<keyof ShortcutConfig, string> = {
  toggleToc: '开关左侧目录/搜索栏',
  openSearch: '打开全书全文搜索',
  toggleSplit: '开关右侧对照分屏窗口',
  toggleZen: '切换 Zen 专注阅读模式',
  prevChapter: '切换到上一章',
  nextChapter: '切换到下一章',
  jumpBack: '回跳至上一个阅读位置',
  toggleDrawer: '开关右侧笔记/AI 抽屉',
};

export const DEFAULT_TYPOGRAPHY: TypographyConfig = {
  fontSize: 17.5,
  lineHeight: 1.95,
  maxWidth: 680,
  fontFamily: 'serif',
};

export function loadShortcuts(): ShortcutConfig {
  try {
    const raw = localStorage.getItem('moban_shortcuts');
    if (raw) {
      return { ...DEFAULT_SHORTCUTS, ...JSON.parse(raw) };
    }
  } catch {}
  return { ...DEFAULT_SHORTCUTS };
}

export function saveShortcuts(cfg: ShortcutConfig) {
  try {
    localStorage.setItem('moban_shortcuts', JSON.stringify(cfg));
  } catch {}
}

export function loadTypography(): TypographyConfig {
  try {
    const raw = localStorage.getItem('moban_typography');
    if (raw) {
      return { ...DEFAULT_TYPOGRAPHY, ...JSON.parse(raw) };
    }
  } catch {}
  return { ...DEFAULT_TYPOGRAPHY };
}

export function saveTypography(cfg: TypographyConfig) {
  try {
    localStorage.setItem('moban_typography', JSON.stringify(cfg));
  } catch {}
}

function normalizeKey(key: string): string {
  if (key === ' ') return 'Space';
  if (key.length === 1) return key.toUpperCase();
  return key;
}

export function formatEventToShortcut(e: KeyboardEvent): string | null {
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return null;
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(normalizeKey(e.key));
  return parts.join('+');
}

export function matchesShortcut(e: KeyboardEvent, binding: string): boolean {
  if (!binding) return false;
  const actual = formatEventToShortcut(e);
  if (!actual) return false;
  return actual.toLowerCase() === binding.trim().toLowerCase();
}
