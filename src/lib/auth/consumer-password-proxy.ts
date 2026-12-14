export function configuredPasswordProxyClientIds(): Set<string> {
  const raw = process.env.PERMINISTER_PASSWORD_PROXY_CLIENT_IDS ?? "";
  return new Set(
    raw
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
}

export function isConsumerPasswordProxyClient(clientId: string): boolean {
  const normalized = clientId.trim();
  if (!normalized) return false;
  return configuredPasswordProxyClientIds().has(normalized);
}

export function isConsumerPasswordProxyLoginEnabled(): boolean {
  return process.env.PERMINISTER_ENABLE_CONSUMER_PASSWORD_LOGIN === "true";
}

export function consumerPasswordMinimumLength(clientId: string): number {
  return isConsumerPasswordProxyClient(clientId) ? 8 : 15;
}

export function isDelegatedRecoveryDelivery(delivery: unknown, productId: string): boolean {
  if (typeof delivery !== "string") return false;
  const normalized = delivery.trim().toLowerCase();
  if (!normalized) return false;
  return normalized === "client" || normalized === productId.trim().toLowerCase();
}
