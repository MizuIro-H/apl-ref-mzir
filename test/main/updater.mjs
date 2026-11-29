import assert from "node:assert/strict";
import { describe, it } from "node:test";
import updater from "../../src/main/updater.js";

const { parseVersion, compareVersions, isSafeReleaseUrl, checkForUpdates } = updater;

describe("startup update checker", () => {
    it("parses and compares SemVer + mzir revision versions accurately", () => {
        assert.deepStrictEqual(parseVersion("v0.8.0-mzir-3"), { major: 0, minor: 8, patch: 0, mzirRev: 3 });
        assert.deepStrictEqual(parseVersion("0.8.0-mzir"), { major: 0, minor: 8, patch: 0, mzirRev: 1 });
        assert.deepStrictEqual(parseVersion("0.8.0"), { major: 0, minor: 8, patch: 0, mzirRev: 0 });
        assert.strictEqual(parseVersion("invalid"), null);

        assert.strictEqual(compareVersions("v0.8.0-mzir-4", "0.8.0-mzir-3"), 1);
        assert.strictEqual(compareVersions("v0.8.0-mzir-10", "0.8.0-mzir-9"), 1);
        assert.strictEqual(compareVersions("v0.8.0-mzir-2", "0.8.0-mzir"), 1);
        assert.strictEqual(compareVersions("0.8.1", "0.8.0-mzir-9"), 1);
        assert.strictEqual(compareVersions("v0.8.0-mzir-3", "0.8.0-mzir-3"), 0);
        assert.strictEqual(compareVersions("v0.8.0-mzir-2", "0.8.0-mzir-3"), -1);
    });

    it("accepts only trusted fork release URLs", () => {
        assert.strictEqual(isSafeReleaseUrl("https://github.com/MizuIro-H/apl-ref-mzir/releases/tag/v0.8.0-mzir-4"), true);
        assert.strictEqual(isSafeReleaseUrl("https://evil.example.com/releases/tag/v1.0.0"), false);
        assert.strictEqual(isSafeReleaseUrl("javascript:alert(1)"), false);
    });

    it("detects newer releases and stays silent on up-to-date, draft, or network failures", async () => {
        const newer = await checkForUpdates("0.8.0-mzir-3", {
            fetchImpl: async () => ({
                ok: true,
                json: async () => ({
                    tag_name: "v0.8.0-mzir-4",
                    name: "v0.8.0-mzir-4 (Personal Bugfix Build)",
                    html_url: "https://github.com/MizuIro-H/apl-ref-mzir/releases/tag/v0.8.0-mzir-4",
                    draft: false
                })
            })
        });
        assert.strictEqual(newer.hasUpdate, true);
        assert.strictEqual(newer.latestVersion, "v0.8.0-mzir-4");

        const same = await checkForUpdates("0.8.0-mzir-4", {
            fetchImpl: async () => ({
                ok: true,
                json: async () => ({
                    tag_name: "v0.8.0-mzir-4",
                    html_url: "https://github.com/MizuIro-H/apl-ref-mzir/releases/tag/v0.8.0-mzir-4",
                    draft: false
                })
            })
        });
        assert.strictEqual(same.hasUpdate, false);

        const draft = await checkForUpdates("0.8.0-mzir-3", {
            fetchImpl: async () => ({
                ok: true,
                json: async () => ({
                    tag_name: "v0.8.0-mzir-9",
                    html_url: "https://github.com/MizuIro-H/apl-ref-mzir/releases/tag/v0.8.0-mzir-9",
                    draft: true
                })
            })
        });
        assert.strictEqual(draft.hasUpdate, false);

        const failed = await checkForUpdates("0.8.0-mzir-3", {
            fetchImpl: async () => { throw new Error("network down"); }
        });
        assert.strictEqual(failed.hasUpdate, false);
        assert.ok(failed.error.includes("network down"));
    });
});
