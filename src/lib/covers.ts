import type { Book, BulkStack } from '../types';

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
      if (lines.length === maxLines - 1) break;
    } else {
      line = test;
    }
  }
  if (line) {
    let finalLine = line;
    const usedWords = lines.join(' ').split(/\s+/).filter(Boolean).length;
    const remaining = words.slice(usedWords);
    if (remaining.join(' ').length > finalLine.length) {
      finalLine = finalLine.replace(/[.,;:\s]+$/, '') + '…';
    }
    lines.push(finalLine);
  }
  return lines.slice(0, maxLines);
}

function drawSubtleGrain(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.save();
  ctx.globalAlpha = 0.05;
  for (let i = 0; i < 650; i++) {
    const x = (i * 73) % w;
    const y = (i * 197 + Math.floor(i / 7) * 29) % h;
    ctx.fillStyle = i % 2 === 0 ? '#FFFFFF' : '#000000';
    ctx.fillRect(x, y, 2, 2);
  }
  ctx.restore();
}

export function renderProceduralBookCover(book: Book): HTMLCanvasElement {
  const w = 320;
  const h = 480;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const isUnread = book.status === 'unread';
  const isPlanned = book.status === 'planned';
  const isReading = book.status === 'reading';
  const isMystery = book.status === 'mystery';
  const p = book.palette.length >= 3 ? book.palette : ['#2B6F99', '#6BB8CC', '#E0A842', '#132638'];

  if (isUnread || isPlanned) {
    // Ghosted blueprint silhouette for unread / plan-to-read series entries
    const accent = isPlanned ? '#A78BFA' : '#8294B2';
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, isPlanned ? '#1B162C' : '#141925');
    grad.addColorStop(1, isPlanned ? '#0E0B1A' : '#0C0F17');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = isPlanned ? 'rgba(167, 139, 250, 0.65)' : 'rgba(130, 148, 178, 0.52)';
    ctx.lineWidth = 2;
    ctx.setLineDash(isPlanned ? [10, 5] : [8, 7]);
    ctx.strokeRect(18, 18, w - 36, h - 36);
    ctx.setLineDash([]);

    ctx.strokeStyle = isPlanned ? 'rgba(167, 139, 250, 0.25)' : 'rgba(130, 148, 178, 0.25)';
    ctx.lineWidth = 1;
    ctx.strokeRect(30, 30, w - 60, h - 60);

    // Ghost / Planned badge
    ctx.fillStyle = isPlanned ? 'rgba(167, 139, 250, 0.18)' : 'rgba(130, 148, 178, 0.16)';
    ctx.fillRect(36, 48, isPlanned ? 124 : 108, 28);
    ctx.fillStyle = accent;
    ctx.font = '600 12px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText(isPlanned ? 'PLAN TO READ' : 'UNREAD SLOT', 48, 66);

    ctx.fillStyle = isPlanned ? '#E0D9FA' : '#C6D0E0';
    ctx.font = '500 28px "Fraunces", Georgia, serif';
    const lines = wrapLines(ctx, book.title, w - 76, 5);
    let y = 175;
    for (const ln of lines) {
      ctx.fillText(ln, 38, y);
      y += 36;
    }

    ctx.fillStyle = isPlanned ? '#9F93C9' : '#8290A8';
    ctx.font = '400 15px "DM Sans", system-ui, sans-serif';
    ctx.fillText(book.author.toUpperCase(), 38, h - 78);

    if (book.series) {
      ctx.fillStyle = isPlanned ? '#7D72A6' : '#6D7A91';
      ctx.font = '400 12px "JetBrains Mono", monospace';
      const label = book.seriesIndex ? `${book.series} · #${book.seriesIndex}` : book.series;
      ctx.fillText(wrapLines(ctx, label, w - 76, 1)[0] || '', 38, h - 52);
    }
    return canvas;
  }

  // Rich editorial book cover jacket for read/reading/mystery works
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, p[3] || p[0]);
  bg.addColorStop(0.55, p[0]);
  bg.addColorStop(1, p[3] || '#12151E');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Soft painterly color glow orbs mirroring the Gaussian splat aesthetic
  const orb1 = ctx.createRadialGradient(w * 0.78, h * 0.24, 8, w * 0.78, h * 0.24, 185);
  orb1.addColorStop(0, `${p[1]}AA`);
  orb1.addColorStop(1, `${p[1]}00`);
  ctx.fillStyle = orb1;
  ctx.fillRect(0, 0, w, h);

  const orb2 = ctx.createRadialGradient(w * 0.22, h * 0.78, 12, w * 0.22, h * 0.78, 195);
  orb2.addColorStop(0, `${p[2]}88`);
  orb2.addColorStop(1, `${p[2]}00`);
  ctx.fillStyle = orb2;
  ctx.fillRect(0, 0, w, h);

  // Subtle dark scrim for guaranteed crisp typography legibility
  const scrim = ctx.createLinearGradient(0, 0, 0, h);
  scrim.addColorStop(0, 'rgba(8, 10, 15, 0.32)');
  scrim.addColorStop(0.5, 'rgba(8, 10, 15, 0.14)');
  scrim.addColorStop(1, 'rgba(8, 10, 15, 0.62)');
  ctx.fillStyle = scrim;
  ctx.fillRect(0, 0, w, h);

  drawSubtleGrain(ctx, w, h);

  // Archival inset border
  ctx.strokeStyle = isMystery ? 'rgba(212, 163, 89, 0.8)' : 'rgba(232, 227, 217, 0.32)';
  ctx.lineWidth = isMystery ? 2.5 : 1.2;
  ctx.strokeRect(18, 18, w - 36, h - 36);

  // Spine crease sheen along left edge
  const spine = ctx.createLinearGradient(0, 0, 26, 0);
  spine.addColorStop(0, 'rgba(0,0,0,0.42)');
  spine.addColorStop(0.5, 'rgba(255,255,255,0.08)');
  spine.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = spine;
  ctx.fillRect(0, 0, 26, h);

  // Top label (series / index or status tag)
  ctx.textAlign = 'left';
  ctx.fillStyle = isReading ? '#8CE5C4' : '#F2ECE1';
  ctx.font = '500 11px "JetBrains Mono", monospace';
  const topLabel = isMystery
    ? 'UNIDENTIFIED MEMORY CLUE'
    : isReading
      ? `READING NOW${book.seriesIndex ? ` · #${book.seriesIndex}` : ''}`
      : book.series
        ? `${book.series.toUpperCase()}${book.seriesIndex ? ` · #${book.seriesIndex}` : ''}`
        : book.year
          ? `EDITION · ${book.year}`
          : 'STANDALONE';
  ctx.fillText(wrapLines(ctx, topLabel, w - 72, 1)[0] || '', 36, 52);

  // Hairline rule under top label
  ctx.fillStyle = isMystery ? '#D4A359' : 'rgba(232, 227, 217, 0.45)';
  ctx.fillRect(36, 66, 46, 2);

  // Title
  ctx.fillStyle = '#F7F3EB';
  const titleSize = book.title.length > 32 ? 26 : book.title.length > 20 ? 31 : 36;
  ctx.font = `600 ${titleSize}px "Fraunces", Georgia, serif`;
  const lines = wrapLines(ctx, book.title, w - 72, 5);
  let y = 132;
  for (const ln of lines) {
    ctx.fillText(ln, 36, y);
    y += titleSize * 1.16;
  }

  // Geometric emblem at bottom-right
  ctx.save();
  ctx.strokeStyle = 'rgba(247, 243, 235, 0.25)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(w - 54, h - 78, 18, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(w - 54, h - 78, 5, 0, Math.PI * 2);
  ctx.fillStyle = p[2] || '#D4A359';
  ctx.fill();
  ctx.restore();

  // Author
  ctx.fillStyle = 'rgba(247, 243, 235, 0.88)';
  ctx.font = '500 15px "DM Sans", system-ui, sans-serif';
  ctx.fillText(wrapLines(ctx, book.author.toUpperCase(), w - 120, 2)[0] || '', 36, h - 72);

  if (book.year) {
    ctx.fillStyle = 'rgba(247, 243, 235, 0.6)';
    ctx.font = '400 12px "JetBrains Mono", monospace';
    ctx.fillText(String(book.year), 36, h - 48);
  }

  return canvas;
}

export function renderProceduralStackCover(stack: BulkStack): HTMLCanvasElement {
  const w = 320;
  const h = 480;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const p = stack.palette.length >= 3 ? stack.palette : ['#D4A359', '#E5B842', '#4D8EB8', '#1C2230'];

  // Transparent background so the fanned stack cards float cleanly with zero black bezel
  ctx.clearRect(0, 0, w, h);

  // Draw fanned deck of stacked book silhouettes behind main card
  const offsets = [
    { x: -16, y: -10, r: -0.06, c: p[2] },
    { x: 14, y: -6, r: 0.05, c: p[1] },
  ];
  for (const o of offsets) {
    ctx.save();
    ctx.translate(w / 2 + o.x, h / 2 + o.y);
    ctx.rotate(o.r);
    ctx.fillStyle = o.c;
    ctx.globalAlpha = 0.72;
    ctx.fillRect(-114, -172, 228, 344);
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(-114, -172, 228, 344);
    ctx.restore();
  }

  // Front stack card
  const cardGrad = ctx.createLinearGradient(34, 48, w - 34, h - 48);
  cardGrad.addColorStop(0, p[3] || '#171C28');
  cardGrad.addColorStop(0.75, p[0]);
  ctx.fillStyle = cardGrad;
  ctx.fillRect(36, 48, w - 72, h - 96);

  // Subtle sheen
  const sheen = ctx.createRadialGradient(w * 0.72, h * 0.25, 10, w * 0.72, h * 0.25, 190);
  sheen.addColorStop(0, 'rgba(255,255,255,0.16)');
  sheen.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(36, 48, w - 72, h - 96);

  ctx.strokeStyle = '#D4A359';
  ctx.lineWidth = 2;
  ctx.strokeRect(36, 48, w - 72, h - 96);

  ctx.fillStyle = '#F7F3EB';
  ctx.font = '500 11px "JetBrains Mono", monospace';
  ctx.fillText('FOOTNOTE STACK', 56, 86);

  ctx.fillStyle = '#D4A359';
  ctx.font = '600 40px "JetBrains Mono", monospace';
  ctx.fillText(`~${stack.approxMin}–${stack.approxMax}`, 56, 146);

  ctx.fillStyle = 'rgba(247,243,235,0.78)';
  ctx.font = '400 13px "DM Sans", sans-serif';
  ctx.fillText('estimated volumes read', 56, 170);

  ctx.fillStyle = '#F7F3EB';
  ctx.font = '600 32px "Fraunces", Georgia, serif';
  const lines = wrapLines(ctx, stack.name, w - 112, 4);
  let y = 262;
  for (const ln of lines) {
    ctx.fillText(ln, 56, y);
    y += 38;
  }

  if (stack.author) {
    ctx.fillStyle = 'rgba(247,243,235,0.85)';
    ctx.font = '500 14px "DM Sans", sans-serif';
    ctx.fillText(stack.author.toUpperCase(), 56, h - 76);
  }
  return canvas;
}
