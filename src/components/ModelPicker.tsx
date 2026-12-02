import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, RefreshCw, X } from 'lucide-react';

interface ModelPickerProps {
  value: string;
  models: string[];
  loading?: boolean;
  placement?: 'up' | 'down';
  compact?: boolean;
  onChange: (nextModel: string) => void;
  onSelect?: (selectedModel: string) => void;
  onRefresh?: () => void;
}

export const ModelPicker: React.FC<ModelPickerProps> = ({
  value,
  models,
  loading = false,
  placement = 'down',
  compact = false,
  onChange,
  onSelect,
  onRefresh,
}) => {
  const [open, setOpen] = useState(false);
  const [filterText, setFilterText] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false);
        setFilterText(null);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, []);

  const query = filterText !== null ? filterText : value;
  const filtered = models.filter((m) =>
    !query.trim() ? true : m.toLowerCase().includes(query.trim().toLowerCase())
  );

  const choose = (m: string) => {
    onChange(m);
    onSelect?.(m);
    setOpen(false);
    setFilterText(null);
  };

  return (
    <div ref={boxRef} className={`relative ${compact ? 'min-w-0 flex-1 max-w-[230px]' : 'w-full'}`}>
      <div
        className={`flex items-center rounded-lg border gap-1 ${compact ? 'px-2 py-1' : 'px-2.5 py-1.5'}`}
        style={{
          borderColor: open ? 'var(--accent)' : 'var(--border-color)',
          backgroundColor: compact ? 'var(--bg-surface)' : 'var(--bg-page)',
        }}
      >
        <input
          ref={inputRef}
          value={value}
          spellCheck={false}
          autoComplete="off"
          onFocus={() => {
            setOpen(true);
            // Show all models initially when clicking into compact picker, filter once user types
            setFilterText('');
          }}
          onChange={(e) => {
            onChange(e.target.value);
            setFilterText(e.target.value);
            setOpen(true);
          }}
          placeholder={compact ? '选择模型…' : '输入筛选或直接填写模型 ID…'}
          className={`flex-1 min-w-0 bg-transparent outline-none font-mono ${compact ? 'text-[11px]' : 'text-xs'}`}
          style={{ color: 'var(--text-main)' }}
        />
        {value && (
          <button
            type="button"
            onClick={() => {
              onChange('');
              setFilterText('');
              setOpen(true);
              inputRef.current?.focus();
            }}
            className="p-0.5 rounded hover:opacity-80 cursor-pointer shrink-0"
            style={{ color: 'var(--text-muted)' }}
            title="清空并查看全部模型"
          >
            <X className={compact ? 'w-3 h-3' : 'w-3.5 h-3.5'} />
          </button>
        )}
        {onRefresh && compact && (
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="p-0.5 rounded hover:opacity-80 cursor-pointer shrink-0 disabled:opacity-40"
            style={{ color: 'var(--text-muted)' }}
            title="刷新可用模型列表"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            setOpen((v) => {
              const next = !v;
              if (next) setFilterText('');
              return next;
            });
          }}
          className="p-0.5 rounded hover:opacity-80 cursor-pointer shrink-0"
          style={{ color: 'var(--text-muted)' }}
          title="展开/收起模型列表"
        >
          <ChevronDown
            className={`${compact ? 'w-3 h-3' : 'w-3.5 h-3.5'} transition-transform ${
              open ? (placement === 'up' ? '' : 'rotate-180') : placement === 'up' ? 'rotate-180' : ''
            }`}
          />
        </button>
      </div>

      {open && (
        <div
          className={`absolute left-0 right-0 rounded-xl border shadow-xl max-h-56 overflow-y-auto z-50 py-1 ${
            placement === 'up' ? 'bottom-full mb-1.5 min-w-[240px]' : 'top-full mt-1'
          }`}
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-color)',
          }}
        >
          {filtered.length === 0 ? (
            <div className="px-3 py-2 text-xs" style={{ color: 'var(--text-muted)' }}>
              {value.trim() ? `无匹配项，将直接使用「${value}」` : '暂无模型列表'}
            </div>
          ) : (
            filtered.map((m) => {
              const isCur = m === value;
              return (
                <button
                  key={m}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    choose(m);
                  }}
                  className="w-full text-left px-3 py-1.5 text-xs font-mono flex items-center justify-between cursor-pointer transition-colors hover:opacity-90"
                  style={{
                    backgroundColor: isCur ? 'var(--accent-soft)' : 'transparent',
                    color: isCur ? 'var(--accent)' : 'var(--text-main)',
                  }}
                >
                  <span className="truncate">{m}</span>
                  {isCur && <Check className="w-3.5 h-3.5 shrink-0" />}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};
