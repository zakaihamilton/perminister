import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/openapi.json/route";
import { buildOpenApiSpec } from "@/lib/openapi/spec";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const API_ROOT = join(REPO_ROOT, "src", "app", "api");

const INTERNAL_ONLY_PATHS = new Set([
  "/api/auth/session",
  "/api/dashboard/organization-preference",
]);

function discoverApiRoutes(dir: string, prefix = "/api"): Map<string, string[]> {
  const routes = new Map<string, string[]>();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      const segment = entry.name.replace(/^\[(.+)\]$/, "{$1}");
      for (const [k, v] of discoverApiRoutes(fullPath, `${prefix}/${segment}`)) {
        routes.set(k, v);
      }
    } else if (entry.name === "route.ts") {
      const source = readFileSync(fullPath, "utf8");
      const methods = Array.from(
        new Set(
          Array.from(
            source.matchAll(/export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g),
            (m) => m[1].toLowerCase(),
          ),
        ),
      ).sort();
      routes.set(prefix, methods);
    }
  }
  return routes;
}

describe("Perminister OpenAPI specification", () => {
  it("matches the committed openapi.json without drift", () => {
    const committed = JSON.parse(readFileSync(join(REPO_ROOT, "openapi.json"), "utf8"));
    expect(committed).toEqual(buildOpenApiSpec());
  });

  it("serves the OpenAPI 3.1 document from GET /api/openapi.json", async () => {
    const response = GET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.openapi).toBe("3.1.0");
    expect(body).toEqual(buildOpenApiSpec());
  });

  it("documents every public API route and HTTP method", () => {
    const spec = buildOpenApiSpec();
    const discovered = discoverApiRoutes(API_ROOT);

    for (const [path, methods] of discovered.entries()) {
      if (INTERNAL_ONLY_PATHS.has(path)) continue;
      expect(spec.paths[path], `Missing OpenAPI path: ${path}`).toBeDefined();
      const documentedMethods = Object.keys(spec.paths[path]).sort();
      expect(documentedMethods, `Method mismatch for ${path}`).toEqual(methods);
    }

    for (const documentedPath of Object.keys(spec.paths)) {
      expect(discovered.has(documentedPath), `Stale OpenAPI path: ${documentedPath}`).toBe(true);
    }
  });

  it("defines Idempotency-Key parameter and attaches it to all mutating operations", () => {
    const spec = buildOpenApiSpec();
    expect(spec.components.parameters.IdempotencyKey).toEqual({
      name: "Idempotency-Key",
      in: "header",
      required: false,
      description:
        "Optional caller-supplied key to safely retry mutating requests without duplicating side effects.",
      schema: { type: "string", minLength: 1, maxLength: 255 },
    });

    const mutatingMethods = new Set(["post", "put", "patch"]);
    let mutatingCount = 0;
    for (const [path, pathItem] of Object.entries(spec.paths)) {
      for (const [method, operation] of Object.entries(pathItem)) {
        if (!mutatingMethods.has(method.toLowerCase())) continue;
        mutatingCount += 1;
        const params = (operation as { parameters?: Array<{ $ref?: string }> }).parameters ?? [];
        expect(
          params.some((p) => p.$ref === "#/components/parameters/IdempotencyKey"),
          `Missing IdempotencyKey ref on ${method.toUpperCase()} ${path}`,
        ).toBe(true);
      }
    }
    expect(mutatingCount).toBeGreaterThan(0);
  });

  it("documents the self-service project route's error envelope", () => {
    const spec = buildOpenApiSpec();
    expect(spec.components.schemas.ErrorMessageResponse).toEqual({
      type: "object",
      required: ["error"],
      properties: { error: { type: "string" } },
      additionalProperties: false,
    });

    const operation = spec.paths["/api/auth/consumer/self-service-project"].post as {
      responses: Record<string, { content: { "application/json": { schema: { $ref: string } } } }>;
    };
    for (const status of ["401", "403", "503"]) {
      expect(operation.responses[status].content["application/json"].schema.$ref).toBe(
        "#/components/schemas/ErrorMessageResponse",
      );
    }
    expect((operation as { description?: string }).description).toContain("personal project provisioning");
  });

  it("defines RFC 9457 Problem Details ErrorResponse schema", () => {
    const spec = buildOpenApiSpec();
    const errorSchema = spec.components.schemas.ErrorResponse as {
      type: string;
      required: string[];
      properties: Record<string, unknown>;
    };
    expect(errorSchema.type).toBe("object");
    expect(errorSchema.required).toEqual(["type", "title", "status", "retryable"]);
    expect(Object.keys(errorSchema.properties)).toEqual(
      expect.arrayContaining([
        "type",
        "title",
        "status",
        "detail",
        "instance",
        "retryable",
        "traceId",
        "error",
      ]),
    );
  });
});
