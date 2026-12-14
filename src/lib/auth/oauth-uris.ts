export function normalizeOAuthUri(value: string, label: string): string {
  const input = value.trim();
  if (!input || input.length > 2048) throw new Error(`Enter a valid ${label}.`);
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error(`Enter a valid ${label}.`);
  }
  const localHttp =
    parsed.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  if (
    (parsed.protocol !== "https:" && !localHttp) ||
    parsed.hostname.includes("*") ||
    parsed.username ||
    parsed.password ||
    parsed.hash
  ) {
    throw new Error(`Use an HTTPS ${label}, or a localhost HTTP ${label}, without credentials or a fragment.`);
  }
  return parsed.toString();
}

/** Normalize exact redirect URIs and the opt-in `https://*.example.com/callback` form. */
export function normalizeOAuthRedirectUri(value: string, label = "redirect URI"): string {
  const input = value.trim();
  if (!input.includes("*")) return normalizeOAuthUri(input, label);
  if (
    input.length > 2048 ||
    !input ||
    input.indexOf("*") !== input.lastIndexOf("*")
  ) {
    throw new Error(`Enter a valid ${label}.`);
  }

  const match = /^(https?):\/\/\*\.([^/?#:]+)(?::(\d+))?([^?#]*)(\?[^#]*)?$/.exec(input);
  if (!match) throw new Error(`Enter a valid ${label}.`);
  const [, protocol, baseHost, port, path = "/", query = ""] = match;
  const labels = baseHost.toLowerCase().split(".");
  const validLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (
    labels.length < 2 ||
    labels.some((part) => !validLabel.test(part)) ||
    baseHost.length > 253 ||
    (protocol === "http" && process.env.NODE_ENV === "production")
  ) {
    throw new Error(`Enter a valid ${label}.`);
  }
  const parsed = new URL(`${protocol}://wildcard.${labels.join(".")}${port ? `:${port}` : ""}${path}${query}`);
  if (parsed.username || parsed.password || parsed.hash || parsed.hostname !== `wildcard.${labels.join(".")}`) {
    throw new Error(`Enter a valid ${label}.`);
  }
  return parsed.toString().replace(`wildcard.${labels.join(".")}`, `*.${labels.join(".")}`);
}

export function normalizeOAuthRedirectUriList(value: readonly string[], label = "redirect URIs"): string[] {
  if (value.length > 20) throw new Error(`Enter no more than 20 ${label}.`);
  const normalized = value.map((item) => normalizeOAuthRedirectUri(item, label));
  if (new Set(normalized).size !== normalized.length) {
    throw new Error(`Remove duplicate ${label}.`);
  }
  return normalized;
}

export function normalizeOAuthRedirectUriCandidate(value: string): string {
  try {
    return normalizeOAuthUri(value, "redirect URI");
  } catch {
    if (process.env.NODE_ENV === "production") {
      throw new Error("Enter a valid redirect URI.");
    }
    const input = value.trim();
    let parsed: URL;
    try {
      parsed = new URL(input);
    } catch {
      throw new Error("Enter a valid redirect URI.");
    }
    if (
      input.length > 2048 ||
      parsed.protocol !== "http:" ||
      parsed.username ||
      parsed.password ||
      parsed.hash ||
      ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)
    ) {
      throw new Error("Enter a valid redirect URI.");
    }
    return parsed.toString();
  }
}

/** Match an exact callback, or exactly one DNS label against an enabled wildcard. */
export function matchesOAuthRedirectUri(candidate: string, registered: readonly string[]): boolean {
  let actual: URL;
  try {
    actual = new URL(normalizeOAuthRedirectUriCandidate(candidate));
  } catch {
    return false;
  }
  return registered.some((entry) => {
    if (!entry.includes("*")) {
      try {
        return normalizeOAuthUri(entry, "redirect URI") === actual.toString();
      } catch {
        return false;
      }
    }
    let pattern: string;
    try {
      pattern = normalizeOAuthRedirectUri(entry);
    } catch {
      return false;
    }
    const match = /^(https?):\/\/\*\.([^/:]+)(?::(\d+))?(\/[^?#]*)(\?[^#]*)?$/.exec(pattern);
    if (!match) return false;
    const [, protocol, baseHost, port, pathname, search = ""] = match;
    const hostSuffix = `.${baseHost}`;
    if (
      actual.protocol !== `${protocol}:` ||
      actual.port !== (port ?? "") ||
      !actual.hostname.endsWith(hostSuffix) ||
      actual.hostname.slice(0, -hostSuffix.length).includes(".") ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(actual.hostname.slice(0, -hostSuffix.length)) ||
      actual.pathname !== pathname ||
      actual.search !== search
    ) return false;
    return true;
  });
}

export function normalizeOAuthUriList(value: readonly string[], label: string): string[] {
  if (value.length > 20) throw new Error(`Enter no more than 20 ${label}.`);
  const normalized = value.map((item) => normalizeOAuthUri(item, label));
  if (new Set(normalized).size !== normalized.length) {
    throw new Error(`Remove duplicate ${label}.`);
  }
  return normalized;
}

export function parseOAuthScopeList(value: string): string[] {
  const scopes = value.trim() ? value.trim().split(/\s+/) : [];
  if (
    scopes.length > 32 ||
    scopes.some((scope) => scope.length > 64 || !/^[A-Za-z][A-Za-z0-9._:-]*$/.test(scope)) ||
    new Set(scopes).size !== scopes.length
  ) {
    throw new Error("Provide up to 32 unique scope names using letters, numbers, dots, underscores, colons, or hyphens.");
  }
  return scopes;
}
