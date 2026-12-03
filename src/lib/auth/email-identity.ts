export function emailIdentityKey(value: string): string {
  const normalized = value.trim().toLowerCase();
  const atIndex = normalized.lastIndexOf("@");
  if (atIndex <= 0) return normalized;

  const localPart = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  if (domain !== "gmail.com" && domain !== "googlemail.com") return normalized;

  return `${localPart.replace(/\./g, "")}@gmail.com`;
}

export function sameEmailIdentity(left: string, right: string): boolean {
  return emailIdentityKey(left) === emailIdentityKey(right);
}
