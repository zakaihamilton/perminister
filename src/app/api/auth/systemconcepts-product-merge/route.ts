import { timingSafeEqual } from "node:crypto";
import { isJsonObject, NO_STORE_HEADERS } from "@/lib/auth/http";
import { readMigrationRequest } from "@/lib/auth/migration-request";
import { mergeSystemConceptsLegacyProduct } from "@/lib/auth/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function authorized(request: Request): boolean {
  if (process.env.PERMINISTER_ENABLE_SYSTEMCONCEPTS_PRODUCT_MERGE !== "true") return false;
  const expected = process.env.PERMINISTER_SYSTEMCONCEPTS_PRODUCT_MERGE_SECRET ?? "";
  const provided = request.headers.get("x-perminister-migration-secret") ?? "";
  const expectedBytes = Buffer.from(expected, "utf8");
  const providedBytes = Buffer.from(provided, "utf8");
  return (
    expectedBytes.length >= 32 &&
    providedBytes.length === expectedBytes.length &&
    timingSafeEqual(expectedBytes, providedBytes)
  );
}

function validMergeRequest(value: unknown): value is { apply: boolean } {
  return (
    isJsonObject(value) &&
    Object.keys(value).length === 1 &&
    typeof value.apply === "boolean"
  );
}

export async function POST(request: Request) {
  const parsed = await readMigrationRequest(
    request,
    1024,
    "systemconcepts-product-merge",
    authorized(request),
    validMergeRequest,
  );
  if (!parsed.ok) return parsed.response;

  try {
    const summary = await mergeSystemConceptsLegacyProduct(parsed.value.apply);
    return Response.json(summary, { headers: NO_STORE_HEADERS });
  } catch {
    return Response.json(
      { error: "System Concepts product merge is temporarily unavailable." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
}
