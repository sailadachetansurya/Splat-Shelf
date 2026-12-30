import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createInstance,
  deleteBook,
  deleteInstance,
  deleteStack,
  getActiveShelfId,
  getBookById,
  getCoversDir,
  getInstanceMeta,
  getLibrary,
  listInstances,
  patchBook,
  replaceLibrary,
  runWithShelf,
  upsertBook,
  upsertStack,
} from './db.js';
import {
  applySelectedCover,
  clearBookCover,
  fetchCoverForBook,
  fetchMissingCoversBatch,
  saveCoverBuffer,
  searchAuthorWorks,
  searchCoverCandidates,
} from './metadata.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(process.env.DIST_DIR || path.join(__dirname, '..', 'dist'));
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function readJsonBody(req, maxBytes = 9 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf-8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function serveStaticFile(res, filePath, cacheHeader = 'public, max-age=3600') {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': cacheHeader,
    });
    fs.createReadStream(filePath).pipe(res);
    return true;
  } catch {
    return false;
  }
}

function getCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return '';
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  const shelfId =
    url.searchParams.get('shelf') ||
    req.headers['x-shelf-id'] ||
    getCookie(req, 'splatshelf_id') ||
    'default';
  runWithShelf(String(shelfId), async () => {
    const pathname = decodeURIComponent(url.pathname);
    const method = req.method || 'GET';

    try {
      // --- Cached / uploaded covers (scoped to active shelf instance) ---
      if (pathname.startsWith('/covers/')) {
        const filename = path.basename(pathname);
        const target = path.join(getCoversDir(), filename);
        if (serveStaticFile(res, target, 'public, max-age=86400')) return;
        return sendError(res, 404, 'Cover not found');
      }

      // --- Instance Management API ---
      if (pathname === '/api/instances' && method === 'GET') {
        return sendJson(res, 200, {
          activeShelfId: getActiveShelfId(),
          instances: listInstances(),
        });
      }

      if (pathname === '/api/instances' && method === 'POST') {
        const body = await readJsonBody(req);
        const instance = createInstance({
          name: body.name,
          tagline: body.tagline,
          mode: body.mode || 'empty',
          cloneFrom: body.cloneFrom || getActiveShelfId(),
        });
        return sendJson(res, 201, { instance, instances: listInstances() });
      }

      if (pathname === '/api/instances/select' && method === 'POST') {
        const body = await readJsonBody(req);
        const meta = getInstanceMeta(String(body.id || 'default'));
        res.setHeader(
          'Set-Cookie',
          `splatshelf_id=${encodeURIComponent(meta.id)}; Path=/; SameSite=Lax; Max-Age=31536000`
        );
        return sendJson(res, 200, { activeShelfId: meta.id, shelf: meta });
      }

      const instMatch = pathname.match(/^\/api\/instances\/([^/]+)$/);
      if (instMatch && method === 'DELETE') {
        const ok = deleteInstance(instMatch[1]);
        return ok
          ? sendJson(res, 200, { deleted: true, instances: listInstances() })
          : sendError(res, 404, 'Instance not found');
      }

      // --- REST API ---
      if (pathname === '/api/health' && method === 'GET') {
        const lib = getLibrary();
        const meta = getInstanceMeta(getActiveShelfId());
        return sendJson(res, 200, {
          ok: true,
          shelf: meta,
          googleBooksEnabled: Boolean(process.env.GOOGLE_BOOKS_API_KEY),
          stats: lib.stats,
        });
      }

      if (pathname === '/api/library' && method === 'GET') {
        const meta = getInstanceMeta(getActiveShelfId());
        return sendJson(res, 200, { shelf: meta, ...getLibrary() });
      }

    if (pathname === '/api/export' && method === 'GET') {
      const lib = getLibrary();
      return sendJson(res, 200, {
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        books: lib.books.map(({ createdAt, updatedAt, coverPath, ...rest }) => ({
          ...rest,
          ...(coverPath ? { coverPath } : {}),
        })),
        bulkStacks: lib.bulkStacks.map(({ createdAt, ...rest }) => rest),
      });
    }

    if (pathname === '/api/import' && method === 'POST') {
      const body = await readJsonBody(req);
      const mode = body.mode === 'replace' ? 'replace' : 'merge';
      const rawBooks = Array.isArray(body)
        ? body
        : Array.isArray(body.books)
          ? body.books
          : [];
      const rawStacks = Array.isArray(body.bulkStacks) ? body.bulkStacks : [];

      if (rawBooks.length === 0 && rawStacks.length === 0) {
        return sendError(res, 400, 'No valid books or bulkStacks found in JSON payload.');
      }

      if (mode === 'replace') {
        const result = replaceLibrary(rawBooks, rawStacks);
        return sendJson(res, 200, { mode, ...result, library: getLibrary() });
      }

      let created = 0;
      let updated = 0;
      let stacksCount = 0;
      for (const b of rawBooks) {
        if (!b || !b.title || !b.author) continue;
        const r = upsertBook(b, 'json-import');
        if (r.created) created++;
        else updated++;
      }
      for (const s of rawStacks) {
        if (!s || !s.name) continue;
        upsertStack(s);
        stacksCount++;
      }
      return sendJson(res, 200, { mode, created, updated, stacksCount, library: getLibrary() });
    }

    if (pathname === '/api/books' && method === 'POST') {
      const body = await readJsonBody(req);
      const result = upsertBook(body, 'manual');
      return sendJson(res, result.created ? 201 : 200, result);
    }

    if (pathname === '/api/books/batch' && method === 'POST') {
      const body = await readJsonBody(req);
      const list = Array.isArray(body.books) ? body.books : [];
      if (list.length === 0) return sendError(res, 400, 'Expected non-empty books array.');
      let created = 0;
      let updated = 0;
      const savedBooks = [];
      for (const item of list) {
        if (!item || !item.title || !item.author) continue;
        const r = upsertBook(item, item.source || 'author-import');
        if (r.created) created++;
        else updated++;
        savedBooks.push(r.book);
      }
      return sendJson(res, 200, { created, updated, books: savedBooks, stats: getLibrary().stats });
    }

    if (pathname === '/api/covers/fetch-missing' && method === 'POST') {
      const body = await readJsonBody(req).catch(() => ({}));
      const result = await fetchMissingCoversBatch(body.limit ?? 15);
      return sendJson(res, 200, { ...result, library: getLibrary() });
    }

    if (pathname === '/api/covers/fetch-stream' && method === 'GET') {
      const limit = Number(url.searchParams.get('limit') || 15);
      const abortCtrl = new AbortController();
      req.on('close', () => abortCtrl.abort());
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const emit = (payload) => {
        if (!res.writableEnded) {
          res.write(`data: ${JSON.stringify(payload)}\n\n`);
        }
      };
      try {
        const result = await fetchMissingCoversBatch(limit, emit, abortCtrl.signal);
        emit({ type: 'done', ...result, stats: getLibrary().stats });
      } catch (err) {
        emit({ type: 'error', error: err.message || 'Cover fetch stream failed' });
      } finally {
        if (!res.writableEnded) res.end();
      }
      return;
    }

    const coverUploadMatch = pathname.match(/^\/api\/books\/([^/]+)\/cover$/);
    if (coverUploadMatch && method === 'POST') {
      const id = coverUploadMatch[1];
      const existing = getBookById(id);
      if (!existing) return sendError(res, 404, 'Book not found');
      const body = await readJsonBody(req);
      const dataUrl = String(body.dataUrl || '');
      const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/);
      if (!m) return sendError(res, 400, 'Expected a valid PNG, JPEG, or WebP image data URL.');
      const buf = Buffer.from(m[2], 'base64');
      if (buf.length > 6 * 1024 * 1024) return sendError(res, 400, 'Image exceeds 6 MB limit.');
      const ext = m[1] === 'png' ? '.png' : m[1] === 'webp' ? '.webp' : '.jpg';
      const coverPath = saveCoverBuffer(id, buf, ext);
      const book = patchBook(id, { coverPath, ...(body.palette ? { palette: body.palette } : {}) });
      return sendJson(res, 200, { book });
    }

    const fetchCoverMatch = pathname.match(/^\/api\/books\/([^/]+)\/fetch-cover$/);
    if (fetchCoverMatch && method === 'POST') {
      const id = fetchCoverMatch[1];
      const result = await fetchCoverForBook(id);
      return sendJson(res, 200, result);
    }

    const coverCandidatesMatch = pathname.match(/^\/api\/books\/([^/]+)\/cover-candidates$/);
    if (coverCandidatesMatch && method === 'GET') {
      const id = coverCandidatesMatch[1];
      const q = url.searchParams.get('q') || '';
      const result = await searchCoverCandidates(id, q);
      return sendJson(res, 200, result);
    }

    const selectCoverMatch = pathname.match(/^\/api\/books\/([^/]+)\/select-cover$/);
    if (selectCoverMatch && method === 'POST') {
      const id = selectCoverMatch[1];
      const body = await readJsonBody(req);
      const result = await applySelectedCover(id, body);
      return sendJson(res, 200, result);
    }

    if (coverUploadMatch && method === 'DELETE') {
      const id = coverUploadMatch[1];
      const book = clearBookCover(id);
      return book ? sendJson(res, 200, { book }) : sendError(res, 404, 'Book not found');
    }

    const bookMatch = pathname.match(/^\/api\/books\/([^/]+)$/);
    if (bookMatch) {
      const id = bookMatch[1];
      if (method === 'GET') {
        const book = getBookById(id);
        return book ? sendJson(res, 200, { book }) : sendError(res, 404, 'Book not found');
      }
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const book = patchBook(id, body);
        return book ? sendJson(res, 200, { book }) : sendError(res, 404, 'Book not found');
      }
      if (method === 'DELETE') {
        const ok = deleteBook(id);
        return ok ? sendJson(res, 200, { deleted: true, id }) : sendError(res, 404, 'Book not found');
      }
    }

    if (pathname === '/api/stacks' && method === 'POST') {
      const body = await readJsonBody(req);
      const result = upsertStack(body);
      return sendJson(res, result.created ? 201 : 200, result);
    }

    const stackMatch = pathname.match(/^\/api\/stacks\/([^/]+)$/);
    if (stackMatch) {
      const id = stackMatch[1];
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const result = upsertStack({ ...body, id });
        return sendJson(res, 200, result);
      }
      if (method === 'DELETE') {
        const ok = deleteStack(id);
        return ok ? sendJson(res, 200, { deleted: true, id }) : sendError(res, 404, 'Stack not found');
      }
    }

    if (pathname === '/api/authors/search' && method === 'GET') {
      const q = url.searchParams.get('q') || '';
      const result = await searchAuthorWorks(q);
      return sendJson(res, 200, result);
    }

    if (pathname.startsWith('/api/')) {
      return sendError(res, 404, `Unknown API route: ${method} ${pathname}`);
    }

    // --- Production static frontend from dist/ ---
    if (fs.existsSync(DIST_DIR)) {
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const candidate = path.resolve(DIST_DIR, rel);
      if (candidate.startsWith(DIST_DIR) && serveStaticFile(res, candidate, rel === 'index.html' ? 'no-cache' : 'public, max-age=31536000')) {
        return;
      }
      // SPA fallback
      if (serveStaticFile(res, path.join(DIST_DIR, 'index.html'), 'no-cache')) return;
    }

    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('SplatShelf API running. Run `npm run build` or start Vite dev server (`npm run dev:client`).');
  } catch (err) {
    console.error('[server error]', method, pathname, err);
    return sendError(res, 500, err.message || 'Internal server error');
  }
  });
});

server.listen(PORT, HOST, () => {
  const { stats } = getLibrary();
  console.log(
    `SplatShelf API ready at http://${HOST}:${PORT} (${stats.readCount} read, ${stats.unreadCount} unread, ${stats.mysteryCount} mystery, ${stats.stackMin}-${stats.stackMax} bulk stack)`
  );
});
