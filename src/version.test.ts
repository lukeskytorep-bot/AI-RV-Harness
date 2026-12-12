import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import packageJson from "../package.json";
import packageLock from "../package-lock.json";
import tauriConfig from "../src-tauri/tauri.conf.json";
import { APP_VERSION } from "./version";

describe("application version", () => {
  it("keeps the UI, package metadata, installers and lockfiles aligned", () => {
    const cargoManifest = readFileSync("src-tauri/Cargo.toml", "utf8");
    const cargoLock = readFileSync("src-tauri/Cargo.lock", "utf8");

    expect(APP_VERSION).toBe("0.7.15");
    expect(packageJson.version).toBe(APP_VERSION);
    expect(packageLock.version).toBe(APP_VERSION);
    expect(packageLock.packages[""].version).toBe(APP_VERSION);
    expect(tauriConfig.version).toBe(APP_VERSION);
    expect(cargoManifest.split(/\r?\n\[/)[0]).toContain(`version = "${APP_VERSION}"`);
    expect(cargoLock).toMatch(new RegExp(`^name = "ai-rv-harness"\\r?\\nversion = "${APP_VERSION.replaceAll(".", "\\.")}"$`, "m"));
  });
});
