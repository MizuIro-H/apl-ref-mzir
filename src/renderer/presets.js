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

/**
 * 将当前 Mod 预设导出为格式化 JSON 字符串（UTF-8 / LF）
 * @param {Array} [presets]
 * @returns {string}
 */
export function exportModPresetsJson(presets = getAllModPresets()) {
    const cleaned = normalizePresetList(presets).map(({ name, required, allowed, freestyle }) => ({
        name,
        required,
        allowed,
        freestyle
    }));
    return JSON.stringify({ version: 1, presets: cleaned }, null, 2) + "\n";
}

/**
 * 从 JSON 字符串解析并导入 Mod 预设（兼容 { version, presets: [...] } 与纯数组 [...]）
 * 校验全部通过后才写入本地存储，非法输入不会破坏已有预设。
 * @param {string} rawJson
 * @param {{ mode?: number, replace?: boolean }} [options]
 * @returns {{ success: boolean, data?: Array, count?: number, error?: string }}
 */
export function importModPresetsJson(rawJson, { mode = 0, replace = true } = {}) {
    if (typeof rawJson !== "string" || !rawJson.trim()) {
        return { success: false, error: "JSON content is empty." };
    }
    let parsed;
    try {
        parsed = JSON.parse(rawJson);
    } catch {
        return { success: false, error: "Invalid JSON format." };
    }

    const list = Array.isArray(parsed)
        ? parsed
        : (parsed && typeof parsed === "object" && Array.isArray(parsed.presets) ? parsed.presets : null);

    if (!list) {
        return { success: false, error: 'JSON must be an array or contain a "presets" array.' };
    }
    if (list.length === 0) {
        return { success: false, error: "No presets found in JSON." };
    }

    const validated = [];
    const stamp = Date.now();
    const usedIds = new Set();

    for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!item || typeof item !== "object") {
            return { success: false, error: `Preset #${i + 1} is not a valid object.` };
        }
        const name = typeof item.name === "string" ? item.name.trim() : "";
        if (!name) {
            return { success: false, error: `Preset #${i + 1} is missing a valid "name".` };
        }
        const required = String(item.required ?? "").trim();
        const allowed = String(item.allowed ?? "").trim();
        const freestyle = Boolean(item.freestyle);
        const check = resolvePresetForMode({ required, allowed, freestyle }, mode);
        if (!check.success) {
            return { success: false, error: `Preset "${name}" has invalid mods: ${check.error}` };
        }
        let id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : `imported-${stamp}-${i}`;
        while (usedIds.has(id)) {
            id = `imported-${stamp}-${i}-${Math.random().toString(36).slice(2, 6)}`;
        }
        usedIds.add(id);
        validated.push({ id, name, required, allowed, freestyle });
    }

    const next = replace ? validated : [...getAllModPresets(), ...validated];
    saveModPresets(next);
    return { success: true, data: next, count: validated.length };
}
