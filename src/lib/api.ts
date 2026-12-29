import type {
  AuthorSearchResponse,
  Book,
  BulkStack,
  CoverCandidate,
  LibraryPayload,
  LibraryStats,
  ShelfInstanceMeta,
} from '../types';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export function fetchInstances(): Promise<{ activeShelfId: string; instances: ShelfInstanceMeta[] }> {
  return requestJson('/api/instances');
}

export function createShelfInstance(payload: {
  name: string;
  tagline?: string;
  mode: 'empty' | 'clone' | 'demo';
  cloneFrom?: string;
}): Promise<{ instance: ShelfInstanceMeta; instances: ShelfInstanceMeta[] }> {
  return requestJson('/api/instances', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function selectShelfInstance(id: string): Promise<{ activeShelfId: string; shelf: ShelfInstanceMeta }> {
  return requestJson('/api/instances/select', {
    method: 'POST',
    body: JSON.stringify({ id }),
  });
}

export function deleteShelfInstance(id: string): Promise<{ deleted: boolean; instances: ShelfInstanceMeta[] }> {
  return requestJson(`/api/instances/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function fetchLibrary(): Promise<LibraryPayload> {
  return requestJson<LibraryPayload>('/api/library');
}

export function createBook(payload: Partial<Book> & { title: string; author: string }): Promise<{ book: Book; created: boolean }> {
  return requestJson('/api/books', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function batchSaveBooks(
  books: Array<Partial<Book> & { title: string; author: string }>
): Promise<{ created: number; updated: number; books: Book[]; stats: LibraryStats }> {
  return requestJson('/api/books/batch', {
    method: 'POST',
    body: JSON.stringify({ books }),
  });
}

export function updateBook(id: string, patch: Partial<Book>): Promise<{ book: Book }> {
  return requestJson(`/api/books/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export function removeBook(id: string): Promise<{ deleted: boolean; id: string }> {
  return requestJson(`/api/books/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function uploadBookCover(id: string, dataUrl: string, palette?: string[]): Promise<{ book: Book }> {
  return requestJson(`/api/books/${encodeURIComponent(id)}/cover`, {
    method: 'POST',
    body: JSON.stringify({ dataUrl, palette }),
  });
}

export function fetchBookCover(id: string): Promise<{ book: Book; fetched: boolean; reason?: string }> {
  return requestJson(`/api/books/${encodeURIComponent(id)}/fetch-cover`, {
    method: 'POST',
  });
}

export function fetchCoverCandidates(
  id: string,
  query = ''
): Promise<{ bookId: string; query: string; candidates: CoverCandidate[] }> {
  const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
  return requestJson(`/api/books/${encodeURIComponent(id)}/cover-candidates${qs}`);
}

export function selectBookCover(
  id: string,
  selection: { fullUrl?: string; coverId?: number | null; isbn?: string | null; olid?: string | null }
): Promise<{ book: Book }> {
  return requestJson(`/api/books/${encodeURIComponent(id)}/select-cover`, {
    method: 'POST',
    body: JSON.stringify(selection),
  });
}

export function clearBookCover(id: string): Promise<{ book: Book }> {
  return requestJson(`/api/books/${encodeURIComponent(id)}/cover`, {
    method: 'DELETE',
  });
}

export interface CoverFetchProgressEvent {
  type: 'start' | 'checking' | 'result' | 'done' | 'aborted' | 'error';
  total?: number;
  index?: number;
  bookId?: string;
  title?: string;
  author?: string;
  found?: boolean;
  book?: Book | null;
  fetched?: number;
  missed?: number;
  attempted?: number;
  stats?: LibraryStats;
  error?: string;
}

export function fetchMissingCovers(limit = 15): Promise<{
  attempted: number;
  fetched: number;
  missed: number;
  updatedIds: string[];
  library: LibraryPayload;
}> {
  return requestJson('/api/covers/fetch-missing', {
    method: 'POST',
    body: JSON.stringify({ limit }),
  });
}

export function streamMissingCovers(
  limit: number,
  onEvent: (event: CoverFetchProgressEvent) => void
): () => void {
  const es = new EventSource(`/api/covers/fetch-stream?limit=${encodeURIComponent(limit)}`);
  es.onmessage = (msg) => {
    try {
      const data = JSON.parse(msg.data) as CoverFetchProgressEvent;
      onEvent(data);
      if (data.type === 'done' || data.type === 'error' || data.type === 'aborted') {
        es.close();
      }
    } catch {
      // ignore malformed chunk
    }
  };
  es.onerror = () => {
    onEvent({ type: 'error', error: 'Connection lost while fetching covers.' });
    es.close();
  };
  return () => es.close();
}

export function saveStack(stack: Partial<BulkStack> & { name: string }): Promise<{ stack: BulkStack; created: boolean }> {
  const url = stack.id ? `/api/stacks/${encodeURIComponent(stack.id)}` : '/api/stacks';
  return requestJson(url, {
    method: stack.id ? 'PATCH' : 'POST',
    body: JSON.stringify(stack),
  });
}

export function removeStack(id: string): Promise<{ deleted: boolean; id: string }> {
  return requestJson(`/api/stacks/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function searchAuthor(query: string): Promise<AuthorSearchResponse> {
  return requestJson(`/api/authors/search?q=${encodeURIComponent(query)}`);
}

export function exportLibraryJson(): Promise<{
  schemaVersion: number;
  exportedAt: string;
  books: Book[];
  bulkStacks: BulkStack[];
}> {
  return requestJson('/api/export');
}

export function importLibraryJson(payload: {
  mode: 'merge' | 'replace';
  books: Partial<Book>[];
  bulkStacks: Partial<BulkStack>[];
}): Promise<{
  mode: string;
  created?: number;
  updated?: number;
  stacksCount?: number;
  booksImported?: number;
  stacksImported?: number;
  library: LibraryPayload;
}> {
  return requestJson('/api/import', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
