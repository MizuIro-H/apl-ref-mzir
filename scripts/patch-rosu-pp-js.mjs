/**
 * 将上游 MaxOhn/rosu-pp-js (v4.0.1) 适配到 MaxOhn/rosu-pp pp-update (2026 Q2 SR & PP Rework)。
 * 仅补齐新增的 osu!standard reading / reading_difficult_note_count / pp_reading 字段。
 */
import fs from 'node:fs'
import path from 'node:path'

const ROSU_PP_REV = '072ed255fa043aba495212c441030dc7a5e61469'

const targetDir = process.argv[2]
if (!targetDir) {
    console.error('Usage: node scripts/patch-rosu-pp-js.mjs <rosu-pp-js-dir>')
    process.exit(1)
}

function replaceExact(relPath, replacements) {
    const fullPath = path.join(targetDir, relPath)
    let text = fs.readFileSync(fullPath, 'utf8')
    for (const [label, target, replacement] of replacements) {
        if (!text.includes(target)) {
            throw new Error(`Patch target not found in ${relPath}: ${label}`)
        }
        text = text.replace(target, replacement)
    }
    fs.writeFileSync(fullPath, text, { encoding: 'utf8' })
    console.log(`Patched ${relPath}`)
}

replaceExact('Cargo.toml', [
    [
        'package version',
        'version = "4.0.1"',
        'version = "4.0.1-q2-2026"'
    ],
    [
        'rosu-pp git rev',
        'rosu-pp = { version = "4.0.1" }',
        `rosu-pp = { git = "https://github.com/MaxOhn/rosu-pp", rev = "${ROSU_PP_REV}" }`
    ]
])

replaceExact('src/attributes/difficulty.rs', [
    [
        'add reading_difficult_note_count struct field',
        '    #[wasm_bindgen(js_name = "speedNoteCount", readonly)]\n    pub speed_note_count: Option<f64>,',
        '    #[wasm_bindgen(js_name = "speedNoteCount", readonly)]\n    pub speed_note_count: Option<f64>,\n    /// The number of clickable objects weighted by reading difficulty.\n    ///\n    /// Only available for osu!.\n    #[wasm_bindgen(js_name = "readingDifficultNoteCount", readonly)]\n    pub reading_difficult_note_count: Option<f64>,'
    ],
    [
        'From<OsuDifficultyAttributes> destructuring (flashlight)',
        '            speed,\n            flashlight,\n            slider_factor,',
        '            speed,\n            flashlight,\n            reading,\n            slider_factor,'
    ],
    [
        'From<OsuDifficultyAttributes> destructuring (speed_note_count)',
        '            speed_note_count,\n            aim_difficult_strain_count,',
        '            speed_note_count,\n            reading_difficult_note_count,\n            aim_difficult_strain_count,'
    ],
    [
        'From<OsuDifficultyAttributes> Self fields (flashlight)',
        '            speed: Some(speed),\n            flashlight: Some(flashlight),\n            slider_factor: Some(slider_factor),',
        '            speed: Some(speed),\n            flashlight: Some(flashlight),\n            reading: Some(reading),\n            slider_factor: Some(slider_factor),'
    ],
    [
        'From<OsuDifficultyAttributes> Self fields (speed_note_count)',
        '            speed_note_count: Some(speed_note_count),\n            aim_difficult_strain_count: Some(aim_difficult_strain_count),',
        '            speed_note_count: Some(speed_note_count),\n            reading_difficult_note_count: Some(reading_difficult_note_count),\n            aim_difficult_strain_count: Some(aim_difficult_strain_count),'
    ],
    [
        'TryFrom destructuring',
        '            speed_note_count,\n            aim_difficult_strain_count,\n            speed_difficult_strain_count,\n            nested_score_per_object,\n            legacy_score_base_multiplier,\n            maximum_legacy_combo_score,\n            hp,',
        '            speed_note_count,\n            reading_difficult_note_count,\n            aim_difficult_strain_count,\n            speed_difficult_strain_count,\n            nested_score_per_object,\n            legacy_score_base_multiplier,\n            maximum_legacy_combo_score,\n            hp,'
    ],
    [
        'TryFrom Osu pattern',
        '                    Some(speed),\n                    Some(flashlight),\n                    Some(slider_factor),\n                    Some(aim_top_weighted_slider_factor),\n                    Some(speed_top_weighted_slider_factor),\n                    Some(speed_note_count),',
        '                    Some(speed),\n                    Some(flashlight),\n                    Some(reading),\n                    Some(slider_factor),\n                    Some(aim_top_weighted_slider_factor),\n                    Some(speed_top_weighted_slider_factor),\n                    Some(speed_note_count),\n                    Some(reading_difficult_note_count),'
    ],
    [
        'TryFrom Osu tuple',
        '                    speed,\n                    flashlight,\n                    slider_factor,\n                    aim_top_weighted_slider_factor,\n                    speed_top_weighted_slider_factor,\n                    speed_note_count,',
        '                    speed,\n                    flashlight,\n                    reading,\n                    slider_factor,\n                    aim_top_weighted_slider_factor,\n                    speed_top_weighted_slider_factor,\n                    speed_note_count,\n                    reading_difficult_note_count,'
    ],
    [
        'TryFrom Osu constructor',
        '                        speed,\n                        flashlight,\n                        slider_factor,\n                        aim_top_weighted_slider_factor,\n                        speed_top_weighted_slider_factor,\n                        speed_note_count,',
        '                        speed,\n                        flashlight,\n                        reading,\n                        slider_factor,\n                        aim_top_weighted_slider_factor,\n                        speed_top_weighted_slider_factor,\n                        speed_note_count,\n                        reading_difficult_note_count,'
    ]
])

replaceExact('src/attributes/performance.rs', [
    [
        'add pp_reading struct field',
        '    #[wasm_bindgen(js_name = "ppSpeed", readonly)]\n    pub pp_speed: Option<f64>,',
        '    #[wasm_bindgen(js_name = "ppSpeed", readonly)]\n    pub pp_speed: Option<f64>,\n    /// The reading portion of the final pp.\n    ///\n    /// Only available for osu!.\n    #[wasm_bindgen(js_name = "ppReading", readonly)]\n    pub pp_reading: Option<f64>,'
    ],
    [
        'From<PerformanceAttributes> Osu destructuring',
        '                pp_flashlight,\n                pp_speed,\n                effective_miss_count,',
        '                pp_flashlight,\n                pp_speed,\n                pp_reading,\n                effective_miss_count,'
    ],
    [
        'From<PerformanceAttributes> Osu Self fields',
        '                pp_flashlight: Some(pp_flashlight),\n                pp_speed: Some(pp_speed),\n                effective_miss_count: Some(effective_miss_count),',
        '                pp_flashlight: Some(pp_flashlight),\n                pp_speed: Some(pp_speed),\n                pp_reading: Some(pp_reading),\n                effective_miss_count: Some(effective_miss_count),'
    ]
])

replaceExact('src/strains.rs', [
    [
        'OsuStrains destructuring',
        '            Strains::Osu(OsuStrains {\n                aim,\n                aim_no_sliders,\n                speed,\n                flashlight,\n            }) => Self {',
        '            Strains::Osu(OsuStrains {\n                aim,\n                aim_no_sliders,\n                speed,\n                flashlight,\n                reading,\n            }) => Self {'
    ],
    [
        'OsuStrains Self fields',
        '                speed: Some(speed),\n                flashlight: Some(flashlight),\n                ..Self::default()',
        '                speed: Some(speed),\n                flashlight: Some(flashlight),\n                reading: Some(reading),\n                ..Self::default()'
    ]
])
