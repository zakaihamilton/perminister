export async function sentry8SelfServiceSignupsOpen(): Promise<boolean> {
  const endpoint = process.env.SENTRY8_SELF_SERVICE_STATUS_URL?.trim();
  if (!endpoint) return false;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
      return false;
    }
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return false;
    const value = (await response.json()) as { signupsOpen?: unknown };
    return value.signupsOpen === true;
  } catch {
    return false;
  }
}
