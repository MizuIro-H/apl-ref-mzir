import { getChatPrefs, setChatPrefs } from "./utils.js";
import {
    getAllModPresets,
    saveModPresets,
    resetModPresets,
    resolvePresetForMode,
    importModPresetsJson
} from "./presets.js";

export const APP_SETTINGS_STORAGE_KEY = "apl_ref_app_settings_v1";

const VALID_LANGUAGES = new Set(["en", "zh-CN"]);
const VALID_TIMER_MODES = new Set(["legacy", "native"]);
const VALID_PRESET_COLORS = new Set(["red", "blue", "neutral"]);
const VALID_MATCH_TYPES = new Set(["head_to_head", "team_versus"]);

/**
 * 默认比赛倒计时说明预设
 */
export const DEFAULT_TIMER_REASON_PRESETS = Object.freeze([
    { id: "default-red-ban", label: "Red Ban", color: "red" },
    { id: "default-blue-ban", label: "Blue Ban", color: "blue" },
    { id: "default-red-pick", label: "Red Pick", color: "red" },
    { id: "default-blue-pick", label: "Blue Pick", color: "blue" },
    { id: "default-red-timeout", label: "Red Timeout", color: "red" },
    { id: "default-blue-timeout", label: "Blue Timeout", color: "blue" },
    { id: "default-ready-phase", label: "Ready Phase", color: "neutral" }
]);

export const DEFAULT_ROOM_DEFAULTS = Object.freeze({
    rulesetId: 0,
    beatmapId: 23046,
    matchType: "head_to_head",
    unlimited: true,
    maxParticipants: 8,
    roomName: ""
});

export function getDefaultTimerReasonPresets() {
    return DEFAULT_TIMER_REASON_PRESETS.map(p => ({ ...p }));
}

function normalizeTimerReasonPresets(list, fallbackToDefaults = true) {
    if (!Array.isArray(list)) {
        return fallbackToDefaults ? getDefaultTimerReasonPresets() : [];
    }
    const out = [];
    const usedIds = new Set();
    for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!item || typeof item !== "object") continue;
        const label = typeof item.label === "string" ? item.label.trim() : "";
        if (!label) continue;
        const color = VALID_PRESET_COLORS.has(item.color) ? item.color : "neutral";
        let id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : `timer-preset-${i}`;
        if (usedIds.has(id)) id = `${id}-${i}`;
        usedIds.add(id);
        out.push({ id, label, color });
    }
    return out;
}

function normalizeRoomDefaults(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const rulesetNum = Number(src.rulesetId);
    const rulesetId = Number.isInteger(rulesetNum) && rulesetNum >= 0 && rulesetNum <= 3
        ? rulesetNum
        : DEFAULT_ROOM_DEFAULTS.rulesetId;
    const beatmapNum = Number(src.beatmapId);
    const beatmapId = Number.isSafeInteger(beatmapNum) && beatmapNum > 0
        ? beatmapNum
        : DEFAULT_ROOM_DEFAULTS.beatmapId;
    const matchType = VALID_MATCH_TYPES.has(src.matchType)
        ? src.matchType
        : DEFAULT_ROOM_DEFAULTS.matchType;
    const unlimited = src.unlimited !== undefined ? Boolean(src.unlimited) : DEFAULT_ROOM_DEFAULTS.unlimited;
    const maxNum = Number(src.maxParticipants);
    const maxParticipants = Number.isInteger(maxNum) && maxNum >= 2 && maxNum <= 16
        ? maxNum
        : DEFAULT_ROOM_DEFAULTS.maxParticipants;
    const roomName = typeof src.roomName === "string" ? src.roomName.trim() : DEFAULT_ROOM_DEFAULTS.roomName;
    return { rulesetId, beatmapId, matchType, unlimited, maxParticipants, roomName };
}

function normalizeStoredAppSettings(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const language = VALID_LANGUAGES.has(src.language) ? src.language : "en";
    const timerSrc = src.timer && typeof src.timer === "object" ? src.timer : {};
    const mode = VALID_TIMER_MODES.has(timerSrc.mode) ? timerSrc.mode : "native";
    const autoCancelOnStart = timerSrc.autoCancelOnStart !== false;
    const reasonPresets = Array.isArray(timerSrc.reasonPresets)
        ? normalizeTimerReasonPresets(timerSrc.reasonPresets, false)
        : getDefaultTimerReasonPresets();

    return {
        language,
        timer: {
            mode,
            autoCancelOnStart,
            reasonPresets
        },
        roomDefaults: normalizeRoomDefaults(src.roomDefaults)
    };
}

/**
 * 读取当前全部全局设置（自动聚合语言、聊天偏好、计时器、Mod 预设与建房默认项）
 */
export function getAppSettings() {
    let parsed = null;
    try {
        const raw = localStorage.getItem(APP_SETTINGS_STORAGE_KEY);
        if (raw) parsed = JSON.parse(raw);
    } catch {
        parsed = null;
    }
    const stored = normalizeStoredAppSettings(parsed);
    return {
        language: stored.language,
        chat: getChatPrefs(),
        timer: stored.timer,
        modPresets: getAllModPresets(),
        roomDefaults: stored.roomDefaults
    };
}

function writeStoredAppSettings(stored) {
    const normalized = normalizeStoredAppSettings(stored);
    try {
        localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
        // 忽略本地存储不可用时的异常
    }
    return normalized;
}

export function updateLanguage(language) {
    const current = getAppSettings();
    writeStoredAppSettings({
        language: VALID_LANGUAGES.has(language) ? language : "en",
        timer: current.timer,
        roomDefaults: current.roomDefaults
    });
    return getAppSettings();
}

export function updateTimerSettings(partial) {
    const current = getAppSettings();
    const nextTimer = {
        ...current.timer,
        ...(partial && typeof partial === "object" ? partial : {})
    };
    writeStoredAppSettings({
        language: current.language,
        timer: nextTimer,
        roomDefaults: current.roomDefaults
    });
    return getAppSettings();
}

export function updateRoomDefaults(partial) {
    const current = getAppSettings();
    const nextDefaults = normalizeRoomDefaults({
        ...current.roomDefaults,
        ...(partial && typeof partial === "object" ? partial : {})
    });
    writeStoredAppSettings({
        language: current.language,
        timer: current.timer,
        roomDefaults: nextDefaults
    });
    return getAppSettings();
}

export function addTimerReasonPreset({ label, color = "neutral" }) {
    const trimmed = String(label ?? "").trim();
    if (!trimmed) {
        return { success: false, error: "Preset label is required." };
    }
    const normalizedColor = VALID_PRESET_COLORS.has(color) ? color : "neutral";
    const current = getAppSettings();
    const entry = {
        id: `timer-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        label: trimmed,
        color: normalizedColor
    };
    updateTimerSettings({
        reasonPresets: [...current.timer.reasonPresets, entry]
    });
    return { success: true, data: entry };
}

export function updateTimerReasonPreset(id, { label, color } = {}) {
    const current = getAppSettings();
    let updated = null;
    const nextList = current.timer.reasonPresets.map(item => {
        if (item.id !== id) return item;
        const nextLabel = label !== undefined ? String(label).trim() : item.label;
        if (!nextLabel) return item;
        const nextColor = color !== undefined && VALID_PRESET_COLORS.has(color) ? color : item.color;
        updated = { ...item, label: nextLabel, color: nextColor };
        return updated;
    });
    if (!updated) {
        return { success: false, error: "Preset not found or label is empty." };
    }
    updateTimerSettings({ reasonPresets: nextList });
    return { success: true, data: updated };
}

export function removeTimerReasonPreset(id) {
    const current = getAppSettings();
    const nextList = current.timer.reasonPresets.filter(item => item.id !== id);
    if (nextList.length === current.timer.reasonPresets.length) return false;
    updateTimerSettings({ reasonPresets: nextList });
    return true;
}

export function resetTimerReasonPresets() {
    updateTimerSettings({ reasonPresets: getDefaultTimerReasonPresets() });
    return getAppSettings().timer.reasonPresets;
}

/**
 * 将全部全局设置重置为默认值（含 Chat、Timer、Mod Presets、Room Defaults）
 */
export function resetAllAppSettings() {
    setChatPrefs({ showTimestamps: true, useUTC: false, autoScroll: true });
    resetModPresets();
    writeStoredAppSettings({
        language: "en",
        timer: {
            mode: "native",
            autoCancelOnStart: true,
            reasonPresets: getDefaultTimerReasonPresets()
        },
        roomDefaults: { ...DEFAULT_ROOM_DEFAULTS }
    });
    return getAppSettings();
}

/**
 * 导出完整应用配置为格式化 JSON（UTF-8 / LF）
 */
export function exportAppSettingsJson(settings = getAppSettings()) {
    const payload = {
        version: 1,
        kind: "apl-ref-settings",
        language: VALID_LANGUAGES.has(settings.language) ? settings.language : "en",
        chat: {
            showTimestamps: settings.chat.showTimestamps !== false,
            useUTC: Boolean(settings.chat.useUTC),
            autoScroll: settings.chat.autoScroll !== false
        },
        timer: {
            mode: VALID_TIMER_MODES.has(settings.timer.mode) ? settings.timer.mode : "native",
            autoCancelOnStart: settings.timer.autoCancelOnStart !== false,
            reasonPresets: settings.timer.reasonPresets.map(({ label, color }) => ({ label, color }))
        },
        modPresets: settings.modPresets.map(({ name, required, allowed, freestyle }) => ({
            name,
            required,
            allowed,
            freestyle
        })),
        roomDefaults: normalizeRoomDefaults(settings.roomDefaults)
    };
    return JSON.stringify(payload, null, 2) + "\n";
}

/**
 * 导入应用配置 JSON；同时向后兼容旧版纯 Mod Presets JSON（数组或 { presets: [...] }）
 */
export function importAppSettingsJson(rawJson, { mode = 0 } = {}) {
    if (typeof rawJson !== "string" || !rawJson.trim()) {
        return { success: false, error: "JSON content is empty." };
    }
    let parsed;
    try {
        parsed = JSON.parse(rawJson);
    } catch {
        return { success: false, error: "Invalid JSON format." };
    }

    // 向后兼容旧版纯 Mod Presets 文件（[...] 或 { version: 1, presets: [...] }）
    if (Array.isArray(parsed) || (parsed && typeof parsed === "object" && Array.isArray(parsed.presets) && !parsed.kind && !parsed.language && !parsed.timer && !parsed.roomDefaults && !parsed.chat)) {
        const res = importModPresetsJson(rawJson, { mode, replace: true });
        if (!res.success) return res;
        return { success: true, scope: "modPresets", count: res.count };
    }

    if (!parsed || typeof parsed !== "object") {
        return { success: false, error: "Unsupported settings JSON format." };
    }

    const hasKnownSection = parsed.language !== undefined || parsed.chat !== undefined || parsed.timer !== undefined || parsed.modPresets !== undefined || parsed.roomDefaults !== undefined;
    if (!hasKnownSection) {
        return { success: false, error: "No recognized settings sections found in JSON." };
    }
    if (parsed.language !== undefined && !VALID_LANGUAGES.has(parsed.language)) {
        return { success: false, error: `Unsupported language: ${parsed.language}` };
    }

    // 先校验 Mod Presets（如果提供），避免半截写入破坏已有数据
    let validatedModPresets = null;
    if (parsed.modPresets !== undefined) {
        if (!Array.isArray(parsed.modPresets)) {
            return { success: false, error: '"modPresets" must be an array.' };
        }
        const stamp = Date.now();
        const usedIds = new Set();
        validatedModPresets = [];
        for (let i = 0; i < parsed.modPresets.length; i++) {
            const item = parsed.modPresets[i];
            if (!item || typeof item !== "object") {
                return { success: false, error: `Mod preset #${i + 1} is not a valid object.` };
            }
            const name = typeof item.name === "string" ? item.name.trim() : "";
            if (!name) {
                return { success: false, error: `Mod preset #${i + 1} is missing a valid "name".` };
            }
            const required = String(item.required ?? "").trim();
            const allowed = String(item.allowed ?? "").trim();
            const freestyle = Boolean(item.freestyle);
            const check = resolvePresetForMode({ required, allowed, freestyle }, mode);
            if (!check.success) {
                return { success: false, error: `Mod preset "${name}" has invalid mods: ${check.error}` };
            }
            let id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : `imported-${stamp}-${i}`;
            if (usedIds.has(id)) id = `${id}-${i}`;
            usedIds.add(id);
            validatedModPresets.push({ id, name, required, allowed, freestyle });
        }
    }

    // 校验 Timer 配置（如果提供）
    const current = getAppSettings();
    let nextTimer = current.timer;
    if (parsed.timer !== undefined) {
        if (!parsed.timer || typeof parsed.timer !== "object") {
            return { success: false, error: '"timer" must be an object.' };
        }
        if (parsed.timer.mode !== undefined && !VALID_TIMER_MODES.has(parsed.timer.mode)) {
            return { success: false, error: `Invalid timer mode: ${parsed.timer.mode}` };
        }
        if (parsed.timer.reasonPresets !== undefined && !Array.isArray(parsed.timer.reasonPresets)) {
            return { success: false, error: '"timer.reasonPresets" must be an array.' };
        }
        nextTimer = {
            mode: parsed.timer.mode ?? current.timer.mode,
            autoCancelOnStart: parsed.timer.autoCancelOnStart !== undefined
                ? Boolean(parsed.timer.autoCancelOnStart)
                : current.timer.autoCancelOnStart,
            reasonPresets: parsed.timer.reasonPresets !== undefined
                ? normalizeTimerReasonPresets(parsed.timer.reasonPresets, false)
                : current.timer.reasonPresets
        };
    }

    let nextRoomDefaults = current.roomDefaults;
    if (parsed.roomDefaults !== undefined) {
        if (!parsed.roomDefaults || typeof parsed.roomDefaults !== "object") {
            return { success: false, error: '"roomDefaults" must be an object.' };
        }
        nextRoomDefaults = normalizeRoomDefaults({ ...current.roomDefaults, ...parsed.roomDefaults });
    }

    // 全部校验通过后再统一写入
    if (parsed.chat && typeof parsed.chat === "object") {
        setChatPrefs({
            ...(parsed.chat.showTimestamps !== undefined ? { showTimestamps: Boolean(parsed.chat.showTimestamps) } : {}),
            ...(parsed.chat.useUTC !== undefined ? { useUTC: Boolean(parsed.chat.useUTC) } : {}),
            ...(parsed.chat.autoScroll !== undefined ? { autoScroll: Boolean(parsed.chat.autoScroll) } : {})
        });
    }
    if (validatedModPresets !== null) {
        saveModPresets(validatedModPresets);
    }
    writeStoredAppSettings({
        language: parsed.language ?? current.language,
        timer: nextTimer,
        roomDefaults: nextRoomDefaults
    });

    return { success: true, scope: "all", settings: getAppSettings() };
}
