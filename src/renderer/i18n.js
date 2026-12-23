export const SUPPORTED_LOCALES = Object.freeze(["en", "zh-CN"]);

let currentLocale = "en";

/**
 * 中/英双语 UI 文案词典（键集需保持严格对称，由单元测试校验）
 */
export const MESSAGES = Object.freeze({
    en: {
        // Navbar
        "nav.copyRoomLink": "Copy Room link",
        "nav.referees": "Referees",
        "nav.refereesCount": "Referees ({count})",
        "nav.dock": "↙ Dock",
        "nav.dockTitle": "Merge back to main window",
        "nav.roomSettings": "⚙ Room Settings",
        "nav.closeRoom": "Close Room",
        "nav.refresh": "↻ Refresh",
        "nav.refreshing": "Refreshing…",
        "nav.refreshTitleRoom": "Reconnect and sync all rooms. Shift + click to reload profiles for this room.",
        "nav.refreshTitleHome": "Reconnect and sync all rooms. Shift + click to reload all profiles.",
        "nav.home": "Home",
        "nav.refreshRoomList": "Refresh Room List",
        "nav.appSettingsTitle": "App Settings",
        "nav.soundTitle": "Toggle notification sound",
        "nav.soundMutedTitle": "Notification sound: Muted (click to unmute)",
        "nav.soundOnTitle": "Notification sound: On (click to mute)",
        "nav.connecting": "Connecting…",
        "nav.connected": "Connected",
        "nav.disconnected": "Disconnected",

        // Left Sidebar
        "sidebar.players": "Players",
        "sidebar.unlocked": "Unlocked",
        "sidebar.locked": "Locked",
        "sidebar.timer": "Timer",
        "sidebar.reasonPlaceholder": "Reason (optional)",
        "sidebar.clearReasonTitle": "Clear reason",
        "sidebar.cancelTimer": "Cancel Timer",
        "sidebar.start": "Start",
        "sidebar.startNow": "Now",
        "sidebar.cancelStart": "Cancel Start",
        "sidebar.abortMatch": "Abort Match",

        // Right Sidebar
        "right.mapQueue": "Map Queue",
        "right.managePresets": "⚙ Manage",
        "right.managePresetsTitle": "Manage Mod Presets in App Settings",
        "right.modSettings": "Mod Settings",
        "right.noModSettings": "No custom mod settings",
        "right.currentMap": "Current Map",
        "right.events": "Events",
        "right.expand": "Expand",
        "right.collapse": "Collapse",
        "right.noEvents": "No events yet…",
        "right.debug": "Debug",
        "right.sendPing": "Send Ping",

        // Room Settings Dropdown
        "roomSettings.title": "Room Settings",
        "roomSettings.name": "Room Name",
        "roomSettings.password": "Room Password",
        "roomSettings.maxParticipants": "Maximum Participants",
        "roomSettings.unlimited": "Unlimited",
        "roomSettings.matchType": "Match Type",
        "roomSettings.h2h": "Head-To-Head",
        "roomSettings.teamVersus": "Team Versus",
        "roomSettings.queueMode": "Queue Mode",
        "roomSettings.hostOnly": "Host Only",
        "roomSettings.allPlayers": "All Players",
        "roomSettings.roundRobin": "All Players (Round Robin)",
        "roomSettings.roundRobinShort": "Round Robin",
        "roomSettings.apply": "Apply",

        // Home Room Setup
        "home.roomSetup": "Room Setup",
        "home.makeRoom": "Make Room",
        "home.rulesetId": "Ruleset ID",
        "home.rulesetPlaceholder": "0=osu! 1=taiko 2=catch 3=mania",
        "home.beatmapId": "Beatmap ID",
        "home.roomName": "Room Name",
        "home.maxParticipants": "Maximum participants",
        "home.joinRoom": "Join Room",
        "home.roomId": "Room ID",

        // Update Banner
        "update.available": "New version available",
        "update.availableDetail": "New version available: {latest} (current: {current})",
        "update.viewRelease": "View Release",
        "update.dismiss": "Dismiss",

        // Overview & Status
        "overview.players": "Players {cur}/{max} ({ready}/{eligible} ready)",
        "overview.password": "🔒 Password",
        "overview.timerDefault": "Timer",
        "overview.startCountdown": "Start",
        "overview.shutdownCountdown": "Shutdown",
        "status.label": "Status:",
        "status.idle": "Idle",
        "status.countdown": "Countdown",
        "status.playing": "Playing",

        // Chat
        "chat.title": "Chat",
        "chat.autoScroll": "AutoScroll",
        "chat.autoScrollTitle": "Toggle auto-scroll to latest messages",
        "chat.saveLog": "Save Log",
        "chat.saveLogTitle": "Export chat log to file",
        "chat.noMessages": "No messages yet...",
        "chat.placeholder": "Type a message...",
        "chat.send": "Send",

        // Scores
        "scores.title": "Scores",
        "scores.copyMenu": "Copy ▾",
        "scores.copyMenuTitle": "Click a number directly to copy it",
        "scores.copyTeamScores": "Team scores · Red → Blue",
        "scores.copyTeamPP": "Team PP · Red → Blue",
        "scores.copyFullResults": "Full results",
        "scores.matchTypeLabel": "Match Type:",
        "scores.redTeam": "Red team",
        "scores.blueTeam": "Blue team",

        // Common Modals
        "modal.areYouSure": "Are you sure?",
        "modal.cancel": "Cancel",
        "modal.confirm": "Confirm",
        "modal.close": "Close",
        "modal.add": "Add",
        "modal.save": "Save",
        "modal.remove": "Remove",
        "modal.done": "Done",
        "modal.invite": "Invite",

        // Playlist Modals
        "playlist.addTitle": "Add Playlist Item",
        "playlist.editTitle": "Edit Playlist Item",
        "playlist.beatmapId": "Beatmap ID",
        "playlist.rulesetOptional": "Ruleset ID (optional)",
        "playlist.modPresets": "Mod Presets",
        "playlist.requiredMods": "Required Mods (space-separated)",
        "playlist.allowedMods": "Allowed Mods (space-separated)",
        "playlist.freestyle": "Freestyle",

        // Invite / Referees Modals
        "invite.playerTitle": "Invite Player",
        "invite.usernameOptional": "Username (optional)",
        "invite.userIdOptional": "User ID (optional)",
        "referees.title": "Referees",
        "referees.current": "Current Referees",
        "referees.addSection": "Add Referee",
        "referees.you": "You",
        "referees.none": "No referees recorded",
        "referees.removeTitle": "Remove Referee",
        "referees.removeBody": "Remove referee privileges from {username} (#{id})?",

        // Confirm Dialogs
        "confirm.closeRoomTitle": "Close Room",
        "confirm.closeRoomBody": "Are you sure you want to permanently close room {id}? This cannot be undone.",
        "confirm.resetAllTitle": "Reset All Settings",
        "confirm.resetAllBody": "Reset Language, Chat, Timer, Mod Presets, and Room Defaults back to their default values?",

        // App Settings Modal
        "settings.title": "App Settings",
        "settings.tabChat": "General / Chat",
        "settings.tabTimer": "Timer",
        "settings.tabModPresets": "Mod Presets",
        "settings.tabRoomDefaults": "Room Defaults",
        "settings.language": "Language",
        "settings.languageEn": "English",
        "settings.languageZhCn": "简体中文 (Experimental)",
        "settings.showTimestamps": "Show timestamps in chat",
        "settings.useUtc": "Use UTC+0 time (instead of local time)",
        "settings.timerMode": "Timer Mode",
        "settings.timerLegacyTitle": "Legacy Chat Timer",
        "settings.timerLegacyDesc": "Posts countdown updates in room chat. Fallback for older lazer clients (< 2026.1223.1).",
        "settings.timerNativeTitle": "Native Server Timer",
        "settings.timerNativeDesc": "Uses SignalR StartTimer / StopTimer banner without chat spam. Recommended (supported on lazer release ≥ 2026.1223.1 and tachyon ≥ 2026.1204.0).",
        "settings.timerAutoCancel": "Auto-cancel timer when starting match",
        "settings.reasonPresets": "Reason Presets",
        "settings.resetDefaults": "Reset Defaults",
        "settings.noReasonPresets": "No reason presets.",
        "settings.newReasonPlaceholder": "New reason label (e.g. Warmup)",
        "settings.colorNeutral": "Neutral",
        "settings.colorRed": "Red",
        "settings.colorBlue": "Blue",
        "settings.savedModPresets": "Saved Mod Presets",
        "settings.noModPresets": "No mod presets.",
        "settings.addModPreset": "Add Mod Preset",
        "settings.modNamePlaceholder": "Label (e.g. DT1.2, TB)",
        "settings.modRequiredPlaceholder": "Required Mods (e.g. NF DT[1.2])",
        "settings.modAllowedPlaceholder": "Allowed Mods (e.g. FM or HD HR EZ)",
        "settings.addPresetBtn": "Add Preset",
        "settings.defaultRuleset": "Default Ruleset",
        "settings.defaultBeatmap": "Default Beatmap ID",
        "settings.defaultMatchType": "Default Match Type",
        "settings.defaultMaxParticipants": "Default Max Participants",
        "settings.defaultRoomName": "Default Room Name Template (optional)",
        "settings.defaultRoomNamePlaceholder": "e.g. TOURNEY: () vs ()",
        "settings.importJson": "Import JSON",
        "settings.importJsonTitle": "Import App Settings JSON (also supports legacy Mod Presets JSON)",
        "settings.exportJson": "Export JSON",
        "settings.exportJsonTitle": "Export all App Settings to JSON",
        "settings.resetAll": "Reset All",
        "settings.resetAllTitle": "Reset all settings to defaults",

        // Toasts
        "toast.copied": "Copied to clipboard!",
        "toast.copyFailed": "Failed to copy. idk what happened",
        "toast.roomRefreshed": "Room refreshed!",
        "toast.roomListRefreshed": "Room list refreshed!",
        "toast.refreshFailed": "Refresh failed: {error}",
        "toast.partialRefresh": "Partial refresh: {issues}",
        "toast.refreshFailedIssues": "Refresh failed: {issues}",
        "toast.chatLogSaved": "Chat log saved!",
        "toast.chatLogSaveFailed": "Failed to save chat log: {error}",
        "toast.presetApplied": "Applied preset: {name}",
        "toast.presetApplyFailed": "Failed to apply preset: {error}",
        "toast.presetError": "Preset error: {error}",
        "toast.modPresetsReset": "Reset presets to defaults (NM, HD, HR, DT, FM)",
        "toast.enterPresetLabel": "Please enter a preset label.",
        "toast.invalidPresetMods": "Invalid preset mods: {error}",
        "toast.presetSaved": "Saved preset: {name}",
        "toast.timerPresetsReset": "Reset timer reason presets to defaults.",
        "toast.settingsExported": "Settings exported!",
        "toast.settingsExportFailed": "Failed to export settings: {error}",
        "toast.settingsImported": "App settings imported!",
        "toast.modPresetsImportedOne": "Imported 1 mod preset!",
        "toast.modPresetsImportedMany": "Imported {count} mod presets!",
        "toast.importFailed": "Import failed: {error}",
        "toast.allSettingsReset": "All settings reset to defaults.",
        "toast.noScoresToCopy": "No scores to copy.",
        "toast.scoresCopied": "Scores copied!",
        "toast.popOutTitle": "Pop out to window"
    },
    "zh-CN": {
        // Navbar
        "nav.copyRoomLink": "复制房间链接",
        "nav.referees": "裁判",
        "nav.refereesCount": "裁判 ({count})",
        "nav.dock": "↙ 合回",
        "nav.dockTitle": "合回主窗口",
        "nav.roomSettings": "⚙ 房间设置",
        "nav.closeRoom": "关闭房间",
        "nav.refresh": "↻ 刷新",
        "nav.refreshing": "刷新中…",
        "nav.refreshTitleRoom": "重连并同步全部房间；按住 Shift 点击可重拉当前房间玩家/裁判资料。",
        "nav.refreshTitleHome": "重连并同步全部房间；按住 Shift 点击可重拉全部玩家/裁判资料。",
        "nav.home": "主页",
        "nav.refreshRoomList": "刷新房间列表",
        "nav.appSettingsTitle": "全局设置",
        "nav.soundTitle": "切换提示音",
        "nav.soundMutedTitle": "提示音：已静音（点击开启）",
        "nav.soundOnTitle": "提示音：已开启（点击静音）",
        "nav.connecting": "连接中…",
        "nav.connected": "已连接",
        "nav.disconnected": "已断开",

        // Left Sidebar
        "sidebar.players": "玩家列表",
        "sidebar.unlocked": "未锁定",
        "sidebar.locked": "已锁定",
        "sidebar.timer": "计时器",
        "sidebar.reasonPlaceholder": "说明文字（可选）",
        "sidebar.clearReasonTitle": "清空说明",
        "sidebar.cancelTimer": "取消计时",
        "sidebar.start": "开始比赛",
        "sidebar.startNow": "立即",
        "sidebar.cancelStart": "取消开赛",
        "sidebar.abortMatch": "中止比赛",

        // Right Sidebar
        "right.mapQueue": "图池队列",
        "right.managePresets": "⚙ 管理",
        "right.managePresetsTitle": "在全局设置中管理 Mod 预设",
        "right.modSettings": "Mod 详细设置",
        "right.noModSettings": "无自定义 Mod 设置",
        "right.currentMap": "当前谱面",
        "right.events": "事件日志",
        "right.expand": "展开",
        "right.collapse": "收起",
        "right.noEvents": "暂无事件…",
        "right.debug": "调试",
        "right.sendPing": "发送 Ping",

        // Room Settings Dropdown
        "roomSettings.title": "房间设置",
        "roomSettings.name": "房间名称",
        "roomSettings.password": "房间密码",
        "roomSettings.maxParticipants": "人数上限",
        "roomSettings.unlimited": "不限",
        "roomSettings.matchType": "赛制模式",
        "roomSettings.h2h": "Head-To-Head (个人)",
        "roomSettings.teamVersus": "Team Versus (团队)",
        "roomSettings.queueMode": "选图模式",
        "roomSettings.hostOnly": "仅房主",
        "roomSettings.allPlayers": "所有玩家",
        "roomSettings.roundRobin": "所有玩家（轮换）",
        "roomSettings.roundRobinShort": "轮换选图",
        "roomSettings.apply": "应用",

        // Home Room Setup
        "home.roomSetup": "房间管理",
        "home.makeRoom": "创建房间",
        "home.rulesetId": "模式 ID",
        "home.rulesetPlaceholder": "0=osu! 1=taiko 2=catch 3=mania",
        "home.beatmapId": "谱面 ID",
        "home.roomName": "房间名称",
        "home.maxParticipants": "人数上限",
        "home.joinRoom": "加入房间",
        "home.roomId": "房间 ID",

        // Update Banner
        "update.available": "发现新版本",
        "update.availableDetail": "发现新版本：{latest}（当前：{current}）",
        "update.viewRelease": "查看发布页",
        "update.dismiss": "忽略",

        // Overview & Status
        "overview.players": "玩家 {cur}/{max}（{ready}/{eligible} 已准备）",
        "overview.password": "🔒 已设密码",
        "overview.timerDefault": "计时",
        "overview.startCountdown": "开赛",
        "overview.shutdownCountdown": "维护",
        "status.label": "状态：",
        "status.idle": "空闲",
        "status.countdown": "倒计时中",
        "status.playing": "游戏中",

        // Chat
        "chat.title": "聊天",
        "chat.autoScroll": "自动滚动",
        "chat.autoScrollTitle": "切换是否自动滚动至最新消息",
        "chat.saveLog": "导出日志",
        "chat.saveLogTitle": "将聊天记录导出为文本文件",
        "chat.noMessages": "暂无消息…",
        "chat.placeholder": "输入消息或 !mp 指令…",
        "chat.send": "发送",

        // Scores
        "scores.title": "本局成绩",
        "scores.copyMenu": "复制 ▾",
        "scores.copyMenuTitle": "也可直接点击具体分数或 PP 复制纯数字",
        "scores.copyTeamScores": "双队总分 · 红 → 蓝",
        "scores.copyTeamPP": "双队总 PP · 红 → 蓝",
        "scores.copyFullResults": "完整成绩单",
        "scores.matchTypeLabel": "赛制：",
        "scores.redTeam": "红队",
        "scores.blueTeam": "蓝队",

        // Common Modals
        "modal.areYouSure": "确认操作？",
        "modal.cancel": "取消",
        "modal.confirm": "确认",
        "modal.close": "关闭",
        "modal.add": "添加",
        "modal.save": "保存",
        "modal.remove": "移除",
        "modal.done": "完成",
        "modal.invite": "邀请",

        // Playlist Modals
        "playlist.addTitle": "添加谱面到队列",
        "playlist.editTitle": "编辑队列谱面",
        "playlist.beatmapId": "谱面 ID",
        "playlist.rulesetOptional": "模式 ID（可选）",
        "playlist.modPresets": "Mod 预设",
        "playlist.requiredMods": "必选 Mods（空格分隔）",
        "playlist.allowedMods": "允许 Mods（空格分隔）",
        "playlist.freestyle": "Freestyle",

        // Invite / Referees Modals
        "invite.playerTitle": "邀请玩家",
        "invite.usernameOptional": "用户名（可选）",
        "invite.userIdOptional": "用户 ID（可选）",
        "referees.title": "裁判管理",
        "referees.current": "当前裁判列表",
        "referees.addSection": "添加裁判",
        "referees.you": "本人",
        "referees.none": "暂无记录的裁判",
        "referees.removeTitle": "移除裁判",
        "referees.removeBody": "确定要移除 {username} (#{id}) 的裁判权限吗？",

        // Confirm Dialogs
        "confirm.closeRoomTitle": "关闭房间",
        "confirm.closeRoomBody": "确定要永久关闭房间 {id} 吗？此操作无法撤销。",
        "confirm.resetAllTitle": "重置全部设置",
        "confirm.resetAllBody": "确定将语言、聊天、计时器、Mod 预设和房间默认配置全部恢复为默认值吗？",

        // App Settings Modal
        "settings.title": "全局设置",
        "settings.tabChat": "常规 / 聊天",
        "settings.tabTimer": "计时器",
        "settings.tabModPresets": "Mod 预设",
        "settings.tabRoomDefaults": "建房默认项",
        "settings.language": "界面语言",
        "settings.languageEn": "English",
        "settings.languageZhCn": "简体中文（实验性）",
        "settings.showTimestamps": "聊天栏显示时间戳",
        "settings.useUtc": "使用 UTC+0 时间（替代本地时间）",
        "settings.timerMode": "计时器模式",
        "settings.timerLegacyTitle": "Legacy Chat Timer（聊天报时）",
        "settings.timerLegacyDesc": "通过房间聊天公屏发送倒计时播报，用于兼容未升级的旧版 lazer 客户端（< 2026.1223.1）。",
        "settings.timerNativeTitle": "Native Server Timer（服务端原生横幅）",
        "settings.timerNativeDesc": "通过 SignalR StartTimer / StopTimer 在游戏内显示倒计时横幅且不刷聊天公屏。推荐使用（支持 lazer release ≥ 2026.1223.1 与 tachyon ≥ 2026.1204.0）。",
        "settings.timerAutoCancel": "开始比赛时自动取消当前普通计时器",
        "settings.reasonPresets": "计时说明预设",
        "settings.resetDefaults": "恢复默认",
        "settings.noReasonPresets": "暂无说明预设。",
        "settings.newReasonPlaceholder": "新增说明文本（例如 Warmup）",
        "settings.colorNeutral": "中性",
        "settings.colorRed": "红队",
        "settings.colorBlue": "蓝队",
        "settings.savedModPresets": "已保存的 Mod 预设",
        "settings.noModPresets": "暂无 Mod 预设。",
        "settings.addModPreset": "新增 Mod 预设",
        "settings.modNamePlaceholder": "标签名（例如 DT1.2、TB）",
        "settings.modRequiredPlaceholder": "必选 Mods（例如 NF DT[1.2]）",
        "settings.modAllowedPlaceholder": "允许 Mods（例如 FM 或 HD HR EZ）",
        "settings.addPresetBtn": "添加预设",
        "settings.defaultRuleset": "默认游戏模式",
        "settings.defaultBeatmap": "默认谱面 ID",
        "settings.defaultMatchType": "默认赛制模式",
        "settings.defaultMaxParticipants": "默认人数上限",
        "settings.defaultRoomName": "默认房间名模板（可选）",
        "settings.defaultRoomNamePlaceholder": "例如 TOURNEY: () vs ()",
        "settings.importJson": "导入 JSON",
        "settings.importJsonTitle": "导入全局配置 JSON（同时向后兼容旧版 Mod 预设 JSON）",
        "settings.exportJson": "导出 JSON",
        "settings.exportJsonTitle": "导出完整全局配置为 JSON",
        "settings.resetAll": "全部重置",
        "settings.resetAllTitle": "将所有设置恢复为默认值",

        // Toasts
        "toast.copied": "已复制到剪贴板！",
        "toast.copyFailed": "复制失败。",
        "toast.roomRefreshed": "房间已刷新！",
        "toast.roomListRefreshed": "房间列表已刷新！",
        "toast.refreshFailed": "刷新失败：{error}",
        "toast.partialRefresh": "部分刷新完成：{issues}",
        "toast.refreshFailedIssues": "刷新失败：{issues}",
        "toast.chatLogSaved": "聊天记录已保存！",
        "toast.chatLogSaveFailed": "保存聊天记录失败：{error}",
        "toast.presetApplied": "已应用预设：{name}",
        "toast.presetApplyFailed": "应用预设失败：{error}",
        "toast.presetError": "预设解析失败：{error}",
        "toast.modPresetsReset": "已恢复默认 Mod 预设（NM、HD、HR、DT、FM）",
        "toast.enterPresetLabel": "请输入预设标签名。",
        "toast.invalidPresetMods": "预设 Mod 无效：{error}",
        "toast.presetSaved": "已保存预设：{name}",
        "toast.timerPresetsReset": "已恢复默认计时说明预设。",
        "toast.settingsExported": "全局配置已导出！",
        "toast.settingsExportFailed": "导出配置失败：{error}",
        "toast.settingsImported": "全局配置已导入！",
        "toast.modPresetsImportedOne": "已导入 1 个 Mod 预设！",
        "toast.modPresetsImportedMany": "已导入 {count} 个 Mod 预设！",
        "toast.importFailed": "导入失败：{error}",
        "toast.allSettingsReset": "已将全部设置恢复为默认值。",
        "toast.noScoresToCopy": "暂无可复制的成绩。",
        "toast.scoresCopied": "成绩已复制！",
        "toast.popOutTitle": "拆出到独立窗口"
    }
});

export function getLocale() {
    return currentLocale;
}

export function setLocale(locale) {
    currentLocale = SUPPORTED_LOCALES.includes(locale) ? locale : "en";
    if (typeof document !== "undefined" && document.documentElement) {
        document.documentElement.lang = currentLocale;
    }
    return currentLocale;
}

/**
 * 读取当前语言的本地化文案并替换 {key} 占位符
 */
export function t(key, params = null) {
    const dict = MESSAGES[currentLocale] ?? MESSAGES.en;
    let template = dict[key] ?? MESSAGES.en[key] ?? key;
    if (params && typeof params === "object") {
        for (const [k, v] of Object.entries(params)) {
            template = template.replaceAll(`{${k}}`, String(v ?? ""));
        }
    }
    return template;
}

/**
 * 扫描容器内带有 data-i18n / data-i18n-placeholder / data-i18n-title 的节点并原地更新文案
 */
export function applyI18n(root = typeof document !== "undefined" ? document : null) {
    if (!root || typeof root.querySelectorAll !== "function") return;
    for (const el of root.querySelectorAll("[data-i18n]")) {
        const key = el.dataset?.i18n;
        if (key) el.textContent = t(key);
    }
    for (const el of root.querySelectorAll("[data-i18n-placeholder]")) {
        const key = el.dataset?.i18nPlaceholder;
        if (key) el.placeholder = t(key);
    }
    for (const el of root.querySelectorAll("[data-i18n-title]")) {
        const key = el.dataset?.i18nTitle;
        if (key) el.title = t(key);
    }
}
