// src/components/GlobalSearchModal.tsx
// Accessible global full-text search modal across all owned chats and messages (F05).

import React, { useEffect, useRef, useState, useCallback } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { searchChatHistory, type ChatSearchResult } from '../services/conversationSearch';
import '../styles/GlobalSearchModal.css';

interface GlobalSearchModalProps {
  client: SupabaseClient;
  isOpen: boolean;
  initialQuery?: string;
  onClose: () => void;
  onSelectResult: (conversationId: string, messageId: string | null) => void;
}

export const GlobalSearchModal: React.FC<GlobalSearchModalProps> = ({ isOpen, ...props }) =>
  isOpen ? <SearchSession {...props} /> : null;

const SearchSession: React.FC<Omit<GlobalSearchModalProps, 'isOpen'>> = ({
  client,
  initialQuery = '',
  onClose,
  onSelectResult,
}) => {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<ChatSearchResult[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const requestVersion = useRef(0);
  const invalidateSearch = useCallback(() => { requestVersion.current++; }, []);
  const PAGE_SIZE = 20;

  useEffect(() => {
    const previous = document.activeElement;
    inputRef.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected && document.activeElement === document.body) previous.focus();
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const executeSearch = useCallback(
    async (searchQuery: string, searchOffset = 0, append = false) => {
      const version = ++requestVersion.current;
      const trimmed = searchQuery.trim();
      if (!trimmed) {
        setResults([]);
        setIsLoading(false);
        setHasMore(false);
        return;
      }

      setIsLoading(true);
      setError(null);

      try {
        const matches = await searchChatHistory(client, trimmed, {
          limit: PAGE_SIZE,
          offset: searchOffset,
        });

        if (version !== requestVersion.current) return;
        if (append) {
          setResults((prev) => [...prev, ...matches]);
        } else {
          setResults(matches);
          setSelectedIndex(0);
        }

        setOffset(searchOffset);
        setHasMore(matches.length === PAGE_SIZE);
      } catch (err) {
        if (version === requestVersion.current) setError(err instanceof Error ? err.message : 'Search failed');
      } finally {
        if (version === requestVersion.current) setIsLoading(false);
      }
    },
    [client],
  );

  useEffect(() => {
    setResults([]);
    setError(null);
    setOffset(0);
    setHasMore(false);
    setSelectedIndex(0);
    setIsLoading(Boolean(query.trim()));
    const timer = setTimeout(() => { void executeSearch(query); }, 250);
    return () => {
      clearTimeout(timer);
      invalidateSearch();
    };
  }, [query, executeSearch, invalidateSearch]);

  const handleLoadMore = () => {
    const nextOffset = offset + PAGE_SIZE;
    void executeSearch(query, nextOffset, true);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab') {
      const controls = e.currentTarget.querySelectorAll<HTMLElement>('input, button:enabled');
      const first = controls[0];
      const last = controls[controls.length - 1];
      if ((e.shiftKey && e.target === first) || (!e.shiftKey && e.target === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
      return;
    }
    if (results.length === 0 || e.target !== inputRef.current || e.nativeEvent.isComposing) return;

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = (selectedIndex + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
      setSelectedIndex(next);
      modalRef.current?.querySelector(`#chat-search-${next}`)?.scrollIntoView?.({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = results[selectedIndex];
      if (target) {
        onSelectResult(target.conversationId, target.messageId);
        onClose();
      }
    }
  };

  return (
    <div className='search-modal-backdrop' onClick={onClose}>
      <div
        className='search-modal-container'
        role='dialog'
        aria-label='Search conversation history'
        aria-modal='true'
        ref={modalRef}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className='search-modal-header'>
          <div className='search-input-wrapper'>
            <svg className='search-icon' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='1.8' aria-hidden='true'>
              <circle cx='10' cy='10' r='6' /><path d='m15 15 6 6' />
            </svg>
            <input
              ref={inputRef}
              type='text'
              className='search-modal-input'
              placeholder='Search messages and conversations across your account…'
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              role="combobox"
              aria-expanded={results.length > 0}
              aria-controls={results.length ? 'chat-search-results' : undefined}
              aria-activedescendant={results.length ? `chat-search-${selectedIndex}` : undefined}
              aria-label='Search query'
              autoComplete='off'
              spellCheck='false'
            />
            {query && (
              <button
                type='button'
                className='search-clear-btn'
                onClick={() => {
                  setQuery('');
                  setResults([]);
                  inputRef.current?.focus();
                }}
                aria-label='Clear search'
              >
                ✕
              </button>
            )}
          </div>
          <button
            type='button'
            className='search-modal-close'
            onClick={onClose}
            aria-label='Close search modal'
          >
            Esc
          </button>
        </div>

        <div className='search-modal-body'>
          {isLoading && results.length === 0 && (
            <div className='search-state-message' role='status'>
              <div className='search-spinner' /> Searching all conversations…
            </div>
          )}

          {error && (
            <div className='search-state-message error' role='alert'>
              <p>{error}</p>
              <button type="button" className="search-load-more-btn"
                onClick={() => void executeSearch(query, results.length, results.length > 0)}>
                Retry search
              </button>
            </div>
          )}

          {!isLoading && !error && query.trim() && results.length === 0 && (
            <div className='search-state-message empty'>
              No results found for &ldquo;{query}&rdquo;
            </div>
          )}

          {!query.trim() && results.length === 0 && (
            <div className='search-hint-message'>
              Type keywords to search past conversations, messages, and code snippets.
            </div>
          )}

          {results.length > 0 && (
            <div id='chat-search-results' className='search-results-list' role='listbox' aria-label='Search results'>
              {results.map((item, idx) => (
                <div
                  key={`${item.conversationId}-${item.messageId ?? 'conv'}-${idx}`}
                  id={`chat-search-${idx}`}
                  role='option'
                  aria-selected={idx === selectedIndex}
                  className={`search-result-item ${idx === selectedIndex ? 'selected' : ''}`}
                  onClick={() => {
                    onSelectResult(item.conversationId, item.messageId);
                    onClose();
                  }}
                  onMouseEnter={() => setSelectedIndex(idx)}
                >
                  <div className='search-result-head'>
                    <span className='search-result-title'>{item.conversationTitle}</span>
                    {item.role && (
                      <span className={`search-role-badge ${item.role}`}>
                        {item.role === 'user' ? 'You' : 'Assistant'}
                      </span>
                    )}
                    {Number.isFinite(Date.parse(item.createdAt)) && (
                      <time className='search-result-date' dateTime={item.createdAt}>
                        {new Date(item.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                      </time>
                    )}
                  </div>
                  <div
                    className='search-result-snippet'
                    dangerouslySetInnerHTML={{ __html: item.snippet }}
                  />
                </div>
              ))}
            </div>
          )}
          {hasMore && !error && (
            <div className='search-load-more-row'>
              <button
                type='button'
                className='search-load-more-btn'
                onClick={handleLoadMore}
                disabled={isLoading}
              >
                {isLoading ? 'Loading more…' : 'Load more results'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
