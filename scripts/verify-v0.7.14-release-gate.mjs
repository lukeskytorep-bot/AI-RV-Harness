#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8").replaceAll("\r\n", "\n");
const exists = (rel) => fs.existsSync(path.join(root, rel));
const failures = [];
const packageManifest = JSON.parse(read("package.json"));
const packageLock = JSON.parse(read("package-lock.json"));
const tauriConfig = JSON.parse(read("src-tauri/tauri.conf.json"));
const appVersion = packageManifest.version;
const requireFile = (rel) => {
  if (!exists(rel)) failures.push(`missing required file: ${rel}`);
};
const requireContains = (rel, marker, label = marker) => {
  requireFile(rel);
  if (exists(rel) && !read(rel).includes(marker)) failures.push(`${rel} missing release-gate marker: ${label}`);
};

if (typeof appVersion !== "string" || !/^\d+\.\d+\.\d+$/.test(appVersion)) failures.push("package.json has an invalid application version");
if (packageLock.version !== appVersion || packageLock.packages?.[""]?.version !== appVersion) failures.push("package-lock.json version is not aligned");
if (tauriConfig.version !== appVersion) failures.push("Tauri version is not aligned");
requireContains("src/version.ts", `APP_VERSION = "${appVersion}"`, "frontend application version");
requireContains("src-tauri/Cargo.toml", `version = "${appVersion}"`, "Cargo package version");
requireContains("src-tauri/Cargo.lock", `name = "ai-rv-harness"\nversion = "${appVersion}"`, "Cargo lock package version");

const migrationsDir = path.join(root, "src-tauri/migrations");
const migrationNames = fs.readdirSync(migrationsDir)
  .filter((name) => /^\d{3}_.+\.sql$/.test(name))
  .sort();
if (migrationNames.length !== 53) failures.push(`expected 53 migrations, found ${migrationNames.length}`);
if (migrationNames[0] !== "001_initial.sql") failures.push(`unexpected first migration: ${migrationNames[0] ?? "<none>"}`);
if (migrationNames.at(-1) !== "053_dreaming_v2_fix1_contracts.sql") failures.push(`unexpected last migration: ${migrationNames.at(-1) ?? "<none>"}`);
for (let index = 0; index < migrationNames.length; index += 1) {
  const expected = String(index + 1).padStart(3, "0");
  if (!migrationNames[index].startsWith(`${expected}_`)) failures.push(`migration registry is not contiguous at ${expected}: ${migrationNames[index]}`);
}
requireContains("src-tauri/src/migrations.rs", "assert_eq!(CURRENT_MIGRATION_VERSION, 53);", "CURRENT_MIGRATION_VERSION = 53 test");

// Step 3/4 telepathic exchange and training invariants.
requireContains("src/telepathicExchange/packets.ts", "buildMissingResponseRevealPrompt", "NO_SUBMISSION Reveal prompt");
requireContains("src/storage/sqlite/telepathicExchangeRepository.ts", "row.reflection_text !== null", "empty reflection survives SQLite round-trip");
const expiryGuard = "run_lease_expires_at IS NOT NULL AND run_lease_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')";
requireContains("src/storage/databaseWriteOperations.ts", expiryGuard, "telepathic lease expiry guard in TS registry");
requireContains("src-tauri/src/database.rs", expiryGuard, "telepathic lease expiry guard in Rust registry");
requireFile("src/telepathicExchange/trainingPreflight.ts");
requireFile("src/telepathicExchange/conversationPreflight.ts");
requireContains("src/features/conversations/TelepathicTrainingPanel.tsx", 'protocolVersion:"fixed_lead_v1"', "Training fixed lead protocol");
requireContains("src/features/conversations/TelepathicExchangePanel.tsx", 'protocolVersion:"fixed_lead_v1"', "Conversation fixed lead protocol");
requireContains("src/telepathicExchange/providerGateway.ts", "preflightTelepathicPacket", "actual packet capacity validation");
requireContains("src/telepathicExchange/providerGateway.ts", "viewerResponseCompletion", "semantic output validation");
requireContains("src/storage/sqlite/telepathicExchangeRepository.ts", "restoreTelepathicRuntime", "durable fixed lead extensions");
requireContains("src/telepathicExchange/fixedLeadRuntime.ts", "cycle <= 3", "bounded guidance cycles");
for (const rel of ["src/telepathicExchange/fixedLeadEngine.test.ts", "src/storage/telepathicFixedLead.sqlite.test.ts", "src/components/TelepathicUx.dom.test.tsx"]) requireFile(rel);

// Step 5 metadata and post-Reveal recovery invariants.
requireFile("src-tauri/migrations/030_chat_message_attachment_metadata.sql");
requireFile("src-tauri/migrations/031_post_reveal_review_lease.sql");
requireContains("src/storage/databaseNative.ts", "database_execute_post_reveal_review_fenced_write_batch", "post-Reveal fenced native write");
requireContains("src-tauri/src/database.rs", "database_execute_post_reveal_review_fenced_write_batch", "post-Reveal fenced Rust write");
requireContains("src/sessions/postRevealRecovery.ts", "requiresDecision", "uncertain post-Reveal operator decision");

// Step 6 release evidence must remain explicit and separate from the released v0.7.13 record.
requireFile("docs/architecture/FINAL_RUNTIME_SMOKE_v0.7.14_PL.md");
requireContains("docs/architecture/FINAL_RUNTIME_SMOKE_v0.7.14_PL.md", "schema 31", "schema 31 runtime smoke");
requireContains("docs/architecture/FINAL_RUNTIME_SMOKE_v0.7.14_PL.md", "Telepathic Conversation", "Telepathic Conversation runtime smoke");
requireContains("docs/architecture/FINAL_RUNTIME_SMOKE_v0.7.14_PL.md", "Telepathic Training", "Telepathic Training runtime smoke");
requireContains("docs/architecture/FINAL_RUNTIME_SMOKE_v0.7.14_PL.md", "Post-Reveal", "post-Reveal recovery runtime smoke");
requireFile("docs/reports/STEP6_V0714_FINAL_RELEASE_GATE_PL.md");

if (failures.length) {
  console.error(`v${appVersion} release gate failed:\n` + failures.map((item) => `- ${item}`).join("\n"));
  process.exit(1);
}
console.log(`v${appVersion} release-gate structure verification passed: aligned manifests, schema 53, Steps 1-5 safety markers and Step 6 runtime evidence are present.`);
