import { createProblemResponse } from "./problem-details";

const NON_MUTATING_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 1000;
const MAX_KEY_LENGTH = 255;

export interface CachedIdempotencyEntry {
  status: number;
  headers: Array<[string, string]>;
  body: string;
}

export interface IdempotencyStore {
  get(key: string): Promise<CachedIdempotencyEntry | undefined> | CachedIdempotencyEntry | undefined;
  set(key: string, entry: CachedIdempotencyEntry, ttlMs?: number): Promise<void> | void;
  acquireLock(key: string): Promise<boolean> | boolean;
  releaseLock(key: string): Promise<void> | void;
}

export interface InMemoryIdempotencyStoreOptions {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

interface StoredRecord {
  entry: CachedIdempotencyEntry;
  expiresAt: number;
}

export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, StoredRecord>();
  private readonly inFlight = new Set<string>();

  constructor(options: InMemoryIdempotencyStoreOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.now = options.now ?? Date.now;
  }

  get(key: string): CachedIdempotencyEntry | undefined {
    const record = this.entries.get(key);
    if (!record) {
      return undefined;
    }
    if (record.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return record.entry;
  }

  set(key: string, entry: CachedIdempotencyEntry, ttlMs?: number): void {
    const effectiveTtl = ttlMs ?? this.ttlMs;
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(key, {
      entry,
      expiresAt: this.now() + effectiveTtl,
    });
  }

  acquireLock(key: string): boolean {
    if (this.inFlight.has(key)) {
      return false;
    }
    this.inFlight.add(key);
    return true;
  }

  releaseLock(key: string): void {
    this.inFlight.delete(key);
  }
}

export interface WithIdempotencyOptions {
  store?: IdempotencyStore;
  ttlMs?: number;
}

const defaultStore = new InMemoryIdempotencyStore();

function buildReplayResponse(entry: CachedIdempotencyEntry): Response {
  const headers = new Headers(entry.headers);
  headers.set("Idempotency-Replayed", "true");
  return new Response(entry.body, {
    status: entry.status,
    headers,
  });
}

export async function withIdempotency(
  request: Request,
  handler: () => Promise<Response> | Response,
  options: WithIdempotencyOptions = {},
): Promise<Response> {
  const method = request.method.toUpperCase();
  if (NON_MUTATING_METHODS.has(method)) {
    return handler();
  }

  const rawKey = request.headers.get("Idempotency-Key");
  if (rawKey === null) {
    return handler();
  }

  const traceId = request.headers.get("X-Trace-Id") ?? undefined;
  const trimmedKey = rawKey.trim();
  if (trimmedKey.length < 1 || rawKey.length > MAX_KEY_LENGTH) {
    return createProblemResponse({
      status: 400,
      title: "Invalid Idempotency-Key",
      detail: `Idempotency-Key header must be between 1 and ${MAX_KEY_LENGTH} characters.`,
      retryable: false,
      traceId,
    });
  }

  const store = options.store ?? defaultStore;
  const pathname = new URL(request.url).pathname;
  const scopedKey = `${method}:${pathname}:${rawKey}`;

  const cached = await store.get(scopedKey);
  if (cached) {
    return buildReplayResponse(cached);
  }

  const acquired = await store.acquireLock(scopedKey);
  if (!acquired) {
    return createProblemResponse({
      status: 409,
      title: "Idempotency Conflict",
      detail: "A request with this Idempotency-Key is currently in progress.",
      retryable: true,
      traceId,
    });
  }

  try {
    const response = await handler();
    if (response.status < 500) {
      const cloned = response.clone();
      const body = await cloned.text();
      const headers: Array<[string, string]> = [];
      cloned.headers.forEach((value, name) => {
        headers.push([name, value]);
      });
      await store.set(
        scopedKey,
        {
          status: cloned.status,
          headers,
          body,
        },
        options.ttlMs,
      );
    }
    return response;
  } finally {
    await store.releaseLock(scopedKey);
  }
}
