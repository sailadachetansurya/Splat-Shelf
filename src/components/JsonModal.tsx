import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Download, Upload, X } from 'lucide-react';
import type { Book, BulkStack, LibraryPayload } from '../types';
import { exportLibraryJson, importLibraryJson } from '../lib/api';

interface JsonModalProps {
  open: boolean;
  onClose: () => void;
  onImported: (library: LibraryPayload, summary: string) => void;
}

export function JsonModal({ open, onClose, onImported }: JsonModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<'import' | 'export'>('export');
  const [exportText, setExportText] = useState('');
  const [importText, setImportText] = useState('');
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      setError(null);
      exportLibraryJson()
        .then((snap) => setExportText(JSON.stringify(snap, null, 2)))
        .catch((err) => setError((err as Error).message));
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Safari light-dismiss fallback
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

  const preview = useMemo(() => {
    if (!importText.trim()) return null;
    try {
      const parsed = JSON.parse(importText);
      const books: Partial<Book>[] = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.books)
          ? parsed.books
          : [];
      const bulkStacks: Partial<BulkStack>[] = Array.isArray(parsed.bulkStacks) ? parsed.bulkStacks : [];
      const validBooks = books.filter((b) => b && typeof b.title === 'string' && typeof b.author === 'string');
      const validStacks = bulkStacks.filter((s) => s && typeof s.name === 'string');
      return { validBooks, validStacks, invalidCount: books.length - validBooks.length, parseError: null };
    } catch (err) {
      return { validBooks: [], validStacks: [], invalidCount: 0, parseError: (err as Error).message };
    }
  }, [importText]);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(exportText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = () => {
    const blob = new Blob([exportText], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `splatshelf-library-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setImportText(String(reader.result || ''));
    reader.readAsText(file);
    if (fileRef.current) fileRef.current.value = '';
  };

  const handleRunImport = async () => {
    if (!preview || preview.parseError) return;
    if (preview.validBooks.length === 0 && preview.validStacks.length === 0) {
      setError('No valid books or bulkStacks found to import.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await importLibraryJson({
        mode,
        books: preview.validBooks,
        bulkStacks: preview.validStacks,
      });
      const summary =
        mode === 'replace'
          ? `Replaced shelf with ${res.booksImported ?? 0} books & ${res.stacksImported ?? 0} stacks`
          : `Merged ${res.created ?? 0} new, ${res.updated ?? 0} updated`;
      onImported(res.library, summary);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="modal-dialog"
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="json-modal-title"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
    >
      <div className="modal-header">
        <div>
          <div className="panel-kicker">Portable Snapshot</div>
          <h1 id="json-modal-title">JSON Import &amp; Export</h1>
        </div>
        <button type="button" className="icon-close-btn" onClick={onClose} aria-label="Close JSON dialog">
          <X size={16} />
        </button>
      </div>

      <div className="modal-body">
        <div className="tabs-row" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'export'}
            className={`seg-btn ${tab === 'export' ? 'active' : ''}`}
            onClick={() => setTab('export')}
          >
            Export JSON
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'import'}
            className={`seg-btn ${tab === 'import' ? 'active' : ''}`}
            onClick={() => setTab('import')}
          >
            Import JSON
          </button>
        </div>

        {error && <div className="notice-bar error">{error}</div>}

        {tab === 'export' ? (
          <>
            <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--ink-muted)' }}>
              Full portable snapshot (<code style={{ fontFamily: 'var(--font-mono)' }}>schemaVersion: 1</code>) including read books, unread ghost slots, memory clues, palettes, and bulk footnote stacks.
            </p>
            <textarea className="json-textarea" readOnly value={exportText} aria-label="Exported JSON library" />
          </>
        ) : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', gap: 12, alignItems: 'center', fontSize: '0.82rem' }}>
                <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
                  <input type="radio" name="imp-mode" checked={mode === 'merge'} onChange={() => setMode('merge')} />
                  Merge (upsert by title + author)
                </label>
                <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
                  <input type="radio" name="imp-mode" checked={mode === 'replace'} onChange={() => setMode('replace')} />
                  Replace library
                </label>
              </div>
              <button type="button" className="action-btn" onClick={() => fileRef.current?.click()}>
                <Upload size={14} /> Load .json file
              </button>
              <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={handleFilePick} />
            </div>

            <textarea
              className="json-textarea"
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder='Paste { "books": [...], "bulkStacks": [...] } or a bare array of books [{ "title": "...", "author": "..." }]'
              aria-label="JSON payload to import"
            />

            {preview?.parseError && <div className="notice-bar error">Invalid JSON: {preview.parseError}</div>}
            {preview && !preview.parseError && (
              <div className="notice-bar">
                Ready to {mode}: <strong>{preview.validBooks.length}</strong> books ·{' '}
                <strong>{preview.validStacks.length}</strong> stacks
                {preview.invalidCount > 0 ? ` (${preview.invalidCount} skipped missing title/author)` : ''}.
              </div>
            )}
          </>
        )}
      </div>

      <div className="modal-footer">
        <button type="button" className="action-btn" onClick={onClose}>
          Close
        </button>
        {tab === 'export' ? (
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="action-btn" onClick={handleCopy} disabled={!exportText}>
              {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy JSON'}
            </button>
            <button type="button" className="action-btn primary" onClick={handleDownload} disabled={!exportText}>
              <Download size={14} /> Download file
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="action-btn primary"
            disabled={busy || !preview || Boolean(preview.parseError) || (preview.validBooks.length === 0 && preview.validStacks.length === 0)}
            onClick={handleRunImport}
          >
            <Upload size={14} /> {busy ? 'Importing…' : mode === 'replace' ? 'Replace library' : 'Import & merge'}
          </button>
        )}
      </div>
    </dialog>
  );
}
