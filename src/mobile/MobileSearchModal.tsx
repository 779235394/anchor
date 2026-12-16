import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, FileText, FolderKanban, Lightbulb, Search, X } from 'lucide-react';
import type { Lang, WorkspaceData } from '@/domain/types';
import { searchWorkspace } from '@/domain/search';
import { stripMdExtension, type DocSearchHit } from '@/domain/docs';
import { mobileApi } from './api';

interface MobileSearchModalProps {
  open: boolean;
  lang: Lang;
  workspace: WorkspaceData;
  onClose: () => void;
  onSelectTask: (taskId: string) => void;
  onSelectProject: (projectId: string) => void;
  onSelectNote: (noteId: string) => void;
  onSelectDoc: (relPath: string) => void;
}

export function MobileSearchModal({
  open,
  lang,
  workspace,
  onClose,
  onSelectTask,
  onSelectProject,
  onSelectNote,
  onSelectDoc,
}: MobileSearchModalProps) {
  const zh = lang !== 'en';
  const [query, setQuery] = useState('');
  const [docSearchResult, setDocSearchResult] = useState<{ query: string; hits: DocSearchHit[] }>({
    query: '',
    hits: [],
  });

  useEffect(() => {
    if (!open) {
      setQuery('');
      setDocSearchResult({ query: '', hits: [] });
    }
  }, [open]);

  const localHits = useMemo(() => {
    if (!query.trim()) return [];
    return searchWorkspace(workspace, query, 20, lang, { excludeKinds: ['sticky'] });
  }, [workspace, query, lang]);

  useEffect(() => {
    const q = query.trim();
    if (!open || !q) {
      setDocSearchResult({ query: '', hits: [] });
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void mobileApi
        .searchDocs(q)
        .then((hits) => {
          if (!cancelled) {
            setDocSearchResult({ query: q, hits: hits.slice(0, 10) });
          }
        })
        .catch(() => {
          if (!cancelled) {
            setDocSearchResult({ query: q, hits: [] });
          }
        });
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query]);

  if (!open) return null;

  const trimmedQuery = query.trim();
  const docHits = docSearchResult.query === trimmedQuery ? docSearchResult.hits : [];
  const hasResults = localHits.length > 0 || docHits.length > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col px-3 pt-3 pb-4 m-safe-top"
      style={{
        background: 'var(--backdrop-mask)',
      }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-h-full flex-1 flex flex-col overflow-hidden rounded-[20px] ap-lg ap-lg-thick"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Search Bar */}
        <div
          className="px-3.5 py-3 flex items-center gap-2 shrink-0"
          style={{
            borderBottom: '1px solid var(--hairline-soft)',
          }}
        >
          <div className="relative flex-1 rounded-[12px] ap-lg ap-lg-field">
            <Search
              className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2"
              style={{ color: 'var(--text-3)' }}
            />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={zh ? '搜索待办、项目、灵感、知识库…' : 'Search tasks, projects, notes, docs…'}
              className="w-full bg-transparent pl-9 pr-8 py-2.5 text-[14.5px] outline-none"
              style={{ color: 'var(--text-1)' }}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="w-8 h-8 inline-flex items-center justify-center absolute right-1 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--text-3)' }}
                aria-label={zh ? '清空搜索' : 'Clear search'}
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-2.5 min-h-[40px] text-[14px] font-medium shrink-0"
            style={{ color: 'var(--accent)' }}
          >
            {zh ? '关闭' : 'Close'}
          </button>
        </div>

        {/* Results（列表项不使用 backdrop-filter，保证长列表流畅） */}
        <div className="flex-1 overflow-y-auto m-scroll px-3.5 py-3 space-y-2 m-safe-panel-bottom">
          {!trimmedQuery ? (
            <div className="py-16 text-center text-[13.5px]" style={{ color: 'var(--text-3)' }}>
              {zh ? '输入关键词检索工作台内容' : 'Type keywords to search your workspace'}
            </div>
          ) : !hasResults ? (
            <div className="py-16 text-center text-[13.5px]" style={{ color: 'var(--text-3)' }}>
              {zh ? '未找到匹配内容' : 'No matching results'}
            </div>
          ) : (
            <>
              {localHits.map((hit) => {
                let Icon = Lightbulb;
                if (hit.kind === 'task') {
                  Icon = CheckCircle2;
                } else if (hit.kind === 'project') {
                  Icon = FolderKanban;
                }
                return (
                  <button
                    key={hit.id}
                    type="button"
                    onClick={() => {
                      onClose();
                      if (hit.kind === 'task') {
                        onSelectTask(hit.entityId);
                      } else if (hit.kind === 'project') {
                        onSelectProject(hit.entityId);
                      } else if (hit.kind === 'note') {
                        onSelectNote(hit.entityId);
                      }
                    }}
                    className="w-full text-left rounded-[12px] px-3.5 py-2.5 min-h-[44px] flex items-start gap-2.5"
                    style={{
                      background: 'var(--surface)',
                      border: '0.5px solid var(--line)',
                    }}
                  >
                    <Icon className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--accent)' }} />
                    <div className="min-w-0 flex-1">
                      <div className="text-[14px] font-medium truncate" style={{ color: 'var(--text-1)' }}>
                        {hit.title}
                      </div>
                      {hit.subtitle && (
                        <div className="text-[11.5px] truncate mt-0.5" style={{ color: 'var(--text-3)' }}>
                          {hit.subtitle}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}

              {docHits.map((doc) => (
                <button
                  key={doc.relPath}
                  type="button"
                  onClick={() => {
                    onClose();
                    onSelectDoc(doc.relPath);
                  }}
                  className="w-full text-left rounded-[12px] px-3.5 py-2.5 min-h-[44px] flex items-start gap-2.5"
                  style={{
                    background: 'var(--surface)',
                    border: '0.5px solid var(--line)',
                  }}
                >
                  <FileText className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--status-green)' }} />
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] font-medium truncate" style={{ color: 'var(--text-1)' }}>
                      {stripMdExtension(doc.name)}
                    </div>
                    <div className="text-[11.5px] truncate mt-0.5" style={{ color: 'var(--text-3)' }}>
                      {doc.relPath}
                    </div>
                  </div>
                </button>
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
