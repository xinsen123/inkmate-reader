import type {
  AiProtocol,
  AiSettings,
  AlignedCandidate,
  AnnotationLink,
  Book,
  ChapterSummary,
  FullTextHit,
  GlossaryTerm,
  IntentTag,
  Paragraph,
  PdfRect,
  PublicAiProvider,
  QuickPromptItem,
  ReadingMemory,
  ServerNetworkSettings,
  TextSpan,
  Thread,
  ThreadKind,
  ThreadMessage,
} from '../shared/types';

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data as T;
}

export const api = {
  listBooks: () => jsonFetch<{ books: Book[] }>('/api/books').then((r) => r.books),

  importBookFile: async (file: File, folder?: string): Promise<Book> => {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    const base64 = btoa(binary);
    const res = await jsonFetch<{ book: Book }>('/api/books/import', {
      method: 'POST',
      body: JSON.stringify({ filename: file.name, base64, folder: folder || '' }),
    });
    return res.book;
  },

  updateBook: (
    id: string,
    patch: {
      pairedBookId?: string | null;
      lastChapterIndex?: number;
      lastParagraphIndex?: number;
      title?: string;
      folder?: string;
      isFavorite?: boolean;
    }
  ) =>
    jsonFetch<{ book: Book }>(`/api/books/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }).then((r) => r.book),

  listFolders: () => jsonFetch<{ folders: string[] }>('/api/folders').then((r) => r.folders),
  saveFolders: (folders: string[]) =>
    jsonFetch<{ folders: string[] }>('/api/folders', {
      method: 'PUT',
      body: JSON.stringify({ folders }),
    }).then((r) => r.folders),
  renameFolder: (oldName: string, newName: string) =>
    jsonFetch<{ folders: string[] }>('/api/folders/rename', {
      method: 'POST',
      body: JSON.stringify({ oldName, newName }),
    }).then((r) => r.folders),

  deleteBook: (id: string) => jsonFetch<{ ok: boolean }>(`/api/books/${id}`, { method: 'DELETE' }),

  getChapters: (bookId: string) =>
    jsonFetch<{ chapters: ChapterSummary[] }>(`/api/books/${bookId}/chapters`).then((r) => r.chapters),

  getChapterParagraphs: (bookId: string, chapterIndex: number) =>
    jsonFetch<{ paragraphs: Paragraph[] }>(`/api/books/${bookId}/chapters/${chapterIndex}`).then((r) => r.paragraphs),

  searchParagraphs: (bookId: string, q: string) =>
    jsonFetch<{ hits: FullTextHit[] }>(`/api/books/${bookId}/search?q=${encodeURIComponent(q)}`).then((r) => r.hits),

  listGlossary: (bookId: string) =>
    jsonFetch<{ terms: GlossaryTerm[] }>(`/api/books/${bookId}/glossary`).then((r) => r.terms),
  createGlossaryTerm: (bookId: string, input: { sourceTerm: string; targetTerm: string; note?: string }) =>
    jsonFetch<{ term: GlossaryTerm }>(`/api/books/${bookId}/glossary`, {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.term),
  deleteGlossaryTerm: (id: string) => jsonFetch<{ ok: boolean }>(`/api/glossary/${id}`, { method: 'DELETE' }),

  alignOriginal: (
    bookId: string,
    paragraphId: number,
    selectedText: string,
    targetChapterIndex?: number | null
  ) =>
    jsonFetch<{
      candidates: AlignedCandidate[];
      targetChapters: Array<{ chapterIndex: number; title: string; paragraphCount: number }>;
    }>(`/api/books/${bookId}/align`, {
      method: 'POST',
      body: JSON.stringify({ paragraphId, selectedText, targetChapterIndex }),
    }),

  listThreads: (
    bookId: string,
    params?: { paragraphId?: number; chapterIndex?: number; tag?: string; q?: string }
  ) => {
    const qs = new URLSearchParams();
    if (params?.paragraphId !== undefined) qs.set('paragraphId', String(params.paragraphId));
    if (params?.chapterIndex !== undefined) qs.set('chapterIndex', String(params.chapterIndex));
    if (params?.tag && params.tag !== 'all') qs.set('tag', params.tag);
    if (params?.q) qs.set('q', params.q);
    const qStr = qs.toString();
    return jsonFetch<{ threads: Thread[] }>(`/api/books/${bookId}/threads${qStr ? `?${qStr}` : ''}`).then(
      (r) => r.threads
    );
  },

  createThread: (input: {
    bookId: string;
    paragraphId?: number;
    selectedText: string;
    intentTag: IntentTag;
    originalExcerpt?: string | null;
    kind?: ThreadKind;
    noteContent?: string;
    selectionStart?: number | null;
    selectionEnd?: number | null;
    spans?: TextSpan[] | null;
    links?: AnnotationLink[] | null;
    imageDataUrl?: string | null;
    pdfRect?: PdfRect | null;
  }) =>
    jsonFetch<{ thread: Thread }>('/api/threads', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.thread),

  updateThread: (
    id: string,
    patch: {
      noteContent?: string;
      kind?: ThreadKind;
      intentTag?: IntentTag;
      originalExcerpt?: string | null;
      links?: AnnotationLink[];
      imageDataUrl?: string | null;
      pdfRect?: PdfRect | null;
    }
  ) =>
    jsonFetch<{ thread: Thread }>(`/api/threads/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }).then((r) => r.thread),

  deleteThread: (id: string) => jsonFetch<{ ok: boolean }>(`/api/threads/${id}`, { method: 'DELETE' }),

  getQuickPrompts: () => jsonFetch<{ prompts: QuickPromptItem[] }>('/api/quick-prompts').then((r) => r.prompts),
  saveQuickPrompts: (prompts: QuickPromptItem[]) =>
    jsonFetch<{ prompts: QuickPromptItem[] }>('/api/quick-prompts', {
      method: 'PUT',
      body: JSON.stringify({ prompts }),
    }).then((r) => r.prompts),

  streamThreadChat: async (params: {
    threadId: string;
    prompt: string;
    providerId?: string;
    model?: string;
    signal: AbortSignal;
    onDelta: (delta: string) => void;
    onDone: (msg: ThreadMessage) => void;
  }): Promise<void> => {
    const res = await fetch(`/api/threads/${params.threadId}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: params.prompt, providerId: params.providerId, model: params.model }),
      signal: params.signal,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `流式请求失败 (${res.status})`);
    }
    const reader = res.body?.getReader();
    if (!reader) throw new Error('无可读响应流');
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 2);
        if (!block.startsWith('data:')) continue;
        const payload = JSON.parse(block.slice(5).trim());
        if (payload.type === 'delta') params.onDelta(payload.delta);
        else if (payload.type === 'done') params.onDone(payload.message);
        else if (payload.type === 'error') throw new Error(payload.error);
      }
    }
  },

  listMemories: () => jsonFetch<{ memories: ReadingMemory[] }>('/api/memories').then((r) => r.memories),
  createMemory: (input: { title: string; content: string; tags: string[]; enabled?: boolean }) =>
    jsonFetch<{ memory: ReadingMemory }>('/api/memories', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.memory),
  updateMemory: (id: string, patch: Partial<{ title: string; content: string; tags: string[]; enabled: boolean }>) =>
    jsonFetch<{ memory: ReadingMemory }>(`/api/memories/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }).then((r) => r.memory),
  deleteMemory: (id: string) => jsonFetch<{ ok: boolean }>(`/api/memories/${id}`, { method: 'DELETE' }),

  getSettings: () => jsonFetch<{ settings: AiSettings }>('/api/settings').then((r) => r.settings),
  saveSettings: (patch: { baseUrl?: string; apiKey?: string; model?: string; systemPromptExtra?: string }) =>
    jsonFetch<{ settings: AiSettings }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }).then((r) => r.settings),
  listModels: (providerId?: string) =>
    jsonFetch<{ models: string[]; ok?: boolean; error?: string }>(
      `/api/models${providerId ? `?providerId=${encodeURIComponent(providerId)}` : ''}`
    ).then((r) => r.models),

  listProviders: () =>
    jsonFetch<{
      providers: PublicAiProvider[];
      activeProviderId: string;
      systemPromptExtra: string;
    }>('/api/providers'),
  createProvider: (input: {
    name: string;
    protocol: AiProtocol;
    baseUrl: string;
    apiKey?: string;
    model: string;
    activate?: boolean;
  }) =>
    jsonFetch<{
      provider: PublicAiProvider;
      providers: PublicAiProvider[];
      activeProviderId: string;
    }>('/api/providers', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateProvider: (
    id: string,
    patch: {
      name?: string;
      protocol?: AiProtocol;
      baseUrl?: string;
      apiKey?: string;
      clearApiKey?: boolean;
      model?: string;
    }
  ) =>
    jsonFetch<{
      provider: PublicAiProvider;
      providers: PublicAiProvider[];
      activeProviderId: string;
    }>(`/api/providers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteProvider: (id: string) =>
    jsonFetch<{ providers: PublicAiProvider[]; activeProviderId: string }>(
      `/api/providers/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),
  activateProvider: (id: string) =>
    jsonFetch<{
      providers: PublicAiProvider[];
      activeProviderId: string;
      settings: AiSettings;
    }>(`/api/providers/${encodeURIComponent(id)}/activate`, { method: 'POST' }),
  testProvider: (id: string) =>
    jsonFetch<{ ok: boolean; models: string[]; error?: string; latencyMs: number }>(
      `/api/providers/${encodeURIComponent(id)}/test`,
      { method: 'POST' }
    ),

  getNetworkSettings: () => jsonFetch<{ network: ServerNetworkSettings }>('/api/network').then((r) => r.network),
  saveNetworkSettings: (lanEnabled: boolean) =>
    jsonFetch<{ network: ServerNetworkSettings }>('/api/network', {
      method: 'PUT',
      body: JSON.stringify({ lanEnabled }),
    }).then((r) => r.network),

  getBookAssetUrl: (bookId: string) => `/api/books/${encodeURIComponent(bookId)}/asset`,
  getExportBookBundleUrl: (bookId: string) => `/api/books/${encodeURIComponent(bookId)}/export/bundle`,
  getExportBookMarkdownUrl: (bookId: string) => `/api/books/${encodeURIComponent(bookId)}/export/markdown`,
  getExportBackupUrl: (includeApiKey = false) => `/api/backup/export?includeApiKey=${includeApiKey ? '1' : '0'}`,

  restoreBackupFile: async (
    file: File,
    mode: 'merge' | 'replace'
  ): Promise<{ ok: boolean; booksImported: number; memoriesImported: number; snapshotPath: string | null }> => {
    const text = await file.text();
    const backup = JSON.parse(text);
    return jsonFetch('/api/backup/restore', {
      method: 'POST',
      body: JSON.stringify({ backup, mode }),
    });
  },
};
