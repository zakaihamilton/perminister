import { describe, expect, it } from "vitest";
import {
  createProblemDetails,
  createProblemResponse,
  isRetryableStatus,
} from "@/lib/http/problem-details";

describe("problem-details", () => {
  it("classifies retryable HTTP status codes", () => {
    for (const status of [408, 429, 502, 503, 504]) {
      expect(isRetryableStatus(status)).toBe(true);
    }
    for (const status of [400, 401, 403, 404, 409, 422, 500]) {
      expect(isRetryableStatus(status)).toBe(false);
    }
  });

  it("creates RFC 9457 ProblemDetails objects with defaults", () => {
    const problem = createProblemDetails({
      status: 503,
      title: "Service Unavailable",
      detail: "Upstream database is restarting.",
      instance: "/api/authorize",
      traceId: "trace-123",
    });

    expect(problem).toEqual({
      type: "about:blank",
      title: "Service Unavailable",
      status: 503,
      detail: "Upstream database is restarting.",
      instance: "/api/authorize",
      retryable: true,
      traceId: "trace-123",
      error: "Upstream database is restarting.",
    });
  });

  it("builds an application/problem+json Response with optional headers", async () => {
    const response = createProblemResponse({
      status: 429,
      title: "Too Many Requests",
      detail: "Rate limit exceeded.",
      traceId: "trace-429",
      retryAfter: 30,
    });

    expect(response.status).toBe(429);
    expect(response.headers.get("Content-Type")).toBe("application/problem+json");
    expect(response.headers.get("X-Trace-Id")).toBe("trace-429");
    expect(response.headers.get("Retry-After")).toBe("30");

    const body = await response.json();
    expect(body.type).toBe("about:blank");
    expect(body.title).toBe("Too Many Requests");
    expect(body.status).toBe(429);
    expect(body.retryable).toBe(true);
    expect(body.traceId).toBe("trace-429");
  });
});
