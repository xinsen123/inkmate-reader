import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AiProtocol,
  AiProviderRecord,
  AiSettings,
  GlossaryTerm,
  PublicAiProvider,
  ReadingMemory,
} from '../shared/types.ts';
import type { ReaderDB } from './db.ts';

export function loadEnvLocal(projectRoot: string): Record<string, string> {
  const envPath = path.join(projectRoot, '.env.local');
  const out: Record<string, string> = {};
  if (!fs.existsSync(envPath)) return out;
  const raw = fs.readFileSync(envPath, 'utf-8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    out[k] = v;
  }
  return out;
}

export function maskKey(key: string): string {
  if (!key) return '';
  if (key.length <= 10) return '***';
  return `${key.slice(0, 6)}...${key.slice(-4)}`;
}

function inferProviderName(baseUrl: string, protocol: AiProtocol): string {
  const low = baseUrl.toLowerCase();
  if (low.includes('opencode.ai')) return 'OpenCode Go';
  if (low.includes('generativelanguage.googleapis.com') || protocol === 'gemini') return 'Google Gemini';
  if (low.includes('deepseek.com')) return 'DeepSeek';
  if (low.includes('openrouter.ai')) return 'OpenRouter';
  if (low.includes('openai.com')) return 'OpenAI';
  if (low.includes('11434') || low.includes('localhost')) return '本地模型 (Ollama)';
  return '默认接口';
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function toPublicProvider(p: AiProviderRecord): PublicAiProvider {
  return {
    id: p.id,
    name: p.name,
    protocol: p.protocol,
    baseUrl: p.baseUrl,
    apiKeyMasked: maskKey(p.apiKey),
    hasApiKey: Boolean(p.apiKey),
    model: p.model,
  };
}

export function ensureProviders(
  db: ReaderDB,
  envDefaults: Record<string, string>
): { providers: AiProviderRecord[]; activeProviderId: string } {
  const raw = db.getSetting('ai_providers_json');
  let providers: AiProviderRecord[] = [];
  if (raw) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        providers = arr
          .filter((x) => x && typeof x.baseUrl === 'string')
          .map((x) => ({
            id: String(x.id || crypto.randomUUID()),
            name: String(x.name || '未命名接口').trim(),
            protocol: (x.protocol === 'gemini' ? 'gemini' : 'openai') as AiProtocol,
            baseUrl: normalizeBaseUrl(String(x.baseUrl || '')),
            apiKey: String(x.apiKey || ''),
            model: String(x.model || '').trim(),
          }));
      }
    } catch {
      providers = [];
    }
  }

  if (providers.length === 0) {
    const legacyUrl = normalizeBaseUrl(
      db.getSetting('ai_base_url') || envDefaults.AI_BASE_URL || 'https://opencode.ai/zen/go/v1'
    );
    const legacyKey = db.getSetting('ai_api_key') || envDefaults.AI_API_KEY || '';
    const legacyModel = db.getSetting('ai_model') || envDefaults.AI_MODEL || 'deepseek-v4.1-flash';
    const protocol: AiProtocol =
      legacyUrl.includes('generativelanguage.googleapis.com') && !legacyUrl.includes('/openai')
        ? 'gemini'
        : 'openai';
    const migrated: AiProviderRecord = {
      id: 'default-provider',
      name: inferProviderName(legacyUrl, protocol),
      protocol,
      baseUrl: legacyUrl,
      apiKey: legacyKey,
      model: legacyModel,
    };
    providers = [migrated];
    db.setSetting('ai_providers_json', JSON.stringify(providers));
    db.setSetting('ai_active_provider_id', migrated.id);
    return { providers, activeProviderId: migrated.id };
  }

  let activeId = db.getSetting('ai_active_provider_id') || '';
  if (!providers.some((p) => p.id === activeId)) {
    activeId = providers[0].id;
    db.setSetting('ai_active_provider_id', activeId);
  }
  return { providers, activeProviderId: activeId };
}

function saveProvidersState(db: ReaderDB, providers: AiProviderRecord[], activeProviderId: string) {
  db.setSetting('ai_providers_json', JSON.stringify(providers));
  db.setSetting('ai_active_provider_id', activeProviderId);
  // Mirror active provider to legacy keys for full backward compatibility
  const active = providers.find((p) => p.id === activeProviderId) || providers[0];
  if (active) {
    db.setSetting('ai_base_url', active.baseUrl);
    if (active.apiKey) db.setSetting('ai_api_key', active.apiKey);
    db.setSetting('ai_model', active.model);
  }
}

export function createProvider(
  db: ReaderDB,
  envDefaults: Record<string, string>,
  input: {
    name: string;
    protocol: AiProtocol;
    baseUrl: string;
    apiKey?: string;
    model: string;
    activate?: boolean;
  }
): { provider: PublicAiProvider; providers: PublicAiProvider[]; activeProviderId: string } {
  const state = ensureProviders(db, envDefaults);
  const record: AiProviderRecord = {
    id: crypto.randomUUID(),
    name: input.name.trim() || inferProviderName(input.baseUrl, input.protocol),
    protocol: input.protocol === 'gemini' ? 'gemini' : 'openai',
    baseUrl: normalizeBaseUrl(input.baseUrl),
    apiKey: (input.apiKey || '').trim(),
    model: input.model.trim(),
  };
  const nextList = [...state.providers, record];
  const nextActive = input.activate !== false ? record.id : state.activeProviderId;
  saveProvidersState(db, nextList, nextActive);
  return {
    provider: toPublicProvider(record),
    providers: nextList.map(toPublicProvider),
    activeProviderId: nextActive,
  };
}

export function updateProvider(
  db: ReaderDB,
  envDefaults: Record<string, string>,
  id: string,
  patch: {
    name?: string;
    protocol?: AiProtocol;
    baseUrl?: string;
    apiKey?: string;
    clearApiKey?: boolean;
    model?: string;
  }
): { provider: PublicAiProvider; providers: PublicAiProvider[]; activeProviderId: string } | null {
  const state = ensureProviders(db, envDefaults);
  const idx = state.providers.findIndex((p) => p.id === id);
  if (idx < 0) return null;
  const cur = state.providers[idx];
  const updated: AiProviderRecord = {
    ...cur,
    name: patch.name !== undefined ? patch.name.trim() || cur.name : cur.name,
    protocol: patch.protocol !== undefined ? (patch.protocol === 'gemini' ? 'gemini' : 'openai') : cur.protocol,
    baseUrl: patch.baseUrl !== undefined ? normalizeBaseUrl(patch.baseUrl) : cur.baseUrl,
    apiKey: patch.clearApiKey
      ? ''
      : patch.apiKey !== undefined && patch.apiKey.trim()
        ? patch.apiKey.trim()
        : cur.apiKey,
    model: patch.model !== undefined ? patch.model.trim() : cur.model,
  };
  const nextList = [...state.providers];
  nextList[idx] = updated;
  saveProvidersState(db, nextList, state.activeProviderId);
  return {
    provider: toPublicProvider(updated),
    providers: nextList.map(toPublicProvider),
    activeProviderId: state.activeProviderId,
  };
}

export function deleteProvider(
  db: ReaderDB,
  envDefaults: Record<string, string>,
  id: string
): { providers: PublicAiProvider[]; activeProviderId: string } | null {
  const state = ensureProviders(db, envDefaults);
  if (state.providers.length <= 1) {
    throw new Error('至少保留一个 AI 提供商配置');
  }
  const nextList = state.providers.filter((p) => p.id !== id);
  if (nextList.length === state.providers.length) return null;
  const nextActive = state.activeProviderId === id ? nextList[0].id : state.activeProviderId;
  saveProvidersState(db, nextList, nextActive);
  return {
    providers: nextList.map(toPublicProvider),
    activeProviderId: nextActive,
  };
}

export function activateProvider(
  db: ReaderDB,
  envDefaults: Record<string, string>,
  id: string
): { providers: PublicAiProvider[]; activeProviderId: string; active: AiProviderRecord } | null {
  const state = ensureProviders(db, envDefaults);
  const target = state.providers.find((p) => p.id === id);
  if (!target) return null;
  saveProvidersState(db, state.providers, target.id);
  return {
    providers: state.providers.map(toPublicProvider),
    activeProviderId: target.id,
    active: target,
  };
}

export function getEffectiveAiConfig(
  db: ReaderDB,
  envDefaults: Record<string, string>,
  providerId?: string
) {
  const state = ensureProviders(db, envDefaults);
  const picked =
    (providerId ? state.providers.find((p) => p.id === providerId) : null) ||
    state.providers.find((p) => p.id === state.activeProviderId) ||
    state.providers[0];
  const systemPromptExtra = db.getSetting('ai_system_prompt_extra') || '';
  return {
    providerId: picked.id,
    name: picked.name,
    protocol: picked.protocol,
    baseUrl: picked.baseUrl,
    apiKey: picked.apiKey,
    model: picked.model || 'gemini-2.5-flash',
    systemPromptExtra,
  };
}

export function getPublicAiSettings(db: ReaderDB, envDefaults: Record<string, string>): AiSettings {
  const state = ensureProviders(db, envDefaults);
  const cfg = getEffectiveAiConfig(db, envDefaults);
  return {
    baseUrl: cfg.baseUrl,
    apiKeyMasked: maskKey(cfg.apiKey),
    hasApiKey: Boolean(cfg.apiKey),
    model: cfg.model,
    systemPromptExtra: cfg.systemPromptExtra,
    activeProviderId: state.activeProviderId,
    providers: state.providers.map(toPublicProvider),
  };
}

export async function fetchProviderModels(provider: {
  protocol: AiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
}): Promise<{ ok: boolean; models: string[]; error?: string }> {
  const fallback = provider.model ? [provider.model] : [];
  const baseUrl = normalizeBaseUrl(provider.baseUrl);
  if (!baseUrl) return { ok: false, models: fallback, error: 'Base URL 不能为空' };

  try {
    if (provider.protocol === 'gemini') {
      if (!provider.apiKey) {
        return { ok: false, models: fallback, error: '未填写 Gemini API Key' };
      }
      const res = await fetch(`${baseUrl}/models`, {
        headers: { 'x-goog-api-key': provider.apiKey },
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        return { ok: false, models: fallback, error: `HTTP ${res.status}: ${txt.slice(0, 180)}` };
      }
      const j: any = await res.json();
      const rawList = Array.isArray(j?.models) ? j.models : [];
      const models = rawList
        .filter((m: any) => {
          const methods: string[] = Array.isArray(m?.supportedGenerationMethods)
            ? m.supportedGenerationMethods
            : [];
          return methods.length === 0 || methods.includes('generateContent');
        })
        .map((m: any) => String(m.name || '').replace(/^models\//, ''))
        .filter((id: string) => Boolean(id) && !id.includes('embedding') && !id.includes('aqa'));
      return { ok: true, models: models.length > 0 ? models : fallback };
    }

    // OpenAI-compatible protocol (Ollama local doesn't require an API Key)
    const headers: Record<string, string> = {};
    if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`;
    const res = await fetch(`${baseUrl}/models`, { headers });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { ok: false, models: fallback, error: `HTTP ${res.status}: ${txt.slice(0, 180)}` };
    }
    const j: any = await res.json();
    const models = Array.isArray(j?.data)
      ? j.data.map((m: any) => String(m.id)).filter(Boolean)
      : fallback;
    return { ok: true, models: models.length > 0 ? models : fallback };
  } catch (err: any) {
    return { ok: false, models: fallback, error: String(err?.message || err) };
  }
}

export interface ChatImageAttachment {
  mimeType: string;
  data: string; // raw base64 without data: prefix
  dataUrl: string;
}

export interface ChatMessageInput {
  role: 'system' | 'user' | 'assistant';
  content: string;
  images?: ChatImageAttachment[];
}

export function parseImageDataUrl(dataUrl?: string | null): ChatImageAttachment | null {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const trimmed = dataUrl.trim();
  const match = trimmed.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return null;
  const mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  const data = match[2].replace(/\s+/g, '');
  if (!data) return null;
  return { mimeType, data, dataUrl: `data:${mimeType};base64,${data}` };
}

export function buildReadingSystemPrompt(params: {
  bookTitle: string;
  author: string;
  surroundingContext: string;
  selectedText: string;
  originalExcerpt?: string | null;
  hasImageAttachment?: boolean;
  memories: ReadingMemory[];
  glossary?: GlossaryTerm[];
  extraPrompt?: string;
}): string {
  const activeMemories = params.memories.filter((m) => m.enabled);
  const memBlock =
    activeMemories.length > 0
      ? `\n\n## 读者全局读书记忆（按需参考）\n${activeMemories
          .map((m) => `- **${m.title}**：${m.content}`)
          .join('\n')}`
      : '';

  const glossaryBlock =
    params.glossary && params.glossary.length > 0
      ? `\n\n## 本书核心术语与统一译名表（回答请严格沿用以下译名）\n${params.glossary
          .map((g) => `- **${g.sourceTerm}** → ${g.targetTerm}${g.note ? `（${g.note}）` : ''}`)
          .join('\n')}`
      : '';

  const origBlock = params.originalExcerpt
    ? `\n\n## 自动匹配的原著对应片段\n${params.originalExcerpt}`
    : '';

  const imgHint = params.hasImageAttachment
    ? `\n\n## 图像/公式框选说明\n读者在原版 PDF 页面上框选并附带了公式或图表截图。请仔细辨识图片中的数学公式、符号上下标与推导步骤，先准确转写核心公式，再结合上下文做清晰推导与直觉阐释。`
    : '';

  const extra = params.extraPrompt?.trim() ? `\n\n## 额外设定\n${params.extraPrompt.trim()}` : '';

  return `你是一位博学、清晰、有思辨力的中文深度陪读伙伴，正在陪读者共读《${params.bookTitle}》（作者：${params.author}）。

## 陪读准则
1. **直击重点，把晦涩讲透**：先用清晰自然的话理顺选中句段的论证逻辑、隐含前提或核心概念，不空泛复述原文。
2. **补齐背景与知识网络**：遇到社科/历史/理工概念，适度补充时代背景、学术脉络或同类理论对比，帮读者把孤点连成网。
3. **对照原著核译**：若提供了原著对应片段，明确指出译本哪里传神、哪里存在歧义/漏译/生硬，并给出更贴近原意的理解。
4. **数学公式与符号规范**：涉及数学定理、公式或推导时，一律使用标准 LaTeX 语法排版（行内公式用 \`$...$\`，独立居中公式用 \`$$...$$\`），并解释关键符号的含义与直观意义。
5. **控制篇幅、适配段内评论阅读**：优先用短段、要点和加粗组织回答，既深刻又不啰嗦。

## 当前书页上下文
${params.surroundingContext}

## 读者选中的句段
> ${params.selectedText}${imgHint}${origBlock}${glossaryBlock}${memBlock}${extra}`;
}

export type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

/**
 * Pure helper to convert multimodal chat messages into Google Gemini native generateContent payload.
 */
export function buildGeminiPayload(
  messages: ChatMessageInput[]
): {
  systemInstruction?: { parts: Array<{ text: string }> };
  contents: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }>;
} {
  const systemParts: string[] = [];
  const contents: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> = [];

  for (const m of messages) {
    if (m.role === 'system') {
      if (m.content.trim()) systemParts.push(m.content);
      continue;
    }
    const role: 'user' | 'model' = m.role === 'assistant' ? 'model' : 'user';
    const parts: GeminiPart[] = [];
    if (m.content) parts.push({ text: m.content });
    if (role === 'user' && Array.isArray(m.images)) {
      for (const img of m.images) {
        if (img.mimeType && img.data) {
          parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
        }
      }
    }
    if (parts.length === 0) continue;

    const prev = contents[contents.length - 1];
    if (prev && prev.role === role) {
      prev.parts.push(...parts);
    } else {
      contents.push({ role, parts });
    }
  }

  return {
    ...(systemParts.length > 0
      ? { systemInstruction: { parts: [{ text: systemParts.join('\n\n') }] } }
      : {}),
    contents,
  };
}

/**
 * Pure helper to convert multimodal chat messages into OpenAI-compatible Vision messages.
 * Keeps plain string content for text-only messages for maximum compatibility with text-only endpoints.
 */
export function buildOpenAiPayloadMessages(
  messages: ChatMessageInput[]
): Array<{
  role: 'system' | 'user' | 'assistant';
  content:
    | string
    | Array<
        | { type: 'text'; text: string }
        | { type: 'image_url'; image_url: { url: string } }
      >;
}> {
  return messages.map((m) => {
    if (m.role === 'user' && Array.isArray(m.images) && m.images.length > 0) {
      return {
        role: 'user',
        content: [
          { type: 'text', text: m.content },
          ...m.images.map((img) => ({
            type: 'image_url' as const,
            image_url: { url: img.dataUrl },
          })),
        ],
      };
    }
    return { role: m.role, content: m.content };
  });
}

export async function streamChatCompletion(params: {
  protocol?: AiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  sessionId?: string;
  messages: ChatMessageInput[];
  signal: AbortSignal;
  onToken: (delta: string) => void;
}): Promise<string> {
  const protocol: AiProtocol = params.protocol === 'gemini' ? 'gemini' : 'openai';
  const baseUrl = normalizeBaseUrl(params.baseUrl);
  const isLocalHost = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(baseUrl);

  if (!params.apiKey && !isLocalHost) {
    throw new Error('当前 AI 提供商尚未配置 API Key，请点提问框旁的齿轮打开「AI 提供商设置」填写');
  }

  if (protocol === 'gemini') {
    const cleanModel = params.model.replace(/^models\//, '').trim();
    const endpoint = `${baseUrl}/models/${encodeURIComponent(cleanModel)}:streamGenerateContent?alt=sse`;
    const payload = buildGeminiPayload(params.messages);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (params.apiKey) headers['x-goog-api-key'] = params.apiKey;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: params.signal,
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`Gemini 接口报错 HTTP ${res.status}: ${errBody.slice(0, 300)}`);
    }
    if (!res.body) throw new Error('Gemini 接口未返回可读流');

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let nlIdx: number;
      while ((nlIdx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nlIdx).trim();
        buffer = buffer.slice(nlIdx + 1);
        if (!line.startsWith('data:')) continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr || dataStr === '[DONE]') continue;
        try {
          const json = JSON.parse(dataStr);
          const parts = json?.candidates?.[0]?.content?.parts;
          if (Array.isArray(parts)) {
            for (const part of parts) {
              if (typeof part?.text === 'string' && part.text.length > 0 && !part.thought) {
                fullText += part.text;
                params.onToken(part.text);
              }
            }
          }
        } catch {
          // Ignore keepalive chunks
        }
      }
    }
    return fullText;
  }

  // OpenAI-compatible SSE
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (params.apiKey) headers.Authorization = `Bearer ${params.apiKey}`;
  if (params.sessionId && baseUrl.includes('opencode.ai')) {
    headers['x-opencode-session'] = params.sessionId;
  }

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: params.model,
      messages: buildOpenAiPayloadMessages(params.messages),
      stream: true,
    }),
    signal: params.signal,
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`模型接口报错 HTTP ${res.status}: ${errBody.slice(0, 300)}`);
  }

  if (!res.body) {
    throw new Error('模型接口未返回可读流');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullText = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let nlIdx: number;
    while ((nlIdx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nlIdx).trim();
      buffer = buffer.slice(nlIdx + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const json = JSON.parse(payload);
        const delta = json?.choices?.[0]?.delta?.content;
        if (typeof delta === 'string' && delta.length > 0) {
          fullText += delta;
          params.onToken(delta);
        }
      } catch {
        // Ignore non-JSON keepalive lines
      }
    }
  }

  return fullText;
}
