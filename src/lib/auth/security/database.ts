import "server-only";

import { Pool } from "pg";

let pool: Pool | undefined;
let companyLockPool: Pool | undefined;

export function securityDatabase(): Pool | null {
  const connectionString = process.env.PERMINISTER_SECURITY_DATABASE_URL?.trim();
  if (!connectionString) {
    if (process.env.PERMINISTER_SECURITY_DATABASE_REQUIRED === "true") {
      throw new Error("The independent security database is required.");
    }
    return null;
  }
  pool ??= new Pool({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    application_name: "perminister-security",
  });
  return pool;
}

/** Keep lock waiters separate from the pool used to read and write security records. */
export function companyLockDatabase(): Pool {
  if (!securityDatabase()) throw new Error("The independent security database is not configured.");
  companyLockPool ??= new Pool({
    connectionString: process.env.PERMINISTER_SECURITY_DATABASE_URL!.trim(),
    max: 3, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 30_000,
    application_name: "perminister-company-locks",
  });
  return companyLockPool;
}

export async function securityLedgerInitialized(): Promise<boolean> {
  const database = securityDatabase();
  if (!database) return false;
  const result = await database.query<{ initialized: boolean }>(
    "SELECT initialized FROM perminister_security_state WHERE singleton = true",
  );
  if (!result.rows[0]) throw new Error("Security database is not initialized.");
  return result.rows[0].initialized;
}

export async function assertSecurityLedgerAvailable(): Promise<void> {
  const database = securityDatabase();
  if (!database) return;
  const result = await database.query<{ initialized: boolean; reconciling: boolean }>(
    "SELECT initialized, reconciling FROM perminister_security_state WHERE singleton = true",
  );
  if (!result.rows[0] || result.rows[0].reconciling) {
    throw new Error("Security record reconciliation is in progress.");
  }
}
