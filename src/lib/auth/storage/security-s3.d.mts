import type { SecurityAuthority } from "./protected-objects";
import type { S3Client } from "@aws-sdk/client-s3";
export class SecurityS3Authority implements SecurityAuthority {
  constructor(client: S3Client, bucket: string);
  read(key: string): ReturnType<SecurityAuthority["read"]>;
  listKeys(prefix: string): Promise<string[]>;
  listEntries(prefix: string): Promise<{ key: string; etag?: string }[]>;
  compareAndSwap(key: string, value: unknown, etag: string | null): Promise<string>;
}
export function createSecurityS3(
  env: Readonly<Record<string, string | undefined>>, primaryBucket: string,
): { authority: SecurityAuthority; key: Buffer };
