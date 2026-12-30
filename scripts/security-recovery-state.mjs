import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { createSecurityS3 } from "../src/lib/auth/storage/security-s3.mjs";
import {
  authorityObjectKey, equalFingerprint, isProtectedObject, SECURITY_MANIFEST_KEY,
  securityFingerprint, securityKeyCheck, validSecurityWriterId,
} from "../src/lib/auth/storage/security-state-format.mjs";

const env = process.env;
const args = new Set(process.argv.slice(2));
const required = (name) => {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}.`);
  return value;
};

async function main() {
  const backend = env.PERMINISTER_STORAGE_BACKEND?.trim().toLowerCase() || "spaces";
  if (backend !== "spaces" && backend !== "s3") throw new Error("An S3 primary store is required.");
  const spaces = backend === "spaces";
  const bucket = required(spaces ? "PERMINISTER_SPACES_BUCKET" : "PERMINISTER_S3_BUCKET");
  const region = spaces ? required("PERMINISTER_SPACES_REGION") : env.PERMINISTER_S3_REGION || "us-east-1";
  const endpoint = spaces ? `https://${region.toLowerCase()}.digitaloceanspaces.com` : required("PERMINISTER_S3_ENDPOINT");
  const primary = new S3Client({
    endpoint, region, forcePathStyle: spaces ? false : env.PERMINISTER_S3_FORCE_PATH_STYLE !== "false",
    credentials: {
      accessKeyId: required(spaces ? "PERMINISTER_SPACES_ACCESS_KEY" : "PERMINISTER_S3_ACCESS_KEY"),
      secretAccessKey: required(spaces ? "PERMINISTER_SPACES_SECRET_KEY" : "PERMINISTER_S3_SECRET_KEY"),
    },
  });
  const { authority, key } = createSecurityS3(env, bucket);
  const readPrimary = async (Key) => {
    try {
      const result = await primary.send(new GetObjectCommand({ Bucket: bucket, Key }));
      if (!result.Body) throw new Error("Primary object has no body.");
      return JSON.parse(await result.Body.transformToString());
    } catch (error) {
      if (error?.name === "NoSuchKey" || (error?.name === "NotFound" && error?.$metadata?.httpStatusCode === 404)) return null;
      throw error;
    }
  };

  async function probeConditionalWrites() {
    // A collision is impossible for normal records. A provider that ignores
    // conditional headers must never be used for protected writes.
    const probe = `perminister-recovery/probe/${randomUUID()}.json`;
    const first = await authority.compareAndSwap(probe, { step: 1 }, null);
    let rejectedCreate = false;
    let rejectedUpdate = false;
    try { await authority.compareAndSwap(probe, { step: 2 }, null); } catch (error) {
      rejectedCreate = error?.$metadata?.httpStatusCode === 412;
    }
    const second = await authority.compareAndSwap(probe, { step: 2 }, first);
    try { await authority.compareAndSwap(probe, { step: 3 }, first); } catch (error) {
      rejectedUpdate = error?.$metadata?.httpStatusCode === 412;
    }
    const stored = await authority.read(probe);
    if (!rejectedCreate || !rejectedUpdate || !second || stored?.value?.step !== 2) {
      throw new Error("Conditional writes are not safe on this provider. Do not enable protection.");
    }
    await probeIsolation(probe);
  }

  async function probeIsolation(recoveryProbe) {
    const denied = async (operation, cleanup) => {
      try { await operation(); }
      catch (error) {
        if (error?.$metadata?.httpStatusCode === 403) return;
        throw error;
      }
      if (cleanup) await cleanup();
      throw new Error("Recovery folder permissions are not isolated. Do not enable protection.");
    };
    const removePrimary = (Key) => primary.send(new DeleteObjectCommand({ Bucket: bucket, Key }));
    // All keys are random disposable probes. Never test permissions on real records.
    await denied(() => primary.send(new GetObjectCommand({ Bucket: bucket, Key: recoveryProbe })));
    const recoveryWriteProbe = `perminister-recovery/probe/${randomUUID()}.json`;
    await denied(() => primary.send(new PutObjectCommand({ Bucket: bucket, Key: recoveryWriteProbe, Body: "{}" })),
      () => removePrimary(recoveryWriteProbe));
    await denied(() => primary.send(new DeleteObjectCommand({ Bucket: bucket, Key: recoveryProbe })));
    const primaryProbe = `perminister-recovery-isolation-probe/${randomUUID()}.json`;
    await denied(() => authority.compareAndSwap(primaryProbe, {}, null), () => removePrimary(primaryProbe));
  }

  if (args.has("--probe")) {
    await probeConditionalWrites();
    console.log("Conditional write and folder isolation probes passed. Probe objects can be removed by an operator.");
    return;
  }

  if (args.has("--verify")) {
    const manifest = await authority.read(SECURITY_MANIFEST_KEY);
    if (manifest?.value?.version !== 1 || manifest.value.state !== "ready" || !validSecurityWriterId(manifest.value.writerId) ||
      !equalFingerprint(manifest.value.keyCheck ?? "", securityKeyCheck(key))) {
      throw new Error("The authority is not ready.");
    }
    let token, checked = 0, mismatches = 0;
    for (const authorityKey of await authority.listKeys("perminister-recovery/v1/records/")) {
        const record = await authority.read(authorityKey);
        const entry = record?.value;
        if (!entry || typeof entry.objectKey !== "string" || authorityObjectKey(key, entry.objectKey) !== authorityKey) {
          mismatches++; continue;
        }
        const value = await readPrimary(entry.objectKey);
        const digest = value === null ? null : securityFingerprint(key, entry.objectKey, value);
        if (entry.state !== "committed" || entry.digest !== digest) mismatches++;
        checked++;
    }
    token = undefined;
    do {
      const page = await primary.send(new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }));
      for (const item of page.Contents ?? []) {
        if (!item.Key || !isProtectedObject(item.Key)) continue;
        const record = await authority.read(authorityObjectKey(key, item.Key));
        if (!record || record.value?.objectKey !== item.Key) mismatches++;
      }
      if (page.IsTruncated && (!page.NextContinuationToken || page.NextContinuationToken === token)) throw new Error("Primary listing did not advance.");
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    console.log(`Checked ${checked} authority records; ${mismatches} mismatches require recovery.`);
    if (mismatches) process.exitCode = 1;
    return;
  }

  if (args.has("--reconcile-pending")) {
    if (!args.has("--confirm-primary-frozen")) throw new Error("Stop all writers before reconciliation.");
    const objectKey = required("PERMINISTER_RECOVERY_OBJECT_KEY");
    const authorityKey = authorityObjectKey(key, objectKey);
    const record = await authority.read(authorityKey);
    if (record?.value?.state !== "pending" || record.value.objectKey !== objectKey) throw new Error("No matching pending record.");
    const value = await readPrimary(objectKey);
    const digest = value === null ? null : securityFingerprint(key, objectKey, value);
    if (record.value.digest !== digest) throw new Error("Primary state does not match the pending change. Keep access blocked.");
    await authority.compareAndSwap(authorityKey, { ...record.value, state: "committed" }, record.etag);
    console.log("Pending change reconciled.");
    return;
  }

  if (args.has("--transfer-writer")) {
    if (!args.has("--confirm-primary-frozen")) throw new Error("Stop all writers before transferring ownership.");
    const next = required("PERMINISTER_SECURITY_WRITER_ID");
    const previous = required("PERMINISTER_SECURITY_PREVIOUS_WRITER_ID");
    const manifest = await authority.read(SECURITY_MANIFEST_KEY);
    if (!validSecurityWriterId(next) || next === previous || manifest?.value?.state !== "ready" ||
      manifest.value.writerId !== previous || !equalFingerprint(manifest.value.keyCheck ?? "", securityKeyCheck(key))) {
      throw new Error("Writer transfer does not match the current authority.");
    }
    await authority.compareAndSwap(SECURITY_MANIFEST_KEY, { ...manifest.value, writerId: next }, manifest.etag);
    console.log("Recovery writer ownership transferred. Start only the new writer.");
    return;
  }

  if (!args.has("--initialize") && !args.has("--resume-initialization")) {
    throw new Error("Choose --probe, --initialize or --resume-initialization.");
  }
  if (!args.has("--confirm-primary-frozen")) {
    throw new Error("Stop all writers and traffic before initialization, then pass --confirm-primary-frozen.");
  }
  const writerId = required("PERMINISTER_SECURITY_WRITER_ID");
  if (!validSecurityWriterId(writerId)) throw new Error("Use a unique lowercase UUID for the recovery writer.");
  await probeConditionalWrites();
  const check = securityKeyCheck(key);
  let manifest = await authority.read(SECURITY_MANIFEST_KEY);
  if (manifest?.value?.state === "ready") throw new Error("The authority is already initialized. Never reseed it from a backup.");
  if (manifest) {
    if (!args.has("--resume-initialization") || manifest.value?.state !== "initializing" ||
      manifest.value?.writerId !== writerId || !equalFingerprint(manifest.value?.keyCheck ?? "", check)) {
      throw new Error("An incompatible initialization already exists.");
    }
  } else {
    if (!args.has("--initialize")) throw new Error("No initialization to resume.");
    if ((await authority.listKeys("perminister-recovery/v1/records/")).length) {
      throw new Error("Recovery records already exist without a manifest. Never reseed an existing authority.");
    }
    const value = { version: 1, state: "initializing", keyCheck: check, writerId };
    const etag = await authority.compareAndSwap(SECURITY_MANIFEST_KEY, value, null);
    manifest = { value, etag };
  }

  let count = 0;
  let token;
  do {
    const page = await primary.send(new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }));
    for (const item of page.Contents ?? []) {
      if (!item.Key || !isProtectedObject(item.Key)) continue;
      const value = await readPrimary(item.Key);
      const digest = securityFingerprint(key, item.Key, value);
      const authorityKey = authorityObjectKey(key, item.Key);
      const previous = await authority.read(authorityKey);
      if (previous) {
        if (previous.value?.state !== "committed" || previous.value?.revision !== 1 ||
          !equalFingerprint(previous.value?.digest ?? "", digest)) {
          throw new Error("Initialization found a conflicting record. Keep traffic stopped.");
        }
      } else {
        await authority.compareAndSwap(authorityKey, { version: 1, objectKey: item.Key, revision: 1, state: "committed", digest }, null);
      }
      count++;
    }
    if (page.IsTruncated && (!page.NextContinuationToken || page.NextContinuationToken === token)) {
      throw new Error("Primary listing did not advance.");
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  await authority.compareAndSwap(SECURITY_MANIFEST_KEY, { version: 1, state: "ready", keyCheck: check, writerId }, manifest.etag);
  console.log(`Initialized ${count} protected objects. Verify recovery before reopening traffic.`);
}

main().catch(() => {
  // SDK errors can contain request details. Do not print credentials or object contents.
  console.error("Recovery state operation failed. Check configuration and the recovery runbook; keep writers stopped if initialization began.");
  process.exitCode = 1;
});
