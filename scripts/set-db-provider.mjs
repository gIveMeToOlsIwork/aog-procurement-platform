// Flip the Prisma datasource provider between sqlite (dev) and postgresql
// (production). Prisma cannot read the provider from an env var — it must be a
// literal in schema.prisma — so deployment flips the line just before
// `prisma generate`. The Docker build runs `node scripts/set-db-provider.mjs
// postgresql`; nothing else in the schema changes (it was written to be
// portable: String fields instead of enums, no sqlite-only types).
//
// Usage: node scripts/set-db-provider.mjs <sqlite|postgresql>

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const target = process.argv[2];
if (target !== "sqlite" && target !== "postgresql") {
  console.error("Usage: node scripts/set-db-provider.mjs <sqlite|postgresql>");
  process.exit(1);
}

const schemaPath = fileURLToPath(new URL("../prisma/schema.prisma", import.meta.url));
const schema = readFileSync(schemaPath, "utf8");

// Anchor to the provider LINE inside the datasource block (lazy [^}]*? + \n\s*
// so a trailing comment elsewhere in the block can never be rewritten instead).
const providerLine = /(datasource\s+db\s*\{[^}]*?\n\s*provider\s*=\s*)"(sqlite|postgresql)"/;
const match = providerLine.exec(schema);

if (!match) {
  console.error("Could not find the datasource provider line in prisma/schema.prisma.");
  process.exit(1);
}

if (match[2] === target) {
  console.log(`prisma/schema.prisma datasource provider already ${target} — no change.`);
  process.exit(0);
}

writeFileSync(schemaPath, schema.replace(providerLine, `$1"${target}"`));
console.log(`prisma/schema.prisma datasource provider -> ${target}`);
