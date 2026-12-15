import { randomBytes } from "node:crypto";

export const CSP_NONCE_HEADER = "x-nonce";
export const CONTENT_SECURITY_POLICY_HEADER = "Content-Security-Policy";

export function generateCspNonce(): string {
  return randomBytes(16).toString("base64");
}

function configuredRailwayAssetOrigin(): string | null {
  if (process.env.VERCEL === "1") return null;
  const domain = process.env.RAILWAY_PUBLIC_DOMAIN?.trim();
  if (!domain) return null;
  try {
    const url = new URL(`https://${domain}`);
    if (url.host === domain.toLowerCase() && url.pathname === "/" && !url.search && !url.hash) {
      return url.origin;
    }
  } catch {
    return null;
  }
  return null;
}

export interface ContentSecurityPolicyOptions {
  nonce: string;
  pathname: string;
  formActionTarget?: string | null;
  isHttps?: boolean;
  isDev?: boolean;
  isVercelPreview?: boolean;
  assetOrigin?: string | null;
}

export function buildContentSecurityPolicy(options: ContentSecurityPolicyOptions): string {
  const isDev = options.isDev ?? process.env.NODE_ENV === "development";
  const isVercelPreview =
    options.isVercelPreview ?? (process.env.VERCEL === "1" && process.env.VERCEL_ENV === "preview");
  const assetOrigin =
    options.assetOrigin !== undefined ? options.assetOrigin : configuredRailwayAssetOrigin();
  const isUiPreview =
    options.pathname === "/ui-preview" || options.pathname.startsWith("/ui-preview/");

  const scriptSources = [
    "'self'",
    `'nonce-${options.nonce}'`,
    "'strict-dynamic'",
    ...(isDev ? ["'unsafe-eval'"] : []),
    ...(isVercelPreview ? ["https://vercel.live"] : []),
  ];
  const styleSources = [
    "'self'",
    "'unsafe-inline'",
    ...(assetOrigin ? [assetOrigin] : []),
    ...(isVercelPreview ? ["https://vercel.live"] : []),
  ];
  const imgSources = [
    "'self'",
    "https:",
    "data:",
    "blob:",
    ...(assetOrigin ? [assetOrigin] : []),
    ...(isVercelPreview ? ["https://vercel.live", "https://vercel.com"] : []),
  ];
  const fontSources = [
    "'self'",
    ...(assetOrigin ? [assetOrigin] : []),
    ...(isVercelPreview ? ["https://vercel.live", "https://assets.vercel.com"] : []),
  ];
  const connectSources = [
    "'self'",
    ...(isVercelPreview ? ["https://vercel.live", "wss://ws-us3.pusher.com"] : []),
  ];
  const frameSources = isVercelPreview ? ["https://vercel.live"] : ["'none'"];
  const formAction = isUiPreview
    ? "'none'"
    : options.formActionTarget
      ? `'self' ${options.formActionTarget}`
      : "'self'";

  const directives = [
    "default-src 'self'",
    `script-src ${scriptSources.join(" ")}`,
    `style-src ${styleSources.join(" ")}`,
    `img-src ${imgSources.join(" ")}`,
    `font-src ${fontSources.join(" ")}`,
    `connect-src ${connectSources.join(" ")}`,
    `frame-src ${frameSources.join(" ")}`,
    "object-src 'none'",
    "base-uri 'self'",
    `form-action ${formAction}`,
    "frame-ancestors 'none'",
    ...(options.isHttps ? ["upgrade-insecure-requests"] : []),
  ];
  return directives.join("; ");
}
