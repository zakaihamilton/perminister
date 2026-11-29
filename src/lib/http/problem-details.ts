const RETRYABLE_STATUS_CODES = new Set([408, 429, 502, 503, 504]);

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  retryable: boolean;
  traceId?: string;
  error?: string;
  [extension: string]: unknown;
}

export interface CreateProblemDetailsOptions {
  status: number;
  title: string;
  type?: string;
  detail?: string;
  instance?: string;
  retryable?: boolean;
  traceId?: string;
  error?: string;
  extensions?: Record<string, unknown>;
}

export interface CreateProblemResponseOptions extends CreateProblemDetailsOptions {
  retryAfter?: number | string;
  headers?: HeadersInit;
}

export function isRetryableStatus(status: number): boolean {
  return RETRYABLE_STATUS_CODES.has(status);
}

export function createProblemDetails(options: CreateProblemDetailsOptions): ProblemDetails {
  const problem: ProblemDetails = {
    ...(options.extensions ?? {}),
    type: options.type ?? "about:blank",
    title: options.title,
    status: options.status,
    retryable: options.retryable ?? isRetryableStatus(options.status),
    error: options.error ?? options.detail ?? options.title,
  };

  if (options.detail !== undefined) {
    problem.detail = options.detail;
  }
  if (options.instance !== undefined) {
    problem.instance = options.instance;
  }
  if (options.traceId !== undefined) {
    problem.traceId = options.traceId;
  }

  return problem;
}

export function createProblemResponse(options: CreateProblemResponseOptions): Response {
  const problem = createProblemDetails(options);
  const headers = new Headers(options.headers);
  headers.set("Content-Type", "application/problem+json");

  if (problem.traceId) {
    headers.set("X-Trace-Id", problem.traceId);
  }
  if (options.retryAfter !== undefined) {
    headers.set("Retry-After", String(options.retryAfter));
  }

  return new Response(JSON.stringify(problem), {
    status: problem.status,
    headers,
  });
}
