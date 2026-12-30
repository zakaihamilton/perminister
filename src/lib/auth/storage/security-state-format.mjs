import { createHmac, timingSafeEqual } from "node:crypto";

export const SECURITY_FOLDER = "perminister-recovery/";
export const SECURITY_MANIFEST_KEY = `${SECURITY_FOLDER}v1/manifest.json`;

/** @param {string} objectKey */
export function isSecurityFolderObject(objectKey) {
  return objectKey.startsWith(SECURITY_FOLDER);
}

/** @param {string | undefined} value */
export function validSecurityWriterId(value) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

/** @param {string | undefined} value */
export function securityStateKey(value) {
  if (!value || !/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    throw new Error("Recovery fingerprint key must be a base64 encoded 32 byte key.");
  }
  const key = Buffer.from(value, "base64");
  if (key.length !== 32 || key.toString("base64") !== value) {
    throw new Error("Recovery fingerprint key must be a base64 encoded 32 byte key.");
  }
  return key;
}

/** @param {unknown} value @returns {string} */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** @param {Buffer} key @param {string} purpose @param {string} objectKey @param {unknown} [value] */
function fingerprint(key, purpose, objectKey, value) {
  const mac = createHmac("sha256", key).update(purpose).update("\0").update(objectKey).update("\0");
  if (value !== undefined) {
    // Match the JSON representation actually written to object storage.
    mac.update(canonical(JSON.parse(JSON.stringify(value))));
  }
  return mac.digest("hex");
}

/** @param {Buffer} key @param {string} objectKey */
export function authorityObjectKey(key, objectKey) {
  return `${authorityListingPrefix(key, objectKey)}${fingerprint(key, "path", objectKey)}.json`;
}

/** Return the narrowest complete directory prefix for a primary listing. */
/** @param {Buffer} key @param {string} prefix */
export function authorityListingPrefix(key, prefix) {
  let result = "perminister-recovery/v1/records/";
  for (let index = prefix.indexOf("/"); index !== -1; index = prefix.indexOf("/", index + 1)) {
    result += `${fingerprint(key, "directory", prefix.slice(0, index + 1))}/`;
  }
  return result;
}

/** @param {Buffer} key @param {string} objectKey @param {unknown} value */
export function securityFingerprint(key, objectKey, value) {
  return fingerprint(key, "value", objectKey, value);
}

/** @param {string} a @param {string} b */
export function equalFingerprint(a, b) {
  return /^[a-f0-9]{64}$/.test(a) && /^[a-f0-9]{64}$/.test(b) &&
    timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/** @param {Buffer} key */
export function securityKeyCheck(key) {
  return securityFingerprint(key, SECURITY_MANIFEST_KEY, "perminister-recovery-v1");
}

/** Activity is informational and is never used to authorize access. */
/** @param {string} objectKey */
export function isProtectedObject(objectKey) {
  return !objectKey.startsWith("activity/") && !isSecurityFolderObject(objectKey);
}
