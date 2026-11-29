import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {describe, it } from "node:test";

// utils.js loads mods.json at import time, so provide it from disk in Node.
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, ...rest) => {
    const contents = await readFile(`src/renderer/${input}`, "utf8");
    return { json: async () => JSON.parse(contents) };
};

let handleModChange;
let formatModForInput;
let parsePlaylistMods;
try {
    ({ handleModChange, formatModForInput, parsePlaylistMods } = await import("../../src/renderer/modHandler.js"));
} finally {
    globalThis.fetch = originalFetch;
}

describe("handleModChange", () => {
    const testCases = [
        {input: [["NM"], 0], success: true, expected: { required_mods: [], allowed_mods: [] }, name: "returns empty for NM"},
        {input: [["DT[1.1]"], 0], success: true, expected: { required_mods: [{acronym: "DT", settings: {speed_change: 1.1}}], allowed_mods: [] }, name: "returns DT with rate change setting"},
        {input: [["ZZ"], 0], success: false, expected: { }, name: "fails on invalid mod"},
        {input: [["EZ"], 0], success: true, expected: { required_mods: [{acronym: "EZ"}], allowed_mods: [] }, name: "returns EZ with no settings"},
        {input: [["EZ", "DT"], 0], success: true, expected: { required_mods: [{acronym: "EZ"}, {acronym: "DT"}], allowed_mods: [] }, name: "returns EZDT with spaces"},
        {input: [["EZ+DT"], 0], success: true, expected: { required_mods: [{acronym: "EZ"}, {acronym: "DT"}], allowed_mods: [] }, name: "returns EZDT with \"+\" input"},
        {input: [["DA[1,2,3,4]+NF"], 0], success: true, expected: { required_mods: [{acronym: "DA", settings: {'circle_size': 1, 'drain_rate': 2, 'overall_difficulty': 3, 'approach_rate': 4}}, {acronym: "NF"}], allowed_mods: [] }, name: "DA works with other mods"},
        {input: [["HR+HD[1,2]"], 0], success: false, expected: { }, name: "fails on invalid settings"},
        {input: [["DA[1,2]+NF"], 3], success: true, expected: { required_mods: [{acronym: "DA", settings: {'drain_rate': 1, 'overall_difficulty':2, }}, {acronym: "NF"}], allowed_mods: [] }, name: "Mania DA works"},
        {input: [["DA[1,2,3]+NF"], 1], success: true, expected: { required_mods: [{acronym: "DA", settings: {'drain_rate': 1, 'overall_difficulty': 2, "scroll_speed": 3}}, {acronym: "NF"}], allowed_mods: [] }, name: "Taiko DA works"},
        {input: [["DA[1,2,3,4,1]+NF"], 2], success: true, expected: { required_mods: [{acronym: "DA", settings: {'circle_size':1, 'drain_rate': 2, 'overall_difficulty':3, 'approach_rate': 4, 'hard_rock_offsets': 1 }}, {acronym: "NF"}], allowed_mods: [] }, name: "CTB DA works"},

    ]
    for (const {input, expected, success, name } of testCases) {
        it(`${name}`, () => {
            let res = handleModChange(...input);
            assert.strictEqual(res.success, success);
            if (success) { // if we expect a return value too
                assert.deepStrictEqual(res.data, expected);
            }
        })
    }

    it("normalizes lowercase acronyms and excludes duplicates/incompatible mods from FM", () => {
        const res = handleModChange(["hd", "fm"], 0);
        assert.strictEqual(res.success, true);
        assert.deepStrictEqual(res.data.required_mods, [{ acronym: "HD" }]);
        const allowed = res.data.allowed_mods.map(m => m.acronym);
        assert.ok(allowed.length > 0);
        assert.ok(!allowed.includes("HD"));
    });

    it("supports spaced array settings and JSON object settings", () => {
        const spaced = handleModChange(["DA[4, 5, 8, 9]", "NF"], 0);
        assert.strictEqual(spaced.success, true);
        assert.deepStrictEqual(spaced.data.required_mods, [
            {
                acronym: "DA",
                settings: {
                    circle_size: 4,
                    drain_rate: 5,
                    overall_difficulty: 8,
                    approach_rate: 9
                }
            },
            { acronym: "NF" }
        ]);

        const sparse = handleModChange(['DT{"adjust_pitch":true}'], 0);
        assert.strictEqual(sparse.success, true);
        assert.deepStrictEqual(sparse.data.required_mods, [
            { acronym: "DT", settings: { adjust_pitch: true } }
        ]);

        const unknownKey = handleModChange(['DT{"nope":1}'], 0);
        assert.strictEqual(unknownKey.success, false);
    });

    it("formats mod settings for input and parses playlist modal fields", () => {
        assert.strictEqual(
            formatModForInput({ acronym: "DT", settings: { speed_change: 1.1 } }, 0),
            "DT[1.1]"
        );
        assert.strictEqual(
            formatModForInput({ acronym: "DT", settings: { adjust_pitch: true } }, 0),
            'DT{"adjust_pitch":true}'
        );
        assert.strictEqual(
            formatModForInput({
                acronym: "DA",
                settings: { circle_size: 4, drain_rate: 5, overall_difficulty: 8, approach_rate: 9 }
            }, 0),
            "DA[4,5,8,9]"
        );

        const parsed = parsePlaylistMods("DT[1.10] HD", "HR DT", 0);
        assert.strictEqual(parsed.success, true);
        assert.deepStrictEqual(parsed.data, {
            required_mods: [
                { acronym: "DT", settings: { speed_change: 1.1 } },
                { acronym: "HD" }
            ],
            allowed_mods: [{ acronym: "HR" }]
        });

        const invalid = parsePlaylistMods("DT[abc]", "", 0);
        assert.strictEqual(invalid.success, false);
    });
});
