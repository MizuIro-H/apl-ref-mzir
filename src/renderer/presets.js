import { parsePlaylistMods } from "./modHandler.js";

export const PRESETS_STORAGE_KEY = "apl_ref_custom_mod_presets_v1";
const STORAGE_KEY = PRESETS_STORAGE_KEY;

/**
 * Lazer 比赛内置常用 Mod 预设（支持自动按当前 ruleset 解析与校验）
 */
export const BUILTIN_MOD_PRESETS = Object.freeze([
    { id: "builtin-nm", name: "NM", required: "", allowed: "", freestyle: false, builtin: true },
    { id: "builtin-hd", name: "HD", required: "HD", allowed: "", freestyle: false, builtin: true },
    { id: "builtin-hr", name: "HR", required: "HR", allowed: "", freestyle: false, builtin: true },
    { id: "builtin-dt", name: "DT", required: "DT", allowed: "", freestyle: false, builtin: true },
    { id: "builtin-fm", name: "FM", required: "", allowed: "FM", freestyle: false, builtin: true },
    { id: "builtin-fmnf", name: "FM+NF", required: "NF", allowed: "FM", freestyle: false, builtin: true },
    { id: "builtin-hdhr", name: "HDHR", required: "HD HR", allowed: "", freestyle: false, builtin: true },
    { id: "builtin-hddt", name: "HDDT", required: "HD DT", allowed: "", freestyle: false, builtin: true }
]);

/**
 * 读取用户自定义 Mod 预设
 */
export function loadCustomModPresets() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed
            .filter(item => item && typeof item.name === "string" && item.name.trim())
            .map((item, idx) => ({
                id: typeof item.id === "string" && item.id ? item.id : `custom-${idx}`,
                name: item.name.trim(),
                required: String(item.required ?? "").trim(),
                allowed: String(item.allowed ?? "").trim(),
                freestyle: Boolean(item.freestyle),
                builtin: false
            }));
    } catch {
        return [];
    }
}

export function saveCustomModPresets(presets) {
    try {
        const cleaned = (presets ?? []).map(p => ({
            id: p.id,
            name: p.name,
            required: p.required ?? "",
            allowed: p.allowed ?? "",
            freestyle: Boolean(p.freestyle)
        }));
        localStorage.setItem(STORAGE_KEY, JSON.stringify(cleaned));
    } catch {
        // 忽略本地存储不可用时的异常
    }
}

export function getAllModPresets() {
    return [...BUILTIN_MOD_PRESETS, ...loadCustomModPresets()];
}

export function addCustomModPreset({ name, required = "", allowed = "", freestyle = false }) {
    const trimmedName = String(name ?? "").trim();
    if (!trimmedName) {
        return { success: false, error: "Preset name is required." };
    }
    const existing = loadCustomModPresets();
    const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const entry = {
        id,
        name: trimmedName,
        required: String(required ?? "").trim(),
        allowed: String(allowed ?? "").trim(),
        freestyle: Boolean(freestyle),
        builtin: false
    };
    saveCustomModPresets([...existing, entry]);
    return { success: true, data: entry };
}

export function removeCustomModPreset(id) {
    const existing = loadCustomModPresets();
    const next = existing.filter(p => p.id !== id);
    saveCustomModPresets(next);
    return next.length !== existing.length;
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
