import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
    calculateScorePP,
    enrichScoresWithPP,
    clearBeatmapCache
} = require("../../src/main/pp.js");

const SAMPLE_OSU_MAP = `osu file format v14

[General]
AudioFilename: audio.mp3
AudioLeadIn: 0
PreviewTime: -1
Countdown: 0
SampleSet: Normal
StackLeniency: 0.7
Mode: 0
LetterboxInBreaks: 0
WidescreenStoryboard: 0

[Metadata]
Title: Test Map
Artist: Test Artist
Creator: Tester
Version: Hard

[Difficulty]
HPDrainRate:5
CircleSize:4
OverallDifficulty:7
ApproachRate:8
SliderMultiplier:1.8
SliderTickRate:1

[TimingPoints]
0,333.333333333333,4,1,0,100,1,0

[HitObjects]
64,64,1000,1,0,0:0:0:0:
192,128,1333,1,0,0:0:0:0:
320,64,1666,1,0,0:0:0:0:
448,192,2000,1,0,0:0:0:0:
128,256,2333,2,0,L|384:256,1,180
384,128,3000,1,0,0:0:0:0:
256,192,3333,1,0,0:0:0:0:
128,128,3666,1,0,0:0:0:0:
448,320,4000,1,0,0:0:0:0:
64,320,4333,1,0,0:0:0:0:
256,64,4666,1,0,0:0:0:0:
384,320,5000,1,0,0:0:0:0:
192,256,5333,1,0,0:0:0:0:
320,192,5666,1,0,0:0:0:0:
256,192,6000,12,0,7500,0:0:0:0:
`;

const SAMPLE_MANIA_MAP = `osu file format v14

[General]
AudioFilename: audio.mp3
Mode: 3

[Metadata]
Title: Test Mania
Artist: Test Artist
Creator: Tester
Version: 4K

[Difficulty]
HPDrainRate:6
CircleSize:4
OverallDifficulty:8
ApproachRate:8
SliderMultiplier:1.4
SliderTickRate:1

[TimingPoints]
0,333.333333333333,4,1,0,100,1,0

[HitObjects]
64,192,1000,1,0,0:0:0:0:
192,192,1166,1,0,0:0:0:0:
320,192,1333,1,0,0:0:0:0:
448,192,1500,1,0,0:0:0:0:
64,192,1666,1,0,0:0:0:0:
192,192,1833,1,0,0:0:0:0:
320,192,2000,1,0,0:0:0:0:
448,192,2166,1,0,0:0:0:0:
64,192,2333,128,0,2666:0:0:0:0:
448,192,2500,128,0,2833:0:0:0:0:
`;

describe("rosu-pp-js local Lazer PP calculation", () => {
    it("calculates PP for unranked scores, custom DT[1.10], and DA settings", () => {
        const baseScore = {
            ruleset_id: 0,
            max_combo: 16,
            passed: true,
            mods: [],
            statistics: { great: 14, ok: 1, meh: 0, miss: 0, slider_tail_hit: 1, large_tick_hit: 0 }
        };
        const nmPP = calculateScorePP(SAMPLE_OSU_MAP, baseScore, 0);
        const dt110PP = calculateScorePP(SAMPLE_OSU_MAP, {
            ...baseScore,
            mods: [{ acronym: "DT", settings: { speed_change: 1.1 } }]
        }, 0);
        const dt150PP = calculateScorePP(SAMPLE_OSU_MAP, {
            ...baseScore,
            mods: [{ acronym: "DT" }]
        }, 0);
        const daPP = calculateScorePP(SAMPLE_OSU_MAP, {
            ...baseScore,
            mods: [{ acronym: "DA", settings: { circle_size: 6, approach_rate: 10, overall_difficulty: 10 } }]
        }, 0);

        assert.ok(nmPP > 0);
        assert.ok(dt110PP > nmPP, `Expected DT[1.10] (${dt110PP}) > NM (${nmPP})`);
        assert.ok(dt150PP > dt110PP, `Expected DT[1.5] (${dt150PP}) > DT[1.10] (${dt110PP})`);
        assert.ok(daPP > nmPP, `Expected harder DA (${daPP}) > NM (${nmPP})`);

        // Omitted slider_tail_hit (serialized as absent by osu!web when 0) must not get full slider-end credit
        const zeroSliderEndPP = calculateScorePP(SAMPLE_OSU_MAP, {
            ruleset_id: 0,
            max_combo: 16,
            passed: true,
            mods: [],
            statistics: { great: 14, ok: 1, meh: 0, miss: 0 }
        }, 0);
        assert.ok(zeroSliderEndPP < nmPP, `Expected 0 slider tails (${zeroSliderEndPP}) < hit slider tail (${nmPP})`);
    });

    it("supports converts (taiko/catch), mania, fail plays, and accuracy fallback", () => {
        const taikoPP = calculateScorePP(SAMPLE_OSU_MAP, {
            ruleset_id: 1,
            max_combo: 10,
            passed: true,
            mods: [],
            statistics: { great: 12, ok: 2, miss: 1 }
        }, 1);
        const catchNoDropMissPP = calculateScorePP(SAMPLE_OSU_MAP, {
            ruleset_id: 2,
            max_combo: 12,
            passed: true,
            mods: [],
            statistics: { great: 13, large_tick_hit: 2, small_tick_hit: 2, small_tick_miss: 0, miss: 0 }
        }, 2);
        const catchWithDropMissPP = calculateScorePP(SAMPLE_OSU_MAP, {
            ruleset_id: 2,
            max_combo: 12,
            passed: true,
            mods: [],
            statistics: { great: 13, large_tick_hit: 1, large_tick_miss: 1, small_tick_hit: 2, small_tick_miss: 0, miss: 0 }
        }, 2);
        const maniaPP = calculateScorePP(SAMPLE_MANIA_MAP, {
            ruleset_id: 3,
            passed: true,
            mods: [{ acronym: "DT", settings: { speed_change: 1.2 } }],
            statistics: { perfect: 8, great: 2, good: 0, ok: 0, meh: 0, miss: 0 }
        }, 3);
        const fullPassPP = calculateScorePP(SAMPLE_OSU_MAP, {
            ruleset_id: 0,
            max_combo: 5,
            passed: true,
            mods: [],
            statistics: { great: 10, ok: 2, meh: 1, miss: 2, slider_tail_hit: 1, large_tick_hit: 0 }
        }, 0);
        // Multiplayer fail play that played through the whole map must get identical full-map PP (no truncation)
        const failFullPlayedPP = calculateScorePP(SAMPLE_OSU_MAP, {
            ruleset_id: 0,
            max_combo: 5,
            passed: false,
            mods: [],
            statistics: { great: 10, ok: 2, meh: 1, miss: 2, slider_tail_hit: 1, large_tick_hit: 0 }
        }, 0);
        // Fail play that quit mid-map (8/15 objects played) must treat the remaining 7 unplayed objects as misses on the full map
        const failQuitEarlyPP = calculateScorePP(SAMPLE_OSU_MAP, {
            ruleset_id: 0,
            max_combo: 5,
            passed: false,
            mods: [],
            statistics: { great: 5, ok: 1, meh: 0, miss: 2, slider_tail_hit: 1, large_tick_hit: 0 }
        }, 0);
        const expectedFullMapWithUnplayedMissesPP = calculateScorePP(SAMPLE_OSU_MAP, {
            ruleset_id: 0,
            max_combo: 5,
            passed: true,
            mods: [],
            statistics: { great: 5, ok: 1, meh: 0, miss: 9, slider_tail_hit: 1, large_tick_hit: 0 }
        }, 0);
        const accFallbackPP = calculateScorePP(SAMPLE_OSU_MAP, {
            ruleset_id: 0,
            max_combo: 16,
            accuracy: 0.985,
            mods: []
        }, 0);

        assert.ok(taikoPP > 0);
        assert.ok(catchNoDropMissPP > 0);
        assert.ok(catchWithDropMissPP < catchNoDropMissPP, `Expected large_tick_miss penalty (${catchWithDropMissPP}) < no miss (${catchNoDropMissPP})`);
        assert.ok(maniaPP > 0);
        assert.strictEqual(failFullPlayedPP, fullPassPP, "Failed score played to end should match full-map PP");
        assert.strictEqual(
            failQuitEarlyPP,
            expectedFullMapWithUnplayedMissesPP,
            "Failed score quit early should count unplayed objects as misses on the full map"
        );
        assert.ok(failQuitEarlyPP < fullPassPP);
        assert.ok(accFallbackPP > 0);
    });

    it("enrichScoresWithPP preserves server PP and caches .osu downloads for unranked/null scores", async () => {
        clearBeatmapCache();
        let fetchCount = 0;
        const fakeFetch = async () => {
            fetchCount += 1;
            return { ok: true, text: async () => SAMPLE_OSU_MAP };
        };

        const scores = [
            {
                user_id: 10,
                beatmap_id: 999001,
                ruleset_id: 0,
                pp: 321.5,
                mods: [],
                statistics: { great: 15, ok: 0, meh: 0, miss: 0 }
            },
            {
                user_id: 20,
                beatmap_id: 999001,
                ruleset_id: 0,
                pp: null,
                max_combo: 16,
                mods: [{ acronym: "DT", settings: { speed_change: 1.1 } }],
                statistics: { great: 14, ok: 1, meh: 0, miss: 0, slider_tail_hit: 1 }
            },
            {
                user_id: 30,
                ruleset_id: 0,
                pp: null,
                max_combo: 10,
                mods: [],
                statistics: { great: 12, ok: 2, meh: 0, miss: 1 }
            }
        ];

        await enrichScoresWithPP(scores, 999001, 0, "osu.ppy.sh", fakeFetch);
        assert.strictEqual(fetchCount, 1);
        assert.strictEqual(scores[0].pp, 321.5);
        assert.strictEqual(scores[0].pp_calculated, undefined);
        assert.ok(scores[1].pp > 0 && scores[1].pp_calculated === true);
        assert.ok(scores[2].pp > 0 && scores[2].pp_calculated === true);
    });
});
