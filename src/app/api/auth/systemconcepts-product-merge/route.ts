import { isJsonObject, NO_STORE_HEADERS } from "@/lib/auth/http";
import {
  isMigrationRequestAuthorized,
  readMigrationRequest,
} from "@/lib/auth/migration-request";
import { mergeSystemConceptsLegacyProduct } from "@/lib/auth/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
    isMigrationRequestAuthorized(
      request,
      process.env.PERMINISTER_ENABLE_SYSTEMCONCEPTS_PRODUCT_MERGE === "true",
      process.env.PERMINISTER_SYSTEMCONCEPTS_PRODUCT_MERGE_SECRET ?? "",
    ),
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
