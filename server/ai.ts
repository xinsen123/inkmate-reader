import fs from 'node:fs';
import path from 'node:path';
import type { AiSettings, GlossaryTerm, ReadingMemory } from '../shared/types.ts';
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

export function getEffectiveAiConfig(db: ReaderDB, envDefaults: Record<string, string>) {
  const baseUrl = (db.getSetting('ai_base_url') || envDefaults.AI_BASE_URL || 'https://opencode.ai/zen/v1').replace(/\/+$/, '');
  const apiKey = db.getSetting('ai_api_key') || envDefaults.AI_API_KEY || '';
  const model = db.getSetting('ai_model') || envDefaults.AI_MODEL || 'big-pickle';
  const systemPromptExtra = db.getSetting('ai_system_prompt_extra') || '';
  return { baseUrl, apiKey, model, systemPromptExtra };
}

export function getPublicAiSettings(db: ReaderDB, envDefaults: Record<string, string>): AiSettings {
  const cfg = getEffectiveAiConfig(db, envDefaults);
  return {
    baseUrl: cfg.baseUrl,
    apiKeyMasked: maskKey(cfg.apiKey),
    hasApiKey: Boolean(cfg.apiKey),
    model: cfg.model,
    systemPromptExtra: cfg.systemPromptExtra,
  };
}

export function buildReadingSystemPrompt(params: {
  bookTitle: string;
  author: string;
  surroundingContext: string;
  selectedText: string;
  originalExcerpt?: string | null;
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

  const extra = params.extraPrompt?.trim() ? `\n\n## 额外设定\n${params.extraPrompt.trim()}` : '';

  return `你是一位博学、清晰、有思辨力的中文深度陪读伙伴，正在陪读者共读《${params.bookTitle}》（作者：${params.author}）。

## 陪读准则
1. **直击重点，把晦涩讲透**：先用清晰自然的话理顺选中句段的论证逻辑、隐含前提或核心概念，不空泛复述原文。
2. **补齐背景与知识网络**：遇到社科/历史/理工概念，适度补充时代背景、学术脉络或同类理论对比，帮读者把孤点连成网。
3. **对照原著核译**：若提供了原著对应片段，明确指出译本哪里传神、哪里存在歧义/漏译/生硬，并给出更贴近原意的理解。
4. **控制篇幅、适配段内评论阅读**：优先用短段、要点和加粗组织回答，既深刻又不啰嗦。

## 当前书页上下文
${params.surroundingContext}

## 读者选中的句段
> ${params.selectedText}${origBlock}${glossaryBlock}${memBlock}${extra}`;
}

export async function streamChatCompletion(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  sessionId?: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  signal: AbortSignal;
  onToken: (delta: string) => void;
}): Promise<string> {
  if (!params.apiKey) {
    throw new Error('未配置 API Key，请在右上角「设置」中填写或检查 .env.local');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${params.apiKey}`,
  };
  if (params.sessionId && params.baseUrl.includes('opencode.ai')) {
    headers['x-opencode-session'] = params.sessionId;
  }

  const res = await fetch(`${params.baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: params.model,
      messages: params.messages,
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
