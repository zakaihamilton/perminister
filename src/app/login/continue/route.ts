import { handleContinueAccount } from "@/lib/auth/continue-account-handler";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  return handleContinueAccount(request);
}
