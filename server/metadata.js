import fs from 'node:fs';
import path from 'node:path';
import { getCoversDir, patchBook, getBookById, getBooksMissingCovers, getLibrary } from './db.js';

const USER_AGENT = 'SplatShelf/0.1 (local-personal-library; contact: local@splatshelf.app)';

async function fetchWithTimeout(url, options = {}, timeoutMs = 9000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        ...(options.headers || {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

function sanitizeFilenameId(id) {
  return String(id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
}

function extFromContentType(contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('png')) return '.png';
  if (ct.includes('webp')) return '.webp';
  return '.jpg';
}

async function downloadCoverBytes(url) {
  try {
    const res = await fetchWithTimeout(url, {}, 10000);
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!ct.startsWith('image/')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    // Open Library sometimes returns tiny 1x1 gif/jpg placeholders even with default=false
    if (buf.length < 1800) return null;
    return { buf, ext: extFromContentType(ct) };
  } catch {
    return null;
  }
}

export function saveCoverBuffer(bookId, buf, ext = '.jpg') {
  const coversDir = getCoversDir();
  fs.mkdirSync(coversDir, { recursive: true });
  const safeName = `${sanitizeFilenameId(bookId)}${ext}`;
  const fullPath = path.join(coversDir, safeName);
  // Remove older cover variants for the same bookId so disk stays tidy
  for (const oldExt of ['.jpg', '.jpeg', '.png', '.webp']) {
    const candidate = path.join(coversDir, `${sanitizeFilenameId(bookId)}${oldExt}`);
    if (candidate !== fullPath && fs.existsSync(candidate)) {
      try {
        fs.unlinkSync(candidate);
      } catch {
        // ignore cleanup error
      }
    }
  }
  fs.writeFileSync(fullPath, buf);
  return `/covers/${safeName}?v=${Date.now()}`;
}

export async function fetchCoverForBook(bookId) {
  const book = getBookById(bookId);
  if (!book) throw new Error('Book not found');

  let downloaded = null;
  let foundCoverId = book.coverId;
  let foundOlid = book.olid;
  let foundIsbn = book.isbn;
  let foundYear = book.year;

  // 1. Direct Open Library cover ID
  if (book.coverId) {
    downloaded = await downloadCoverBytes(`https://covers.openlibrary.org/b/id/${book.coverId}-L.jpg?default=false`);
  }

  // 2. Direct Open Library ISBN
  if (!downloaded && book.isbn) {
    const cleanIsbn = book.isbn.replace(/[^0-9Xx]/g, '');
    if (cleanIsbn.length >= 10) {
      downloaded = await downloadCoverBytes(`https://covers.openlibrary.org/b/isbn/${cleanIsbn}-L.jpg?default=false`);
    }
  }

  // 3. Open Library search fallback
  if (!downloaded) {
    try {
      const q = new URLSearchParams({
        title: book.title,
        author: book.author === 'Unknown Author' ? '' : book.author,
        limit: '4',
        fields: 'key,title,author_name,first_publish_year,cover_i,isbn',
      });
      const res = await fetchWithTimeout(`https://openlibrary.org/search.json?${q.toString()}`, {}, 9000);
      if (res.ok) {
        const data = await res.json();
        const docs = Array.isArray(data.docs) ? data.docs : [];
        for (const doc of docs) {
          if (!foundOlid && doc.key) foundOlid = doc.key;
          if (!foundYear && doc.first_publish_year) foundYear = doc.first_publish_year;
          if (!foundIsbn && Array.isArray(doc.isbn) && doc.isbn.length > 0) foundIsbn = doc.isbn[0];
          if (doc.cover_i) {
            const candidate = await downloadCoverBytes(
              `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg?default=false`
            );
            if (candidate) {
              downloaded = candidate;
              foundCoverId = doc.cover_i;
              break;
            }
          }
        }
      }
    } catch {
      // network offline or rate-limited; try next source
    }
  }

  // 4. Optional Google Books API fallback (when GOOGLE_BOOKS_API_KEY env var is configured)
  if (!downloaded && process.env.GOOGLE_BOOKS_API_KEY) {
    try {
      const q = `intitle:${book.title}+inauthor:${book.author}`;
      const url = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=3&key=${encodeURIComponent(process.env.GOOGLE_BOOKS_API_KEY)}`;
      const res = await fetchWithTimeout(url, {}, 9000);
      if (res.ok) {
        const data = await res.json();
        for (const item of data.items || []) {
          const thumb =
            item?.volumeInfo?.imageLinks?.thumbnail || item?.volumeInfo?.imageLinks?.smallThumbnail || null;
          if (thumb) {
            const hiRes = thumb.replace(/^http:/, 'https:').replace('&edge=curl', '').replace('zoom=1', 'zoom=2');
            const candidate = await downloadCoverBytes(hiRes);
            if (candidate) {
              downloaded = candidate;
              break;
            }
          }
        }
      }
    } catch {
      // ignore fallback error
    }
  }

  if (!downloaded) {
    return { book, fetched: false, reason: 'No cover image found from available sources' };
  }

  const coverPath = saveCoverBuffer(book.id, downloaded.buf, downloaded.ext);
  const updated = patchBook(book.id, {
    coverPath,
    coverId: foundCoverId ?? null,
    olid: foundOlid ?? null,
    isbn: foundIsbn ?? null,
    year: foundYear ?? null,
  });
  return { book: updated, fetched: true };
}

export async function fetchMissingCoversBatch(limit = 12, onProgress = null, signal = null) {
  const safeLimit = Math.max(1, Math.min(30, Number(limit) || 12));
  const candidates = getBooksMissingCovers(safeLimit);
  const results = { attempted: candidates.length, fetched: 0, missed: 0, updatedIds: [] };
  if (onProgress) {
    onProgress({ type: 'start', total: candidates.length });
  }
  for (let i = 0; i < candidates.length; i++) {
    if (signal?.aborted) {
      if (onProgress) onProgress({ type: 'aborted', ...results });
      break;
    }
    const book = candidates[i];
    if (onProgress) {
      onProgress({
        type: 'checking',
        index: i + 1,
        total: candidates.length,
        bookId: book.id,
        title: book.title,
        author: book.author,
        fetched: results.fetched,
        missed: results.missed,
      });
    }
    let outcome = { book, fetched: false };
    try {
      outcome = await fetchCoverForBook(book.id);
      if (outcome.fetched) {
        results.fetched++;
        results.updatedIds.push(book.id);
      } else {
        results.missed++;
      }
    } catch {
      results.missed++;
    }
    if (onProgress) {
      onProgress({
        type: 'result',
        index: i + 1,
        total: candidates.length,
        bookId: book.id,
        title: book.title,
        author: book.author,
        found: outcome.fetched,
        book: outcome.fetched ? outcome.book : null,
        fetched: results.fetched,
        missed: results.missed,
      });
    }
    // Gentle pacing (~320ms) to respect Open Library courtesy limits
    if (i < candidates.length - 1 && !signal?.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 320));
    }
  }
  return results;
}

export async function searchCoverCandidates(bookId, customQuery = '') {
  const book = getBookById(bookId);
  if (!book) throw new Error('Book not found');

  const trimmed = String(customQuery || '').trim();
  const candidates = [];
  const seenUrls = new Set();

  const pushCandidate = (cand) => {
    if (!cand.previewUrl || seenUrls.has(cand.previewUrl)) return;
    seenUrls.add(cand.previewUrl);
    candidates.push(cand);
  };

  // Include current book's stored coverId / isbn first if present and no custom query overrides it
  if (!trimmed) {
    if (book.coverId) {
      pushCandidate({
        id: `ol-id-${book.coverId}`,
        source: 'open-library',
        label: book.title,
        sublabel: `${book.author}${book.year ? ` · ${book.year}` : ''} · Stored ID`,
        previewUrl: `https://covers.openlibrary.org/b/id/${book.coverId}-M.jpg?default=false`,
        fullUrl: `https://covers.openlibrary.org/b/id/${book.coverId}-L.jpg?default=false`,
        coverId: book.coverId,
        isbn: book.isbn || null,
        olid: book.olid || null,
        year: book.year || null,
      });
    }
    if (book.isbn) {
      const cleanIsbn = book.isbn.replace(/[^0-9Xx]/g, '');
      if (cleanIsbn.length >= 10) {
        pushCandidate({
          id: `ol-isbn-${cleanIsbn}`,
          source: 'open-library',
          label: book.title,
          sublabel: `ISBN ${cleanIsbn}`,
          previewUrl: `https://covers.openlibrary.org/b/isbn/${cleanIsbn}-M.jpg?default=false`,
          fullUrl: `https://covers.openlibrary.org/b/isbn/${cleanIsbn}-L.jpg?default=false`,
          coverId: null,
          isbn: cleanIsbn,
          olid: book.olid || null,
          year: book.year || null,
        });
      }
    }
  }

  // Open Library edition/work search
  try {
    const params = trimmed
      ? new URLSearchParams({
          q: trimmed,
          limit: '14',
          fields: 'key,title,author_name,first_publish_year,cover_i,isbn',
        })
      : new URLSearchParams({
          title: book.title,
          author: book.author === 'Unknown Author' ? '' : book.author,
          limit: '14',
          fields: 'key,title,author_name,first_publish_year,cover_i,isbn',
        });

    const res = await fetchWithTimeout(`https://openlibrary.org/search.json?${params.toString()}`, {}, 9000);
    if (res.ok) {
      const data = await res.json();
      const docs = Array.isArray(data.docs) ? data.docs : [];
      for (const doc of docs) {
        const docAuthor = (Array.isArray(doc.author_name) && doc.author_name[0]) || '';
        const docIsbn = Array.isArray(doc.isbn) && doc.isbn[0] ? doc.isbn[0] : null;
        if (doc.cover_i) {
          pushCandidate({
            id: `ol-c-${doc.cover_i}`,
            source: 'open-library',
            label: String(doc.title || book.title),
            sublabel: `${docAuthor}${doc.first_publish_year ? ` · ${doc.first_publish_year}` : ''}`,
            previewUrl: `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg?default=false`,
            fullUrl: `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg?default=false`,
            coverId: doc.cover_i,
            isbn: docIsbn,
            olid: doc.key || null,
            year: doc.first_publish_year ?? null,
          });
        }
      }

      // Also check edition-level alternate covers for the top matching work
      if (docs[0]?.key && /^\/works\/OL\d+W$/.test(docs[0].key)) {
        try {
          const edRes = await fetchWithTimeout(`https://openlibrary.org${docs[0].key}/editions.json?limit=20`, {}, 7000);
          if (edRes.ok) {
            const edData = await edRes.json();
            for (const entry of edData.entries || []) {
              const cid = Array.isArray(entry.covers) && entry.covers.find((x) => Number(x) > 0);
              if (cid) {
                const edIsbn =
                  (Array.isArray(entry.isbn_13) && entry.isbn_13[0]) ||
                  (Array.isArray(entry.isbn_10) && entry.isbn_10[0]) ||
                  null;
                const edYear = String(entry.publish_date || '').match(/\d{4}/);
                pushCandidate({
                  id: `ol-ed-${cid}`,
                  source: 'open-library',
                  label: String(entry.title || book.title),
                  sublabel: `${entry.publishers?.[0] || 'Edition'}${edYear ? ` · ${edYear[0]}` : ''}`,
                  previewUrl: `https://covers.openlibrary.org/b/id/${cid}-M.jpg?default=false`,
                  fullUrl: `https://covers.openlibrary.org/b/id/${cid}-L.jpg?default=false`,
                  coverId: Number(cid),
                  isbn: edIsbn,
                  olid: entry.key || docs[0].key,
                  year: edYear ? Number(edYear[0]) : null,
                });
              }
              if (candidates.length >= 16) break;
            }
          }
        } catch {
          // ignore edition lookup error
        }
      }
    }
  } catch {
    // Open Library unreachable
  }

  // Optional Google Books candidates if API key is configured
  if (process.env.GOOGLE_BOOKS_API_KEY) {
    try {
      const q = trimmed || `intitle:${book.title}+inauthor:${book.author}`;
      const url = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=8&key=${encodeURIComponent(process.env.GOOGLE_BOOKS_API_KEY)}`;
      const res = await fetchWithTimeout(url, {}, 9000);
      if (res.ok) {
        const data = await res.json();
        for (const item of data.items || []) {
          const info = item.volumeInfo || {};
          const thumb = info.imageLinks?.thumbnail || info.imageLinks?.smallThumbnail || null;
          if (!thumb) continue;
          const cleanPreview = thumb.replace(/^http:/, 'https:').replace('&edge=curl', '');
          const cleanFull = cleanPreview.replace('zoom=1', 'zoom=2');
          const isbn13 = Array.isArray(info.industryIdentifiers)
            ? info.industryIdentifiers.find((x) => x.type === 'ISBN_13')?.identifier
            : null;
          const yr = String(info.publishedDate || '').match(/\d{4}/);
          pushCandidate({
            id: `gb-${item.id}`,
            source: 'google-books',
            label: String(info.title || book.title),
            sublabel: `${(info.authors || [])[0] || ''}${yr ? ` · ${yr[0]}` : ''} · Google`,
            previewUrl: cleanPreview,
            fullUrl: cleanFull,
            coverId: null,
            isbn: isbn13 || null,
            olid: null,
            year: yr ? Number(yr[0]) : null,
          });
        }
      }
    } catch {
      // ignore Google Books error
    }
  }

  return {
    bookId: book.id,
    query: trimmed || `${book.title} ${book.author}`.trim(),
    candidates: candidates.slice(0, 16),
  };
}

export async function applySelectedCover(bookId, selection) {
  const book = getBookById(bookId);
  if (!book) throw new Error('Book not found');

  let targetUrl = '';
  if (selection.fullUrl && /^https?:\/\//i.test(String(selection.fullUrl))) {
    targetUrl = String(selection.fullUrl);
  } else if (selection.coverId) {
    targetUrl = `https://covers.openlibrary.org/b/id/${Number(selection.coverId)}-L.jpg?default=false`;
  } else if (selection.isbn) {
    const clean = String(selection.isbn).replace(/[^0-9Xx]/g, '');
    targetUrl = `https://covers.openlibrary.org/b/isbn/${clean}-L.jpg?default=false`;
  }

  if (!targetUrl) throw new Error('No valid cover URL, cover ID, or ISBN provided.');

  const downloaded = await downloadCoverBytes(targetUrl);
  if (!downloaded) {
    throw new Error('Could not download that image (it may be missing or blocked).');
  }

  const coverPath = saveCoverBuffer(book.id, downloaded.buf, downloaded.ext);
  const updated = patchBook(book.id, {
    coverPath,
    ...(selection.coverId ? { coverId: Number(selection.coverId) } : {}),
    ...(selection.isbn ? { isbn: String(selection.isbn) } : {}),
    ...(selection.olid ? { olid: String(selection.olid) } : {}),
  });
  return { book: updated };
}

export function clearBookCover(bookId) {
  const coversDir = getCoversDir();
  const book = getBookById(bookId);
  if (!book) return null;
  for (const oldExt of ['.jpg', '.jpeg', '.png', '.webp']) {
    const candidate = path.join(coversDir, `${sanitizeFilenameId(bookId)}${oldExt}`);
    if (fs.existsSync(candidate)) {
      try {
        fs.unlinkSync(candidate);
      } catch {
        // ignore cleanup
      }
    }
  }
  return patchBook(bookId, { coverPath: null });
}

function normalizeKey(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export async function searchAuthorWorks(query) {
  const rawQuery = String(query || '').trim();
  if (!rawQuery) return { query: '', matchedAuthor: null, works: [], sources: [] };

  const lib = getLibrary();
  const existingKeys = new Set(
    lib.books.map((b) => `${normalizeKey(b.author)}::${normalizeKey(b.title)}`)
  );
  const existingTitles = new Map(lib.books.map((b) => [normalizeKey(b.title), b.status]));

  const worksMap = new Map();
  const sources = [];
  let matchedAuthor = rawQuery;

  // 1. Open Library Search by author
  try {
    const params = new URLSearchParams({
      author: rawQuery,
      limit: '40',
      sort: 'editions',
      fields: 'key,title,author_name,first_publish_year,cover_i,isbn,subject',
    });
    const res = await fetchWithTimeout(`https://openlibrary.org/search.json?${params.toString()}`, {}, 10000);
    if (res.ok) {
      sources.push('open-library');
      const data = await res.json();
      const docs = Array.isArray(data.docs) ? data.docs : [];
      if (docs.length > 0 && Array.isArray(docs[0].author_name) && docs[0].author_name[0]) {
        matchedAuthor = docs[0].author_name[0];
      }
      for (const doc of docs) {
        const title = String(doc.title || '').trim();
        const author = (Array.isArray(doc.author_name) && doc.author_name[0]) || rawQuery;
        if (!title) continue;
        // Skip noisy boxed sets / study guides duplicates subtly by normalizing
        const dedupeKey = normalizeKey(title);
        if (worksMap.has(dedupeKey)) continue;
        const alreadyInLibrary =
          existingKeys.has(`${normalizeKey(author)}::${dedupeKey}`) || existingTitles.has(dedupeKey);
        const subjects = Array.isArray(doc.subject)
          ? doc.subject.slice(0, 4).map((s) => String(s).toLowerCase().slice(0, 24))
          : [];
        worksMap.set(dedupeKey, {
          title,
          author,
          year: doc.first_publish_year ?? null,
          isbn: Array.isArray(doc.isbn) && doc.isbn[0] ? doc.isbn[0] : null,
          olid: doc.key || null,
          coverId: doc.cover_i ?? null,
          coverPreviewUrl: doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg` : null,
          tags: subjects.filter((s) => s.length >= 3 && s.length <= 20).slice(0, 3),
          alreadyInLibrary,
          existingStatus: existingTitles.get(dedupeKey) || null,
        });
      }
    }
  } catch {
    // Open Library unreachable; fall through to optional Google Books
  }

  // 2. Optional Google Books enrichment
  if (process.env.GOOGLE_BOOKS_API_KEY) {
    try {
      const url = `https://www.googleapis.com/books/v1/volumes?q=inauthor:${encodeURIComponent(rawQuery)}&maxResults=25&orderBy=relevance&key=${encodeURIComponent(process.env.GOOGLE_BOOKS_API_KEY)}`;
      const res = await fetchWithTimeout(url, {}, 9000);
      if (res.ok) {
        sources.push('google-books');
        const data = await res.json();
        for (const item of data.items || []) {
          const info = item.volumeInfo || {};
          const title = String(info.title || '').trim();
          const author = (Array.isArray(info.authors) && info.authors[0]) || rawQuery;
          if (!title) continue;
          const dedupeKey = normalizeKey(title);
          if (worksMap.has(dedupeKey)) continue;
          const yearMatch = String(info.publishedDate || '').match(/\d{4}/);
          const isbn13 = Array.isArray(info.industryIdentifiers)
            ? info.industryIdentifiers.find((x) => x.type === 'ISBN_13')?.identifier
            : null;
          worksMap.set(dedupeKey, {
            title,
            author,
            year: yearMatch ? Number(yearMatch[0]) : null,
            isbn: isbn13 || null,
            olid: null,
            coverId: null,
            coverPreviewUrl: info.imageLinks?.thumbnail?.replace(/^http:/, 'https:') || null,
            tags: Array.isArray(info.categories)
              ? info.categories.slice(0, 2).map((c) => String(c).toLowerCase())
              : [],
            alreadyInLibrary:
              existingKeys.has(`${normalizeKey(author)}::${dedupeKey}`) || existingTitles.has(dedupeKey),
            existingStatus: existingTitles.get(dedupeKey) || null,
          });
        }
      }
    } catch {
      // ignore Google Books error
    }
  }

  const works = Array.from(worksMap.values()).sort((a, b) => {
    if (a.year && b.year) return a.year - b.year;
    if (a.year) return -1;
    if (b.year) return 1;
    return a.title.localeCompare(b.title);
  });

  return {
    query: rawQuery,
    matchedAuthor,
    sources,
    works,
    note:
      sources.length === 0
        ? 'Could not reach external book metadata APIs. You can still add books manually below or import JSON.'
        : undefined,
  };
}
