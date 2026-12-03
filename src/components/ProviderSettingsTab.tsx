import React, { useEffect, useState } from 'react';
import { Check, Loader2, Plug, Plus, RefreshCw, Trash2 } from 'lucide-react';
import type { AiProtocol, AiSettings, PublicAiProvider } from '../../shared/types';
import { api } from '../api';
import { ModelPicker } from './ModelPicker';

interface ProviderTemplate {
  label: string;
  name: string;
  protocol: AiProtocol;
  baseUrl: string;
  model: string;
}

const PROVIDER_TEMPLATES: ProviderTemplate[] = [
  {
    label: 'Gemini 官方',
    name: 'Google Gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-flash',
  },
  {
    label: 'Gemini (OAI)',
    name: 'Gemini (OpenAI兼容)',
    protocol: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
  },
  {
    label: 'OpenCode Go',
    name: 'OpenCode Go',
    protocol: 'openai',
    baseUrl: 'https://opencode.ai/zen/go/v1',
    model: 'deepseek-v4.1-flash',
  },
  {
    label: 'DeepSeek',
    name: 'DeepSeek',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    label: 'OpenAI',
    name: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
  {
    label: 'OpenRouter',
    name: 'OpenRouter',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'google/gemini-2.5-flash',
  },
  {
    label: '本地 Ollama',
    name: '本地 Ollama',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
  },
  {
    label: '自定义',
    name: '自定义中转',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: '',
  },
];

interface ProviderSettingsTabProps {
  onSynced?: (settings: AiSettings, models: string[]) => void;
}

export const ProviderSettingsTab: React.FC<ProviderSettingsTabProps> = ({ onSynced }) => {
  const [providers, setProviders] = useState<PublicAiProvider[]>([]);
  const [activeId, setActiveId] = useState('');
  const [selectedId, setSelectedId] = useState('');

  // Form states for selected provider
  const [name, setName] = useState('');
  const [protocol, setProtocol] = useState<AiProtocol>('openai');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [extra, setExtra] = useState('');

  const [models, setModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);

  const loadFormFor = (p: PublicAiProvider | undefined) => {
    if (!p) return;
    setSelectedId(p.id);
    setName(p.name);
    setProtocol(p.protocol);
    setBaseUrl(p.baseUrl);
    setApiKey('');
    setModel(p.model);
    setTestResult(null);
  };

  const fetchModelsFor = async (providerId: string, fallbackModel?: string): Promise<string[]> => {
    setModelsLoading(true);
    try {
      const ms = await api.listModels(providerId).catch(() => (fallbackModel ? [fallbackModel] : []));
      setModels(ms);
      return ms;
    } finally {
      setModelsLoading(false);
    }
  };

  const notifyParent = async (activeProviderId: string) => {
    if (!onSynced) return;
    const [s, ms] = await Promise.all([
      api.getSettings(),
      api.listModels(activeProviderId).catch(() => []),
    ]);
    onSynced(s, ms.length > 0 ? ms : [s.model]);
  };

  useEffect(() => {
    void (async () => {
      const res = await api.listProviders();
      setProviders(res.providers);
      setActiveId(res.activeProviderId);
      setExtra(res.systemPromptExtra);
      const cur = res.providers.find((p) => p.id === res.activeProviderId) || res.providers[0];
      loadFormFor(cur);
      if (cur) await fetchModelsFor(cur.id, cur.model);
    })();
  }, []);

  const selectedProvider = providers.find((p) => p.id === selectedId) || null;

  const handleAddTemplate = async (tpl: ProviderTemplate) => {
    const res = await api.createProvider({
      name: tpl.name,
      protocol: tpl.protocol,
      baseUrl: tpl.baseUrl,
      model: tpl.model,
      activate: false,
    });
    setProviders(res.providers);
    setActiveId(res.activeProviderId);
    loadFormFor(res.provider);
    setModels(tpl.model ? [tpl.model] : []);
    await notifyParent(res.activeProviderId);
  };

  const handleSaveProvider = async () => {
    if (!selectedId) return;
    const res = await api.updateProvider(selectedId, {
      name,
      protocol,
      baseUrl,
      apiKey: apiKey.trim() || undefined,
      model,
    });
    await api.saveSettings({ systemPromptExtra: extra });
    setProviders(res.providers);
    setApiKey('');
    setSavedFlash(true);
    setTimeout(() => setSavedFlash(false), 1600);
    const ms = await fetchModelsFor(selectedId, res.provider.model);
    if (selectedId === activeId && onSynced) {
      const s = await api.getSettings();
      onSynced(s, ms);
    } else {
      await notifyParent(activeId);
    }
  };

  const handleActivate = async (id: string) => {
    const res = await api.activateProvider(id);
    setProviders(res.providers);
    setActiveId(res.activeProviderId);
    const target = res.providers.find((p) => p.id === id);
    if (target) {
      loadFormFor(target);
      const ms = await fetchModelsFor(target.id, target.model);
      onSynced?.(res.settings, ms);
    }
  };

  const handleDelete = async (id: string) => {
    const target = providers.find((p) => p.id === id);
    if (!target) return;
    if (!confirm(`确定删除提供商「${target.name}」吗？`)) return;
    const res = await api.deleteProvider(id);
    setProviders(res.providers);
    setActiveId(res.activeProviderId);
    if (selectedId === id) {
      const next = res.providers.find((p) => p.id === res.activeProviderId) || res.providers[0];
      loadFormFor(next);
      if (next) await fetchModelsFor(next.id, next.model);
    }
    await notifyParent(res.activeProviderId);
  };

  const handleTest = async () => {
    if (!selectedId || testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      // Save unsaved edits first so test uses latest URL/Key/protocol
      const upd = await api.updateProvider(selectedId, {
        name,
        protocol,
        baseUrl,
        apiKey: apiKey.trim() || undefined,
        model,
      });
      setProviders(upd.providers);
      setApiKey('');
      const res = await api.testProvider(selectedId);
      setModels(res.models);
      if (res.ok) {
        setTestResult({
          ok: true,
          msg: `连接成功（${res.latencyMs}ms），已拉取 ${res.models.length} 个可用模型`,
        });
        if (!model.trim() && res.models[0]) setModel(res.models[0]);
      } else {
        setTestResult({ ok: false, msg: res.error || '连接失败，请检查地址与 API Key' });
      }
      if (selectedId === activeId && onSynced) {
        const s = await api.getSettings();
        onSynced(s, res.models);
      }
    } catch (e: any) {
      setTestResult({ ok: false, msg: String(e?.message || e) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Quick-add preset templates */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
          一键添加提供商预设（可存多个 API，在提问框随时秒切）：
        </div>
        <div className="flex flex-wrap gap-1.5">
          {PROVIDER_TEMPLATES.map((tpl) => (
            <button
              key={tpl.label}
              type="button"
              onClick={() => void handleAddTemplate(tpl)}
              className="px-2 py-1 rounded-lg border text-[11px] inline-flex items-center gap-1 cursor-pointer hover:opacity-85"
              style={{
                borderColor: 'var(--border-color)',
                backgroundColor: 'var(--bg-page)',
                color: 'var(--text-main)',
              }}
            >
              <Plus className="w-3 h-3" style={{ color: 'var(--accent)' }} />
              {tpl.label}
            </button>
          ))}
        </div>
      </div>

      {/* Saved providers list */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
          已保存的提供商（{providers.length}）：
        </div>
        <div className="space-y-1.5 max-h-40 overflow-y-auto pr-0.5">
          {providers.map((p) => {
            const isActive = p.id === activeId;
            const isSelected = p.id === selectedId;
            return (
              <div
                key={p.id}
                onClick={() => {
                  loadFormFor(p);
                  void fetchModelsFor(p.id, p.model);
                }}
                className="px-3 py-2 rounded-xl border flex items-center justify-between gap-2 cursor-pointer transition-colors"
                style={{
                  borderColor: isSelected ? 'var(--accent)' : 'var(--border-color)',
                  backgroundColor: isSelected ? 'var(--accent-soft)' : 'var(--bg-page)',
                }}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-xs font-medium">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: isActive ? '#16a34a' : 'var(--border-color)' }}
                      title={isActive ? '当前正在使用' : '未激活'}
                    />
                    <span className="truncate">{p.name}</span>
                    <span
                      className="text-[10px] px-1.5 py-0.2 rounded uppercase font-mono shrink-0"
                      style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
                    >
                      {p.protocol}
                    </span>
                    {!p.hasApiKey && !p.baseUrl.includes('127.0.0.1') && !p.baseUrl.includes('localhost') && (
                      <span className="text-[10px] text-amber-600 dark:text-amber-400 shrink-0">缺 Key</span>
                    )}
                  </div>
                  <div className="text-[11px] truncate font-mono mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {p.model || '(未设默认模型)'} · {p.baseUrl}
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                  {isActive ? (
                    <span
                      className="text-[10.5px] px-2 py-0.5 rounded-full font-medium"
                      style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
                    >
                      使用中
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleActivate(p.id)}
                      className="text-[11px] px-2 py-0.5 rounded-lg border cursor-pointer hover:opacity-85"
                      style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-surface)' }}
                    >
                      启用
                    </button>
                  )}
                  {providers.length > 1 && (
                    <button
                      type="button"
                      onClick={() => void handleDelete(p.id)}
                      className="p-1 opacity-60 hover:opacity-100 cursor-pointer"
                      title="删除此提供商"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Selected provider editor */}
      {selectedProvider && (
        <div
          className="p-3.5 rounded-xl border space-y-3"
          style={{ backgroundColor: 'var(--bg-page)', borderColor: 'var(--border-color)' }}
        >
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
                显示名称
              </label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg border bg-transparent outline-none text-xs"
                style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-surface)' }}
              />
            </div>
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
                接口协议
              </label>
              <select
                value={protocol}
                onChange={(e) => setProtocol(e.target.value as AiProtocol)}
                className="w-full px-2.5 py-1.5 rounded-lg border outline-none text-xs"
                style={{
                  borderColor: 'var(--border-color)',
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-main)',
                }}
              >
                <option value="openai">OpenAI 兼容 (/chat/completions)</option>
                <option value="gemini">Google Gemini 原生 (:streamGenerateContent)</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
              Base URL
            </label>
            <input
              value={baseUrl}
              spellCheck={false}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder={
                protocol === 'gemini'
                  ? 'https://generativelanguage.googleapis.com/v1beta'
                  : 'https://api.openai.com/v1'
              }
              className="w-full px-2.5 py-1.5 rounded-lg border outline-none text-xs font-mono"
              style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-surface)' }}
            />
          </div>

          <div>
            <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
              API Key{' '}
              {selectedProvider.hasApiKey
                ? `（已存：${selectedProvider.apiKeyMasked}，留空不改）`
                : '（未配置，本地 Ollama 可留空）'}
            </label>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="粘贴 API Key…"
              className="w-full px-2.5 py-1.5 rounded-lg border outline-none text-xs"
              style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-surface)' }}
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                默认模型（已拉取 {models.length} 个，可搜索或手填）
              </label>
              <button
                type="button"
                onClick={() => void fetchModelsFor(selectedId, model)}
                disabled={modelsLoading}
                className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded hover:opacity-80 cursor-pointer disabled:opacity-40"
                style={{ color: 'var(--accent)', backgroundColor: 'var(--accent-soft)' }}
              >
                <RefreshCw className={`w-3 h-3 ${modelsLoading ? 'animate-spin' : ''}`} />
                拉取模型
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

          {testResult && (
            <div
              className="text-xs px-2.5 py-1.5 rounded-lg border"
              style={{
                borderColor: testResult.ok ? '#16a34a66' : '#dc262666',
                backgroundColor: testResult.ok ? 'rgba(22,163,74,0.08)' : 'rgba(220,38,38,0.08)',
                color: testResult.ok ? '#15803d' : '#dc2626',
              }}
            >
              {testResult.msg}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={() => void handleTest()}
              disabled={testing}
              className="px-3 py-1.5 rounded-lg text-xs border inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-surface)' }}
            >
              {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plug className="w-3.5 h-3.5" />}
              测试连接并拉取模型
            </button>
            <button
              type="button"
              onClick={() => void handleSaveProvider()}
              className="px-4 py-1.5 rounded-lg text-xs text-white inline-flex items-center gap-1.5 cursor-pointer"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              {savedFlash && <Check className="w-3.5 h-3.5" />}
              {savedFlash ? '已保存' : '保存配置'}
            </button>
          </div>
        </div>
      )}

      {/* Shared global reading system prompt extra */}
      <div>
        <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
          全局附加陪读系统提示词（所有提供商共用，可选）
        </label>
        <textarea
          value={extra}
          onChange={(e) => setExtra(e.target.value)}
          rows={2}
          placeholder="例如：优先用简洁中文回答，涉及哲学概念请附英文/德文原词…"
          className="w-full px-3 py-2 rounded-lg border bg-transparent outline-none text-xs resize-none"
          style={{ borderColor: 'var(--border-color)' }}
        />
      </div>
    </div>
  );
};
