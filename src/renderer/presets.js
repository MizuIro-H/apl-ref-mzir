import { parsePlaylistMods } from "./modHandler.js";

export const PRESETS_STORAGE_KEY = "apl_ref_mod_presets_v2";
const LEGACY_STORAGE_KEY = "apl_ref_custom_mod_presets_v1";

/**
 * 默认 Lazer 赛制常用 Mod 预设（用户可自由增删，也可一键重置恢复）
 */
export const DEFAULT_MOD_PRESETS = Object.freeze([
    { id: "default-nm", name: "NM", required: "", allowed: "", freestyle: false },
    { id: "default-hd", name: "HD", required: "HD", allowed: "", freestyle: false },
    { id: "default-hr", name: "HR", required: "HR", allowed: "", freestyle: false },
    { id: "default-dt", name: "DT", required: "DT", allowed: "", freestyle: false },
    { id: "default-fm", name: "FM", required: "", allowed: "FM", freestyle: false }
]);

function normalizePresetList(list) {
    if (!Array.isArray(list)) return [];
    return list
        .filter(item => item && typeof item.name === "string" && item.name.trim())
        .map((item, idx) => ({
            id: typeof item.id === "string" && item.id ? item.id : `preset-${idx}`,
            name: item.name.trim(),
            required: String(item.required ?? "").trim(),
            allowed: String(item.allowed ?? "").trim(),
            freestyle: Boolean(item.freestyle)
        }));
}

function loadLegacyCustomPresets() {
    try {
        const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
        if (!raw) return [];
        return normalizePresetList(JSON.parse(raw));
    } catch {
        return [];
    }
}

export function saveModPresets(presets) {
    try {
        const cleaned = normalizePresetList(presets);
        localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(cleaned));
    } catch {
        // 忽略本地存储不可用时的异常
    }
}

/**
 * 读取全部当前生效的 Mod 预设（首次自动加载默认 5 项并合并旧版自定义预设）
 */
export function getAllModPresets() {
    try {
        const raw = localStorage.getItem(PRESETS_STORAGE_KEY);
        if (raw !== null) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                return normalizePresetList(parsed);
            }
        }
    } catch {
        // 解析失败时回退默认列表
    }
    const defaults = DEFAULT_MOD_PRESETS.map(p => ({ ...p }));
    const legacy = loadLegacyCustomPresets();
    return [...defaults, ...legacy];
}

export function addCustomModPreset({ name, required = "", allowed = "", freestyle = false }) {
    const trimmedName = String(name ?? "").trim();
    if (!trimmedName) {
        return { success: false, error: "Preset name is required." };
    }
    const existing = getAllModPresets();
    const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const entry = {
        id,
        name: trimmedName,
        required: String(required ?? "").trim(),
        allowed: String(allowed ?? "").trim(),
        freestyle: Boolean(freestyle)
    };
    saveModPresets([...existing, entry]);
    return { success: true, data: entry };
}

export function removeCustomModPreset(id) {
    const existing = getAllModPresets();
    const next = existing.filter(p => p.id !== id);
    saveModPresets(next);
    return next.length !== existing.length;
}

export function resetModPresets() {
    const defaults = DEFAULT_MOD_PRESETS.map(p => ({ ...p }));
    saveModPresets(defaults);
    return defaults;
}

/**
 * 将预设按目标 ruleset 解析为 RefereeHub 所需的模组对象结构
 */
export function resolvePresetForMode(preset, mode = 0) {
    const parsed = parsePlaylistMods(preset?.required ?? "", preset?.allowed ?? "", mode);
    if (!parsed.success) return parsed;
    return {
        success: true,
        data: {
            required_mods: parsed.data.required_mods,
            allowed_mods: parsed.data.allowed_mods,
            freestyle: Boolean(preset?.freestyle)
        }
    };
}
