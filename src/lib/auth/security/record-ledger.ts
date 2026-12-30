import "server-only";

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { type AuthRecord, authRecordId } from "../domain";
import { assertSecurityLedgerAvailable, securityDatabase, securityLedgerInitialized } from "./database";

function fingerprint(record: AuthRecord): string {
  // JSON storage can reorder object keys. Sort them before hashing.
  const canonical = JSON.stringify(record, (_key, value: unknown) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    }
    return value;
  });
  return createHash("sha256").update(canonical).digest("hex");
}

function recordKey(record: AuthRecord): string {
  return `${record.kind}:${authRecordId(record)}`;
}

function snapshotKey(): Buffer {
  const key = Buffer.from(process.env.PERMINISTER_SECURITY_RECORD_KEY ?? "", "base64");
  if (key.length !== 32) throw new Error("The security record key must contain 32 bytes.");
  return key;
}

function encryptSnapshot(record: AuthRecord): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", snapshotKey(), iv);
  cipher.setAAD(Buffer.from(recordKey(record)));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(record), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
}

function decryptSnapshot(key: string, value: string): AuthRecord {
  const bytes = Buffer.from(value, "base64");
  const cipher = createDecipheriv("aes-256-gcm", snapshotKey(), bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(key));
  cipher.setAuthTag(bytes.subarray(12, 28));
  const record = JSON.parse(Buffer.concat([
    cipher.update(bytes.subarray(28)), cipher.final(),
  ]).toString("utf8")) as AuthRecord;
  if (recordKey(record) !== key) throw new Error("Invalid security snapshot.");
  return record;
}

export async function assertSecurityRecordCurrent(record: AuthRecord): Promise<void> {
  const database = securityDatabase();
  await assertSecurityLedgerAvailable();
  if (!database || !(await securityLedgerInitialized())) return;
  // Embedded grants are checked through their parent. A standalone legacy grant
  // has no independent snapshot and must not be trusted.
  if (record.kind === "membership") throw new Error("Migrate standalone permission grants before using the security ledger.");
  const result = await database.query<{ fingerprint: string }>(
    "SELECT fingerprint FROM perminister_security_records WHERE record_key = $1",
    [recordKey(record)],
  );
  if (result.rows[0]?.fingerprint !== fingerprint(record)) {
    throw new Error("Security records require reconciliation before access can continue.");
  }
}

export async function advanceSecurityRecord(
  next: AuthRecord,
  previous: AuthRecord | null,
): Promise<void> {
  const database = securityDatabase();
  await assertSecurityLedgerAvailable();
  if (!database || !(await securityLedgerInitialized()) || next.kind === "membership") return;
  const result = previous
    ? await database.query(
        `UPDATE perminister_security_records SET fingerprint = $2, encrypted_snapshot = $4
         WHERE record_key = $1 AND fingerprint = $3`,
        [recordKey(next), fingerprint(next), fingerprint(previous), encryptSnapshot(next)],
      )
    : await database.query(
        `INSERT INTO perminister_security_records (record_key, fingerprint, encrypted_snapshot) VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [recordKey(next), fingerprint(next), encryptSnapshot(next)],
      );
  if (result.rowCount !== 1) {
    throw new Error("Security records require reconciliation before changes can continue.");
  }
}

export async function assertSecuritySnapshotCurrent(record: AuthRecord): Promise<void> {
  const database = securityDatabase();
  if (!database) throw new Error("Security database is unavailable.");
  const result = await database.query<{ fingerprint: string }>(
    "SELECT fingerprint FROM perminister_security_records WHERE record_key = $1",
    [recordKey(record)],
  );
  if (result.rows[0]?.fingerprint !== fingerprint(record)) {
    throw new Error("Security snapshot does not match the ledger.");
  }
}

export async function assertSecurityReconciliationActive(): Promise<void> {
  const database = securityDatabase();
  if (!database) throw new Error("Security database is unavailable.");
  const result = await database.query<{ initialized: boolean; reconciling: boolean }>(
    "SELECT initialized, reconciling FROM perminister_security_state WHERE singleton = true",
  );
  if (!result.rows[0]?.initialized || !result.rows[0].reconciling) {
    throw new Error("Security reconciliation is not active.");
  }
}

export async function currentSecuritySnapshot(record: AuthRecord): Promise<AuthRecord | null> {
  if (record.kind === "membership") return null;
  const database = securityDatabase();
  if (!database) throw new Error("Security database is unavailable.");
  const result = await database.query<{ fingerprint: string; encrypted_snapshot: string }>(
    "SELECT fingerprint, encrypted_snapshot FROM perminister_security_records WHERE record_key = $1",
    [recordKey(record)],
  );
  const row = result.rows[0];
  if (!row) return null;
  const snapshot = decryptSnapshot(recordKey(record), row.encrypted_snapshot);
  if (fingerprint(snapshot) !== row.fingerprint) throw new Error("Invalid security snapshot.");
  return snapshot;
}

export async function initializeSecurityRecords(
  records: AsyncIterable<AuthRecord>,
): Promise<void> {
  const database = securityDatabase();
  if (!database) throw new Error("Configure the independent security database first.");
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const state = await client.query<{ initialized: boolean }>(
      "SELECT initialized FROM perminister_security_state WHERE singleton = true FOR UPDATE",
    );
    if (!state.rows[0] || state.rows[0].initialized) {
      throw new Error("The security ledger is missing or already initialized.");
    }
    const existing = await client.query("SELECT 1 FROM perminister_security_records LIMIT 1");
    if (existing.rowCount) throw new Error("The security ledger contains existing records.");
    for await (const record of records) {
      if (record.kind !== "membership") await insertBaseline(client, record);
    }
    await client.query("UPDATE perminister_security_state SET initialized = true WHERE singleton = true");
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function insertBaseline(client: PoolClient, record: AuthRecord): Promise<void> {
  const result = await client.query(
    `INSERT INTO perminister_security_records (record_key, fingerprint, encrypted_snapshot) VALUES ($1, $2, $3)
     ON CONFLICT DO NOTHING`,
    [recordKey(record), fingerprint(record), encryptSnapshot(record)],
  );
  if (!result.rowCount) throw new Error("Duplicate security record in the baseline.");
}

export async function* securitySnapshots(): AsyncGenerator<AuthRecord> {
  const database = securityDatabase();
  if (!database || !(await securityLedgerInitialized())) throw new Error("Security ledger is unavailable.");
  // The caller holds the application mutation lock while replaying snapshots.
  let cursor = "";
  for (;;) {
    const result = await database.query<{
      record_key: string; fingerprint: string; encrypted_snapshot: string;
    }>(
      `SELECT record_key, fingerprint, encrypted_snapshot FROM perminister_security_records
       WHERE record_key > $1 ORDER BY record_key LIMIT 500`, [cursor],
    );
    if (!result.rows.length) return;
    for (const row of result.rows) {
      const record = decryptSnapshot(row.record_key, row.encrypted_snapshot);
      if (fingerprint(record) !== row.fingerprint) throw new Error("Invalid security snapshot.");
      yield record;
      cursor = row.record_key;
    }
  }
}

export async function setSecurityReconciliation(active: boolean): Promise<void> {
  const database = securityDatabase();
  if (!database || !(await securityLedgerInitialized())) throw new Error("Security ledger is unavailable.");
  await database.query("UPDATE perminister_security_state SET reconciling = $1 WHERE singleton = true", [active]);
}
