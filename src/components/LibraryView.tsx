import React, { useMemo, useState } from 'react';
import {
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Library,
  MessageSquare,
  Package,
  Pencil,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type { Book } from '../../shared/types';
import { api } from '../api';

export type ShelfFilter = '__all__' | '__fav__' | '__uncat__' | string;

interface LibraryViewProps {
  books: Book[];
  folders: string[];
  activeFilter: ShelfFilter;
  onSelectFilter: (filter: ShelfFilter) => void;
  onOpenBook: (book: Book) => void;
  onImportClick: () => void;
  onBooksChanged: () => Promise<void>;
  onFoldersChanged: (next: string[]) => void;
  onNotify: (msg: string) => void;
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  books,
  folders,
  activeFilter,
  onSelectFilter,
  onOpenBook,
  onImportClick,
  onBooksChanged,
  onFoldersChanged,
  onNotify,
}) => {
  const [searchQ, setSearchQ] = useState('');
  const [addingFolder, setAddingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const favCount = useMemo(() => books.filter((b) => b.isFavorite).length, [books]);
  const uncatCount = useMemo(() => books.filter((b) => !b.folder).length, [books]);

  const folderCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of books) {
      if (b.folder) map.set(b.folder, (map.get(b.folder) || 0) + 1);
    }
    return map;
  }, [books]);

  const visibleBooks = useMemo(() => {
    let list = books;
    if (activeFilter === '__fav__') {
      list = list.filter((b) => b.isFavorite);
    } else if (activeFilter === '__uncat__') {
      list = list.filter((b) => !b.folder);
    } else if (activeFilter !== '__all__') {
      list = list.filter((b) => b.folder === activeFilter);
    }
    const q = searchQ.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (b) =>
          b.title.toLowerCase().includes(q) ||
          b.author.toLowerCase().includes(q) ||
          b.format.toLowerCase().includes(q) ||
          (b.folder || '').toLowerCase().includes(q)
      );
    }
    // Sort favorites first inside "all" view for convenience
    return [...list].sort((a, b) => Number(b.isFavorite) - Number(a.isFavorite));
  }, [books, activeFilter, searchQ]);

  const handleCreateFolder = async () => {
    const name = newFolderName.trim();
    if (!name) return;
    const saved = await api.saveFolders([...folders, name]);
    onFoldersChanged(saved);
    setNewFolderName('');
    setAddingFolder(false);
    onSelectFilter(name);
    onNotify(`已新建收藏夹「${name}」`);
  };

  const handleConfirmRename = async (oldName: string) => {
    const nextName = renameDraft.trim();
    if (!nextName || nextName === oldName) {
      setRenamingFolder(null);
      return;
    }
    const saved = await api.renameFolder(oldName, nextName);
    onFoldersChanged(saved);
    if (activeFilter === oldName) onSelectFilter(nextName);
    setRenamingFolder(null);
    await onBooksChanged();
    onNotify(`已将「${oldName}」重命名为「${nextName}」`);
  };

  const handleDeleteFolder = async (name: string) => {
    if (!confirm(`确定移除分类「${name}」？（里面的书籍不会被删除，将回到未分类）`)) return;
    const saved = await api.renameFolder(name, '');
    onFoldersChanged(saved);
    if (activeFilter === name) onSelectFilter('__all__');
    await onBooksChanged();
    onNotify(`已移除分类「${name}」`);
  };

  const activeTitle =
    activeFilter === '__all__'
      ? '全部书籍'
      : activeFilter === '__fav__'
        ? '我的收藏'
        : activeFilter === '__uncat__'
          ? '未分类'
          : activeFilter;

  return (
    <div className="flex-1 flex overflow-hidden">
      {/* Left Collections / Folders Sidebar */}
      <aside
        className="w-56 shrink-0 border-r flex flex-col overflow-hidden select-none"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
      >
        <div
          className="px-3.5 py-3 border-b flex items-center justify-between text-xs font-semibold"
          style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
        >
          <span>书架分类与收藏夹</span>
          <button
            type="button"
            onClick={() => setAddingFolder((v) => !v)}
            className="p-1 rounded hover:opacity-80 cursor-pointer"
            style={{ color: 'var(--accent)' }}
            title="新建分类收藏夹"
          >
            <FolderPlus className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1 text-xs">
          {/* Built-in smart views */}
          {(
            [
              { id: '__all__', label: '全部书籍', count: books.length, icon: Library },
              { id: '__fav__', label: '我的收藏', count: favCount, icon: Star },
              { id: '__uncat__', label: '未分类', count: uncatCount, icon: Folder },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = activeFilter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectFilter(item.id)}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg cursor-pointer transition-colors"
                style={{
                  backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                  color: active ? 'var(--accent)' : 'var(--text-main)',
                  fontWeight: active ? 600 : 400,
                }}
              >
                <span className="flex items-center gap-2 truncate">
                  <Icon
                    className="w-3.5 h-3.5 shrink-0"
                    style={item.id === '__fav__' ? { color: '#c98a2e' } : undefined}
                  />
                  <span className="truncate">{item.label}</span>
                </span>
                <span className="text-[11px] opacity-65 font-mono">{item.count}</span>
              </button>
            );
          })}

          <div className="pt-2 mt-2 border-t" style={{ borderColor: 'var(--border-color)' }}>
            <div className="px-2.5 py-1 text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
              自定义收藏夹（{folders.length}）
            </div>

            {addingFolder && (
              <div className="px-1.5 py-1.5 flex items-center gap-1">
                <input
                  value={newFolderName}
                  autoFocus
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleCreateFolder();
                    if (e.key === 'Escape') setAddingFolder(false);
                  }}
                  placeholder="输入分类名…"
                  className="flex-1 min-w-0 px-2 py-1 rounded-md border text-xs bg-transparent outline-none select-text"
                  style={{ borderColor: 'var(--accent)' }}
                />
                <button
                  type="button"
                  onClick={() => void handleCreateFolder()}
                  className="px-2 py-1 rounded-md text-white text-[11px] cursor-pointer shrink-0"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  建
                </button>
              </div>
            )}

            {folders.length === 0 && !addingFolder && (
              <div className="px-2.5 py-3 text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                点右上角新建收藏夹（如「马恩经典」「布尔迪厄」「论文精读」）
              </div>
            )}

            {folders.map((name) => {
              const active = activeFilter === name;
              const isRenaming = renamingFolder === name;
              return (
                <div
                  key={name}
                  className="group flex items-center justify-between gap-1 px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                    color: active ? 'var(--accent)' : 'var(--text-main)',
                    fontWeight: active ? 600 : 400,
                  }}
                  onClick={() => !isRenaming && onSelectFilter(name)}
                >
                  {isRenaming ? (
                    <input
                      value={renameDraft}
                      autoFocus
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleConfirmRename(name);
                        if (e.key === 'Escape') setRenamingFolder(null);
                      }}
                      onBlur={() => void handleConfirmRename(name)}
                      className="flex-1 min-w-0 px-1.5 py-0.5 rounded border text-xs bg-transparent outline-none select-text"
                      style={{ borderColor: 'var(--accent)' }}
                    />
                  ) : (
                    <>
                      <span className="flex items-center gap-2 min-w-0">
                        {active ? (
                          <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <Folder className="w-3.5 h-3.5 shrink-0 opacity-75" />
                        )}
                        <span className="truncate">{name}</span>
                      </span>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setRenamingFolder(name);
                            setRenameDraft(name);
                          }}
                          className="opacity-0 group-hover:opacity-70 hover:!opacity-100 p-0.5 cursor-pointer"
                          title="重命名收藏夹"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteFolder(name);
                          }}
                          className="opacity-0 group-hover:opacity-70 hover:!opacity-100 p-0.5 cursor-pointer"
                          title="移除分类（不删书）"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                        <span className="text-[11px] opacity-65 font-mono ml-0.5">{folderCounts.get(name) || 0}</span>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </aside>

      {/* Main Books Grid */}
      <main className="flex-1 overflow-y-auto px-6 py-7">
        <div className="max-w-5xl mx-auto">
          <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
            <div>
              <h1 className="text-2xl font-bold reading-serif tracking-wide flex items-center gap-2">
                <span>{activeTitle}</span>
                <span className="text-xs font-normal font-mono px-2 py-0.5 rounded-full" style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-muted)' }}>
                  {visibleBooks.length} 本
                </span>
              </h1>
              <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                支持拖拽或导入 EPUB / PDF / DOCX / HTML / TXT / Markdown / .moban.json
              </p>
            </div>

            <div
              className="flex items-center gap-2 px-3 py-1.5 rounded-xl border w-64"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
            >
              <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
              <input
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="筛选书名、作者或格式…"
                className="flex-1 min-w-0 bg-transparent outline-none text-xs"
              />
              {searchQ && (
                <button
                  type="button"
                  onClick={() => setSearchQ('')}
                  className="opacity-60 hover:opacity-100 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {visibleBooks.length === 0 ? (
            <div
              onClick={onImportClick}
              className="border-2 border-dashed rounded-2xl p-14 text-center cursor-pointer hover:opacity-85 transition-opacity"
              style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-surface)' }}
            >
              <Library className="w-10 h-10 mx-auto mb-3" style={{ color: 'var(--accent)' }} />
              <div className="font-medium text-base mb-1">
                {books.length === 0 ? '点击或拖入你的第一本电子书' : '当前分类下暂无匹配书籍'}
              </div>
              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                支持 .epub、.pdf、.docx、.html、.txt、.md、.moban.json，拖入窗口即可直接导入当前分类
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {visibleBooks.map((b) => (
                <div
                  key={b.id}
                  onClick={() => onOpenBook(b)}
                  className="group rounded-2xl border p-5 cursor-pointer flex flex-col justify-between transition-transform hover:-translate-y-0.5"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-color)' }}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className="text-[11px] uppercase px-2 py-0.5 rounded font-medium"
                          style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                        >
                          {b.format} · {b.language}
                        </span>
                        {b.folder && (
                          <span
                            className="text-[10.5px] px-1.5 py-0.5 rounded inline-flex items-center gap-1"
                            style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
                          >
                            <Folder className="w-2.5 h-2.5" />
                            {b.folder}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={async (e) => {
                            e.stopPropagation();
                            await api.updateBook(b.id, { isFavorite: !b.isFavorite });
                            await onBooksChanged();
                          }}
                          className={`p-1 cursor-pointer transition-opacity ${
                            b.isFavorite ? 'opacity-100' : 'opacity-0 group-hover:opacity-70 hover:!opacity-100'
                          }`}
                          style={{ color: b.isFavorite ? '#c98a2e' : 'var(--text-muted)' }}
                          title={b.isFavorite ? '取消收藏' : '星标收藏'}
                        >
                          <Star className="w-3.5 h-3.5" fill={b.isFavorite ? '#c98a2e' : 'none'} />
                        </button>
                        <a
                          href={api.getExportBookBundleUrl(b.id)}
                          download
                          onClick={(e) => e.stopPropagation()}
                          className="opacity-0 group-hover:opacity-70 hover:!opacity-100 p-1 cursor-pointer"
                          title="导出单书阅读包 (.moban.json)"
                        >
                          <Package className="w-3.5 h-3.5" />
                        </a>
                        <a
                          href={api.getExportBookMarkdownUrl(b.id)}
                          download
                          onClick={(e) => e.stopPropagation()}
                          className="opacity-0 group-hover:opacity-70 hover:!opacity-100 p-1 cursor-pointer"
                          title="导出陪读笔记 (.md)"
                        >
                          <FileText className="w-3.5 h-3.5" />
                        </a>
                        <button
                          type="button"
                          onClick={async (e) => {
                            e.stopPropagation();
                            if (confirm(`确定删除《${b.title}》及其所有笔记与问答？`)) {
                              await api.deleteBook(b.id);
                              await onBooksChanged();
                            }
                          }}
                          className="opacity-0 group-hover:opacity-70 hover:!opacity-100 p-1 cursor-pointer"
                          title="删除书籍"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <h2 className="font-semibold text-base mt-3 reading-serif line-clamp-2">{b.title}</h2>
                    <div className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                      {b.author}
                    </div>
                  </div>

                  <div className="mt-4 pt-3 border-t space-y-2" style={{ borderColor: 'var(--border-color)' }}>
                    <div className="flex items-center justify-between text-xs" style={{ color: 'var(--text-muted)' }}>
                      <span>
                        {b.totalChapters} 章 · {b.totalParagraphs} 段
                      </span>
                      <span className="inline-flex items-center gap-1" style={{ color: 'var(--accent)' }}>
                        <MessageSquare className="w-3.5 h-3.5" />
                        {b.threadCount || 0} 条记录
                      </span>
                    </div>

                    {/* Quick move to collection folder */}
                    {folders.length > 0 && (
                      <div
                        className="flex items-center justify-between gap-2 text-[11px]"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span style={{ color: 'var(--text-muted)' }}>归属分类</span>
                        <select
                          value={b.folder || ''}
                          onChange={async (e) => {
                            await api.updateBook(b.id, { folder: e.target.value });
                            await onBooksChanged();
                          }}
                          className="h-6 px-1.5 rounded border text-[11px] outline-none max-w-[140px] truncate"
                          style={{
                            borderColor: 'var(--border-color)',
                            backgroundColor: 'var(--bg-page)',
                            color: 'var(--text-main)',
                          }}
                        >
                          <option value="">未分类</option>
                          {folders.map((f) => (
                            <option key={f} value={f}>
                              {f}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
};
