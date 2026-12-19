// 使用基于 MaxOhn/rosu-pp@072ed25 (2026 Q2 SR & PP Rework) 编译的内嵌 WASM 绑定
const { Beatmap, Performance } = require('../../vendor/rosu-pp-js')

const MAX_BEATMAP_CACHE = 50
const beatmapCache = new Map()

/**
 * 拉取并缓存指定 beatmap_id 的 .osu 原始谱面内容。
 * @param {number} beatmapId 谱面 ID
 * @param {string} osuServer 目标服务器域名
 * @param {typeof fetch} fetchImpl 可注入的 fetch 实现（用于测试）
 * @returns {Promise<string|null>}
 */
async function fetchBeatmapContent(beatmapId, osuServer = 'osu.ppy.sh', fetchImpl = fetch) {
    const id = Number(beatmapId)
    if (!Number.isInteger(id) || id <= 0) return null
    const cacheKey = `${osuServer}:${id}`
    if (beatmapCache.has(cacheKey)) {
        return beatmapCache.get(cacheKey)
    }

    const res = await fetchImpl(`https://${osuServer}/osu/${id}`, {
        method: 'GET',
        headers: { Accept: 'text/plain' },
        signal: AbortSignal.timeout(5000)
    })
    if (!res.ok) return null
    const text = await res.text()
    if (!text || !text.includes('[HitObjects]')) return null

    if (beatmapCache.size >= MAX_BEATMAP_CACHE) {
        const oldestKey = beatmapCache.keys().next().value
        beatmapCache.delete(oldestKey)
    }
    beatmapCache.set(cacheKey, text)
    return text
}

/**
 * 将 osu! API v2 SoloScore 对象映射为 rosu-pp-js Performance 参数。
 * 对于 Failed 成绩（passed === false），始终按完整谱面计算（不截断谱面）；
 * 若存在未击打的剩余物件，则将剩余物件计入 misses，防止 rosu-pp 默认将其补全为 300。
 * @param {object} score 成绩对象
 * @param {number} mode 规则集 ID（0=osu, 1=taiko, 2=catch, 3=mania）
 * @param {object|null} [map] 已转换的 Beatmap 实例（可选，用于补全未打完的剩余物件）
 * @returns {object}
 */
function buildPerformanceArgs(score, mode, map = null) {
    const mods = Array.isArray(score.mods) ? score.mods : []
    const args = { lazer: true }
    if (mods.length > 0) args.mods = mods
    if (typeof score.max_combo === 'number') args.combo = score.max_combo

    const s = score.statistics && typeof score.statistics === 'object' ? score.statistics : null
    const maxStats = score.maximum_statistics && typeof score.maximum_statistics === 'object' ? score.maximum_statistics : null
    const hasNum = (keys) => s != null && keys.some(k => typeof s[k] === 'number')
    const hasLegacyKeys = s != null && ['count_300', 'count_100', 'count_50', 'count_miss'].some(k => typeof s[k] === 'number')

    if (mode === 0 && hasNum(['great', 'ok', 'meh', 'miss', 'count_300', 'count_100', 'count_50', 'count_miss'])) {
        args.n300 = s.great ?? s.count_300 ?? 0
        args.n100 = s.ok ?? s.count_100 ?? 0
        args.n50 = s.meh ?? s.count_50 ?? 0
        args.misses = s.miss ?? s.count_miss ?? 0
        // osu!web omits zero-valued Lazer statistics keys, while rosu-pp defaults
        // omitted slider counts to the beatmap maximum; explicitly pass 0 for Lazer scores.
        if (!hasLegacyKeys) {
            args.sliderEndHits = s.slider_tail_hit ?? 0
            args.largeTickHits = s.large_tick_hit ?? 0
            args.smallTickHits = s.small_tick_hit ?? 0
        }
        if (score.passed === false) {
            const totalObjects = map?.nObjects ?? (typeof maxStats?.great === 'number' ? maxStats.great : null)
            const played = args.n300 + args.n100 + args.n50 + args.misses
            if (totalObjects != null && played < totalObjects) {
                args.misses += totalObjects - played
            }
        }
    } else if (mode === 1 && hasNum(['great', 'ok', 'miss', 'count_300', 'count_100', 'count_miss'])) {
        args.n300 = s.great ?? s.count_300 ?? 0
        args.n100 = s.ok ?? s.count_100 ?? 0
        args.misses = s.miss ?? s.count_miss ?? 0
        if (score.passed === false) {
            const totalCircles = typeof maxStats?.great === 'number' ? maxStats.great : (map?.nCircles ?? null)
            const played = args.n300 + args.n100 + args.misses
            if (totalCircles != null && played < totalCircles) {
                args.misses += totalCircles - played
            }
        }
    } else if (mode === 2 && hasNum(['great', 'large_tick_hit', 'large_tick_miss', 'small_tick_hit', 'small_tick_miss', 'miss', 'count_300', 'count_100', 'count_50', 'count_katu', 'count_miss'])) {
        args.n300 = s.great ?? s.count_300 ?? 0
        args.n100 = s.large_tick_hit ?? s.count_100 ?? 0
        args.n50 = s.small_tick_hit ?? s.count_50 ?? 0
        args.nKatu = s.small_tick_miss ?? s.count_katu ?? 0
        // osu!catch counts missed fruits (miss) and missed droplets (large_tick_miss) together.
        args.misses = (s.miss ?? s.count_miss ?? 0) + (s.large_tick_miss ?? 0)
        if (score.passed === false && maxStats) {
            if (typeof maxStats.great === 'number') {
                const totalComboObjects = maxStats.great + (typeof maxStats.large_tick_hit === 'number' ? maxStats.large_tick_hit : 0)
                const played = args.n300 + args.n100 + args.misses
                if (played < totalComboObjects) {
                    args.misses += totalComboObjects - played
                }
            }
            if (typeof maxStats.small_tick_hit === 'number') {
                const playedTiny = args.n50 + args.nKatu
                if (playedTiny < maxStats.small_tick_hit) {
                    args.nKatu += maxStats.small_tick_hit - playedTiny
                }
            }
        }
    } else if (mode === 3 && hasNum(['perfect', 'great', 'good', 'ok', 'meh', 'miss', 'count_geki', 'count_300', 'count_katu', 'count_100', 'count_50', 'count_miss'])) {
        args.nGeki = s.perfect ?? s.count_geki ?? 0
        args.n300 = s.great ?? s.count_300 ?? 0
        args.nKatu = s.good ?? s.count_katu ?? 0
        args.n100 = s.ok ?? s.count_100 ?? 0
        args.n50 = s.meh ?? s.count_50 ?? 0
        args.misses = s.miss ?? s.count_miss ?? 0
        if (score.passed === false) {
            const totalObjects = map?.nObjects ?? (typeof maxStats?.perfect === 'number' ? maxStats.perfect : null)
            const played = args.nGeki + args.n300 + args.nKatu + args.n100 + args.n50 + args.misses
            if (totalObjects != null && played < totalObjects) {
                args.misses += totalObjects - played
            }
        }
    } else if (typeof score.accuracy === 'number' && Number.isFinite(score.accuracy)) {
        args.accuracy = score.accuracy <= 1 ? score.accuracy * 100 : score.accuracy
    }

    return args
}

/**
 * 基于 .osu 文本与成绩数据实时计算单局 Lazer PP（支持 Unranked / 自定义倍率 / DA）。
 * @param {string|Uint8Array} beatmapContent .osu 谱面文本
 * @param {object} score 单条成绩对象
 * @param {number} fallbackRulesetId 缺省规则集 ID
 * @returns {number|null}
 */
function calculateScorePP(beatmapContent, score, fallbackRulesetId = 0) {
    if (!beatmapContent || !score) return null
    const mode = Number.isInteger(score.ruleset_id) ? score.ruleset_id : fallbackRulesetId
    const mods = Array.isArray(score.mods) ? score.mods : []

    let map = null
    let perf = null
    let attrs = null
    try {
        map = new Beatmap(beatmapContent)
        if (map.isSuspicious()) return null
        if (map.mode !== mode) {
            map.convert(mode, mods.length > 0 ? mods : undefined)
        }
        const args = buildPerformanceArgs(score, mode, map)
        perf = new Performance(args)
        attrs = perf.calculate(map)
        return typeof attrs.pp === 'number' && Number.isFinite(attrs.pp) ? attrs.pp : null
    } catch {
        return null
    } finally {
        if (attrs) attrs.free()
        if (perf) perf.free()
        if (map) map.free()
    }
}

/**
 * 为多人房间成绩列表补齐缺失的本局 PP（服务端未返回 pp 时使用 rosu-pp-js 本地现算）。
 * @param {Array<object>} scoresList 成绩列表
 * @param {number|null} fallbackBeatmapId 缺省谱面 ID
 * @param {number} fallbackRulesetId 缺省规则集 ID
 * @param {string} osuServer 目标服务器域名
 * @param {typeof fetch} fetchImpl 可注入的 fetch 实现
 */
async function enrichScoresWithPP(scoresList, fallbackBeatmapId = null, fallbackRulesetId = 0, osuServer = 'osu.ppy.sh', fetchImpl = fetch) {
    if (!Array.isArray(scoresList) || scoresList.length === 0) return scoresList

    const contentByBeatmap = new Map()
    for (const score of scoresList) {
        if (typeof score?.pp === 'number' && Number.isFinite(score.pp)) continue
        const beatmapId = score?.beatmap_id ?? fallbackBeatmapId
        if (!beatmapId) continue

        if (!contentByBeatmap.has(beatmapId)) {
            try {
                contentByBeatmap.set(beatmapId, await fetchBeatmapContent(beatmapId, osuServer, fetchImpl))
            } catch {
                contentByBeatmap.set(beatmapId, null)
            }
        }
        const content = contentByBeatmap.get(beatmapId)
        if (!content) continue

        const calculated = calculateScorePP(content, score, fallbackRulesetId)
        if (calculated != null) {
            score.pp = calculated
            score.pp_calculated = true
        }
    }
    return scoresList
}

function clearBeatmapCache() {
    beatmapCache.clear()
}

module.exports = {
    fetchBeatmapContent,
    buildPerformanceArgs,
    calculateScorePP,
    enrichScoresWithPP,
    clearBeatmapCache
}
