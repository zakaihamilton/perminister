import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildOpenApiSpec } from "../src/lib/openapi/spec.ts";

const outputPath = resolve(import.meta.dirname, "..", "openapi.json");
const document = buildOpenApiSpec();
writeFileSync(outputPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
console.log(`Wrote ${outputPath}`);
