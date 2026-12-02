import React, { useEffect, useRef, useState } from 'react';
import {
  Brain,
  Check,
  Copy,
  Database,
  Download,
  Filter,
  Keyboard,
  NotebookPen,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  Trash2,
  Upload,
  Wifi,
  X,
} from 'lucide-react';
import type { AiSettings, ReadingMemory, ServerNetworkSettings, ShortcutConfig, Thread } from '../../shared/types';
import { api } from '../api';
import { getIntentLabel } from './ThreadDrawer';
import { ModelPicker } from './ModelPicker';
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_LABELS,
  formatEventToShortcut,
} from '../utils/shortcuts';

/* ---------- 1. 全书段评筛选抽屉 ---------- */
export const AllNotesModal: React.FC<{
  bookId: string;
  onJumpToThread: (thread: Thread) => void;
  onClose: () => void;
}> = ({ bookId, onJumpToThread, onClose }) => {
  const [tag, setTag] = useState<string>('all');
  const [q, setQ] = useState('');
  const [threads, setThreads] = useState<Thread[]>([]);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const list = await api.listThreads(bookId, { tag, q });
      setThreads(list);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(() => void load(), 150);
    return () => clearTimeout(t);
  }, [bookId, tag, q]);

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/35">
      <div
        className="w-full max-w-lg h-full flex flex-col border-l shadow-xl"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b" style={{ borderColor: 'var(--border-color)' }}>
          <div className="flex items-center gap-2 font-semibold text-sm">
            <Filter className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            全书段评检索（{threads.length}）
          </div>
          <button onClick={onClose} className="p-1 cursor-pointer" style={{ color: 'var(--text-muted)' }}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3 space-y-2 border-b" style={{ borderColor: 'var(--border-color)' }}>
          <div
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg border"
            style={{ backgroundColor: 'var(--bg-page)', borderColor: 'var(--border-color)' }}
          >
            <Search className="w-4 h-4" style={{ color: 'var(--text-muted)' }} />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜原文摘录、提问或 AI 回复关键词…"
              className="flex-1 bg-transparent outline-none text-sm"
            />
          </div>
          <div className="flex flex-wrap gap-1.5 text-xs">
            {(['all', 'note', 'explain', 'logic', 'background', 'compare', 'custom'] as const).map((k) => (
              <button
                key={k}
                onClick={() => setTag(k)}
                className="px-2.5 py-1 rounded-full border cursor-pointer"
                style={{
                  backgroundColor: tag === k ? 'var(--accent)' : 'var(--bg-page)',
                  color: tag === k ? '#fff' : 'var(--text-main)',
                  borderColor: tag === k ? 'var(--accent)' : 'var(--border-color)',
                }}
              >
                {k === 'all' ? '全部' : getIntentLabel(k)}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
          {loading && <div className="text-xs text-center py-6 opacity-60">检索中…</div>}
          {!loading && threads.length === 0 && (
            <div className="text-xs text-center py-10" style={{ color: 'var(--text-muted)' }}>
              暂无匹配的笔记或问答记录。在正文中划选任意文字即可「记笔记」或「问 AI」。
            </div>
          )}
          {threads.map((th) => (
            <div
              key={th.id}
              onClick={() => {
                onJumpToThread(th);
                onClose();
              }}
              className="p-3 rounded-xl border cursor-pointer hover:opacity-95 transition-opacity space-y-1.5"
              style={{ backgroundColor: 'var(--bg-page)', borderColor: 'var(--border-color)' }}
            >
              <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
                <span className="inline-flex items-center gap-1.5">
                  {th.kind === 'note' ? (
                    <NotebookPen className="w-3 h-3" style={{ color: '#c98a2e' }} />
                  ) : (
                    <Sparkles className="w-3 h-3" style={{ color: 'var(--accent)' }} />
                  )}
                  第 {th.chapterIndex + 1} 章 · 第 {th.paraIndex + 1} 段 ·{' '}
                  <strong style={{ color: th.kind === 'note' ? '#c98a2e' : 'var(--accent)' }}>
                    {th.kind === 'note' ? '读书笔记' : getIntentLabel(th.intentTag)}
                  </strong>
                </span>
                <span>
                  {th.kind === 'note' && th.messages.length === 0 ? '本地笔记' : `${th.messages.length} 条消息`}
                </span>
              </div>
              <div
                className="text-xs reading-serif line-clamp-2 pl-2 border-l-2"
                style={{ borderColor: th.kind === 'note' ? '#c98a2e' : 'var(--accent)' }}
              >
                {th.selectedText}
              </div>
              {th.noteContent.trim() && (
                <div className="text-xs line-clamp-2" style={{ color: 'var(--text-main)' }}>
                  {th.noteContent.trim()}
                </div>
              )}
              {th.messages.length > 0 && (
                <div className="text-xs line-clamp-2" style={{ color: 'var(--text-muted)' }}>
                  {th.messages[th.messages.length - 1].content.replace(/[*_`#>]/g, '')}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

/* ---------- 2. 全局读书记忆面板 ---------- */
export const MemoryModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [memories, setMemories] = useState<ReadingMemory[]>([]);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [tags, setTags] = useState('');

  const load = async () => setMemories(await api.listMemories());
  useEffect(() => {
    void load();
  }, []);

  const handleAdd = async () => {
    if (!title.trim() || !content.trim()) return;
    await api.createMemory({
      title: title.trim(),
      content: content.trim(),
      tags: tags
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    });
    setTitle('');
    setContent('');
    setTags('');
    await load();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        className="w-full max-w-xl max-h-[85vh] flex flex-col rounded-2xl border shadow-2xl overflow-hidden"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b" style={{ borderColor: 'var(--border-color)' }}>
          <div className="flex items-center gap-2 font-semibold text-sm">
            <Brain className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            全局读书记忆（独立本地存储 · 按开关注入 AI）
          </div>
          <button onClick={onClose} className="p-1 cursor-pointer" style={{ color: 'var(--text-muted)' }}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 border-b space-y-2" style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-page)' }}>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="记忆标题（如：我的知识背景 / 社科阅读偏好）"
            className="w-full px-3 py-1.5 rounded-lg border text-sm bg-transparent outline-none"
            style={{ borderColor: 'var(--border-color)' }}
          />
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={2}
            placeholder="内容（如：熟悉计算机体系结构，读社会学著作时希望多补欧洲近代史脉络…）"
            className="w-full px-3 py-1.5 rounded-lg border text-sm bg-transparent outline-none resize-none"
            style={{ borderColor: 'var(--border-color)' }}
          />
          <div className="flex gap-2">
            <input
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="标签（空格或逗号分隔，可选）"
              className="flex-1 px-3 py-1.5 rounded-lg border text-xs bg-transparent outline-none"
              style={{ borderColor: 'var(--border-color)' }}
            />
            <button
              onClick={() => void handleAdd()}
              disabled={!title.trim() || !content.trim()}
              className="px-3.5 py-1.5 rounded-lg text-xs text-white flex items-center gap-1 cursor-pointer disabled:opacity-40"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <Plus className="w-3.5 h-3.5" />
              添加记忆
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {memories.length === 0 && (
            <div className="text-xs text-center py-8" style={{ color: 'var(--text-muted)' }}>
              还没有读书记忆。开启的记忆会在你向 AI 提问时自动作为背景参考注入。
            </div>
          )}
          {memories.map((m) => (
            <div
              key={m.id}
              className="p-3 rounded-xl border flex items-start justify-between gap-3"
              style={{ backgroundColor: 'var(--bg-page)', borderColor: 'var(--border-color)' }}
            >
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-sm">{m.title}</span>
                  {m.tags.map((t) => (
                    <span
                      key={t}
                      className="text-[11px] px-1.5 py-0.5 rounded"
                      style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
                    >
                      {t}
                    </span>
                  ))}
                </div>
                <div className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  {m.content}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={async () => {
                    await api.updateMemory(m.id, { enabled: !m.enabled });
                    await load();
                  }}
                  className="text-xs px-2 py-1 rounded border cursor-pointer"
                  style={{
                    backgroundColor: m.enabled ? 'var(--accent-soft)' : 'transparent',
                    borderColor: m.enabled ? 'var(--accent)' : 'var(--border-color)',
                    color: m.enabled ? 'var(--accent)' : 'var(--text-muted)',
                  }}
                >
                  {m.enabled ? '已启用' : '已关闭'}
                </button>
                <button
                  onClick={async () => {
                    await api.deleteMemory(m.id);
                    await load();
                  }}
                  className="p-1 opacity-60 hover:opacity-100 cursor-pointer"
                  title="删除"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

/* ---------- 3. AI 接口与数据/局域网/快捷键设置面板 ---------- */
export const SettingsModal: React.FC<{
  initialTab?: 'ai' | 'data' | 'shortcuts';
  shortcuts: ShortcutConfig;
  onShortcutsChange: (next: ShortcutConfig) => void;
  onSettingsSaved?: (settings: AiSettings, models: string[]) => void;
  onClose: () => void;
  onDataChanged?: () => Promise<void>;
}> = ({ initialTab = 'ai', shortcuts, onShortcutsChange, onSettingsSaved, onClose, onDataChanged }) => {
  const [tab, setTab] = useState<'ai' | 'data' | 'shortcuts'>(initialTab);
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [extra, setExtra] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [saved, setSaved] = useState(false);
  const [recordingKey, setRecordingKey] = useState<keyof ShortcutConfig | null>(null);

  // Network & backup states
  const [network, setNetwork] = useState<ServerNetworkSettings | null>(null);
  const [lanSaving, setLanSaving] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [includeApiKey, setIncludeApiKey] = useState(false);
  const [restoreMode, setRestoreMode] = useState<'merge' | 'replace'>('merge');
  const [restoring, setRestoring] = useState(false);
  const [backupMsg, setBackupMsg] = useState<string | null>(null);
  const backupInputRef = useRef<HTMLInputElement | null>(null);

  const fetchModels = async (fallbackModel?: string): Promise<string[]> => {
    setModelsLoading(true);
    try {
      const ms = await api.listModels().catch(() => (fallbackModel ? [fallbackModel] : []));
      setModels(ms);
      return ms;
    } finally {
      setModelsLoading(false);
    }
  };

  useEffect(() => {
    void (async () => {
      const [s, net] = await Promise.all([
        api.getSettings(),
        api.getNetworkSettings().catch(() => null),
      ]);
      setSettings(s);
      setBaseUrl(s.baseUrl);
      setModel(s.model);
      setExtra(s.systemPromptExtra);
      if (net) setNetwork(net);
      await fetchModels(s.model);
    })();
  }, []);

  useEffect(() => {
    if (!recordingKey) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecordingKey(null);
        return;
      }
      const combo = formatEventToShortcut(e);
      if (!combo) return;
      onShortcutsChange({ ...shortcuts, [recordingKey]: combo });
      setRecordingKey(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recordingKey, shortcuts, onShortcutsChange]);

  const handleSave = async () => {
    const s = await api.saveSettings({
      baseUrl,
      apiKey: apiKey.trim() || undefined,
      model,
      systemPromptExtra: extra,
    });
    setSettings(s);
    setApiKey('');
    setSaved(true);
    setTimeout(() => setSaved(false), 1800);
    const ms = await fetchModels(s.model);
    onSettingsSaved?.(s, ms);
  };

  const handleToggleLan = async () => {
    if (!network || lanSaving) return;
    setLanSaving(true);
    try {
      const updated = await api.saveNetworkSettings(!network.lanEnabled);
      setNetwork(updated);
    } finally {
      setLanSaving(false);
    }
  };

  const handleCopy = async (url: string) => {
    await navigator.clipboard.writeText(url).catch(() => {});
    setCopiedUrl(url);
    setTimeout(() => setCopiedUrl(null), 1500);
  };

  const handleRestoreFile = async (file: File | undefined) => {
    if (!file) return;
    if (
      restoreMode === 'replace' &&
      !confirm('「覆盖恢复」会清空当前书架与段评后再导入备份（系统会自动先生成本地 .bak 快照）。确认继续吗？')
    ) {
      if (backupInputRef.current) backupInputRef.current.value = '';
      return;
    }
    setRestoring(true);
    setBackupMsg(null);
    try {
      const res = await api.restoreBackupFile(file, restoreMode);
      setBackupMsg(`恢复完成：已导入 ${res.booksImported} 本书、${res.memoriesImported} 条记忆。`);
      if (onDataChanged) await onDataChanged();
    } catch (e: any) {
      setBackupMsg(`恢复失败：${e.message || e}`);
    } finally {
      setRestoring(false);
      if (backupInputRef.current) backupInputRef.current.value = '';
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        className="w-full max-w-lg max-h-[88vh] flex flex-col rounded-2xl border shadow-2xl overflow-hidden"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b" style={{ borderColor: 'var(--border-color)' }}>
          <div className="flex items-center gap-2 font-semibold text-sm">
            <Settings className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            设置与数据管理
          </div>
          <button onClick={onClose} className="p-1 cursor-pointer" style={{ color: 'var(--text-muted)' }}>
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b px-5 gap-4 text-xs" style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-page)' }}>
          <button
            onClick={() => setTab('ai')}
            className="py-2.5 border-b-2 font-medium cursor-pointer transition-colors"
            style={{
              borderColor: tab === 'ai' ? 'var(--accent)' : 'transparent',
              color: tab === 'ai' ? 'var(--accent)' : 'var(--text-muted)',
            }}
          >
            AI 模型与接口
          </button>
          <button
            onClick={() => setTab('data')}
            className="py-2.5 border-b-2 font-medium cursor-pointer transition-colors"
            style={{
              borderColor: tab === 'data' ? 'var(--accent)' : 'transparent',
              color: tab === 'data' ? 'var(--accent)' : 'var(--text-muted)',
            }}
          >
            局域网与数据备份
          </button>
          <button
            onClick={() => setTab('shortcuts')}
            className="py-2.5 border-b-2 font-medium cursor-pointer transition-colors inline-flex items-center gap-1"
            style={{
              borderColor: tab === 'shortcuts' ? 'var(--accent)' : 'transparent',
              color: tab === 'shortcuts' ? 'var(--accent)' : 'var(--text-muted)',
            }}
          >
            <Keyboard className="w-3.5 h-3.5" />
            快捷键
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-sm">
          {tab === 'ai' ? (
            <>
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>
                  OpenAI-Compatible Base URL
                </label>
                <input
                  value={baseUrl}
                  spellCheck={false}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border bg-transparent outline-none text-xs"
                  style={{ borderColor: 'var(--border-color)' }}
                />
              </div>
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>
                  API Key {settings?.hasApiKey ? `（当前：${settings.apiKeyMasked}，留空不改）` : '（未配置）'}
                </label>
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="输入新 Key 覆盖 .env.local"
                  className="w-full px-3 py-2 rounded-lg border bg-transparent outline-none text-xs"
                  style={{ borderColor: 'var(--border-color)' }}
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    默认模型（已拉取 {models.length} 个可用模型，也可在提问框内随时切换）
                  </label>
                  <button
                    type="button"
                    onClick={() => void fetchModels(model)}
                    disabled={modelsLoading}
                    className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded hover:opacity-80 cursor-pointer disabled:opacity-40"
                    style={{ color: 'var(--accent)', backgroundColor: 'var(--accent-soft)' }}
                    title="重新拉取可用模型列表"
                  >
                    <RefreshCw className={`w-3 h-3 ${modelsLoading ? 'animate-spin' : ''}`} />
                    刷新
                  </button>
                </div>
                <ModelPicker
                  value={model}
                  models={models}
                  loading={modelsLoading}
                  placement="down"
                  onChange={setModel}
                />
              </div>
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>
                  附加陪读系统提示词（可选）
                </label>
                <textarea
                  value={extra}
                  onChange={(e) => setExtra(e.target.value)}
                  rows={3}
                  placeholder="例如：优先用简洁中文回答，涉及哲学概念请附英文原词…"
                  className="w-full px-3 py-2 rounded-lg border bg-transparent outline-none text-xs resize-none"
                  style={{ borderColor: 'var(--border-color)' }}
                />
              </div>
              <div className="flex justify-end pt-1">
                <button
                  onClick={() => void handleSave()}
                  className="px-4 py-2 rounded-lg text-xs text-white flex items-center gap-1.5 cursor-pointer"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  {saved && <Check className="w-3.5 h-3.5" />}
                  {saved ? '已保存' : '保存设置'}
                </button>
              </div>
            </>
          ) : tab === 'data' ? (
            <>
              {/* LAN access section */}
              <div
                className="p-3.5 rounded-xl border space-y-2.5"
                style={{ backgroundColor: 'var(--bg-page)', borderColor: 'var(--border-color)' }}
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-1.5 font-medium text-xs">
                      <Wifi className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                      局域网平板同步访问
                    </div>
                    <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      开启后同一 Wi-Fi 下的平板/手机浏览器可直接打开墨伴阅读
                    </div>
                  </div>
                  <button
                    onClick={() => void handleToggleLan()}
                    disabled={!network || lanSaving}
                    className="px-3 py-1.5 rounded-lg text-xs border cursor-pointer shrink-0 disabled:opacity-50"
                    style={{
                      backgroundColor: network?.lanEnabled ? 'var(--accent)' : 'transparent',
                      color: network?.lanEnabled ? '#fff' : 'var(--text-main)',
                      borderColor: network?.lanEnabled ? 'var(--accent)' : 'var(--border-color)',
                    }}
                  >
                    {lanSaving ? '切换中…' : network?.lanEnabled ? '已开启 (0.0.0.0)' : '仅本机 (127.0.0.1)'}
                  </button>
                </div>

                {network?.lanEnabled && network.lanUrls.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    {network.lanUrls.map((u) => (
                      <div
                        key={u}
                        className="flex items-center justify-between px-2.5 py-1.5 rounded-lg border text-xs"
                        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
                      >
                        <span className="font-mono text-[11px] truncate">{u}</span>
                        <button
                          onClick={() => void handleCopy(u)}
                          className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded cursor-pointer shrink-0"
                          style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                        >
                          {copiedUrl === u ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          {copiedUrl === u ? '已复制' : '复制'}
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {network?.dbPath && (
                  <div className="text-[11px] pt-1 break-all" style={{ color: 'var(--text-muted)' }}>
                    当前数据库：<span className="font-mono">{network.dbPath}</span>
                  </div>
                )}
              </div>

              {/* Full library backup & restore */}
              <div
                className="p-3.5 rounded-xl border space-y-3"
                style={{ backgroundColor: 'var(--bg-page)', borderColor: 'var(--border-color)' }}
              >
                <div className="flex items-center gap-1.5 font-medium text-xs">
                  <Database className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                  全库备份与恢复（.moban-backup.json）
                </div>
                <div className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  包含全部书籍、段落、原著绑定关系、段内 AI 对话串及全局读书记忆。单书阅读包与 Markdown 笔记可在书架卡片或阅读页顶栏单独导出。
                </div>

                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeApiKey}
                    onChange={(e) => setIncludeApiKey(e.target.checked)}
                  />
                  <span>导出备份时包含 API Key（默认不导出以防误泄）</span>
                </label>

                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={api.getExportBackupUrl(includeApiKey)}
                    download
                    className="px-3 py-1.5 rounded-lg text-xs text-white inline-flex items-center gap-1.5 cursor-pointer"
                    style={{ backgroundColor: 'var(--accent)' }}
                  >
                    <Download className="w-3.5 h-3.5" />
                    导出全库备份
                  </a>

                  <select
                    value={restoreMode}
                    onChange={(e) => setRestoreMode(e.target.value as 'merge' | 'replace')}
                    className="px-2 py-1.5 rounded-lg border text-xs bg-transparent outline-none"
                    style={{ borderColor: 'var(--border-color)', color: 'var(--text-main)' }}
                  >
                    <option value="merge">恢复模式：合并追加</option>
                    <option value="replace">恢复模式：清空并覆盖</option>
                  </select>

                  <input
                    ref={backupInputRef}
                    type="file"
                    accept=".json,.moban-backup.json"
                    className="hidden"
                    onChange={(e) => void handleRestoreFile(e.target.files?.[0])}
                  />
                  <button
                    onClick={() => backupInputRef.current?.click()}
                    disabled={restoring}
                    className="px-3 py-1.5 rounded-lg text-xs border inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-surface)' }}
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {restoring ? '恢复中…' : '选择备份文件恢复'}
                  </button>
                </div>

                {backupMsg && (
                  <div
                    className="text-xs px-2.5 py-2 rounded-lg border"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
                  >
                    {backupMsg}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span style={{ color: 'var(--text-muted)' }}>
                  点击任意快捷键后按下新的组合键即可修改（按 Esc 取消录制）
                </span>
                <button
                  type="button"
                  onClick={() => onShortcutsChange({ ...DEFAULT_SHORTCUTS })}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border cursor-pointer shrink-0"
                  style={{ borderColor: 'var(--border-color)', color: 'var(--accent)' }}
                >
                  <RotateCcw className="w-3 h-3" />
                  恢复默认
                </button>
              </div>
              <div className="space-y-1.5">
                {(Object.keys(SHORTCUT_LABELS) as Array<keyof ShortcutConfig>).map((key) => {
                  const isRec = recordingKey === key;
                  return (
                    <div
                      key={key}
                      className="flex items-center justify-between px-3 py-2 rounded-xl border text-xs"
                      style={{ backgroundColor: 'var(--bg-page)', borderColor: 'var(--border-color)' }}
                    >
                      <span>{SHORTCUT_LABELS[key]}</span>
                      <button
                        type="button"
                        onClick={() => setRecordingKey(isRec ? null : key)}
                        className="px-2.5 py-1 rounded-lg border font-mono text-[11px] cursor-pointer min-w-[110px] text-center"
                        style={{
                          borderColor: isRec ? 'var(--accent)' : 'var(--border-color)',
                          backgroundColor: isRec ? 'var(--accent-soft)' : 'var(--bg-surface)',
                          color: isRec ? 'var(--accent)' : 'var(--text-main)',
                        }}
                      >
                        {isRec ? '请按下组合键…' : shortcuts[key]}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
