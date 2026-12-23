import { describe, expect, it } from "vitest";
import { consumerProductPolicy } from "../../src/lib/auth/consumer-policy";

describe("consumer product self-service policy", () => {
  it("keeps Sentry8 opted in with its existing resource ID namespace", () => {
    expect(consumerProductPolicy("Sentry8")?.selfServiceProject).toEqual({
      resourceIdPrefix: "sentry8-personal",
      signupsStatusUrlEnvVar: "SENTRY8_SELF_SERVICE_STATUS_URL",
      waitlistPath: "/self-service-waitlist",
    });
  });

  it("keeps products without explicit policy entries opted out", () => {
    expect(consumerProductPolicy("systemconcepts")?.selfServiceProject).toBeNull();
    expect(consumerProductPolicy("another-product")?.selfServiceProject).toBeNull();
  });
});
