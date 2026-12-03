const apply = process.argv.includes("--apply");
if (process.argv.length > 2 + (apply ? 1 : 0) || process.argv.filter((arg) => arg === "--apply").length > 1) {
  throw new Error("Usage: pnpm migration:merge-systemconcepts-product [--apply]");
}

const rawBaseUrl = process.env.PERMINISTER_BASE_URL ?? "";
let baseUrl;
try {
  baseUrl = new URL(rawBaseUrl);
} catch {
  throw new Error("PERMINISTER_BASE_URL must be a valid URL");
}
const localHttp = baseUrl.protocol === "http:" && ["localhost", "127.0.0.1"].includes(baseUrl.hostname);
if (
  (!localHttp && baseUrl.protocol !== "https:") ||
  baseUrl.username ||
  baseUrl.password ||
  baseUrl.pathname !== "/" ||
  baseUrl.search ||
  baseUrl.hash
) {
  throw new Error("PERMINISTER_BASE_URL must be an HTTPS origin (or local HTTP origin)");
}

const migrationSecret = process.env.PERMINISTER_SYSTEMCONCEPTS_PRODUCT_MERGE_SECRET ?? "";
if (migrationSecret.length < 32) {
  throw new Error("PERMINISTER_SYSTEMCONCEPTS_PRODUCT_MERGE_SECRET must be at least 32 characters");
}

const endpoint = new URL("/api/auth/systemconcepts-product-merge", baseUrl);
const response = await fetch(endpoint, {
  method: "POST",
  headers: {
    Accept: "application/json",
    "Content-Type": "application/json",
    "X-Perminister-Migration-Secret": migrationSecret,
  },
  body: JSON.stringify({ apply }),
  cache: "no-store",
  redirect: "error",
  signal: AbortSignal.timeout(120_000),
});
const result = await response.json().catch(() => null);
if (!response.ok || !result || typeof result.applied !== "boolean") {
  throw new Error(`Perminister product-merge endpoint failed (HTTP ${response.status})`);
}

console.log(result.applied ? "Applied System Concepts product merge." : apply ? "Merge not applied." : "Dry run only.");
console.log(
  `Products renamed: ${result.productsRenamed}; merged: ${result.productsMerged}; memberships: ${result.membershipsMoved}; grants: ${result.grantsMoved}; invitations: ${result.invitationsMoved}; clients: ${result.clientsRebound}; integrations: ${result.integrationsRebound}; API keys: ${result.apiKeysRebound}; sessions: ${result.sessionsRebound}; authorization codes: ${result.authorizationCodesRebound}; accounts: ${result.subjectsUpdated}`,
);
for (const entry of result.audit ?? []) {
  console.log(
    `${entry.productId}: products=${entry.products}, accounts=${entry.activeProductAccounts}/${entry.disabledProductAccounts} active/disabled, members=${entry.activeMemberships}/${entry.disabledMemberships} active/disabled, grants=${entry.activeGrants}/${entry.disabledGrants} active/disabled, invitations=${entry.invitations}, clients=${entry.clients}, integrations=${entry.integrations}, keys=${entry.apiKeys}`,
  );
}
if (Array.isArray(result.unresolvedConflicts) && result.unresolvedConflicts.length > 0) {
  console.log("Conflicts requiring resolution:");
  for (const conflict of result.unresolvedConflicts) {
    console.log(`- ${conflict.recordKind} ${conflict.recordId}${conflict.organizationId ? ` (${conflict.organizationId})` : ""}: ${conflict.reason}`);
  }
  process.exitCode = 2;
} else if (!apply) {
  console.log("Dry run only. Repeat with --apply to write these changes.");
}
