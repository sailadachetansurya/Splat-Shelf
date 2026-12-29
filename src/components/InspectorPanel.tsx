import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Images, Link2, RotateCcw, Search, Trash2, Upload, X } from 'lucide-react';
import type { Book, BookStatus, BulkStack, CoverCandidate } from '../types';
import {
  clearBookCover,
  fetchBookCover,
  fetchCoverCandidates,
  removeBook,
  removeStack,
  saveStack,
  selectBookCover,
  updateBook,
  uploadBookCover,
} from '../lib/api';
import { extractPaletteFromImage } from '../lib/color';
import { renderProceduralBookCover, renderProceduralStackCover } from '../lib/covers';

interface InspectorPanelProps {
  book: Book | null;
  stack: BulkStack | null;
  allBooks: Book[];
  onClose: () => void;
  onBookUpdated: (book: Book, msg?: string) => void;
  onBookDeleted: (id: string) => void;
  onStackUpdated: (stack: BulkStack, msg?: string) => void;
  onStackDeleted: (id: string) => void;
  onJumpToBook: (id: string) => void;
}

export function InspectorPanel({
  book,
  stack,
  allBooks,
  onClose,
  onBookUpdated,
  onBookDeleted,
  onStackUpdated,
  onStackDeleted,
  onJumpToBook,
}: InspectorPanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [series, setSeries] = useState('');
  const [seriesIndex, setSeriesIndex] = useState('');
  const [seriesTotal, setSeriesTotal] = useState('');
  const [status, setStatus] = useState<BookStatus>('read');
  const [year, setYear] = useState('');
  const [tags, setTags] = useState('');
  const [memoryNote, setMemoryNote] = useState('');

  const [stackName, setStackName] = useState('');
  const [stackAuthor, setStackAuthor] = useState('');
  const [approxMin, setApproxMin] = useState('10');
  const [approxMax, setApproxMax] = useState('20');
  const [stackNote, setStackNote] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Inline cover picker / editor state
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerLoading, setPickerLoading] = useState(false);
  const [candidates, setCandidates] = useState<CoverCandidate[]>([]);
  const [pickerSearched, setPickerSearched] = useState(false);
  const [manualCoverUrl, setManualCoverUrl] = useState('');

  useEffect(() => {
    setError(null);
    setPickerOpen(false);
    setCandidates([]);
    setPickerSearched(false);
    setManualCoverUrl('');
    if (book) {
      setTitle(book.title);
      setAuthor(book.author);
      setSeries(book.series || '');
      setSeriesIndex(book.seriesIndex !== null ? String(book.seriesIndex) : '');
      setSeriesTotal(book.seriesTotal !== null ? String(book.seriesTotal) : '');
      setStatus(book.status);
      setYear(book.year !== null ? String(book.year) : '');
      setTags(book.tags.join(', '));
      setMemoryNote(book.memoryNote || '');
      setPickerQuery(`${book.title} ${book.author === 'Unknown Author' ? '' : book.author}`.trim());
    } else if (stack) {
      setStackName(stack.name);
      setStackAuthor(stack.author || '');
      setApproxMin(String(stack.approxMin));
      setApproxMax(String(stack.approxMax));
      setStackNote(stack.note || '');
    }
  }, [book, stack]);

  const fallbackThumbUrl = useMemo(() => {
    if (book && !book.coverPath) {
      return renderProceduralBookCover(book).toDataURL('image/png');
    }
    if (stack) {
      return renderProceduralStackCover(stack).toDataURL('image/png');
    }
    return '';
  }, [book, stack]);

  const seriesSiblings = useMemo(() => {
    if (!book || !book.series) return [];
    return allBooks
      .filter((b) => b.series && b.series.toLowerCase() === book.series!.toLowerCase())
      .sort((a, b) => (a.seriesIndex ?? 999) - (b.seriesIndex ?? 999));
  }, [book, allBooks]);

  if (!book && !stack) return null;

  const handleSaveBook = async () => {
    if (!book) return;
    setBusy(true);
    setError(null);
    try {
      const res = await updateBook(book.id, {
        title: title.trim() || book.title,
        author: author.trim() || book.author,
        series: series.trim() || null,
        seriesIndex: seriesIndex.trim() ? Number(seriesIndex) : null,
        seriesTotal: seriesTotal.trim() ? Number(seriesTotal) : null,
        status,
        year: year.trim() ? Number(year) : null,
        tags: tags
          .split(',')
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean),
        memoryNote,
      });
      onBookUpdated(res.book, `Saved "${res.book.title}"`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleFetchCover = async () => {
    if (!book) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetchBookCover(book.id);
      if (res.fetched) {
        onBookUpdated(res.book, `Cover cached for "${res.book.title}"`);
      } else {
        setError(res.reason || 'No cover found from Open Library.');
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const loadCandidates = async (overrideQuery?: string) => {
    if (!book) return;
    setPickerLoading(true);
    setError(null);
    setPickerSearched(true);
    try {
      const res = await fetchCoverCandidates(book.id, overrideQuery ?? pickerQuery);
      setCandidates(res.candidates);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPickerLoading(false);
    }
  };

  const handleTogglePicker = () => {
    const next = !pickerOpen;
    setPickerOpen(next);
    if (next && !pickerSearched && !pickerLoading) {
      // Initial lookup uses empty query so stored coverId/ISBN + editions load first
      loadCandidates('');
    }
  };

  const handlePickCandidate = async (cand: CoverCandidate) => {
    if (!book) return;
    setBusy(true);
    setError(null);
    try {
      const res = await selectBookCover(book.id, {
        fullUrl: cand.fullUrl,
        coverId: cand.coverId,
        isbn: cand.isbn,
        olid: cand.olid,
      });
      setPickerOpen(false);
      onBookUpdated(res.book, `Updated cover for "${res.book.title}"`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleApplyCoverUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!book || !manualCoverUrl.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await selectBookCover(book.id, { fullUrl: manualCoverUrl.trim() });
      setManualCoverUrl('');
      setPickerOpen(false);
      onBookUpdated(res.book, `Applied custom URL cover for "${res.book.title}"`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleClearCover = async () => {
    if (!book) return;
    setBusy(true);
    setError(null);
    try {
      const res = await clearBookCover(book.id);
      setPickerOpen(false);
      onBookUpdated(res.book, 'Reverted to generated cover');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!book) return;
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Pick a PNG, JPEG, or WebP image file.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Could not read image file.'));
        reader.readAsDataURL(file);
      });

      // Extract dominant saturation-weighted palette immediately
      const palette = await new Promise<string[]>((resolve) => {
        const img = new Image();
        img.onload = () => resolve(extractPaletteFromImage(img, 4));
        img.onerror = () => resolve([]);
        img.src = dataUrl;
      });

      const res = await uploadBookCover(book.id, dataUrl, palette.length >= 3 ? palette : undefined);
      onBookUpdated(res.book, 'Uploaded custom cover');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDeleteBook = async () => {
    if (!book) return;
    setBusy(true);
    try {
      await removeBook(book.id);
      onBookDeleted(book.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveStack = async () => {
    if (!stack) return;
    setBusy(true);
    setError(null);
    try {
      const res = await saveStack({
        id: stack.id,
        name: stackName.trim() || stack.name,
        author: stackAuthor.trim(),
        approxMin: Math.max(1, Number(approxMin) || 1),
        approxMax: Math.max(Math.max(1, Number(approxMin) || 1), Number(approxMax) || 1),
        note: stackNote,
      });
      onStackUpdated(res.stack, `Saved stack "${res.stack.name}"`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteStack = async () => {
    if (!stack) return;
    setBusy(true);
    try {
      await removeStack(stack.id);
      onStackDeleted(stack.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (stack) {
    return (
      <aside className="inspector-panel" aria-label="Footnote stack inspector">
        <div className="panel-header">
          <div>
            <div className="panel-kicker">Footnote Stack</div>
            <h2 className="panel-title">{stack.name}</h2>
            <p className="panel-subtitle">~{stack.approxMin}–{stack.approxMax} volumes estimated</p>
          </div>
          <button type="button" className="icon-close-btn" onClick={onClose} aria-label="Close inspector">
            <X size={16} />
          </button>
        </div>

        <div className="panel-body">
          {error && <div className="notice-bar error">{error}</div>}
          <div className="cover-preview-row">
            <img className="cover-thumb" src={fallbackThumbUrl} alt={stack.name} />
            <div className="cover-actions">
              <div style={{ fontSize: '0.78rem', color: 'var(--ink-muted)', lineHeight: 1.45 }}>
                Rendered as a dense orbital knot of 26 Gaussian splats so childhood bulk reads stay visible without inflating single entries.
              </div>
              <div className="palette-swatches">
                {stack.palette.map((hex) => (
                  <span key={hex} className="swatch-dot" style={{ background: hex }} title={hex} />
                ))}
              </div>
            </div>
          </div>

          <div className="field">
            <label htmlFor="stack-name">Series / Stack Name</label>
            <input id="stack-name" value={stackName} onChange={(e) => setStackName(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="stack-author">Author / Creator</label>
            <input id="stack-author" value={stackAuthor} onChange={(e) => setStackAuthor(e.target.value)} />
          </div>
          <div className="field-row">
            <div className="field">
              <label htmlFor="stack-min">Min Estimate</label>
              <input id="stack-min" type="number" min={1} value={approxMin} onChange={(e) => setApproxMin(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="stack-max">Max Estimate</label>
              <input id="stack-max" type="number" min={1} value={approxMax} onChange={(e) => setApproxMax(e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="stack-note">Memory Note</label>
            <textarea id="stack-note" value={stackNote} onChange={(e) => setStackNote(e.target.value)} />
          </div>
        </div>

        <div className="panel-footer">
          <button type="button" className="action-btn danger" onClick={handleDeleteStack} disabled={busy}>
            <Trash2 size={14} /> Delete
          </button>
          <button type="button" className="action-btn primary" onClick={handleSaveStack} disabled={busy}>
            Save changes
          </button>
        </div>
      </aside>
    );
  }

  const readSiblings = seriesSiblings.filter((s) => s.status === 'read').length;

  return (
    <aside className="inspector-panel" aria-label="Book inspector">
      <div className="panel-header">
        <div>
          <div className="panel-kicker">
            {book!.status === 'unread'
              ? 'Unread Ghost Slot'
              : book!.status === 'planned'
                ? 'Plan to Read'
                : book!.status === 'reading'
                  ? 'Reading Now'
                  : book!.status === 'mystery'
                    ? 'Mystery Clue'
                    : book!.series || 'Standalone'}
          </div>
          <h2 className="panel-title">{book!.title}</h2>
          <p className="panel-subtitle">{book!.author}{book!.year ? ` · ${book!.year}` : ''}</p>
        </div>
        <button type="button" className="icon-close-btn" onClick={onClose} aria-label="Close inspector">
          <X size={16} />
        </button>
      </div>

      <div className="panel-body">
        {error && <div className="notice-bar error">{error}</div>}

        <div className="cover-preview-row">
          <img
            className="cover-thumb"
            src={book!.coverPath || fallbackThumbUrl}
            alt={book!.title}
          />
          <div className="cover-actions">
            <button type="button" className="action-btn" onClick={handleFetchCover} disabled={busy}>
              <Download size={14} /> {busy ? 'Working…' : 'Auto-fetch'}
            </button>
            <button
              type="button"
              className={`action-btn ${pickerOpen ? 'active-outline' : ''}`}
              onClick={handleTogglePicker}
              disabled={busy}
            >
              <Images size={14} /> {pickerOpen ? 'Hide picker' : 'Choose cover'}
            </button>
            <button
              type="button"
              className="action-btn"
              onClick={() => fileInputRef.current?.click()}
              disabled={busy}
            >
              <Upload size={14} /> Upload image
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              hidden
              onChange={handleUploadFile}
            />
            <div className="palette-swatches" aria-label="Dominant splat palette">
              {book!.palette.map((hex, i) => (
                <span key={`${hex}-${i}`} className="swatch-dot" style={{ background: hex }} title={hex} />
              ))}
            </div>
          </div>
        </div>

        {pickerOpen && (
          <div className="cover-picker-box" aria-label="Cover edition picker">
            <form
              className="picker-search-row"
              onSubmit={(e) => {
                e.preventDefault();
                loadCandidates(pickerQuery);
              }}
            >
              <input
                type="text"
                value={pickerQuery}
                onChange={(e) => setPickerQuery(e.target.value)}
                placeholder="Search title, author, or ISBN…"
                aria-label="Search cover editions"
              />
              <button type="submit" className="action-btn" disabled={pickerLoading}>
                <Search size={13} />
              </button>
            </form>

            {pickerLoading ? (
              <div className="picker-empty">Searching Open Library editions…</div>
            ) : candidates.length === 0 ? (
              <div className="picker-empty">No alternate covers found. Try a shorter title, an ISBN, or paste a URL below.</div>
            ) : (
              <div className="cover-candidates-grid">
                {candidates.map((cand) => (
                  <button
                    key={cand.id}
                    type="button"
                    className="candidate-card"
                    disabled={busy}
                    onClick={() => handlePickCandidate(cand)}
                    title={`${cand.label} — ${cand.sublabel}`}
                  >
                    <img src={cand.previewUrl} alt={cand.label} loading="lazy" />
                    <span className="candidate-cap">{cand.year || cand.source === 'google-books' ? `${cand.year || 'GB'}` : 'ALT'}</span>
                  </button>
                ))}
              </div>
            )}

            <form className="picker-search-row" onSubmit={handleApplyCoverUrl}>
              <input
                type="url"
                value={manualCoverUrl}
                onChange={(e) => setManualCoverUrl(e.target.value)}
                placeholder="Or paste direct image URL (https://…)"
                aria-label="Direct cover image URL"
              />
              <button type="submit" className="action-btn" disabled={busy || !manualCoverUrl.trim()} title="Apply image URL">
                <Link2 size={13} />
              </button>
            </form>

            {book!.coverPath && (
              <button type="button" className="picker-reset-link" onClick={handleClearCover} disabled={busy}>
                <RotateCcw size={12} /> Revert to generated cover
              </button>
            )}
          </div>
        )}

        <div className="field">
          <label htmlFor="insp-status">Reading Status (border style)</label>
          <select id="insp-status" value={status} onChange={(e) => setStatus(e.target.value as BookStatus)}>
            <option value="read">Read — Brass frame</option>
            <option value="reading">Reading — Emerald pulse</option>
            <option value="planned">Plan to read — Violet dashed</option>
            <option value="unread">Unread — Slate dashed ghost</option>
            <option value="mystery">Mystery clue — Amber compass</option>
          </select>
        </div>

        <div className="field">
          <label htmlFor="insp-title">Title</label>
          <input id="insp-title" value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>

        <div className="field-row">
          <div className="field">
            <label htmlFor="insp-author">Author</label>
            <input id="insp-author" value={author} onChange={(e) => setAuthor(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="insp-year">Year</label>
            <input id="insp-year" type="number" value={year} onChange={(e) => setYear(e.target.value)} placeholder="2015" />
          </div>
        </div>

        <div className="field">
          <label htmlFor="insp-series">Series</label>
          <input id="insp-series" value={series} onChange={(e) => setSeries(e.target.value)} placeholder="Optional series name" />
        </div>

        <div className="field-row">
          <div className="field">
            <label htmlFor="insp-index">Book #</label>
            <input id="insp-index" type="number" step="0.5" value={seriesIndex} onChange={(e) => setSeriesIndex(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="insp-total">Series Total</label>
            <input id="insp-total" type="number" value={seriesTotal} onChange={(e) => setSeriesTotal(e.target.value)} />
          </div>
        </div>

        <div className="field">
          <label htmlFor="insp-tags">Tags (comma-separated)</label>
          <input id="insp-tags" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="mythology, thriller" />
        </div>

        <div className="field">
          <label htmlFor="insp-note">Memory Clue / Note</label>
          <textarea
            id="insp-note"
            value={memoryNote}
            onChange={(e) => setMemoryNote(e.target.value)}
            placeholder="Plot fragment, favorite scene, or why it stood out…"
          />
        </div>

        {seriesSiblings.length > 1 && (
          <div className="field">
            <label>
              Series Progress ({readSiblings}/{seriesSiblings.length})
            </label>
            <div className="series-siblings">
              {seriesSiblings.map((sib) => (
                <button
                  key={sib.id}
                  type="button"
                  className={`sibling-btn ${sib.id === book!.id ? 'is-active' : ''} ${sib.status === 'unread' ? 'is-unread' : ''}`}
                  onClick={() => onJumpToBook(sib.id)}
                >
                  <span>
                    {sib.seriesIndex ? `#${sib.seriesIndex} ` : ''}
                    {sib.title}
                  </span>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.68rem' }}>
                    {sib.status === 'read' ? 'READ' : sib.status.toUpperCase()}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="panel-footer">
        <button type="button" className="action-btn danger" onClick={handleDeleteBook} disabled={busy}>
          <Trash2 size={14} /> Delete
        </button>
        <button type="button" className="action-btn primary" onClick={handleSaveBook} disabled={busy}>
          Save changes
        </button>
      </div>
    </aside>
  );
}
