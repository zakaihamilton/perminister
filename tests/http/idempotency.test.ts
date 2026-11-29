import { describe, expect, it, vi } from "vitest";
import { InMemoryIdempotencyStore, withIdempotency } from "@/lib/http/idempotency";

describe("withIdempotency", () => {
  it("passes through non-mutating requests and requests without Idempotency-Key", async () => {
    const store = new InMemoryIdempotencyStore();
    const handler = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));

    const getRes = await withIdempotency(
      new Request("https://example.test/api/items", {
        method: "GET",
        headers: { "Idempotency-Key": "k-1" },
      }),
      handler,
      { store },
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("Idempotency-Replayed")).toBeNull();

    const noKeyRes = await withIdempotency(
      new Request("https://example.test/api/items", { method: "POST" }),
      handler,
      { store },
    );
    expect(noKeyRes.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("returns 400 Problem Details for empty or oversized Idempotency-Key", async () => {
    const store = new InMemoryIdempotencyStore();
    const handler = vi.fn(async () => new Response("ok", { status: 200 }));

    const emptyRes = await withIdempotency(
      new Request("https://example.test/api/items", {
        method: "POST",
        headers: { "Idempotency-Key": "   ", "X-Trace-Id": "trace-empty" },
      }),
      handler,
      { store },
    );
    expect(emptyRes.status).toBe(400);
    expect(emptyRes.headers.get("Content-Type")).toBe("application/problem+json");
    expect(emptyRes.headers.get("X-Trace-Id")).toBe("trace-empty");

    const longRes = await withIdempotency(
      new Request("https://example.test/api/items", {
        method: "POST",
        headers: { "Idempotency-Key": "a".repeat(256) },
      }),
      handler,
      { store },
    );
    expect(longRes.status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  it("replays cached response with Idempotency-Replayed header and scopes by method+pathname", async () => {
    const store = new InMemoryIdempotencyStore();
    let count = 0;
    const handler = vi.fn(async () => {
      count += 1;
      return new Response(JSON.stringify({ count }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    });

    const first = await withIdempotency(
      new Request("https://example.test/api/items", {
        method: "POST",
        headers: { "Idempotency-Key": "req-1" },
      }),
      handler,
      { store },
    );
    expect(first.status).toBe(201);
    expect(first.headers.get("Idempotency-Replayed")).toBeNull();
    expect(await first.json()).toEqual({ count: 1 });

    const replay = await withIdempotency(
      new Request("https://example.test/api/items", {
        method: "POST",
        headers: { "Idempotency-Key": "req-1" },
      }),
      handler,
      { store },
    );
    expect(replay.status).toBe(201);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect(await replay.json()).toEqual({ count: 1 });
    expect(handler).toHaveBeenCalledTimes(1);

    const differentPath = await withIdempotency(
      new Request("https://example.test/api/other", {
        method: "POST",
        headers: { "Idempotency-Key": "req-1" },
      }),
      handler,
      { store },
    );
    expect(differentPath.headers.get("Idempotency-Replayed")).toBeNull();
    expect(await differentPath.json()).toEqual({ count: 2 });
  });

  it("returns 409 retryable Problem Details when a request with the same key is in-flight", async () => {
    const store = new InMemoryIdempotencyStore();
    let releaseHandler!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseHandler = resolve;
    });

    const firstPromise = withIdempotency(
      new Request("https://example.test/api/items", {
        method: "POST",
        headers: { "Idempotency-Key": "in-flight-1" },
      }),
      async () => {
        await gate;
        return new Response(JSON.stringify({ done: true }), { status: 200 });
      },
      { store },
    );

    const conflict = await withIdempotency(
      new Request("https://example.test/api/items", {
        method: "POST",
        headers: { "Idempotency-Key": "in-flight-1" },
      }),
      async () => new Response("should not run", { status: 200 }),
      { store },
    );
    expect(conflict.status).toBe(409);
    expect(conflict.headers.get("Content-Type")).toBe("application/problem+json");
    const conflictBody = await conflict.json();
    expect(conflictBody.retryable).toBe(true);

    releaseHandler();
    const first = await firstPromise;
    expect(first.status).toBe(200);
  });

  it("does not cache 5xx responses and releases the lock on 5xx or thrown errors", async () => {
    const store = new InMemoryIdempotencyStore();

    const fail500 = await withIdempotency(
      new Request("https://example.test/api/items", {
        method: "POST",
        headers: { "Idempotency-Key": "retry-500" },
      }),
      async () => new Response("internal error", { status: 500 }),
      { store },
    );
    expect(fail500.status).toBe(500);

    const retryAfter500 = await withIdempotency(
      new Request("https://example.test/api/items", {
        method: "POST",
        headers: { "Idempotency-Key": "retry-500" },
      }),
      async () => new Response("recovered", { status: 200 }),
      { store },
    );
    expect(retryAfter500.status).toBe(200);
    expect(retryAfter500.headers.get("Idempotency-Replayed")).toBeNull();

    await expect(
      withIdempotency(
        new Request("https://example.test/api/items", {
          method: "POST",
          headers: { "Idempotency-Key": "retry-throw" },
        }),
        async () => {
          throw new Error("boom");
        },
        { store },
      ),
    ).rejects.toThrow("boom");

    const retryAfterThrow = await withIdempotency(
      new Request("https://example.test/api/items", {
        method: "POST",
        headers: { "Idempotency-Key": "retry-throw" },
      }),
      async () => new Response("ok", { status: 200 }),
      { store },
    );
    expect(retryAfterThrow.status).toBe(200);
  });
});
