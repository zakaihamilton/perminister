import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { expect, test } from "@playwright/test";
import { authorizationNavigationResponse } from "../../src/lib/auth/authorization-navigation-response";

async function listen(server: Server): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test server address.");
  return `http://127.0.0.1:${address.port}`;
}

test("OAuth navigation leaves a self-only form policy after the response document loads", async ({ page }) => {
  let referrer: string | undefined;
  const callback = createServer((request, response) => {
    referrer = request.headers.referer;
    response.end("Callback received");
  });
  const callbackOrigin = await listen(callback);
  const identity = createServer(async (request, response) => {
    if (request.method === "POST") {
      const navigation = authorizationNavigationResponse(`${callbackOrigin}/callback?code=test&state=example`)!;
      response.writeHead(navigation.status, Object.fromEntries(navigation.headers));
      response.end(await navigation.text());
      return;
    }
    response.writeHead(200, {
      "Content-Type": "text/html",
      "Content-Security-Policy": "default-src 'none'; form-action 'self'",
    });
    response.end('<form method="post"><button>Allow access</button></form>');
  });
  const identityOrigin = await listen(identity);
  try {
    await page.goto(identityOrigin);
    await page.getByRole("button", { name: "Allow access" }).click();
    await expect(page).toHaveURL(`${callbackOrigin}/callback?code=test&state=example`);
    await expect(page.getByText("Callback received")).toBeVisible();
    expect(referrer).toBeUndefined();
  } finally {
    await Promise.all([identity, callback].map((server) => new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve()),
    )));
  }
});
