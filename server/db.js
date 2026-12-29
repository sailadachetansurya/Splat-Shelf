import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { SEED_BOOKS, SEED_STACKS } from './seed.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
export const COVERS_DIR = path.join(DATA_DIR, 'covers');
const INSTANCES_DIR = path.join(DATA_DIR, 'instances');
const REGISTRY_PATH = path.join(DATA_DIR, 'instances.json');

const DEFAULT_INSTANCE_NAME = process.env.INSTANCE_NAME || 'SplatShelf';
const DEFAULT_TAGLINE = process.env.INSTANCE_TAGLINE || 'Personal 3D Reading Nebula';
const DEFAULT_SEED_MODE = (process.env.SEED_MODE || 'demo').toLowerCase();

fs.mkdirSync(COVERS_DIR, { recursive: true });
fs.mkdirSync(INSTANCES_DIR, { recursive: true });

const SCHEMA_SQL = `
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS books (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    author TEXT NOT NULL,
    series TEXT,
    series_index REAL,
    series_total INTEGER,
    status TEXT NOT NULL DEFAULT 'read',
    year INTEGER,
    isbn TEXT,
    olid TEXT,
    cover_id INTEGER,
    cover_path TEXT,
    palette_json TEXT NOT NULL,
    tags_json TEXT NOT NULL,
    memory_note TEXT DEFAULT '',
    source TEXT DEFAULT 'manual',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS bulk_stacks (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    author TEXT DEFAULT '',
    approx_min INTEGER NOT NULL,
    approx_max INTEGER NOT NULL,
    palette_json TEXT NOT NULL,
    note TEXT DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_books_author ON books(author);
  CREATE INDEX IF NOT EXISTS idx_books_series ON books(series);
  CREATE INDEX IF NOT EXISTS idx_books_status ON books(status);
`;

export const DEFAULT_PALETTE_SETS = [
  ['#2B6F99', '#6BB8CC', '#E0A842', '#132638'],
  ['#A63C2E', '#E38A3E', '#F0C15A', '#2B1512'],
  ['#397A58', '#7CC28E', '#D9A744', '#162C22'],
  ['#6B4A8E', '#B86B8E', '#E0A868', '#221830'],
  ['#2E7A78', '#52B4A8', '#D98E42', '#142929'],
  ['#8C5A34', '#D9A74E', '#4F7FA3', '#2B1D14'],
];

const shelfContext = new AsyncLocalStorage();
const openStores = new Map();

export function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function loadRegistry() {
  try {
    if (fs.existsSync(REGISTRY_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf-8'));
      if (Array.isArray(parsed) && parsed.length > 0) {
        if (!parsed.some((item) => item.id === 'default')) {
          parsed.unshift({
            id: 'default',
            name: DEFAULT_INSTANCE_NAME,
            tagline: DEFAULT_TAGLINE,
            isDefault: true,
            createdAt: new Date().toISOString(),
          });
        }
        return parsed;
      }
    }
  } catch {
    // rebuild below
  }
  const initial = [
    {
      id: 'default',
      name: DEFAULT_INSTANCE_NAME,
      tagline: DEFAULT_TAGLINE,
      isDefault: true,
      createdAt: new Date().toISOString(),
    },
  ];
  fs.writeFileSync(REGISTRY_PATH, JSON.stringify(initial, null, 2));
  return initial;
}

function saveRegistry(list) {
  fs.writeFileSync(REGISTRY_PATH, JSON.stringify(list, null, 2));
}

function sanitizeShelfId(raw) {
  const id = slugify(raw || 'default');
  if (!id || id === 'default') return 'default';
  const reg = loadRegistry();
  return reg.some((r) => r.id === id) ? id : 'default';
}

function getPathsForShelf(shelfId) {
  const safeId = sanitizeShelfId(shelfId);
  if (safeId === 'default') {
    return { id: 'default', dbPath: path.join(DATA_DIR, 'splatshelf.db'), coversDir: COVERS_DIR };
  }
  const folder = path.join(INSTANCES_DIR, safeId);
  return { id: safeId, dbPath: path.join(folder, 'splatshelf.db'), coversDir: path.join(folder, 'covers') };
}

function openStore(shelfId, seedDemo = false) {
  const safeId = sanitizeShelfId(shelfId);
  if (openStores.has(safeId)) return openStores.get(safeId);

  const paths = getPathsForShelf(safeId);
  fs.mkdirSync(path.dirname(paths.dbPath), { recursive: true });
  fs.mkdirSync(paths.coversDir, { recursive: true });

  const database = new DatabaseSync(paths.dbPath);
  database.exec(SCHEMA_SQL);

  const store = { id: safeId, db: database, coversDir: paths.coversDir };
  openStores.set(safeId, store);

  if (seedDemo) {
    shelfContext.run(store, () => seedIfEmpty());
  }
  return store;
}

function currentStore() {
  return shelfContext.getStore() || openStore('default', DEFAULT_SEED_MODE !== 'empty');
}

export function getActiveDb() {
  return currentStore().db;
}

export function getCoversDir() {
  return currentStore().coversDir;
}

export function getActiveShelfId() {
  return currentStore().id;
}

export function runWithShelf(shelfId, fn) {
  const store = openStore(shelfId, false);
  return shelfContext.run(store, fn);
}

export function listInstances() {
  const reg = loadRegistry();
  return reg.map((meta) => {
    const store = openStore(meta.id, false);
    const stats = shelfContext.run(store, () => getLibrary().stats);
    return { ...meta, stats };
  });
}

export function createInstance({ name, tagline = '', mode = 'empty', cloneFrom = 'default' }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Shelf name is required');
  const reg = loadRegistry();
  let id = slugify(cleanName) || `shelf-${crypto.randomBytes(2).toString('hex')}`;
  if (id === 'default' || reg.some((r) => r.id === id)) {
    id = `${id}-${crypto.randomBytes(2).toString('hex')}`;
  }

  const meta = {
    id,
    name: cleanName,
    tagline: String(tagline || '').trim() || 'Personal 3D Reading Nebula',
    isDefault: false,
    createdAt: new Date().toISOString(),
  };

  reg.push(meta);
  saveRegistry(reg);

  const folder = path.join(INSTANCES_DIR, id);
  const newCoversDir = path.join(folder, 'covers');
  fs.mkdirSync(newCoversDir, { recursive: true });
  const newDb = new DatabaseSync(path.join(folder, 'splatshelf.db'));
  newDb.exec(SCHEMA_SQL);
  const store = { id, db: newDb, coversDir: newCoversDir };
  openStores.set(id, store);

  if (mode === 'demo') {
    shelfContext.run(store, () => seedIfEmpty());
  } else if (mode === 'clone') {
    const sourceStore = openStore(cloneFrom || 'default', false);
    const snapshot = shelfContext.run(sourceStore, () => getLibrary());
    // Copy cached cover images cleanly so cloned shelf is 100% standalone
    try {
      for (const file of fs.readdirSync(sourceStore.coversDir)) {
        fs.copyFileSync(path.join(sourceStore.coversDir, file), path.join(newCoversDir, file));
      }
    } catch {
      // ignore missing covers dir
    }
    shelfContext.run(store, () => replaceLibrary(snapshot.books, snapshot.bulkStacks));
  }

  const stats = shelfContext.run(store, () => getLibrary().stats);
  return { ...meta, stats };
}

export function deleteInstance(id) {
  const safeId = slugify(id);
  if (!safeId || safeId === 'default') throw new Error('Cannot delete the default shelf.');
  const reg = loadRegistry();
  const idx = reg.findIndex((r) => r.id === safeId);
  if (idx < 0) return false;

  const store = openStores.get(safeId);
  if (store) {
    try {
      store.db.close();
    } catch {
      // ignore
    }
    openStores.delete(safeId);
  }
  const folder = path.join(INSTANCES_DIR, safeId);
  try {
    fs.rmSync(folder, { recursive: true, force: true });
  } catch {
    // ignore
  }
  reg.splice(idx, 1);
  saveRegistry(reg);
  return true;
}

export function getInstanceMeta(shelfId) {
  const reg = loadRegistry();
  const safeId = sanitizeShelfId(shelfId);
  return reg.find((r) => r.id === safeId) || reg[0];
}

export function pickPaletteForSeed(seedStr) {
  let h = 0;
  for (let i = 0; i < seedStr.length; i++) {
    h = (h * 31 + seedStr.charCodeAt(i)) >>> 0;
  }
  return DEFAULT_PALETTE_SETS[h % DEFAULT_PALETTE_SETS.length];
}

export function makeBookId(title, author) {
  const base = slugify(`${author}-${title}`) || 'book';
  const short = crypto.randomBytes(3).toString('hex');
  return `${base}-${short}`;
}

export function safeJsonParse(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function normalizeHexPalette(input, seedStr) {
  const list = Array.isArray(input)
    ? input.filter((c) => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c.trim())).map((c) => c.trim().toUpperCase())
    : [];
  if (list.length >= 3) return list.slice(0, 5);
  const fallback = pickPaletteForSeed(seedStr || 'book');
  return [...list, ...fallback].slice(0, 4);
}

export function mapBookRow(row) {
  return {
    id: row.id,
    title: row.title,
    author: row.author,
    series: row.series || null,
    seriesIndex: row.series_index ?? null,
    seriesTotal: row.series_total ?? null,
    status: row.status,
    year: row.year ?? null,
    isbn: row.isbn || null,
    olid: row.olid || null,
    coverId: row.cover_id ?? null,
    coverPath: row.cover_path || null,
    palette: safeJsonParse(row.palette_json, DEFAULT_PALETTE_SETS[0]),
    tags: safeJsonParse(row.tags_json, []),
    memoryNote: row.memory_note || '',
    source: row.source || 'manual',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapStackRow(row) {
  return {
    id: row.id,
    name: row.name,
    author: row.author || '',
    approxMin: row.approx_min,
    approxMax: row.approx_max,
    palette: safeJsonParse(row.palette_json, DEFAULT_PALETTE_SETS[0]),
    note: row.note || '',
    createdAt: row.created_at,
  };
}

export function seedIfEmpty() {
  const db = getActiveDb();
  const countRow = db.prepare('SELECT COUNT(*) AS count FROM books').get();
  if (countRow && countRow.count > 0) return false;

  const insertBookStmt = db.prepare(`
    INSERT INTO books (
      id, title, author, series, series_index, series_total, status, year, isbn, olid,
      cover_id, cover_path, palette_json, tags_json, memory_note, source, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertStackStmt = db.prepare(`
    INSERT INTO bulk_stacks (
      id, name, author, approx_min, approx_max, palette_json, note, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    for (const b of SEED_BOOKS) {
      insertBookStmt.run(
        b.id,
        b.title,
        b.author,
        b.series || null,
        b.seriesIndex ?? null,
        b.seriesTotal ?? null,
        b.status || 'read',
        b.year ?? null,
        b.isbn || null,
        b.olid || null,
        b.coverId ?? null,
        b.coverPath || null,
        JSON.stringify(normalizeHexPalette(b.palette, `${b.author}-${b.title}`)),
        JSON.stringify(Array.isArray(b.tags) ? b.tags : []),
        b.memoryNote || '',
        'seed',
        now,
        now
      );
    }
    for (const s of SEED_STACKS) {
      insertStackStmt.run(
        s.id,
        s.name,
        s.author || '',
        s.approxMin,
        s.approxMax,
        JSON.stringify(normalizeHexPalette(s.palette, s.name)),
        s.note || '',
        now
      );
    }
    db.exec('COMMIT');
    return true;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getLibrary() {
  const db = getActiveDb();
  const books = db.prepare('SELECT * FROM books ORDER BY author, series, series_index, title').all().map(mapBookRow);
  const bulkStacks = db.prepare('SELECT * FROM bulk_stacks ORDER BY name').all().map(mapStackRow);
  let readCount = 0;
  let unreadCount = 0;
  let readingCount = 0;
  let plannedCount = 0;
  let mysteryCount = 0;
  let withCovers = 0;
  for (const b of books) {
    if (b.status === 'read') readCount++;
    else if (b.status === 'unread') unreadCount++;
    else if (b.status === 'reading') readingCount++;
    else if (b.status === 'planned') plannedCount++;
    else if (b.status === 'mystery') mysteryCount++;
    if (b.coverPath) withCovers++;
  }
  const stackMin = bulkStacks.reduce((acc, s) => acc + s.approxMin, 0);
  const stackMax = bulkStacks.reduce((acc, s) => acc + s.approxMax, 0);
  return {
    books,
    bulkStacks,
    stats: {
      totalEntries: books.length,
      readCount,
      unreadCount,
      readingCount,
      plannedCount,
      mysteryCount,
      withCovers,
      stackMin,
      stackMax,
      authorsCount: new Set(books.map((b) => b.author.toLowerCase())).size,
    },
  };
}

export function upsertBook(input, fallbackSource = 'manual') {
  const db = getActiveDb();
  const now = new Date().toISOString();
  const title = String(input.title || '').trim();
  const author = String(input.author || '').trim();
  if (!title || !author) {
    throw new Error('Both title and author are required');
  }
  const validStatuses = new Set(['read', 'unread', 'reading', 'planned', 'mystery']);
  const status = validStatuses.has(input.status) ? input.status : 'read';

  let existing = null;
  if (input.id) {
    existing = db.prepare('SELECT * FROM books WHERE id = ?').get(String(input.id));
  }
  if (!existing) {
    existing = db
      .prepare('SELECT * FROM books WHERE lower(trim(title)) = lower(?) AND lower(trim(author)) = lower(?)')
      .get(title, author);
  }

  const palette = normalizeHexPalette(input.palette, `${author}-${title}`);
  const tags = Array.isArray(input.tags)
    ? input.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean).slice(0, 12)
    : typeof input.tags === 'string'
      ? input.tags.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 12)
      : [];

  if (existing) {
    db.prepare(`
      UPDATE books SET
        title = ?, author = ?, series = ?, series_index = ?, series_total = ?,
        status = ?, year = ?, isbn = ?, olid = ?, cover_id = ?, cover_path = ?,
        palette_json = ?, tags_json = ?, memory_note = ?, updated_at = ?
      WHERE id = ?
    `).run(
      title,
      author,
      input.series ?? existing.series,
      input.seriesIndex !== undefined ? input.seriesIndex : existing.series_index,
      input.seriesTotal !== undefined ? input.seriesTotal : existing.series_total,
      status,
      input.year !== undefined ? input.year : existing.year,
      input.isbn !== undefined ? input.isbn : existing.isbn,
      input.olid !== undefined ? input.olid : existing.olid,
      input.coverId !== undefined ? input.coverId : existing.cover_id,
      input.coverPath !== undefined ? input.coverPath : existing.cover_path,
      input.palette ? JSON.stringify(palette) : existing.palette_json,
      input.tags !== undefined ? JSON.stringify(tags) : existing.tags_json,
      input.memoryNote !== undefined ? String(input.memoryNote) : existing.memory_note,
      now,
      existing.id
    );
    return { book: mapBookRow(db.prepare('SELECT * FROM books WHERE id = ?').get(existing.id)), created: false };
  }

  const id = input.id && typeof input.id === 'string' && input.id.trim() ? slugify(input.id) : makeBookId(title, author);
  const finalId = db.prepare('SELECT id FROM books WHERE id = ?').get(id) ? makeBookId(title, author) : id;

  db.prepare(`
    INSERT INTO books (
      id, title, author, series, series_index, series_total, status, year, isbn, olid,
      cover_id, cover_path, palette_json, tags_json, memory_note, source, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    finalId,
    title,
    author,
    input.series ? String(input.series).trim() : null,
    input.seriesIndex ?? null,
    input.seriesTotal ?? null,
    status,
    input.year ?? null,
    input.isbn ? String(input.isbn).trim() : null,
    input.olid ? String(input.olid).trim() : null,
    input.coverId ?? null,
    input.coverPath ? String(input.coverPath).trim() : null,
    JSON.stringify(palette),
    JSON.stringify(tags),
    input.memoryNote ? String(input.memoryNote) : '',
    input.source || fallbackSource,
    now,
    now
  );
  return { book: mapBookRow(db.prepare('SELECT * FROM books WHERE id = ?').get(finalId)), created: true };
}

export function patchBook(id, patch) {
  const db = getActiveDb();
  const existing = db.prepare('SELECT * FROM books WHERE id = ?').get(id);
  if (!existing) return null;
  const now = new Date().toISOString();
  const validStatuses = new Set(['read', 'unread', 'reading', 'planned', 'mystery']);
  const title = patch.title !== undefined ? String(patch.title).trim() || existing.title : existing.title;
  const author = patch.author !== undefined ? String(patch.author).trim() || existing.author : existing.author;
  const status = patch.status !== undefined && validStatuses.has(patch.status) ? patch.status : existing.status;
  const tags =
    patch.tags !== undefined
      ? JSON.stringify(
          Array.isArray(patch.tags)
            ? patch.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean).slice(0, 12)
            : String(patch.tags)
                .split(',')
                .map((t) => t.trim().toLowerCase())
                .filter(Boolean)
                .slice(0, 12)
        )
      : existing.tags_json;
  const palette =
    patch.palette !== undefined
      ? JSON.stringify(normalizeHexPalette(patch.palette, `${author}-${title}`))
      : existing.palette_json;

  db.prepare(`
    UPDATE books SET
      title = ?, author = ?, series = ?, series_index = ?, series_total = ?,
      status = ?, year = ?, isbn = ?, olid = ?, cover_id = ?, cover_path = ?,
      palette_json = ?, tags_json = ?, memory_note = ?, updated_at = ?
    WHERE id = ?
  `).run(
    title,
    author,
    patch.series !== undefined ? (patch.series ? String(patch.series).trim() : null) : existing.series,
    patch.seriesIndex !== undefined ? (patch.seriesIndex === '' || patch.seriesIndex === null ? null : Number(patch.seriesIndex)) : existing.series_index,
    patch.seriesTotal !== undefined ? (patch.seriesTotal === '' || patch.seriesTotal === null ? null : Number(patch.seriesTotal)) : existing.series_total,
    status,
    patch.year !== undefined ? (patch.year === '' || patch.year === null ? null : Number(patch.year)) : existing.year,
    patch.isbn !== undefined ? (patch.isbn ? String(patch.isbn).trim() : null) : existing.isbn,
    patch.olid !== undefined ? (patch.olid ? String(patch.olid).trim() : null) : existing.olid,
    patch.coverId !== undefined ? patch.coverId : existing.cover_id,
    patch.coverPath !== undefined ? (patch.coverPath || null) : existing.cover_path,
    palette,
    tags,
    patch.memoryNote !== undefined ? String(patch.memoryNote) : existing.memory_note,
    now,
    id
  );
  return mapBookRow(db.prepare('SELECT * FROM books WHERE id = ?').get(id));
}

export function deleteBook(id) {
  const db = getActiveDb();
  const existing = db.prepare('SELECT * FROM books WHERE id = ?').get(id);
  if (!existing) return false;
  db.prepare('DELETE FROM books WHERE id = ?').run(id);
  return true;
}

export function upsertStack(input) {
  const db = getActiveDb();
  const name = String(input.name || '').trim();
  if (!name) throw new Error('Stack name is required');
  const approxMin = Math.max(1, Math.round(Number(input.approxMin ?? input.approx_min ?? 10)));
  const approxMax = Math.max(approxMin, Math.round(Number(input.approxMax ?? input.approx_max ?? approxMin)));
  const palette = normalizeHexPalette(input.palette, name);
  const now = new Date().toISOString();

  let existing = null;
  if (input.id) {
    existing = db.prepare('SELECT * FROM bulk_stacks WHERE id = ?').get(String(input.id));
  }
  if (!existing) {
    existing = db.prepare('SELECT * FROM bulk_stacks WHERE lower(trim(name)) = lower(?)').get(name);
  }
  if (existing) {
    db.prepare(`
      UPDATE bulk_stacks SET name = ?, author = ?, approx_min = ?, approx_max = ?, palette_json = ?, note = ?
      WHERE id = ?
    `).run(
      name,
      input.author !== undefined ? String(input.author).trim() : existing.author,
      approxMin,
      approxMax,
      input.palette ? JSON.stringify(palette) : existing.palette_json,
      input.note !== undefined ? String(input.note) : existing.note,
      existing.id
    );
    return { stack: mapStackRow(db.prepare('SELECT * FROM bulk_stacks WHERE id = ?').get(existing.id)), created: false };
  }

  const id = input.id && typeof input.id === 'string' && input.id.trim() ? slugify(input.id) : `stack-${slugify(name)}-${crypto.randomBytes(2).toString('hex')}`;
  db.prepare(`
    INSERT INTO bulk_stacks (
      id, name, author, approx_min, approx_max, palette_json, note, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, name, String(input.author || '').trim(), approxMin, approxMax, JSON.stringify(palette), String(input.note || ''), now);
  return { stack: mapStackRow(db.prepare('SELECT * FROM bulk_stacks WHERE id = ?').get(id)), created: true };
}

export function deleteStack(id) {
  const db = getActiveDb();
  const res = db.prepare('DELETE FROM bulk_stacks WHERE id = ?').run(id);
  return res.changes > 0;
}

export function replaceLibrary(books, stacks) {
  const db = getActiveDb();
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM books');
    db.exec('DELETE FROM bulk_stacks');
    let booksImported = 0;
    let stacksImported = 0;
    for (const b of books) {
      if (b && b.title && b.author) {
        upsertBook(b, 'json-import');
        booksImported++;
      }
    }
    for (const s of stacks) {
      if (s && s.name) {
        upsertStack(s);
        stacksImported++;
      }
    }
    db.exec('COMMIT');
    return { booksImported, stacksImported };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getBookById(id) {
  const db = getActiveDb();
  const row = db.prepare('SELECT * FROM books WHERE id = ?').get(id);
  return row ? mapBookRow(row) : null;
}

export function getBooksMissingCovers(limit = 15) {
  const db = getActiveDb();
  return db
    .prepare("SELECT * FROM books WHERE cover_path IS NULL AND status != 'mystery' ORDER BY status = 'read' DESC, author, title LIMIT ?")
    .all(limit)
    .map(mapBookRow);
}

// Initialize default instance right away (honoring SEED_MODE=empty for fresh forks)
openStore('default', DEFAULT_SEED_MODE !== 'empty');
