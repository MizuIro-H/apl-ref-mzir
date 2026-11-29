import { MODS } from "./utils.js";

const DA_BASE_ORDER = [
    "circle_size",
    "drain_rate",
    "overall_difficulty",
    "scroll_speed",
    "approach_rate",
    "hard_rock_offsets",
    "extended_limits"
];

function getOrderedSettingNames(acronym, mode) {
    const modInfo = MODS[mode]?.Mods.find(x => x.Acronym == acronym);
    if (!modInfo) return [];
    const settingNames = modInfo.Settings.map(x => x.Name);
    if (acronym === "DA") {
        // Match the lazer UI slider order rather than the arbitrary mods.json order.
        return DA_BASE_ORDER.filter(s => settingNames.includes(s));
    }
    return settingNames;
}

function tokenizeModInput(input) {
    const tokens = [];
    let current = "";
    let depth = 0;
    for (const ch of String(input ?? "")) {
        if (ch === "[" || ch === "{") {
            depth++;
            current += ch;
        } else if (ch === "]" || ch === "}") {
            depth = Math.max(0, depth - 1);
            current += ch;
        } else if (depth === 0 && (/\s/.test(ch) || ch === "+")) {
            if (current) {
                tokens.push(current);
                current = "";
            }
        } else {
            current += ch;
        }
    }
    if (current) tokens.push(current);
    return tokens;
}

export function formatModForInput(mod, mode) {
    const acronym = mod.acronym.toUpperCase();
    const entries = mod.settings ? Object.entries(mod.settings) : [];
    if (entries.length === 0) return acronym;

    const orderedNames = getOrderedSettingNames(acronym, mode);
    const keySet = new Set(entries.map(([k]) => k));
    const isPrefix = orderedNames.length >= entries.length &&
        orderedNames.slice(0, entries.length).every(name => keySet.has(name));

    if (isPrefix) {
        const values = orderedNames.slice(0, entries.length).map(name => mod.settings[name]);
        return `${acronym}[${values.map(v => JSON.stringify(v)).join(",")}]`;
    }
    return `${acronym}${JSON.stringify(mod.settings)}`;
}

export function handleModChange(args, mode) {
    if (!MODS[mode]) {
        return { success: false, error: `Invalid ruleset ID: ${mode}` };
    }
    // "FM" and "NM" also
    if (args.length < 1) {
        console.log("bah youre doing it wrong");
        return {success: false, error: "Usage: !mp mods MD MD MD[1,2,3,4]"}
    }
    const mods = tokenizeModInput(args.join(" "));
    if (mods.length === 0) {
        return {success: false, error: "Usage: !mp mods MD MD MD[1,2,3,4]"}
    }
    const required_mods = []
    let allowed_mods = []
    for (const mod of mods) {
        if (mod.length < 2) {
            return {success: false, error: `Invalid mod acronym: ${mod}`}
        }
        const mod_acronym = mod.slice(0,2).toUpperCase()
        if (mod_acronym == "FM") {
            allowed_mods = MODS[mode].Mods.filter(x => x.ValidForMultiplayerAsFreeMod && x.Type != "System" && x.UserPlayable).map(x => {return {acronym: x.Acronym}}) // i dont care anymore
            continue
        }
        if (mod_acronym == "NM") {
            continue
        }
        if (!MODS[mode].Mods.map(x => x.Acronym).includes(mod_acronym)) {
            return {success: false, error: `Invalid mod acronym: ${mod_acronym}`}
        }
        if (mod.length == 2) {
            required_mods.push({acronym: mod_acronym}) // no settings
        } else {
            try {
                const mod_setting_names = getOrderedSettingNames(mod_acronym, mode)
                let settings = JSON.parse(mod.slice(2))
                let req_settings = {}
                if (Array.isArray(settings)) {
                    if (settings.length > mod_setting_names.length) {
                        return {success: false, error: "Invalid settings: " + mod + ": too many arguments"}
                    }
                    for (const [i, s] of settings.entries()) {
                        req_settings[mod_setting_names[i]] = s
                    }
                } else if (settings !== null && typeof settings === "object") {
                    for (const [key, val] of Object.entries(settings)) {
                        if (!mod_setting_names.includes(key)) {
                            return {success: false, error: `Invalid settings: ${mod}: unknown setting "${key}"`}
                        }
                        req_settings[key] = val
                    }
                } else {
                    return {success: false, error: "Invalid settings: " + mod + ": Couldnt parse settings"}
                }
                if (Object.keys(req_settings).length > 0) {
                    required_mods.push({acronym: mod_acronym, settings: req_settings})
                } else {
                    required_mods.push({acronym: mod_acronym})
                }
            } catch {
                return {success: false, error: "Invalid settings: " + mod + ": Couldnt parse settings"}
            }
        }
    }
    allowed_mods = allowed_mods.filter(x => !required_mods.map(x=> x.acronym).includes(x.acronym))
    let required_mods_lst = required_mods.map(x=> x.acronym)
    let incompat_lst = [...new Set(MODS[mode].Mods.filter(x => required_mods_lst.includes(x.Acronym)).map(x => x.IncompatibleMods).flat(1))]
    allowed_mods = allowed_mods.filter(x => !incompat_lst.includes(x.acronym))
    console.log(required_mods)
    console.log(allowed_mods)
    return {
        success: true,
        data: {
            required_mods,
            allowed_mods
        }
    }
}

export function parsePlaylistMods(requiredInput, allowedInput, mode) {
    if (!MODS[mode]) {
        return { success: false, error: `Invalid ruleset ID: ${mode}` };
    }
    const reqText = String(requiredInput ?? "").trim();
    const allowText = String(allowedInput ?? "").trim();

    let required_mods = [];
    let allowed_mods = [];

    if (reqText) {
        const parsedReq = handleModChange([reqText], mode);
        if (!parsedReq.success) return parsedReq;
        required_mods = parsedReq.data.required_mods;
        allowed_mods = parsedReq.data.allowed_mods;
    }

    if (allowText) {
        const parsedAllow = handleModChange([allowText], mode);
        if (!parsedAllow.success) return parsedAllow;
        const merged = [...parsedAllow.data.required_mods, ...parsedAllow.data.allowed_mods];
        const seen = new Set();
        allowed_mods = merged.filter(m => {
            if (seen.has(m.acronym)) return false;
            seen.add(m.acronym);
            return true;
        });
    }

    const requiredAcronyms = required_mods.map(x => x.acronym);
    const incompat = new Set(
        MODS[mode].Mods
            .filter(x => requiredAcronyms.includes(x.Acronym))
            .flatMap(x => x.IncompatibleMods)
    );
    allowed_mods = allowed_mods.filter(x => !requiredAcronyms.includes(x.acronym) && !incompat.has(x.acronym));

    return {
        success: true,
        data: {
            required_mods,
            allowed_mods
        }
    };
}

