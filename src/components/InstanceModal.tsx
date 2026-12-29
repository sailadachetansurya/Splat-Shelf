import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Layers, Plus, Trash2, X } from 'lucide-react';
import type { ShelfInstanceMeta } from '../types';
import { createShelfInstance, deleteShelfInstance, fetchInstances, selectShelfInstance } from '../lib/api';

interface InstanceModalProps {
  open: boolean;
  onClose: () => void;
  onSwitched: (shelf: ShelfInstanceMeta) => void;
  reducedParticles: boolean;
  onToggleReducedParticles: (enabled: boolean) => void;
}

export function InstanceModal({
  open,
  onClose,
  onSwitched,
  reducedParticles,
  onToggleReducedParticles,
}: InstanceModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [instances, setInstances] = useState<ShelfInstanceMeta[]>([]);
  const [activeId, setActiveId] = useState('default');
  const [name, setName] = useState('');
  const [tagline, setTagline] = useState('');
  const [mode, setMode] = useState<'empty' | 'clone' | 'demo'>('empty');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const loadList = async () => {
    try {
      const res = await fetchInstances();
      setInstances(res.instances);
      setActiveId(res.activeShelfId);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      setError(null);
      loadList();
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

  const handleSwitch = async (shelf: ShelfInstanceMeta) => {
    setBusy(true);
    setError(null);
    try {
      await selectShelfInstance(shelf.id);
      setActiveId(shelf.id);
      onSwitched(shelf);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await createShelfInstance({
        name: name.trim(),
        tagline: tagline.trim(),
        mode,
        cloneFrom: activeId,
      });
      setInstances(res.instances);
      setName('');
      setTagline('');
      await selectShelfInstance(res.instance.id);
      setActiveId(res.instance.id);
      onSwitched(res.instance);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await deleteShelfInstance(id);
      setInstances(res.instances);
      if (activeId === id) {
        const fallback = res.instances.find((x) => x.id === 'default') || res.instances[0];
        if (fallback) {
          await selectShelfInstance(fallback.id);
          setActiveId(fallback.id);
          onSwitched(fallback);
        }
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const selfHostCmd = `SEED_MODE=empty INSTANCE_NAME="My Reading Nebula" npm start`;

  return (
    <dialog
      ref={dialogRef}
      className="modal-dialog"
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="instance-modal-title"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
    >
      <div className="modal-header">
        <div>
          <div className="panel-kicker">Multi-Instance &amp; Self-Hosting</div>
          <h1 id="instance-modal-title">Shelves &amp; Instances</h1>
        </div>
        <button type="button" className="icon-close-btn" onClick={onClose} aria-label="Close instances dialog">
          <X size={16} />
        </button>
      </div>

      <div className="modal-body">
        {error && <div className="notice-bar error">{error}</div>}

        <div className="checklist-grid">
          {instances.map((inst) => {
            const isActive = inst.id === activeId;
            return (
              <div
                key={inst.id}
                className="checklist-item"
                style={{
                  borderColor: isActive ? 'var(--hairline-strong)' : undefined,
                  background: isActive ? 'rgba(224, 174, 96, 0.08)' : undefined,
                  cursor: 'default',
                }}
              >
                <Layers size={16} style={{ color: isActive ? 'var(--brass)' : 'var(--ink-muted)', flexShrink: 0 }} />
                <div className="checklist-meta">
                  <div className="checklist-title">
                    {inst.name} {isActive && <span style={{ color: 'var(--brass)', fontSize: '0.72rem' }}>· active</span>}
                  </div>
                  <div className="checklist-sub">
                    {inst.stats
                      ? `${inst.stats.readCount} read · ${inst.stats.withCovers} covers · ~${inst.stats.stackMin}–${inst.stats.stackMax} stack`
                      : inst.tagline}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  {!isActive && (
                    <button type="button" className="action-btn" disabled={busy} onClick={() => handleSwitch(inst)}>
                      Open
                    </button>
                  )}
                  {!inst.isDefault && (
                    <button
                      type="button"
                      className="action-btn danger"
                      disabled={busy}
                      onClick={() => handleDelete(inst.id)}
                      aria-label={`Delete ${inst.name}`}
                      style={{ padding: '0 9px' }}
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <form onSubmit={handleCreate} className="cover-picker-box" style={{ borderColor: 'var(--hairline)' }}>
          <div className="panel-kicker">Create New Isolated Shelf</div>
          <div className="field-row">
            <div className="field">
              <label htmlFor="inst-name">Shelf Name</label>
              <input
                id="inst-name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Aanya's Sci-Fi Vault"
              />
            </div>
            <div className="field">
              <label htmlFor="inst-mode">Starting Contents</label>
              <select id="inst-mode" value={mode} onChange={(e) => setMode(e.target.value as 'empty' | 'clone' | 'demo')}>
                <option value="empty">Empty blank slate</option>
                <option value="clone">Clone current shelf (+ covers)</option>
                <option value="demo">103-book demo seed</option>
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor="inst-tagline">Subtitle (optional)</label>
            <input
              id="inst-tagline"
              value={tagline}
              onChange={(e) => setTagline(e.target.value)}
              placeholder="Personal 3D Reading Nebula"
            />
          </div>
          <button type="submit" className="action-btn primary" disabled={busy || !name.trim()} style={{ alignSelf: 'flex-start' }}>
            <Plus size={14} /> {busy ? 'Creating…' : 'Create & switch'}
          </button>
        </form>

        <div className="cover-picker-box" style={{ borderColor: 'var(--hairline)', gap: 8 }}>
          <div className="panel-kicker">Display &amp; Performance</div>
          <label
            htmlFor="reduce-particles-toggle"
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: 14,
              cursor: 'pointer',
            }}
          >
            <span style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <span style={{ fontSize: '0.86rem', color: 'var(--parchment)', fontWeight: 500 }}>
                Reduce particles (home galaxy)
              </span>
              <span style={{ fontSize: '0.76rem', color: 'var(--ink-muted)', lineHeight: 1.4 }}>
                Thins background starfield, micro-cluster splats, idle stardust, and meteors for smoother FPS on low-end devices or a quieter sky. Leaves the landing black hole unchanged.
              </span>
            </span>
            <input
              id="reduce-particles-toggle"
              type="checkbox"
              checked={reducedParticles}
              onChange={(e) => onToggleReducedParticles(e.target.checked)}
              style={{
                width: 18,
                height: 18,
                marginTop: 2,
                accentColor: 'var(--brass)',
                flexShrink: 0,
                cursor: 'pointer',
              }}
            />
          </label>
        </div>

        <div className="cover-picker-box" style={{ borderColor: 'var(--hairline)', gap: 6 }}>
          <div className="panel-kicker">Spin Up Your Own Copy</div>
          <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--ink-muted)', lineHeight: 1.45 }}>
            Each shelf stores its own isolated SQLite database and cover cache under <code>data/instances/&lt;id&gt;/</code>. Anyone can fork the repo and launch their own via Docker Compose (<code>docker compose up -d</code>) or:
          </p>
          <div className="inline-form" style={{ alignItems: 'center' }}>
            <code
              style={{
                flex: 1,
                padding: '8px 10px',
                borderRadius: 'var(--radius-sm)',
                background: '#060914',
                border: '1px solid var(--hairline)',
                fontFamily: 'var(--font-mono)',
                fontSize: '0.72rem',
                color: '#CFE8FF',
              }}
            >
              {selfHostCmd}
            </code>
            <button
              type="button"
              className="action-btn"
              onClick={async () => {
                await navigator.clipboard.writeText(selfHostCmd);
                setCopiedCmd(true);
                setTimeout(() => setCopiedCmd(false), 1800);
              }}
            >
              {copiedCmd ? <Check size={13} /> : <Copy size={13} />} {copiedCmd ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      </div>

      <div className="modal-footer">
        <span style={{ fontSize: '0.74rem', color: 'var(--ink-muted)', fontFamily: 'var(--font-mono)' }}>
          See Dockerfile, .env.example &amp; README.md
        </span>
        <button type="button" className="action-btn" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}
