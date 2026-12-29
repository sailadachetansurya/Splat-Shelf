import { useEffect, useRef, useState } from 'react';
import { BookPlus, Search, X } from 'lucide-react';
import type { AuthorWorkCandidate, Book, BookStatus } from '../types';
import { batchSaveBooks, createBook, searchAuthor } from '../lib/api';

interface AuthorModalProps {
  open: boolean;
  onClose: () => void;
  onImported: (addedCount: number, updatedCount: number) => void;
}

const QUICK_AUTHORS = [
  'Anand Neelakantan',
  'Brandon Sanderson',
  'Christopher C. Doyle',
  'Agatha Christie',
  'Blake Crouch',
  'Suzanne Collins',
];

export function AuthorModal({ open, onClose, onImported }: AuthorModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<'author' | 'manual'>('author');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [works, setWorks] = useState<AuthorWorkCandidate[]>([]);
  const [matchedAuthor, setMatchedAuthor] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [importStatus, setImportStatus] = useState<BookStatus>('read');
  const [seriesOverride, setSeriesOverride] = useState('');
  const [saving, setSaving] = useState(false);

  // Manual single-book form
  const [mTitle, setMTitle] = useState('');
  const [mAuthor, setMAuthor] = useState('');
  const [mSeries, setMSeries] = useState('');
  const [mIndex, setMIndex] = useState('');
  const [mYear, setMYear] = useState('');
  const [mStatus, setMStatus] = useState<BookStatus>('read');
  const [mTags, setMTags] = useState('');
  const [mNote, setMNote] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Safari light-dismiss fallback for closedby="any"
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) dialog.close();
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  const runSearch = async (term: string) => {
    const clean = term.trim();
    if (!clean) return;
    setLoading(true);
    setError(null);
    setNote(null);
    setSelected(new Set());
    try {
      const res = await searchAuthor(clean);
      setWorks(res.works);
      setMatchedAuthor(res.matchedAuthor);
      if (res.note) setNote(res.note);
      else if (res.works.length === 0) setNote('No works returned for that author. Try a shorter name or add manually.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const toggleWork = (titleKey: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(titleKey)) next.delete(titleKey);
      else next.add(titleKey);
      return next;
    });
  };

  const handleBatchAdd = async () => {
    const chosen = works.filter((w) => selected.has(w.title));
    if (chosen.length === 0) return;
    setSaving(true);
    setError(null);
    try {
      const payload: Array<Partial<Book> & { title: string; author: string }> = chosen.map((w) => ({
        title: w.title,
        author: w.author,
        year: w.year,
        isbn: w.isbn,
        olid: w.olid,
        coverId: w.coverId,
        tags: w.tags,
        series: seriesOverride.trim() || null,
        status: importStatus,
        source: 'author-import',
      }));
      const res = await batchSaveBooks(payload);
      setSelected(new Set());
      onImported(res.created, res.updated);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleManualAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mTitle.trim() || !mAuthor.trim()) {
      setError('Both title and author are required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await createBook({
        title: mTitle.trim(),
        author: mAuthor.trim(),
        series: mSeries.trim() || null,
        seriesIndex: mIndex.trim() ? Number(mIndex) : null,
        year: mYear.trim() ? Number(mYear) : null,
        status: mStatus,
        tags: mTags
          .split(',')
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean),
        memoryNote: mNote.trim(),
        source: 'manual',
      });
      setMTitle('');
      setMSeries('');
      setMIndex('');
      setMYear('');
      setMTags('');
      setMNote('');
      onImported(1, 0);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="modal-dialog"
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="author-modal-title"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
    >
      <div className="modal-header">
        <div>
          <div className="panel-kicker">In-App Ingestion</div>
          <h1 id="author-modal-title">Add Books by Author</h1>
        </div>
        <button type="button" className="icon-close-btn" onClick={onClose} aria-label="Close author importer">
          <X size={16} />
        </button>
      </div>

      <div className="modal-body">
        <div className="tabs-row" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'author'}
            className={`seg-btn ${tab === 'author' ? 'active' : ''}`}
            onClick={() => setTab('author')}
          >
            Author checklist
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'manual'}
            className={`seg-btn ${tab === 'manual' ? 'active' : ''}`}
            onClick={() => setTab('manual')}
          >
            Manual entry
          </button>
        </div>

        {error && <div className="notice-bar error">{error}</div>}
        {note && <div className="notice-bar">{note}</div>}

        {tab === 'author' ? (
          <>
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                runSearch(query);
              }}
            >
              <input
                type="search"
                autoFocus
                placeholder="Search an author (e.g. Anand Neelakantan, Brandon Sanderson)…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <button type="submit" className="action-btn primary" disabled={loading || !query.trim()}>
                <Search size={14} /> {loading ? 'Searching…' : 'Fetch works'}
              </button>
            </form>

            {works.length === 0 && !loading && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: '0.76rem', color: 'var(--ink-muted)', fontFamily: 'var(--font-mono)' }}>
                  Quick sweeps from your tally:
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {QUICK_AUTHORS.map((name) => (
                    <button
                      key={name}
                      type="button"
                      className="action-btn"
                      onClick={() => {
                        setQuery(name);
                        runSearch(name);
                      }}
                    >
                      {name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {works.length > 0 && (
              <>
                <div className="field-row">
                  <div className="field">
                    <label htmlFor="batch-status">Add checked books as</label>
                    <select id="batch-status" value={importStatus} onChange={(e) => setImportStatus(e.target.value as BookStatus)}>
                      <option value="read">Read</option>
                      <option value="reading">Reading</option>
                      <option value="planned">Plan to read</option>
                      <option value="unread">Unread (Ghost slot)</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="batch-series">Optional series label</label>
                    <input
                      id="batch-series"
                      value={seriesOverride}
                      onChange={(e) => setSeriesOverride(e.target.value)}
                      placeholder="e.g. Baahubali Prequel"
                    />
                  </div>
                </div>

                <div style={{ fontSize: '0.76rem', color: 'var(--ink-muted)', fontFamily: 'var(--font-mono)' }}>
                  Showing {works.length} works for {matchedAuthor}
                </div>

                <div className="checklist-grid">
                  {works.map((w) => {
                    const checked = selected.has(w.title);
                    return (
                      <label
                        key={`${w.title}-${w.olid || w.year || ''}`}
                        className={`checklist-item ${w.alreadyInLibrary ? 'is-owned' : ''}`}
                      >
                        <input type="checkbox" checked={checked} onChange={() => toggleWork(w.title)} />
                        {w.coverPreviewUrl ? (
                          <img className="checklist-cover" src={w.coverPreviewUrl} alt="" loading="lazy" />
                        ) : (
                          <div className="checklist-cover" />
                        )}
                        <div className="checklist-meta">
                          <div className="checklist-title">{w.title}</div>
                          <div className="checklist-sub">
                            {w.author}
                            {w.year ? ` · ${w.year}` : ''}
                            {w.isbn ? ` · ISBN ${w.isbn}` : ''}
                          </div>
                        </div>
                        {w.alreadyInLibrary && (
                          <span className={`status-badge ${w.existingStatus === 'read' ? 'read' : ''}`}>
                            In shelf ({w.existingStatus})
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              </>
            )}
          </>
        ) : (
          <form id="manual-book-form" onSubmit={handleManualAdd} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="field-row">
              <div className="field">
                <label htmlFor="m-title">Title</label>
                <input id="m-title" required value={mTitle} onChange={(e) => setMTitle(e.target.value)} placeholder="Asura: Tale of the Vanquished" />
              </div>
              <div className="field">
                <label htmlFor="m-author">Author</label>
                <input id="m-author" required value={mAuthor} onChange={(e) => setMAuthor(e.target.value)} placeholder="Anand Neelakantan" />
              </div>
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="m-series">Series (optional)</label>
                <input id="m-series" value={mSeries} onChange={(e) => setMSeries(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="m-index">Book #</label>
                <input id="m-index" type="number" step="0.5" value={mIndex} onChange={(e) => setMIndex(e.target.value)} />
              </div>
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="m-year">Year</label>
                <input id="m-year" type="number" value={mYear} onChange={(e) => setMYear(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="m-status">Status</label>
                <select id="m-status" value={mStatus} onChange={(e) => setMStatus(e.target.value as BookStatus)}>
                  <option value="read">Read</option>
                  <option value="reading">Reading</option>
                  <option value="planned">Plan to read</option>
                  <option value="unread">Unread (Ghost slot)</option>
                  <option value="mystery">Mystery clue</option>
                </select>
              </div>
            </div>
            <div className="field">
              <label htmlFor="m-tags">Tags (comma-separated)</label>
              <input id="m-tags" value={mTags} onChange={(e) => setMTags(e.target.value)} placeholder="ramayana, webnovel, audiobook" />
            </div>
            <div className="field">
              <label htmlFor="m-note">Memory clue / note</label>
              <textarea id="m-note" value={mNote} onChange={(e) => setMNote(e.target.value)} placeholder="Plot fragment or edition notes…" />
            </div>
          </form>
        )}
      </div>

      <div className="modal-footer">
        <button type="button" className="action-btn" onClick={onClose}>
          Close
        </button>
        {tab === 'author' ? (
          <button
            type="button"
            className="action-btn primary"
            disabled={selected.size === 0 || saving}
            onClick={handleBatchAdd}
          >
            <BookPlus size={14} /> {saving ? 'Adding…' : `Add selected (${selected.size})`}
          </button>
        ) : (
          <button type="submit" form="manual-book-form" className="action-btn primary" disabled={saving}>
            <BookPlus size={14} /> {saving ? 'Saving…' : 'Add book'}
          </button>
        )}
      </div>
    </dialog>
  );
}
