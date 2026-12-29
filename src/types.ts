export type BookStatus = 'read' | 'unread' | 'reading' | 'planned' | 'mystery';

export type LayoutMode = 'chaos' | 'clustered' | 'chromatic';

export interface Book {
  id: string;
  title: string;
  author: string;
  series: string | null;
  seriesIndex: number | null;
  seriesTotal: number | null;
  status: BookStatus;
  year: number | null;
  isbn: string | null;
  olid: string | null;
  coverId: number | null;
  coverPath: string | null;
  palette: string[];
  tags: string[];
  memoryNote: string;
  source: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface BulkStack {
  id: string;
  name: string;
  author: string;
  approxMin: number;
  approxMax: number;
  palette: string[];
  note: string;
  createdAt?: string;
}

export interface LibraryStats {
  totalEntries: number;
  readCount: number;
  unreadCount: number;
  readingCount: number;
  plannedCount: number;
  mysteryCount: number;
  withCovers: number;
  stackMin: number;
  stackMax: number;
  authorsCount: number;
}

export interface ShelfInstanceMeta {
  id: string;
  name: string;
  tagline: string;
  isDefault?: boolean;
  createdAt?: string;
  stats?: LibraryStats;
}

export interface LibraryPayload {
  shelf?: ShelfInstanceMeta;
  books: Book[];
  bulkStacks: BulkStack[];
  stats: LibraryStats;
}

export interface AuthorWorkCandidate {
  title: string;
  author: string;
  year: number | null;
  isbn: string | null;
  olid: string | null;
  coverId: number | null;
  coverPreviewUrl: string | null;
  tags: string[];
  alreadyInLibrary: boolean;
  existingStatus: string | null;
}

export interface AuthorSearchResponse {
  query: string;
  matchedAuthor: string | null;
  sources: string[];
  works: AuthorWorkCandidate[];
  note?: string;
}

export type SelectedEntity =
  | { kind: 'book'; id: string }
  | { kind: 'stack'; id: string }
  | null;

export interface HoverTarget {
  kind: 'book' | 'stack';
  id: string;
  title: string;
  subtitle: string;
  badge?: string;
  x: number;
  y: number;
  color: string;
}

export interface CoverCandidate {
  id: string;
  source: 'open-library' | 'google-books';
  label: string;
  sublabel: string;
  previewUrl: string;
  fullUrl: string;
  coverId: number | null;
  isbn: string | null;
  olid: string | null;
  year: number | null;
}
