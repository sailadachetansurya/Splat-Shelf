import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookPlus, Check, FileJson, ImageDown, Layers, Loader2, Orbit, RotateCcw, Search, X } from 'lucide-react';
import type { Book, BulkStack, HoverTarget, LayoutMode, LibraryPayload, SelectedEntity } from './types';
import { fetchLibrary, streamMissingCovers, updateBook } from './lib/api';
import { SplatScene } from './scene/SplatScene';
import { InspectorPanel } from './components/InspectorPanel';
import { AuthorModal } from './components/AuthorModal';
import { JsonModal } from './components/JsonModal';
import { InstanceModal } from './components/InstanceModal';
import { IgnitionDebugPanel } from './components/IgnitionDebugPanel';

export default function App() {
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<SplatScene | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [library, setLibrary] = useState<LibraryPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('clustered');
  const [kNeighbors, setKNeighbors] = useState(6);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);

  const [hoverTarget, setHoverTarget] = useState<HoverTarget | null>(null);
  const [focusInfo, setFocusInfo] = useState<{ kind: 'book' | 'stack'; id: string; nearbyCount: number } | null>(null);
  const [selected, setSelected] = useState<SelectedEntity>(null);

  const [authorModalOpen, setAuthorModalOpen] = useState(false);
  const [jsonModalOpen, setJsonModalOpen] = useState(false);
  const [instanceModalOpen, setInstanceModalOpen] = useState(false);
  const [introActive, setIntroActive] = useState(() => !new URLSearchParams(window.location.search).has('skipIntro'));
  const [introExploding, setIntroExploding] = useState(false);
  const [reducedParticles, setReducedParticles] = useState(() => {
    try {
      return localStorage.getItem('splatshelf.reducedParticles') === '1';
    } catch {
      return false;
    }
  });
  const [debugTime, setDebugTime] = useState(0);
  const [debugPhase, setDebugPhase] = useState('Implosion');
  const [debugScrubbing, setDebugScrubbing] = useState(false);
  const [debugMeta, setDebugMeta] = useState({ tier: '100k High', particleCount: 102400 });
  const [fetchingCovers, setFetchingCovers] = useState(false);
  const [fetchProgress, setFetchProgress] = useState<{
    index: number;
    total: number;
    title: string;
    fetched: number;
    missed: number;
  } | null>(null);
  const stopFetchRef = useRef<(() => void) | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  const reloadLibrary = useCallback(async () => {
    try {
      const data = await fetchLibrary();
      setLibrary(data);
      setLoadError(null);
    } catch (err) {
      setLoadError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    reloadLibrary();
  }, [reloadLibrary]);

  // Mount Three.js SplatScene once container is ready
  useEffect(() => {
    const el = containerRef.current;
    if (!el || sceneRef.current) return;
    const scene = new SplatScene(el, {
      onHover: (target) => setHoverTarget(target),
      onFocusChange: (info) => setFocusInfo(info),
      onSelect: (entity) => setSelected(entity),
      onLayoutChange: (mode) => setLayoutMode(mode),
      onIntroStart: () => {
        setIntroExploding(true);
      },
      onIntroComplete: () => {
        setIntroActive(false);
        setIntroExploding(false);
        setDebugScrubbing(false);
      },
      onIgnitionTick: (t, phase) => {
        setDebugTime(t);
        setDebugPhase(phase);
      },
      onPaletteExtracted: (bookId, palette) => {
        updateBook(bookId, { palette }).catch(() => {});
        setLibrary((prev) =>
          prev
            ? {
                ...prev,
                books: prev.books.map((b) => (b.id === bookId ? { ...b, palette } : b)),
              }
            : prev
        );
      },
    });
    sceneRef.current = scene;
    setDebugMeta(scene.getIgnitionMeta());
    return () => {
      scene.destroy();
      sceneRef.current = null;
    };
  }, [library !== null]);

  // Sync data into scene
  useEffect(() => {
    if (!sceneRef.current || !library) return;
    sceneRef.current.setData(library.books, library.bulkStacks);
  }, [library]);

  useEffect(() => {
    sceneRef.current?.setLayoutMode(layoutMode);
  }, [layoutMode]);

  useEffect(() => {
    sceneRef.current?.setKNeighbors(kNeighbors);
  }, [kNeighbors]);

  useEffect(() => {
    sceneRef.current?.setReducedParticles(reducedParticles);
    try {
      localStorage.setItem('splatshelf.reducedParticles', reducedParticles ? '1' : '0');
    } catch {
      // ignore storage quota / privacy mode errors
    }
  }, [reducedParticles, library !== null]);

  useEffect(() => {
    sceneRef.current?.setSelectedEntity(selected);
    const panel = document.querySelector('.inspector-panel') as HTMLElement | null;
    if (panel) {
      const rect = panel.getBoundingClientRect();
      sceneRef.current?.setInspectorWidth(rect.width + Math.max(0, window.innerWidth - rect.right));
    } else {
      sceneRef.current?.setInspectorWidth(370);
    }
  }, [selected]);

  // Skip intro immediately if ?skipIntro=1 is present in URL
  useEffect(() => {
    if (!introActive && sceneRef.current) {
      sceneRef.current.setSkipIntro(true);
    }
  }, [library !== null]);

  // Dynamic document title from active shelf instance
  useEffect(() => {
    if (library?.shelf?.name) {
      document.title = `${library.shelf.name} — 3D Reading Nebula`;
    }
  }, [library?.shelf?.name]);

  // Any key during ignition skips to settled state; Enter/Space triggers ignition; Esc/Search afterwards
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (authorModalOpen || jsonModalOpen || instanceModalOpen) return;
      if (introExploding && !debugScrubbing) {
        e.preventDefault();
        sceneRef.current?.skipIgnition();
        return;
      }
      if (introActive && !introExploding && (e.key === 'Enter' || e.key === ' ')) {
        // Don't hijack Enter/Space when focused on one of the layout buttons
        if ((e.target as HTMLElement | null)?.closest('.hero-ring-btn')) return;
        e.preventDefault();
        setIntroExploding(true);
        sceneRef.current?.explodeIntro();
        return;
      }
      if (e.key === 'Escape') {
        if (selected) setSelected(null);
        else if (focusInfo) sceneRef.current?.resetView();
        else if (searchQuery) setSearchQuery('');
      } else if (!introActive && e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authorModalOpen, jsonModalOpen, instanceModalOpen, introActive, introExploding, selected, focusInfo, searchQuery]);

  // Forgiving fuzzy token search across titles, authors, series, tags, and memory clues
  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q || !library) return null;
    const tokens = q.split(/\s+/).filter(Boolean);
    const items: Array<{ key: string; kind: 'book' | 'stack'; id: string; title: string; subtitle: string; color: string }> = [];

    for (const b of library.books) {
      const hay = `${b.title} ${b.author} ${b.series || ''} ${b.tags.join(' ')} ${b.memoryNote} ${b.status}`.toLowerCase();
      if (tokens.every((t) => hay.includes(t))) {
        items.push({
          key: `book:${b.id}`,
          kind: 'book',
          id: b.id,
          title: b.title,
          subtitle: b.series ? `${b.author} · ${b.series}` : b.author,
          color: b.palette[0] || '#D4A359',
        });
      }
    }
    for (const s of library.bulkStacks) {
      const hay = `${s.name} ${s.author} ${s.note} stack footnote`.toLowerCase();
      if (tokens.every((t) => hay.includes(t))) {
        items.push({
          key: `stack:${s.id}`,
          kind: 'stack',
          id: s.id,
          title: s.name,
          subtitle: `~${s.approxMin}–${s.approxMax} read · ${s.author || 'Footnote stack'}`,
          color: s.palette[0] || '#D4A359',
        });
      }
    }
    return items;
  }, [searchQuery, library]);

  useEffect(() => {
    if (!sceneRef.current) return;
    if (!searchMatches) sceneRef.current.setSearchMatches(null);
    else sceneRef.current.setSearchMatches(new Set(searchMatches.map((m) => m.key)));
  }, [searchMatches]);

  const selectedBook: Book | null = useMemo(() => {
    if (!library || selected?.kind !== 'book') return null;
    return library.books.find((b) => b.id === selected.id) || null;
  }, [library, selected]);

  const selectedStack: BulkStack | null = useMemo(() => {
    if (!library || selected?.kind !== 'stack') return null;
    return library.bulkStacks.find((s) => s.id === selected.id) || null;
  }, [library, selected]);

  const focusedLabel = useMemo(() => {
    if (!library || !focusInfo) return null;
    if (focusInfo.kind === 'book') return library.books.find((b) => b.id === focusInfo.id)?.title || null;
    return library.bulkStacks.find((s) => s.id === focusInfo.id)?.name || null;
  }, [library, focusInfo]);

  const handleFetchMissing = () => {
    if (fetchingCovers) return;
    setFetchingCovers(true);
    setFetchProgress({ index: 0, total: 15, title: 'Starting cover sweep…', fetched: 0, missed: 0 });
    stopFetchRef.current = streamMissingCovers(15, (ev) => {
      if (ev.type === 'start') {
        if ((ev.total ?? 0) === 0) {
          setFetchingCovers(false);
          setFetchProgress(null);
          showToast('Every book already has a cached cover.');
          return;
        }
        setFetchProgress({
          index: 0,
          total: ev.total ?? 15,
          title: 'Querying Open Library…',
          fetched: 0,
          missed: 0,
        });
      } else if (ev.type === 'checking') {
        setFetchProgress({
          index: ev.index ?? 0,
          total: ev.total ?? 15,
          title: ev.title || 'Checking book…',
          fetched: ev.fetched ?? 0,
          missed: ev.missed ?? 0,
        });
      } else if (ev.type === 'result') {
        setFetchProgress({
          index: ev.index ?? 0,
          total: ev.total ?? 15,
          title: ev.title || '',
          fetched: ev.fetched ?? 0,
          missed: ev.missed ?? 0,
        });
        // Live-update each cover straight into the 3D nebula & dissolve it into stardust!
        if (ev.found && ev.book) {
          const updatedBook = ev.book;
          setLibrary((prev) =>
            prev
              ? {
                  ...prev,
                  books: prev.books.map((b) => (b.id === updatedBook.id ? updatedBook : b)),
                  stats: { ...prev.stats, withCovers: prev.stats.withCovers + 1 },
                }
              : prev
          );
          setTimeout(() => sceneRef.current?.triggerCoverDissolve(updatedBook.id), 180);
        }
      } else if (ev.type === 'done' || ev.type === 'aborted') {
        setFetchingCovers(false);
        setFetchProgress(null);
        stopFetchRef.current = null;
        if (ev.stats) {
          setLibrary((prev) => (prev ? { ...prev, stats: ev.stats! } : prev));
        }
        showToast(
          ev.type === 'aborted'
            ? `Stopped: cached ${ev.fetched ?? 0} cover${ev.fetched === 1 ? '' : 's'}.`
            : `Cached ${ev.fetched ?? 0} of ${ev.attempted ?? ev.total ?? 0} covers (${ev.missed ?? 0} not found).`
        );
      } else if (ev.type === 'error') {
        setFetchingCovers(false);
        setFetchProgress(null);
        stopFetchRef.current = null;
        showToast(`Cover fetch failed: ${ev.error || 'Unknown error'}`);
      }
    });
  };

  const handleCancelFetch = () => {
    stopFetchRef.current?.();
    stopFetchRef.current = null;
    setFetchingCovers(false);
    setFetchProgress(null);
    showToast('Cancelled cover fetch.');
    reloadLibrary();
  };

  useEffect(() => () => stopFetchRef.current?.(), []);

  if (loadError && !library) {
    return (
      <div className="loading-screen">
        <div>Could not reach SplatShelf API: {loadError}</div>
        <button type="button" className="action-btn primary" onClick={reloadLibrary}>
          Retry
        </button>
      </div>
    );
  }

  if (!library) {
    return (
      <div className="loading-screen">
        <div style={{ fontFamily: 'var(--font-display)', fontSize: '1.3rem', color: 'var(--parchment)' }}>
          SplatShelf
        </div>
        <div>Materializing reading nebula…</div>
      </div>
    );
  }

  const missingCovers = library.books.filter((b) => !b.coverPath && b.status !== 'mystery').length;

  return (
    <main className="app-shell">
      <div ref={containerRef} className="splat-canvas" aria-label="Interactive 3D book cover Gaussian splat cloud" />

      {/* Centered Black Hole Hero Intro Overlay */}
      {introActive && (
        <section className={`hero-intro-overlay ${introExploding ? 'is-exploding' : ''}`} aria-label="Welcome intro">
          {/* Brand anchored bottom-left */}
          <div className="hero-brand-corner">
            <h1 className="hero-brand-title">
              <span className="brand-dot" aria-hidden="true" />
              {library.shelf?.name || 'SplatShelf'}
            </h1>
            <div className="hero-brand-meta">
              {library.stats.readCount} memories
              {library.stats.stackMax > 0 ? ` · ~${library.stats.stackMin}–${library.stats.stackMax} stack` : ''}
            </div>
          </div>

          {/* Primary CTA + ring-synced layout buttons centered below the black hole */}
          <div className="hero-ignite-stack">
            <div className="hero-ring-selector" role="group" aria-label="Choose galaxy layout ring">
              {([
                { mode: 'chaos' as LayoutMode, label: 'Chaos', swatch: '#28E2FF' },
                { mode: 'clustered' as LayoutMode, label: 'Clustered', swatch: '#F2B95A' },
                { mode: 'chromatic' as LayoutMode, label: 'Chromatic', swatch: '#4B8BFF' },
              ]).map((item) => {
                const active = layoutMode === item.mode;
                return (
                  <button
                    key={item.mode}
                    type="button"
                    aria-pressed={active}
                    className={`hero-ring-btn ${active ? 'is-selected' : ''}`}
                    onClick={() => setLayoutMode(item.mode)}
                  >
                    <span className="hero-ring-dot" style={{ background: item.swatch, boxShadow: active ? `0 0 10px ${item.swatch}` : 'none' }} aria-hidden="true" />
                    {item.label}
                  </button>
                );
              })}
            </div>

            <div className="brain-intro-actions">
              <button
                type="button"
                className="brain-enter-btn"
                disabled={introExploding}
                onClick={() => {
                  setIntroExploding(true);
                  sceneRef.current?.explodeIntro();
                }}
              >
                <Orbit size={16} />
                {introExploding ? 'Igniting galaxy…' : 'Ignite galaxy'}
              </button>
              <button
                type="button"
                className="brain-skip-btn"
                onClick={() => {
                  setIntroExploding(false);
                  setIntroActive(false);
                  sceneRef.current?.setSkipIntro(true);
                }}
              >
                Skip intro
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Top HUD */}
      <header className={`hud-top ${introActive ? 'hud-hidden' : ''}`}>
        <div className="hud-brand" style={{ cursor: 'pointer' }} onClick={() => setInstanceModalOpen(true)} title="Switch or create shelf instance">
          <h1 className="brand-title">
            <span className="brand-dot" aria-hidden="true" />
            {library.shelf?.name || 'SplatShelf'}
          </h1>
          <div className="brand-meta">
            <span>
              <strong>{library.stats.readCount}</strong> read
            </span>
            <span>
              <strong>{library.stats.unreadCount}</strong> ghosted
            </span>
            {library.stats.plannedCount > 0 && (
              <span style={{ color: '#C4B5FD' }}>
                <strong>{library.stats.plannedCount}</strong> planned
              </span>
            )}
            <span>
              <strong>
                ~{library.stats.stackMin}–{library.stats.stackMax}
              </strong>{' '}
              stack
            </span>
            {library.stats.withCovers > 0 && (
              <span>
                <strong>{library.stats.withCovers}</strong> covers
              </span>
            )}
          </div>
        </div>

        <div className="hud-search-wrap">
          <form
            className="search-box"
            onSubmit={(e) => {
              e.preventDefault();
              if (searchMatches && searchMatches.length > 0) {
                const top = searchMatches[0];
                sceneRef.current?.focusEntity(top.kind, top.id, true);
                setSearchOpen(false);
              }
            }}
          >
            <Search size={15} />
            <input
              ref={searchInputRef}
              className="search-input"
              type="search"
              placeholder="Search titles, authors, or plot clues…"
              value={searchQuery}
              onFocus={() => setSearchOpen(true)}
              onBlur={() => setTimeout(() => setSearchOpen(false), 160)}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setSearchOpen(true);
              }}
              aria-label="Search library"
            />
            {searchQuery && (
              <button
                type="button"
                className="search-clear"
                aria-label="Clear search"
                onClick={() => setSearchQuery('')}
              >
                <X size={14} />
              </button>
            )}
          </form>

          {searchOpen && searchMatches && (
            <div className="search-results" role="listbox" aria-label="Search matches">
              {searchMatches.length === 0 ? (
                <div className="search-empty">No matching books or memory clues.</div>
              ) : (
                searchMatches.slice(0, 12).map((m) => (
                  <button
                    key={m.key}
                    type="button"
                    className="search-result-btn"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      sceneRef.current?.focusEntity(m.kind, m.id, true);
                      setSelected({ kind: m.kind, id: m.id });
                      setSearchOpen(false);
                    }}
                  >
                    <span className="result-swatch" style={{ background: m.color }} />
                    <span className="result-text">
                      <span className="result-title">{m.title}</span>
                      <span className="result-sub">{m.subtitle}</span>
                    </span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      </header>

      {/* Active Focus Pill */}
      {focusInfo && focusedLabel && (
        <div className="hud-focus-pill">
          <span>
            Focused: <strong>{focusedLabel}</strong> ·{' '}
            <span className="mono">{focusInfo.nearbyCount} revealed</span>
          </span>
          <button
            type="button"
            title="Reset view (Esc)"
            onClick={() => {
              setSelected(null);
              setSearchQuery('');
              sceneRef.current?.resetView();
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Bottom Floating Controls */}
      <div className={`hud-bottom ${introActive ? 'hud-hidden' : ''}`}>
        <div className="hud-bottom-left">
          <div className="control-group" role="group" aria-label="3D layout mode">
            {(['chaos', 'clustered', 'chromatic'] as LayoutMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                className={`seg-btn ${layoutMode === mode ? 'active' : ''}`}
                onClick={() => setLayoutMode(mode)}
              >
                {mode === 'chaos' ? 'Chaos' : mode === 'clustered' ? 'Clustered' : 'Chromatic'}
              </button>
            ))}
          </div>

          <label className="radius-control" title="K-nearest neighbors to reveal around focused book">
            <span>K</span>
            <input
              type="range"
              min={1}
              max={12}
              step={1}
              value={kNeighbors}
              onChange={(e) => setKNeighbors(Number(e.target.value))}
            />
            <span>{kNeighbors}</span>
          </label>
        </div>

        <div className="hud-bottom-right">
          {missingCovers > 0 && (
            <button
              type="button"
              className={`action-btn ${fetchingCovers ? 'is-busy' : ''}`}
              onClick={handleFetchMissing}
              disabled={fetchingCovers}
              title={`Download next batch of up to 15 missing covers (${missingCovers} remaining)`}
            >
              {fetchingCovers ? <Loader2 size={14} className="spin" /> : <ImageDown size={14} />}{' '}
              {fetchingCovers && fetchProgress
                ? `Fetching ${fetchProgress.index}/${fetchProgress.total}`
                : `Fetch covers`}
            </button>
          )}
          <button type="button" className="action-btn" onClick={() => setAuthorModalOpen(true)}>
            <BookPlus size={14} /> Add / Author
          </button>
          <button type="button" className="action-btn" onClick={() => setJsonModalOpen(true)}>
            <FileJson size={14} /> JSON
          </button>
          <button
            type="button"
            className="action-btn"
            onClick={() => setInstanceModalOpen(true)}
            title="Switch, clone, or create a new shelf instance"
          >
            <Layers size={14} /> Shelf
          </button>
          <button
            type="button"
            className="action-btn"
            onClick={() => {
              setSelected(null);
              setSearchQuery('');
              setIntroExploding(false);
              setIntroActive(true);
              sceneRef.current?.replayIntro();
            }}
            title="Replay black hole singularity intro"
            aria-label="Replay black hole singularity intro"
          >
            <Orbit size={14} />
          </button>
          <button
            type="button"
            className="action-btn"
            onClick={() => {
              setSelected(null);
              setSearchQuery('');
              sceneRef.current?.resetView();
            }}
            title="Pull back to full nebula (Esc)"
          >
            <RotateCcw size={14} /> Reset
          </button>
        </div>
      </div>

      {/* Subtle Hover Tooltip */}
      {hoverTarget && (
        <div
          className="hover-tooltip"
          style={{
            left: Math.min(hoverTarget.x + 16, window.innerWidth - 255),
            top: Math.max(12, hoverTarget.y - 12),
          }}
        >
          <div className="tooltip-bar" style={{ background: hoverTarget.color }} />
          <div>
            <div className="tooltip-title">{hoverTarget.title}</div>
            <div className="tooltip-sub">{hoverTarget.subtitle}</div>
            {hoverTarget.badge && <span className="tooltip-badge">{hoverTarget.badge}</span>}
          </div>
        </div>
      )}

      {/* Temporary Debug Scrubber Overlay (isolated commit — revert to remove) */}
      <IgnitionDebugPanel
        t={debugTime}
        phase={debugPhase}
        tier={debugMeta.tier}
        particleCount={debugMeta.particleCount}
        scrubbing={debugScrubbing}
        onScrub={(nextT) => {
          setDebugScrubbing(true);
          setDebugTime(nextT);
          setIntroActive(false);
          setIntroExploding(false);
          sceneRef.current?.setScrubTime(nextT);
        }}
        onRelease={() => {
          setDebugScrubbing(false);
          sceneRef.current?.setScrubTime(null);
          sceneRef.current?.skipIgnition();
          setIntroActive(false);
          setIntroExploding(false);
        }}
        onReplay={() => {
          setDebugScrubbing(false);
          setDebugTime(0);
          setDebugPhase('Implosion');
          setIntroExploding(false);
          setIntroActive(true);
          sceneRef.current?.replayIntro();
        }}
      />

      {/* Live Cover Fetch Progress HUD */}
      {fetchProgress && (
        <div className="fetch-progress-hud" role="status" aria-live="polite">
          <div className="fetch-progress-top">
            <span className="fetch-progress-label">
              <Loader2 size={14} className="spin" />
              <strong>
                {fetchProgress.index}/{fetchProgress.total}
              </strong>
              <span className="fetch-progress-title">{fetchProgress.title}</span>
            </span>
            <span className="fetch-progress-counts">
              <span className="ok-chip">
                <Check size={11} /> {fetchProgress.fetched}
              </span>
              <span className="miss-chip">{fetchProgress.missed} missed</span>
              <button type="button" className="search-clear" onClick={handleCancelFetch} aria-label="Cancel cover fetch">
                <X size={13} />
              </button>
            </span>
          </div>
          <div className="fetch-progress-track">
            <div
              className="fetch-progress-fill"
              style={{ width: `${Math.min(100, (fetchProgress.index / Math.max(1, fetchProgress.total)) * 100)}%` }}
            />
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div className="toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}

      {/* Non-Modal Right Inspector Drawer */}
      <InspectorPanel
        book={selectedBook}
        stack={selectedStack}
        allBooks={library.books}
        onClose={() => setSelected(null)}
        onBookUpdated={(book, msg) => {
          const prevBook = library.books.find((b) => b.id === book.id);
          setLibrary((prev) =>
            prev ? { ...prev, books: prev.books.map((b) => (b.id === book.id ? book : b)) } : prev
          );
          if (prevBook && prevBook.coverPath !== book.coverPath && book.coverPath) {
            setTimeout(() => sceneRef.current?.triggerCoverDissolve(book.id), 160);
          }
          if (msg) showToast(msg);
          reloadLibrary();
        }}
        onBookDeleted={(id) => {
          setSelected(null);
          sceneRef.current?.resetView();
          setLibrary((prev) => (prev ? { ...prev, books: prev.books.filter((b) => b.id !== id) } : prev));
          showToast('Removed book from shelf.');
          reloadLibrary();
        }}
        onStackUpdated={(stack, msg) => {
          setLibrary((prev) =>
            prev
              ? { ...prev, bulkStacks: prev.bulkStacks.map((s) => (s.id === stack.id ? stack : s)) }
              : prev
          );
          if (msg) showToast(msg);
          reloadLibrary();
        }}
        onStackDeleted={(id) => {
          setSelected(null);
          sceneRef.current?.resetView();
          setLibrary((prev) =>
            prev ? { ...prev, bulkStacks: prev.bulkStacks.filter((s) => s.id !== id) } : prev
          );
          showToast('Removed footnote stack.');
          reloadLibrary();
        }}
        onJumpToBook={(id) => {
          sceneRef.current?.focusEntity('book', id, true);
          setSelected({ kind: 'book', id });
        }}
      />

      {/* Author Checklist & Manual Add Modal */}
      <AuthorModal
        open={authorModalOpen}
        onClose={() => setAuthorModalOpen(false)}
        onImported={(added, updated) => {
          reloadLibrary();
          showToast(`Saved ${added} new book${added === 1 ? '' : 's'}${updated > 0 ? ` (${updated} updated)` : ''}.`);
        }}
      />

      {/* JSON Import / Export Modal */}
      <JsonModal
        open={jsonModalOpen}
        onClose={() => setJsonModalOpen(false)}
        onImported={(nextLib, summary) => {
          setLibrary(nextLib);
          showToast(summary);
        }}
      />

      {/* Multi-Instance / Fork Shelf Modal */}
      <InstanceModal
        open={instanceModalOpen}
        onClose={() => setInstanceModalOpen(false)}
        reducedParticles={reducedParticles}
        onToggleReducedParticles={(enabled) => {
          setReducedParticles(enabled);
          showToast(enabled ? 'Reduced home galaxy particles enabled.' : 'Full home galaxy particles restored.');
        }}
        onSwitched={(shelf) => {
          setSelected(null);
          setSearchQuery('');
          sceneRef.current?.resetView();
          reloadLibrary();
          showToast(`Switched to "${shelf.name}"`);
        }}
      />
    </main>
  );
}
