import { useEffect, useRef, useState } from 'react';
import { Pause, Play, RotateCcw, X } from 'lucide-react';
import { getIgnitionPhase, IGNITION_DURATION } from '../scene/ignition/IgnitionSystem';

interface IgnitionDebugPanelProps {
  t: number;
  phase: string;
  tier: string;
  particleCount: number;
  scrubbing: boolean;
  onScrub: (t: number) => void;
  onRelease: () => void;
  onReplay: () => void;
}

const PRESETS = [
  { t: 0.25, label: '0.25s Implode' },
  { t: 0.50, label: '0.50s Hold' },
  { t: 0.62, label: '0.62s Detonate' },
  { t: 1.00, label: '1.00s Expand' },
  { t: 1.90, label: '1.90s Condense' },
  { t: 2.40, label: '2.40s Done' },
];

export function IgnitionDebugPanel({
  t,
  phase,
  tier,
  particleCount,
  scrubbing,
  onScrub,
  onRelease,
  onReplay,
}: IgnitionDebugPanelProps) {
  const [playing, setPlaying] = useState(false);
  const [fps, setFps] = useState(60);
  const [collapsed, setCollapsed] = useState(false);
  const playStartRef = useRef<{ wall: number; sim: number } | null>(null);

  // Lightweight live FPS sampler
  useEffect(() => {
    let raf = 0;
    let frames = 0;
    let last = performance.now();
    const tick = (now: number) => {
      frames++;
      if (now - last >= 500) {
        setFps(Math.round((frames * 1000) / (now - last)));
        frames = 0;
        last = now;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Deterministic playback when pressing Play inside the debug scrubber
  useEffect(() => {
    if (!playing) {
      playStartRef.current = null;
      return;
    }
    if (!playStartRef.current) {
      playStartRef.current = { wall: performance.now(), sim: t >= IGNITION_DURATION ? 0 : t };
    }
    let raf = 0;
    const step = (now: number) => {
      if (!playStartRef.current) return;
      const next = playStartRef.current.sim + (now - playStartRef.current.wall) / 1000;
      if (next >= IGNITION_DURATION) {
        onScrub(IGNITION_DURATION);
        setPlaying(false);
        return;
      }
      onScrub(next);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, onScrub]);

  const currentPhase = phase || getIgnitionPhase(t).label;

  if (collapsed) {
    return (
      <button
        type="button"
        className="debug-pill-toggle"
        onClick={() => setCollapsed(false)}
        title="Open ignition debug scrubber"
      >
        DEBUG · {t.toFixed(2)}s · {fps} FPS
      </button>
    );
  }

  return (
    <aside className="ignition-debug-panel" aria-label="Ignition debug timeline scrubber">
      <div className="debug-head">
        <div className="debug-title">
          <span className="debug-badge">DEBUG</span>
          <span className="debug-phase">{currentPhase}</span>
          <span className="debug-clock mono">
            {t.toFixed(2)} / {IGNITION_DURATION.toFixed(2)}s
          </span>
        </div>
        <div className="debug-stats mono">
          <span>{(particleCount / 1000).toFixed(1)}k sim</span>
          <span>{tier.split(' ')[0]}</span>
          <span className={fps >= 50 ? 'fps-good' : fps >= 30 ? 'fps-warn' : 'fps-bad'}>{fps} FPS</span>
          <button
            type="button"
            className="debug-icon-btn"
            onClick={() => setCollapsed(true)}
            title="Minimize debug panel"
            aria-label="Minimize debug panel"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      <div className="debug-scrubber-row">
        <button
          type="button"
          className="debug-ctrl-btn"
          onClick={() => {
            if (playing) setPlaying(false);
            else {
              if (t >= IGNITION_DURATION) onScrub(0);
              setPlaying(true);
            }
          }}
          title={playing ? 'Pause timeline' : 'Play scrubbed timeline'}
        >
          {playing ? <Pause size={13} /> : <Play size={13} />}
        </button>
        <input
          type="range"
          className="debug-slider"
          min={0}
          max={IGNITION_DURATION}
          step={0.01}
          value={t}
          aria-label="Scrub ignition timeline seconds"
          onChange={(e) => {
            setPlaying(false);
            onScrub(Number(e.target.value));
          }}
        />
        <button
          type="button"
          className="debug-ctrl-btn"
          onClick={() => {
            setPlaying(false);
            onRelease();
            onReplay();
          }}
          title="Return to live hero intro"
        >
          <RotateCcw size={13} />
        </button>
      </div>

      <div className="debug-presets">
        {PRESETS.map((p) => (
          <button
            key={p.t}
            type="button"
            className={`debug-preset-btn ${scrubbing && Math.abs(t - p.t) < 0.03 ? 'is-active' : ''}`}
            onClick={() => {
              setPlaying(false);
              onScrub(p.t);
            }}
          >
            {p.label}
          </button>
        ))}
        {scrubbing && (
          <button
            type="button"
            className="debug-preset-btn exit-btn"
            onClick={() => {
              setPlaying(false);
              onRelease();
            }}
          >
            Resume normal
          </button>
        )}
      </div>
    </aside>
  );
}
