import { createHash } from "node:crypto";

type SignupPolicy = { statusUrl: string; waitlistUrl: string | null };

function safePolicyUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (
      url.username || url.password || url.hash ||
      (url.protocol !== "https:" &&
        !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))
    ) return null;
    return url.toString();
  } catch {
    return null;
  }
}

// Only deployment administrators can configure outbound status requests.
function signupPolicy(clientId: string): SignupPolicy | null | false {
  const raw = process.env.PERMINISTER_SELF_SERVICE_POLICIES?.trim();
  if (!raw) return null;
  try {
    const policies: unknown = JSON.parse(raw);
    if (!policies || typeof policies !== "object" || Array.isArray(policies)) return false;
    if (!Object.hasOwn(policies, clientId.toLowerCase())) return null;
    const policy = (policies as Record<string, unknown>)[clientId.toLowerCase()];
    if (!policy || typeof policy !== "object" || Array.isArray(policy)) return false;
    const fields = policy as Record<string, unknown>;
    const statusUrl = safePolicyUrl(fields.statusUrl);
    const waitlistUrl = fields.waitlistUrl === undefined ? null : safePolicyUrl(fields.waitlistUrl);
    if (!statusUrl || (fields.waitlistUrl !== undefined && !waitlistUrl)) return false;
    return { statusUrl, waitlistUrl };
  } catch {
    return false;
  }
}

export async function consumerSignupStatus(clientId: string): Promise<{
  open: boolean;
  waitlistUrl: string | null;
}> {
  const policy = signupPolicy(clientId);
  if (policy === false) return { open: false, waitlistUrl: null };
  if (!policy) return { open: true, waitlistUrl: null };
  try {
    const response = await fetch(policy.statusUrl, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    const value: unknown = response.ok ? await response.json() : null;
    const open = !!value && typeof value === "object" &&
      (value as Record<string, unknown>).signupsOpen === true;
    return { open, waitlistUrl: open ? null : policy.waitlistUrl };
  } catch {
    return { open: false, waitlistUrl: policy.waitlistUrl };
  }
}

/** Stable within a product, including for products with long identifiers. */
export function personalProjectId(productId: string, subjectId: string): string {
  const prefix = productId.trim().toLowerCase().slice(0, 94);
  const suffix = createHash("sha256").update(subjectId).digest("hex").slice(0, 24);
  return `${prefix}-personal-${suffix}`;
}
