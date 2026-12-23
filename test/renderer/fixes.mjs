import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

// Minimal DOM harness so we can import and exercise the real renderer modules in Node.
function createClassList(initial = []) {
    const set = new Set(initial);
    return {
        add: (...cls) => cls.forEach(c => set.add(c)),
        remove: (...cls) => cls.forEach(c => set.delete(c)),
        contains: (c) => set.has(c),
        toggle: (c, force) => {
            if (force === undefined) {
                if (set.has(c)) { set.delete(c); return false; }
                set.add(c); return true;
            }
            if (force) set.add(c); else set.delete(c);
            return Boolean(force);
        }
    };
}

class FakeNode {
    constructor(tag = "div", id = "", classes = [], attrs = {}) {
        this.tagName = tag.toUpperCase();
        this.id = id;
        this.classList = createClassList(classes);
        this.attrs = { ...attrs };
        this.dataset = {};
        this.style = {};
        this.children = [];
        this.parentNode = null;
        this.listeners = {};
        this._value = "";
        this.checked = false;
        this.disabled = false;
        this.src = "";
        this._text = "";
        this._scrollTop = 0;
        this.clientHeight = 512;
        this.measuredHeight = 0;
        this.isConnected = true;
    }
    get className() { return [...(this._classes ?? [])].join(" "); }
    set className(v) {
        const list = String(v ?? "").trim().split(/\s+/).filter(Boolean);
        this.classList = createClassList(list);
        this._classes = list;
    }
    get firstElementChild() { return this.children[0] ?? null; }
    get value() { return this._value; }
    set value(v) { this._value = String(v ?? ""); }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v ?? ""); }
    get innerHTML() { return this._innerHTML ?? ""; }
    set innerHTML(v) {
        this._innerHTML = String(v ?? "");
        this.children = [];
        // Mirrors browser behavior: wiping scrollable content clamps scrollTop to 0.
        this._scrollTop = 0;
    }
    get scrollHeight() {
        const total = this.children.reduce((sum, c) => sum + (c.measuredHeight || 48), 0);
        return Math.max(this.clientHeight, total);
    }
    get scrollTop() { return this._scrollTop; }
    set scrollTop(v) {
        const max = Math.max(0, this.scrollHeight - this.clientHeight);
        this._scrollTop = Math.max(0, Math.min(v, max));
    }
    getAttribute(k) { return this.attrs[k] ?? null; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    addEventListener(type, fn) {
        this.listeners[type] ??= [];
        this.listeners[type].push(fn);
    }
    async click(extra = {}) {
        const evt = { target: this, stopPropagation() {}, ...extra };
        if (typeof this.onclick === "function") {
            await this.onclick(evt);
        }
        for (const fn of this.listeners.click ?? []) {
            await fn(evt);
        }
    }
    async dispatch(type, eventObj = {}) {
        for (const fn of this.listeners[type] ?? []) {
            await fn({ target: this, stopPropagation() {}, preventDefault() {}, ...eventObj });
        }
    }
    setSelectionRange() {}
    getBoundingClientRect() {
        return { top: 0, bottom: 56, left: 0, right: 1600, width: 1600, height: 56 };
    }
    appendChild(child) {
        if (child instanceof FakeFragment) {
            for (const c of [...child.children]) this.appendChild(c);
            child.children = [];
            return child;
        }
        child.parentNode = this;
        this.children.push(child);
        return child;
    }
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    prepend(child) {
        child.parentNode = this;
        this.children.unshift(child);
    }
    replaceChildren(...nodes) {
        this.children = [];
        for (const n of nodes) this.appendChild(n);
    }
    remove() {
        if (!this.parentNode) return;
        this.parentNode.children = this.parentNode.children.filter(c => c !== this);
        this.parentNode = null;
    }
    contains(target) {
        if (target === this) return true;
        return this.children.some(c => c.contains(target));
    }
    cloneNode(deep = false) {
        const copy = new FakeNode(this.tagName, this.id, [], this.attrs);
        copy.classList = createClassList([]);
        // Copy known classes by checking common class names stored via _classes
        for (const c of this._classes ?? []) copy.classList.add(c);
        copy._classes = [...(this._classes ?? [])];
        copy.dataset = { ...this.dataset };
        copy.measuredHeight = this.measuredHeight;
        copy._text = this._text;
        if (deep) {
            for (const c of this.children) copy.appendChild(c.cloneNode(true));
        }
        return copy;
    }
    _matches(sel) {
        if (sel === "*") return true;
        if (sel.startsWith("#")) return this.id === sel.slice(1);
        if (sel.startsWith(".")) return this.classList.contains(sel.slice(1));
        const dataMatch = sel.match(/^\[data-([a-z_]+)="([^"]+)"\]$/);
        if (dataMatch) return String(this.dataset[dataMatch[1]]) === dataMatch[2];
        const dataPresence = sel.match(/^\[data-([a-z0-9-]+)\]$/);
        if (dataPresence) {
            const camel = dataPresence[1].replace(/-([a-z0-9])/g, (_, ch) => ch.toUpperCase());
            return this.dataset[camel] !== undefined;
        }
        return false;
    }
    querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
            for (const c of node.children) {
                if (c._matches(sel)) out.push(c);
                walk(c);
            }
        };
        walk(this);
        return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
    getElementById(id) { return this.querySelector(`#${id}`); }
}

class FakeFragment extends FakeNode {
    constructor() { super("#fragment"); }
    cloneNode(deep = false) {
        const copy = new FakeFragment();
        if (deep) {
            for (const c of this.children) copy.appendChild(c.cloneNode(true));
        }
        return copy;
    }
}

function makeEl(tag, id, classes = [], attrs = {}) {
    const el = new FakeNode(tag, id, classes, attrs);
    el._classes = [...classes];
    return el;
}

function makeTemplate(id, buildContent) {
    const tpl = makeEl("template", id);
    const content = new FakeFragment();
    buildContent(content);
    tpl.content = content;
    return tpl;
}

function setupEnvironment() {
    const byId = new Map();
    const byName = new Map();
    const root = makeEl("div", "root");

    const reg = (el) => {
        if (el.id) byId.set(el.id, el);
        if (el.attrs.name) {
            if (!byName.has(el.attrs.name)) byName.set(el.attrs.name, []);
            byName.get(el.attrs.name).push(el);
        }
        root.appendChild(el);
        return el;
    };

    // Required static elements
    const ids = [
        "theme-toggle", "settings-trigger", "settings-dropdown", "settings-name",
        "settings-password", "settings-maximum-participants", "settings-unlimited",
        "settings-slots-error", "add-playlist-modal", "add-playlist-btn",
        "add-playlist-cancel", "add-playlist-confirm", "add-playlist-result", "edit-playlist-modal",
        "edit-playlist-cancel", "edit-playlist-remove", "edit-playlist-confirm", "edit-playlist-result",
        "invite-player-modal", "invite-player-btn", "invite-player-cancel",
        "invite-player-confirm", "popup-invite-username", "popup-invite-userid",
        "invite-ref-modal", "add-referee", "invite-ref-cancel", "invite-ref-confirm",
        "ref-invite-username", "ref-invite-userid", "expand-events", "room-rightbar",
        "toggle-lock-btn", "status-dot", "status-text", "make-room-btn",
        "make-ruleset-id", "make-beatmap-id", "make-room-name",
        "make-room-max-participants", "make-room-unlimited", "make-room-slots-error",
        "join-room-btn", "join-room-id", "change-settings-btn", "timer-120",
        "timer-90", "timer-60", "timer-reason-input", "timer-reason-clear", "timer-reason-presets",
        "start-10", "start-5", "start-0",
        "stop-countdown-btn", "abort-match-btn", "close-room-btn", "refresh-room-btn", "chat-send-btn",
        "chat-input", "ping-btn", "home-button", "refresh-room-list", "room-setup",
        "room-actions", "room-badge", "navbar-room-controls", "room-name",
        "cur-match-type", "cur-match-status", "player-list", "playlist-items",
        "mods-verbose-container", "mod-settings-empty", "event-log", "toast", "tabs", "chat-messages",
        "popup-beatmap-id", "popup-ruleset-id", "popup-required-mods",
        "popup-allowed-mods", "popup-freestyle", "popup-edit-beatmap-id",
        "popup-edit-ruleset-id", "popup-edit-required-mods",
        "popup-edit-allowed-mods", "popup-edit-freestyle", "confirm-modal",
        "confirm-title", "confirm-body", "confirm-ok", "confirm-cancel",
        "sound-toggle", "dock-room-btn", "referee-list", "invite-ref-result",
        "overview-players", "overview-type", "overview-queue", "overview-lock",
        "overview-password", "overview-timer", "overview-start-countdown",
        "chat-autoscroll-btn", "chat-savelog-btn",
        "mod-presets-bar", "add-modal-presets", "edit-modal-presets",
        "manage-mod-presets-btn", "custom-preset-name",
        "custom-preset-required", "custom-preset-allowed", "custom-preset-freestyle",
        "custom-preset-save", "custom-preset-reset",
        "app-settings-btn", "app-settings-modal", "app-settings-close", "app-settings-close-x",
        "app-settings-tabs", "settings-panel-chat", "settings-panel-timer",
        "settings-panel-mod-presets", "settings-panel-room-defaults",
        "setting-language", "setting-chat-timestamps", "setting-chat-utc",
        "setting-timer-autocancel", "setting-timer-presets-list", "setting-timer-presets-reset",
        "setting-timer-preset-label", "setting-timer-preset-color", "setting-timer-preset-add",
        "setting-mod-presets-list",
        "setting-default-ruleset", "setting-default-beatmap", "setting-default-unlimited",
        "setting-default-max-participants", "setting-default-room-name",
        "app-settings-import", "app-settings-export", "app-settings-import-file", "app-settings-reset-all",
        "copy-scores-btn", "score-status", "score-copy-menu", "copy-team-scores", "copy-team-pp",
        "update-banner", "update-banner-text", "update-banner-download", "update-banner-dismiss"
    ];
    for (const id of ids) reg(makeEl("div", id));
    byId.get("timer-reason-clear").classList.add("hidden");
    byId.get("setting-language").value = "en";
    byId.get("refresh-room-btn").dataset.i18n = "nav.refresh";
    byId.get("chat-input").dataset.i18nPlaceholder = "chat.placeholder";
    byId.get("setting-chat-timestamps").checked = true;
    byId.get("setting-chat-utc").checked = false;
    byId.get("setting-timer-autocancel").checked = true;
    byId.get("setting-timer-preset-color").value = "neutral";
    byId.get("setting-default-unlimited").checked = true;
    const settingsTabsContainer = byId.get("app-settings-tabs");
    for (const tabKey of ["chat", "timer", "mod-presets", "room-defaults"]) {
        const tabBtn = makeEl("button", "", ["app-settings-tab"]);
        tabBtn.dataset.settingsTab = tabKey;
        settingsTabsContainer.appendChild(tabBtn);
    }

    for (const modalId of ["add-playlist-modal", "edit-playlist-modal", "invite-player-modal", "invite-ref-modal"]) {
        byId.get(modalId).appendChild(makeEl("div", "", ["modal-content"]));
    }

    const reqVerbose = reg(makeEl("div", "req-verbose-mods"));
    reqVerbose.appendChild(makeEl("div", "", ["mods-list"]));

    // Scores container
    const scoresContainer = reg(makeEl("div", "scores-container"));
    const scoreTeams = makeEl("div", "score-teams", ["hidden"]);
    byId.set("score-teams", scoreTeams);
    for (let i = 0; i < 2; i++) {
        const teamBox = makeEl("div", "", ["score"]);
        teamBox.appendChild(makeEl("div", "", ["score-team-total"]));
        teamBox.appendChild(makeEl("div", "", ["score-team-pp"]));
        teamBox.appendChild(makeEl("div", "", ["score-players"]));
        scoreTeams.appendChild(teamBox);
    }
    scoresContainer.appendChild(scoreTeams);
    scoresContainer.appendChild(makeEl("div", "", ["score-players-solo"]));

    // Radio buttons
    for (let i = 0; i < 2; i++) reg(makeEl("input", "", [], { name: "match_type", value: String(i) }));
    const makeTypeH2h = reg(makeEl("input", "", [], { name: "make_match_type", value: "head_to_head" }));
    makeTypeH2h.value = "head_to_head";
    makeTypeH2h.checked = true;
    const makeTypeTeam = reg(makeEl("input", "", [], { name: "make_match_type", value: "team_versus" }));
    makeTypeTeam.value = "team_versus";
    makeTypeTeam.checked = false;
    const timerModeNative = reg(makeEl("input", "", [], { name: "setting_timer_mode", value: "native" }));
    timerModeNative.value = "native";
    timerModeNative.checked = true;
    const timerModeLegacy = reg(makeEl("input", "", [], { name: "setting_timer_mode", value: "legacy" }));
    timerModeLegacy.value = "legacy";
    timerModeLegacy.checked = false;
    const defMatchH2h = reg(makeEl("input", "", [], { name: "setting_default_match_type", value: "head_to_head" }));
    defMatchH2h.value = "head_to_head";
    defMatchH2h.checked = true;
    const defMatchTeam = reg(makeEl("input", "", [], { name: "setting_default_match_type", value: "team_versus" }));
    defMatchTeam.value = "team_versus";
    defMatchTeam.checked = false;
    for (let i = 0; i < 3; i++) reg(makeEl("input", "", [], { name: "queue_mode", value: String(i) }));
    byId.get("make-room-unlimited").setAttribute("aria-pressed", "true");
    byId.get("settings-unlimited").setAttribute("aria-pressed", "false");

    // Templates
    reg(makeTemplate("tab-template", (frag) => {
        const div = makeEl("div", "", ["tab-item"]);
        div.appendChild(makeEl("span", "notification", ["hidden"]));
        div.appendChild(makeEl("span", "", ["tab-label"]));
        div.appendChild(makeEl("button", "", ["tab-detach-btn"]));
        frag.appendChild(div);
    }));
    reg(makeTemplate("player-item", (frag) => {
        const div = makeEl("div", "", ["player-item"]);
        div.appendChild(makeEl("span", "", ["player-team"]));
        div.appendChild(makeEl("span", "", ["player-slot"]));
        div.appendChild(makeEl("span", "", ["player-name"]));
        div.appendChild(makeEl("span", "", ["player-status"]));
        div.appendChild(makeEl("button", "", ["kick-btn"]));
        div.appendChild(makeEl("div", "player-mods", ["player-mods"]));
        frag.appendChild(div);
    }));
    reg(makeTemplate("empty-slot", (frag) => {
        const div = makeEl("div", "", ["player-item"]);
        div.appendChild(makeEl("span", "", ["player-team"]));
        div.appendChild(makeEl("span", "", ["player-slot"]));
        frag.appendChild(div);
    }));
    reg(makeTemplate("playlist-item", (frag) => {
        const wrap = makeEl("div", "playlist-current", ["playlist-current"]);
        const item = makeEl("div", "", ["playlist-item"]);
        item.appendChild(makeEl("span", "", ["playlist-item-id"]));
        item.appendChild(makeEl("span", "", ["playlist-item-ruleset"]));
        item.appendChild(makeEl("button", "edit-playlist-btn", ["edit-playlist-btn"]));
        wrap.appendChild(item);
        frag.appendChild(wrap);
    }));
    reg(makeTemplate("playlist-text", (frag) => {
        const div = makeEl("div", "", ["playlist-item-text"]);
        div.appendChild(makeEl("span", "", ["label"]));
        div.appendChild(makeEl("span", "", ["value"]));
        frag.appendChild(div);
    }));
    reg(makeTemplate("chat-message", (frag) => {
        const div = makeEl("div", "", ["chat-row"]);
        div.appendChild(makeEl("img", "", ["chat-avatar"]));
        div.appendChild(makeEl("div", "", ["chat-username"]));
        div.appendChild(makeEl("div", "", ["chat-message"]));
        div.appendChild(makeEl("div", "", ["chat-timestamp"]));
        frag.appendChild(div);
    }));
    reg(makeTemplate("sys-message", (frag) => {
        const div = makeEl("div", "", ["sys-row"]);
        div.appendChild(makeEl("div", "", ["sys-message"]));
        frag.appendChild(div);
    }));
    reg(makeTemplate("player-mods-verbose", (frag) => {
        const div = makeEl("div", "", ["mods-container"]);
        div.appendChild(makeEl("div", "", ["mods-user"]));
        div.appendChild(makeEl("div", "", ["mods-list"]));
        frag.appendChild(div);
    }));
    reg(makeTemplate("player-mod-item", (frag) => {
        const div = makeEl("div", "", ["mod-item"]);
        div.appendChild(makeEl("div", "", ["mod-item-name"]));
        div.appendChild(makeEl("div", "", ["mod-item-settings"]));
        frag.appendChild(div);
    }));
    reg(makeTemplate("player-score", (frag) => {
        const div = makeEl("div", "", ["score-row"]);
        div.appendChild(makeEl("span", "", ["score-player-name"]));
        const metrics = makeEl("span", "", ["score-player-metrics"]);
        metrics.appendChild(makeEl("span", "", ["score-player-score", "text-right"]));
        metrics.appendChild(makeEl("span", "", ["score-player-pp", "text-right"]));
        div.appendChild(metrics);
        frag.appendChild(div);
    }));

    const docListeners = {};
    const documentStub = {
        title: "APL Ref Client",
        documentElement: makeEl("html"),
        getElementById: (id) => byId.get(id) ?? root.getElementById(id),
        getElementsByName: (name) => byName.get(name) ?? [],
        querySelector: (sel) => root.querySelector(sel),
        querySelectorAll: (sel) => root.querySelectorAll(sel),
        createElement: (tag) => makeEl(tag),
        createDocumentFragment: () => new FakeFragment(),
        hasFocus: () => true,
        addEventListener: (type, fn) => {
            docListeners[type] ??= [];
            docListeners[type].push(fn);
        }
    };

    const clipboardWrites = [];
    const sentCommands = [];
    const sentMessages = [];
    const saveDialogCalls = [];
    const windowCalls = [];
    const openedReleaseUrls = [];
    const audioPlays = [];
    const eventHandlers = {};
    let chatHandler = null;
    let connectionUpdateHandler = null;
    let detachedRoomsChangedHandler = null;
    let roomUnreadChangedHandler = null;
    let roomReattachedHandler = null;
    let roomSyncedHandler = null;
    let refreshRoomListHandler = null;
    let updateAvailableHandler = null;
    let reportedMainRooms = [];
    const windowListeners = {};
    const storage = new Map();

    const apiState = {
        connected: false,
        roomsList: [901],
        joinResponses: {},
        scoresResponses: {},
        channelMessages: {},
        sendMessageImpl: async () => ({ success: true, data: {} }),
        closeRoomImpl: async () => ({ success: true, data: {} }),
        users: {
            1: { id: 1, username: "RefUser", avatar_url: "ref.png" },
            10: { id: 10, username: "PlayerRed", avatar_url: "p10.png" },
            20: { id: 20, username: "PlayerBlue", avatar_url: "p20.png" },
            30: { id: 30, username: "Chatter", avatar_url: "p30.png" }
        }
    };

    const onApi = {};
    for (const ev of [
        "Pong", "UserJoined", "UserLeft", "UserKicked", "UserBanned",
        "RefereeAdded", "RefereeRemoved", "RefereeInvited",
        "RoomSettingsChanged", "MatchStateChanged",
        "PlaylistItemAdded", "PlaylistItemChanged", "PlaylistItemRemoved",
        "RollCompleted", "UserStatusChanged", "UserModsChanged",
        "UserStyleChanged", "UserTeamChanged", "CountdownStarted",
        "CountdownStopped", "MatchStarted", "MatchAborted", "MatchCompleted"
    ]) {
        onApi[ev] = (cb) => {
            eventHandlers[ev] ??= [];
            eventHandlers[ev].push(cb);
        };
    }

    const sendApi = {
        ListRooms: async () => ({ success: true, data: { room_ids: [...apiState.roomsList] } }),
        JoinRoom: async (id) => {
            sentCommands.push(["JoinRoom", id]);
            return apiState.joinResponses[id] ?? { success: false, error: "Not found" };
        },
        CloseRoom: async (id) => {
            sentCommands.push(["CloseRoom", id]);
            return apiState.closeRoomImpl(id);
        },
        ChangeRoomSettings: async (id, settings) => {
            sentCommands.push(["ChangeRoomSettings", id, settings]);
            return { success: true, data: {} };
        },
        EditPlaylistItem: async (id, req) => {
            sentCommands.push(["EditPlaylistItem", id, req]);
            return { success: true, data: {} };
        },
        EditCurrentPlaylistItem: async (id, req) => {
            sentCommands.push(["EditCurrentPlaylistItem", id, req]);
            return { success: true, data: {} };
        },
        Ping: async (m) => ({ success: true, data: m }),
        MakeRoom: async (r) => {
            sentCommands.push(["MakeRoom", r]);
            if (typeof apiState.makeRoomImpl === "function") {
                return await apiState.makeRoomImpl(r);
            }
            return { success: true, data: r };
        },
        InvitePlayer: async () => ({ success: true, data: {} }),
        KickPlayer: async () => ({ success: true, data: {} }),
        BanUser: async () => ({ success: true, data: {} }),
        AddReferee: async (roomId, uid) => {
            sentCommands.push(["AddReferee", roomId, uid]);
            return { success: true, data: {} };
        },
        RemoveReferee: async (roomId, uid) => {
            sentCommands.push(["RemoveReferee", roomId, uid]);
            return { success: true, data: {} };
        },
        AddPlaylistItem: async (id, req) => {
            sentCommands.push(["AddPlaylistItem", id, req]);
            return { success: true, data: {} };
        },
        RemovePlaylistItem: async () => ({ success: true, data: {} }),
        Roll: async (id, req) => {
            sentCommands.push(["Roll", id, req]);
            return { success: true, data: {} };
        },
        MoveUser: async () => ({ success: true, data: {} }),
        SetLockState: async (id, req) => {
            sentCommands.push(["SetLockState", id, req]);
            return { success: true, data: {} };
        },
        StartMatch: async (id, req) => {
            sentCommands.push(["StartMatch", id, req]);
            if (typeof apiState.startMatchImpl === "function") {
                return await apiState.startMatchImpl(id, req);
            }
            return { success: true, data: {} };
        },
        StopMatchCountdown: async (id) => {
            sentCommands.push(["StopMatchCountdown", id]);
            return { success: true, data: {} };
        },
        AbortMatch: async (id) => {
            sentCommands.push(["AbortMatch", id]);
            return { success: true, data: {} };
        },
        StartTimer: async (id, req) => {
            sentCommands.push(["StartTimer", id, req]);
            if (typeof apiState.startTimerImpl === "function") {
                return await apiState.startTimerImpl(id, req);
            }
            return { success: true, data: {} };
        },
        StopTimer: async (id) => {
            sentCommands.push(["StopTimer", id]);
            return { success: true, data: {} };
        }
    };

    const windowStub = {
        version: "0.8.0-test",
        innerWidth: 1600,
        innerHeight: 900,
        console: { error: () => {} },
        addEventListener: (type, fn) => {
            windowListeners[type] ??= [];
            windowListeners[type].push(fn);
        },
        removeEventListener: (type, fn) => {
            if (!windowListeners[type]) return;
            windowListeners[type] = windowListeners[type].filter(f => f !== fn);
        },
        api: {
            send: sendApi,
            on: onApi,
            GetConnectionStatus: async () => ({ success: true, data: { connected: apiState.connected } }),
            onConnectionUpdate: (cb) => { connectionUpdateHandler = cb; },
            api: {
                onChatMessage: (cb) => { chatHandler = cb; },
                GetSelf: async () => ({ success: true, data: apiState.users[1] }),
                GetUser: async (id) => ({ success: true, data: apiState.users[id] ?? { id, username: `U${id}`, avatar_url: "" } }),
                GetChannelMessages: async (ch) => ({ success: true, data: apiState.channelMessages[ch] ?? [] }),
                SendMessage: async (ch, msg) => {
                    sentMessages.push([ch, msg]);
                    return apiState.sendMessageImpl(ch, msg);
                },
                GetBeatmap: async (id) => {
                    if (typeof apiState.getBeatmapImpl === "function") {
                        return await apiState.getBeatmapImpl(id);
                    }
                    return { success: true, data: { beatmapset: { title: `Map ${id}` }, version: "Insane", mode_int: 0 } };
                },
                GetScores: async (roomId, playlistId) => {
                    sentCommands.push(["GetScores", roomId, playlistId]);
                    return apiState.scoresResponses[`${roomId}:${playlistId}`] ?? { success: true, data: { scores: [] } };
                },
                CalculateScoresPP: async (scores, beatmapId, rulesetId) => {
                    sentCommands.push(["CalculateScoresPP", beatmapId, rulesetId]);
                    if (typeof apiState.calculateScoresPPImpl === "function") {
                        return await apiState.calculateScoresPPImpl(scores, beatmapId, rulesetId);
                    }
                    return { success: true, data: scores };
                },
                Log: async () => ({ success: true }),
                SaveDialog: async (title, filename, data) => {
                    saveDialogCalls.push({ title, filename, data });
                    return { success: true, data: { saved: true } };
                }
            },
            windows: {
                DetachRoom: async (roomId, snapshot, bounds) => {
                    windowCalls.push(["DetachRoom", roomId, snapshot, bounds]);
                    return { success: true, data: { detached: true, roomId } };
                },
                ConsumeDetachedSnapshot: async () => ({ success: true, data: null }),
                DockRoom: async (roomId, snapshot) => {
                    windowCalls.push(["DockRoom", roomId, snapshot]);
                    return { success: true, data: { docked: true, roomId } };
                },
                FocusDetachedRoom: async (roomId) => {
                    windowCalls.push(["FocusDetachedRoom", roomId]);
                    return { success: true, data: { focused: true } };
                },
                CloseDetachedWindow: async (roomId) => {
                    windowCalls.push(["CloseDetachedWindow", roomId]);
                    return { success: true, data: { closed: true } };
                },
                GetDetachedRooms: async () => ({ success: true, data: [] }),
                ReportMainRooms: async (ids) => {
                    reportedMainRooms = Array.isArray(ids) ? [...ids] : [];
                    windowCalls.push(["ReportMainRooms", ids]);
                    return { success: true };
                },
                ReportRoomUnread: async (roomId, level) => {
                    windowCalls.push(["ReportRoomUnread", roomId, level]);
                    return { success: true };
                },
                ForceRefreshAllRooms: async (roomId = null, options = {}) => {
                    sentCommands.push(["ForceRefreshAllRooms", roomId, options]);
                    const scope = new Set(reportedMainRooms);
                    if (roomId != null) scope.add(Number(roomId));
                    const synced = [];
                    for (const id of scope) {
                        const joinRes = apiState.joinResponses[id];
                        const payload = joinRes?.success
                            ? { roomId: id, success: true, data: joinRes.data, reloadProfiles: Boolean(options?.hard && (roomId == null || id === roomId)) }
                            : { roomId: id, success: false, error: joinRes?.error ?? "Not found", reloadProfiles: false };
                        synced.push(payload);
                        await roomSyncedHandler?.(payload);
                    }
                    refreshRoomListHandler?.([...apiState.roomsList]);
                    return {
                        success: true,
                        data: {
                            synced,
                            roomResult: synced.find(r => r.roomId === roomId) ?? null,
                            issues: [],
                            connected: true,
                            chatConnected: true
                        }
                    };
                },
                onDetachedRoomsChanged: (cb) => { detachedRoomsChangedHandler = cb; },
                onRoomUnreadChanged: (cb) => { roomUnreadChangedHandler = cb; },
                onRoomReattached: (cb) => { roomReattachedHandler = cb; },
                onRequestDockRoom: () => {},
                onRoomSynced: (cb) => { roomSyncedHandler = cb; },
                onRefreshRoomList: (cb) => { refreshRoomListHandler = cb; }
            },
            updater: {
                GetUpdateInfo: async () => ({ success: true, data: null }),
                OpenReleasePage: async (url) => {
                    openedReleaseUrls.push(url);
                    return { success: true };
                },
                onUpdateAvailable: (cb) => { updateAvailableHandler = cb; }
            }
        }
    };

    globalThis.window = windowStub;
    globalThis.document = documentStub;
    globalThis.localStorage = {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => { storage.set(k, String(v)); }
    };
    const realSetInterval = globalThis.setInterval;
    globalThis.setInterval = (...args) => {
        const handle = realSetInterval(...args);
        handle?.unref?.();
        return handle;
    };
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (...args) => {
        const handle = realSetTimeout(...args);
        handle?.unref?.();
        return handle;
    };
    Object.defineProperty(globalThis, "navigator", {
        value: { clipboard: { writeText: (t) => clipboardWrites.push(t) } },
        configurable: true
    });
    globalThis.Audio = class {
        constructor(src) { this.src = src; this.volume = 1; }
        play() { audioPlays.push(this.src); }
    };
    globalThis.fetch = async (input) => {
        const contents = await readFile(`src/renderer/${input}`, "utf8");
        return { json: async () => JSON.parse(contents) };
    };

    const emitEvent = (name, payload) => {
        for (const cb of eventHandlers[name] ?? []) cb(payload);
    };

    return {
        byId,
        byName,
        root,
        apiState,
        sentCommands,
        sentMessages,
        saveDialogCalls,
        windowCalls,
        openedReleaseUrls,
        audioPlays,
        clipboardWrites,
        emitEvent,
        emitChat: async (payload) => chatHandler(JSON.stringify(payload)),
        emitConnectionUpdate: (payload) => connectionUpdateHandler(payload),
        emitDetachedRoomsChanged: (ids) => detachedRoomsChangedHandler?.(ids),
        emitRoomUnreadChanged: (payload) => roomUnreadChangedHandler?.(payload),
        emitRoomReattached: async (payload) => roomReattachedHandler?.(payload),
        emitRoomSynced: async (payload) => roomSyncedHandler?.(payload),
        emitUpdateAvailable: (info) => updateAvailableHandler?.(info),
        dispatchWindowEvent: async (type, evt = {}) => {
            for (const fn of [...(windowListeners[type] ?? [])]) {
                await fn(evt);
            }
        },
        storage,
        flush: () => new Promise(r => realSetTimeout(r, 25))
    };
}

function makeRoomResponse(id, overrides = {}) {
    return {
        room_id: id,
        chat_channel_id: 9000 + id,
        name: `Room ${id}`,
        password: "secret",
        max_participants: 8,
        queue_mode: "host_only",
        state: { type: "team_versus", locked: false, slots: [10, 20] },
        referees: [{ user_id: 1 }],
        players: [
            { user_id: 10, team: "red", mods: [], status: "idle", style: null },
            { user_id: 20, team: "blue", mods: [], status: "idle", style: null }
        ],
        playlist: [
            {
                id: 500 + id,
                order: 0,
                beatmap_id: 12345,
                ruleset_id: 0,
                was_played: false,
                freestyle: false,
                required_mods: [{ acronym: "DT", settings: { speed_change: 1.2 } }],
                allowed_mods: []
            }
        ],
        ...overrides
    };
}

describe("apl-ref regression fixes", async () => {
    const env = setupEnvironment();
    await import("../../src/renderer/index.js");
    await env.flush();

    it("loads initial room list once delayed startup connection succeeds", async () => {
        assert.equal(env.byId.get("status-text").textContent, "Disconnected");
        assert.equal(env.byId.get("tabs").children.length, 0);

        env.apiState.connected = true;
        env.emitConnectionUpdate({ connected: true, reconnected: false });
        await env.flush();

        assert.equal(env.byId.get("status-text").textContent, "Connected");
        assert.equal(env.byId.get("tabs").querySelector('[data-room_id="901"]')?.querySelector(".tab-label")?.textContent, "901");

        env.apiState.roomsList = [];
        env.byId.get("tabs").innerHTML = "";
    });

    it("auto-scrolls for tall messages when at bottom, preserves position when scrolled up, and does not rebuild chat on updateUI", async () => {
        env.apiState.roomsList = [101, 102];
        env.apiState.joinResponses[101] = { success: true, data: makeRoomResponse(101) };
        env.apiState.joinResponses[102] = { success: true, data: makeRoomResponse(102) };

        window.switchRoom(101);
        await env.flush();

        const chatbox = env.byId.get("chat-messages");
        // Populate enough messages to exceed clientHeight (512px)
        for (let i = 0; i < 12; i++) {
            window.room().addChatMsg(`msg ${i}`, "PlayerRed", "p10.png", "2026-11-28T16:00:00Z", 1000 + i);
        }
        assert.strictEqual(chatbox.scrollTop, chatbox.scrollHeight - chatbox.clientHeight);

        // Tall message (>50px) while at bottom should still scroll to bottom
        const origAppend = chatbox.appendChild.bind(chatbox);
        chatbox.appendChild = (node) => {
            if (node.children?.[0]) node.children[0].measuredHeight = 96;
            return origAppend(node);
        };
        window.room().addChatMsg("very long multi-line message", "PlayerRed", "p10.png", "2026-11-28T16:01:00Z", 2000);
        assert.strictEqual(chatbox.scrollTop, chatbox.scrollHeight - chatbox.clientHeight);

        // Scroll up manually (>50px from bottom): neither new messages nor updateUI() should yank scrollTop
        chatbox.scrollTop = 40;
        const firstChildBefore = chatbox.children[0];
        window.room().addChatMsg("newer message while reading history", "PlayerBlue", "p20.png", "2026-11-28T16:02:00Z", 2001);
        assert.strictEqual(chatbox.scrollTop, 40);
        window.room().updateUI();
        assert.strictEqual(chatbox.scrollTop, 40);
        assert.strictEqual(chatbox.children[0], firstChildBefore);

        chatbox.appendChild = origAppend;
    });

    it("keeps background room chat when on another tab or Home, and preserves input on send failure", async () => {
        window.switchRoom(102);
        await env.flush();
        const chat102Before = env.byId.get("chat-messages").children.length;

        // Background room 101 receives chat while viewing room 102
        await env.emitChat({
            event: "chat.message.new",
            data: {
                messages: [{
                    message_id: 3001,
                    channel_id: 9101,
                    sender_id: 30,
                    content: "bg message",
                    timestamp: "2026-11-28T16:03:00Z"
                }]
            }
        });
        assert.strictEqual(env.byId.get("chat-messages").children.length, chat102Before);
        assert.ok(window.rooms()[101].msg_history.some(m => m.id === 3001));

        // Go Home: background room 101 still records incoming chat
        await env.byId.get("home-button").click();
        assert.strictEqual(window.room(), undefined);
        await env.emitChat({
            event: "chat.message.new",
            data: {
                messages: [{
                    message_id: 3002,
                    channel_id: 9101,
                    sender_id: 30,
                    content: "while on home",
                    timestamp: "2026-11-28T16:04:00Z"
                }]
            }
        });
        assert.ok(window.rooms()[101].msg_history.some(m => m.id === 3002));

        // Failed SendMessage preserves chat input text and logs a system message
        window.switchRoom(101);
        await env.flush();
        env.apiState.sendMessageImpl = async () => ({ success: false, error: "Network error" });
        env.byId.get("chat-input").value = "important ref notice";
        await env.byId.get("chat-send-btn").click();
        assert.strictEqual(env.byId.get("chat-input").value, "important ref notice");
        assert.ok(window.room().msg_history.at(-1).data[0].includes("Failed to send message"));
        env.apiState.sendMessageImpl = async () => ({ success: true, data: {} });
    });

    it("scopes scores per room and computes team totals even after a scored player leaves", async () => {
        window.switchRoom(102);
        await env.flush();

        // Player 10 leaves room 101 before scores are fetched
        env.emitEvent("UserLeft", { room_id: 101, user_id: 10 });
        await env.flush();
        assert.strictEqual(window.rooms()[101].players[10], undefined);

        env.apiState.scoresResponses["101:601"] = {
            success: true,
            data: {
                scores: [
                    { user_id: 10, total_score: 700000, pp: 345.67, user: { username: "PlayerRed" } },
                    { user_id: 20, total_score: 500000, pp: null, user: { username: "PlayerBlue" } }
                ]
            }
        };

        // Match completes in background room 101 while viewing room 102
        env.emitEvent("MatchCompleted", { room_id: 101, playlist_item_id: 601 });
        await env.flush();

        // Room 102 scores are untouched
        const teamBoxes = env.root.querySelectorAll(".score");
        assert.strictEqual(teamBoxes[0].querySelector(".score-team-total").textContent, "");

        // Switching to room 101 restores its team scores and PP including departed PlayerRed
        window.switchRoom(101);
        await env.flush();
        assert.strictEqual(teamBoxes[0].querySelector(".score-team-total").textContent, (700000).toLocaleString());
        assert.strictEqual(teamBoxes[1].querySelector(".score-team-total").textContent, (500000).toLocaleString());
        assert.strictEqual(teamBoxes[0].querySelector(".score-team-pp").textContent, "345.670 pp");
        assert.strictEqual(teamBoxes[1].querySelector(".score-team-pp").textContent, "-");
        assert.strictEqual(teamBoxes[0].querySelector(".score-player-score").textContent, (700000).toLocaleString());
        assert.strictEqual(teamBoxes[0].querySelector(".score-player-pp").textContent, "345.670 pp");
        assert.strictEqual(teamBoxes[1].querySelector(".score-player-pp").textContent, "-");
        // Verify formatPP precision: up to 3 decimals and at most 6 significant digits
        assert.strictEqual(window.formatPP(0), "0.000 pp");
        assert.strictEqual(window.formatPP(0.12345), "0.123 pp");
        assert.strictEqual(window.formatPP(4.6123), "4.612 pp");
        assert.strictEqual(window.formatPP(30.7126), "30.713 pp");
        assert.strictEqual(window.formatPP(232.751), "232.751 pp");
        assert.strictEqual(window.formatPP(999.9999), "1000.00 pp");
        assert.strictEqual(window.formatPP(1234.567), "1234.57 pp");
        assert.strictEqual(window.formatPP(9999.999), "10000.0 pp");
        assert.strictEqual(window.formatPP(12345.67), "12345.7 pp");
        assert.strictEqual(window.formatPP(99999.96), "100000 pp");
        assert.strictEqual(window.formatPP(123456.7), "123457 pp");
        assert.strictEqual(window.formatPP(1234567.8), "1234568 pp");
        assert.strictEqual(window.formatPP(232.751, true), "~232.751 pp");
        assert.strictEqual(window.formatPP(null), "-");

        // Locally calculated PP (pp_calculated: true) displays ~ prefix on both player row and team total
        env.apiState.scoresResponses["101:602"] = {
            success: true,
            data: {
                scores: [
                    { user_id: 10, total_score: 700000, pp: 232.751, pp_calculated: true, user: { username: "PlayerRed" } },
                    { user_id: 20, total_score: 500000, pp: 206.241, user: { username: "PlayerBlue" } }
                ]
            }
        };
        env.emitEvent("MatchCompleted", { room_id: 101, playlist_item_id: 602 });
        await env.flush();
        assert.strictEqual(teamBoxes[0].querySelector(".score-player-pp").textContent, "~232.751 pp");
        assert.strictEqual(teamBoxes[0].querySelector(".score-team-pp").textContent, "~232.751 pp");
        assert.strictEqual(teamBoxes[1].querySelector(".score-player-pp").textContent, "206.241 pp");
        assert.strictEqual(teamBoxes[1].querySelector(".score-team-pp").textContent, "206.241 pp");
        // Blue team rows mirror Red team rows across the center axis
        const redRow = teamBoxes[0].querySelector(".score-row");
        const blueRow = teamBoxes[1].querySelector(".score-row");
        assert.ok(!redRow.classList.contains("flex-row-reverse"));
        assert.ok(blueRow.classList.contains("flex-row-reverse"));
        assert.ok(blueRow.querySelector(".score-player-metrics").classList.contains("flex-row-reverse"));
        assert.ok(blueRow.querySelector(".score-player-pp").classList.contains("text-left"));
        // Team Versus shows full-width 2-column grid and hides empty solo container
        assert.ok(!env.byId.get("score-teams").classList.contains("hidden"));
        assert.ok(env.root.querySelector(".score-players-solo").classList.contains("hidden"));
    });

    it("preserves open settings edits, allows clearing password, and keeps mod settings on playlist edit", async () => {
        window.switchRoom(101);
        await env.flush();

        // Open settings dropdown and start editing
        await env.byId.get("settings-trigger").click();
        env.byId.get("settings-name").value = "Edited Room Name";
        env.byId.get("settings-password").value = "";

        // Room updateUI while dropdown is open must not overwrite user's edits
        window.room().updateUI();
        assert.strictEqual(env.byId.get("settings-name").value, "Edited Room Name");
        assert.strictEqual(env.byId.get("settings-password").value, "");

        // Applying sends empty password string to clear existing password
        env.sentCommands.length = 0;
        await env.byId.get("change-settings-btn").click();
        const settingsCall = env.sentCommands.find(c => c[0] === "ChangeRoomSettings");
        assert.ok(settingsCall);
        assert.strictEqual(settingsCall[2].name, "Edited Room Name");
        assert.strictEqual(settingsCall[2].password, "");

        // Edit playlist item: opens with formatted settings "DT[1.2]", toggling freestyle preserves it
        const editBtn = env.byId.get("playlist-items").querySelector(".edit-playlist-btn");
        await editBtn.click();
        assert.strictEqual(env.byId.get("popup-edit-required-mods").value, "DT[1.2]");
        env.byId.get("popup-edit-freestyle").checked = true;
        env.sentCommands.length = 0;
        await env.byId.get("edit-playlist-confirm").click();

        const editCall = env.sentCommands.find(c => c[0] === "EditPlaylistItem");
        assert.ok(editCall);
        assert.deepStrictEqual(editCall[2].required_mods, [{ acronym: "DT", settings: { speed_change: 1.2 } }]);
        assert.strictEqual(editCall[2].freestyle, true);

        // Edit playlist item with new custom mod settings DT[1.10] HD
        await editBtn.click();
        env.byId.get("popup-edit-required-mods").value = "DT[1.10] HD";
        env.byId.get("popup-edit-allowed-mods").value = "HR";
        env.sentCommands.length = 0;
        await env.byId.get("edit-playlist-confirm").click();

        const editCustomCall = env.sentCommands.find(c => c[0] === "EditPlaylistItem");
        assert.ok(editCustomCall);
        assert.deepStrictEqual(editCustomCall[2].required_mods, [
            { acronym: "DT", settings: { speed_change: 1.1 } },
            { acronym: "HD" }
        ]);
        assert.deepStrictEqual(editCustomCall[2].allowed_mods, [{ acronym: "HR" }]);

        // Invalid mod syntax keeps modal open and shows error without sending request
        await editBtn.click();
        env.byId.get("popup-edit-required-mods").value = "DT[abc]";
        env.sentCommands.length = 0;
        await env.byId.get("edit-playlist-confirm").click();
        assert.strictEqual(env.sentCommands.length, 0);
        assert.ok(env.byId.get("edit-playlist-modal").classList.contains("visible"));
        assert.ok(env.byId.get("edit-playlist-result").textContent.startsWith("Error:"));
        await env.byId.get("edit-playlist-cancel").click();

        // Add playlist item parses DT[1.10] instead of sending raw acronym "DT[1.10]"
        await env.byId.get("add-playlist-btn").click();
        env.byId.get("popup-beatmap-id").value = "22222";
        env.byId.get("popup-ruleset-id").value = "0";
        env.byId.get("popup-required-mods").value = "DT[1.10]";
        env.byId.get("popup-allowed-mods").value = "HD";
        env.sentCommands.length = 0;
        await env.byId.get("add-playlist-confirm").click();
        const addCall = env.sentCommands.find(c => c[0] === "AddPlaylistItem");
        assert.ok(addCall);
        assert.deepStrictEqual(addCall[2].required_mods, [{ acronym: "DT", settings: { speed_change: 1.1 } }]);
        assert.deepStrictEqual(addCall[2].allowed_mods, [{ acronym: "HD" }]);
    });

    it("fixes badge listener stacking, RefereeInvited routing, !mp map default ruleset, !mp close failure, UserKicked, and reconnect rejoin", async () => {
        // Switching back and forth must only fire one clipboard write on room-badge click
        window.switchRoom(102);
        window.switchRoom(101);
        await env.flush();
        env.clipboardWrites.length = 0;
        await env.byId.get("room-badge").click();
        assert.deepStrictEqual(env.clipboardWrites, ["https://osu.ppy.sh/multiplayer/rooms/101"]);

        // Cancel Start button label stays "Cancel Start" when Idle
        assert.strictEqual(env.byId.get("abort-match-btn").textContent, "Cancel Start");

        // RefereeInvited and Pong do not throw even when room is not in local rooms map
        assert.doesNotThrow(() => env.emitEvent("Pong", "hi"));
        assert.doesNotThrow(() => env.emitEvent("RefereeInvited", { room_id: 999 }));

        // !mp map without ruleset sends ruleset_id: 0 instead of NaN
        env.sentCommands.length = 0;
        env.byId.get("chat-input").value = "!mp map 77777";
        await env.byId.get("chat-send-btn").click();
        await env.flush();
        const mapCall = env.sentCommands.find(c => c[0] === "EditCurrentPlaylistItem");
        assert.ok(mapCall);
        assert.strictEqual(mapCall[2].beatmap_id, 77777);
        assert.strictEqual(mapCall[2].ruleset_id, 0);

        // !mp close requires confirmation and keeps room open on cancel or server failure
        env.sentCommands.length = 0;
        env.byId.get("chat-input").value = "!mp close";
        await env.byId.get("chat-send-btn").click();
        assert.ok(env.byId.get("confirm-modal").classList.contains("visible"));
        await env.byId.get("confirm-cancel").click();
        await env.flush();
        assert.strictEqual(env.sentCommands.some(c => c[0] === "CloseRoom"), false);

        env.apiState.closeRoomImpl = async () => ({ success: false, error: "Server rejected" });
        env.byId.get("chat-input").value = "!mp close";
        await env.byId.get("chat-send-btn").click();
        await env.byId.get("confirm-ok").click();
        await env.flush();
        assert.ok(window.rooms()[101]);
        assert.strictEqual(window.room().id, 101);
        env.apiState.closeRoomImpl = async () => ({ success: true, data: {} });

        // Main-process reconnect sync updates open room state seamlessly
        const rejoined101 = makeRoomResponse(101, { name: "Room 101 Rejoined" });
        env.apiState.joinResponses[101] = { success: true, data: rejoined101 };
        await env.emitRoomSynced({ roomId: 101, success: true, data: rejoined101 });
        await env.flush();
        assert.strictEqual(window.rooms()[101].name, "Room 101 Rejoined");

        // UserKicked for self exits room UI and removes room from cache
        env.emitEvent("UserKicked", { room_id: 101, kicked_user_id: 1 });
        await env.flush();
        assert.strictEqual(window.rooms()[101], undefined);
        assert.strictEqual(window.room(), null);
        assert.ok(env.byId.get("room-actions").classList.contains("hidden"));
    });

    it("handles review edge cases: remote password set, reconnect queue_mode retention, concurrent chat draft, and out-of-order scores", async () => {
        window.switchRoom(102);
        await env.flush();
        window.room().password = "";
        window.room().queue_mode = "all_players";

        // Open settings when password is empty; another referee sets password remotely
        await env.byId.get("settings-trigger").click();
        window.room().password = "remote-pw";
        env.byId.get("settings-name").value = "Renamed 102";
        env.sentCommands.length = 0;
        await env.byId.get("change-settings-btn").click();
        const settingsCall = env.sentCommands.find(c => c[0] === "ChangeRoomSettings");
        assert.ok(settingsCall);
        assert.strictEqual("password" in settingsCall[2], false);

        // Reconnect response omitting queue_mode keeps existing queue_mode
        const rejoinWithoutQueueMode = makeRoomResponse(102);
        delete rejoinWithoutQueueMode.queue_mode;
        env.apiState.joinResponses[102] = { success: true, data: rejoinWithoutQueueMode };
        await env.emitRoomSynced({ roomId: 102, success: true, data: rejoinWithoutQueueMode });
        await env.flush();
        assert.strictEqual(window.rooms()[102].queue_mode, "all_players");

        // Clicking Send / pressing Enter repeatedly while a previous SendMessage is in flight does not send duplicate messages,
        // and typing a new draft while in flight does not get wiped when the first send finishes.
        let resolveSend;
        env.sentMessages.length = 0;
        env.apiState.sendMessageImpl = () => new Promise(r => { resolveSend = r; });
        env.byId.get("chat-input").value = "first message";
        const sendPromise = env.byId.get("chat-send-btn").click();
        assert.strictEqual(env.byId.get("chat-input").value, "");
        await env.byId.get("chat-send-btn").click();
        await env.byId.get("chat-input").dispatch("keydown", { key: "Enter" });
        assert.strictEqual(env.sentMessages.length, 1);

        env.byId.get("chat-input").value = "next draft";
        resolveSend({ success: true, data: {} });
        await sendPromise;
        assert.strictEqual(env.byId.get("chat-input").value, "next draft");

        // IME composing Enter or key-repeat Enter does not send
        env.sentMessages.length = 0;
        env.apiState.sendMessageImpl = async () => ({ success: true, data: {} });
        await env.byId.get("chat-input").dispatch("keydown", { key: "Enter", isComposing: true });
        await env.byId.get("chat-input").dispatch("keydown", { key: "Enter", repeat: true });
        assert.strictEqual(env.sentMessages.length, 0);
        assert.strictEqual(env.byId.get("chat-input").value, "next draft");

        // ArrowUp / ArrowDown navigates sent history (messages & commands), deduplicates consecutive entries,
        // preserves unsent draft, resets on manual edit, and supports re-sending with Enter.
        const chatInput = env.byId.get("chat-input");
        chatInput.value = "gl hf";
        await env.byId.get("chat-send-btn").click();
        chatInput.value = "gl hf"; // consecutive duplicate should not create two history entries
        await env.byId.get("chat-send-btn").click();
        chatInput.value = "!mp listrefs";
        await env.byId.get("chat-send-btn").click();
        await env.flush();

        // Keep an unsent draft before navigating history
        chatInput.value = "wip draft";
        await chatInput.dispatch("keydown", { key: "ArrowUp" });
        assert.strictEqual(chatInput.value, "!mp listrefs");
        await chatInput.dispatch("keydown", { key: "ArrowUp" });
        assert.strictEqual(chatInput.value, "gl hf");
        await chatInput.dispatch("keydown", { key: "ArrowUp" });
        assert.strictEqual(chatInput.value, "first message");
        // Navigate back down through history to restore unsent draft
        await chatInput.dispatch("keydown", { key: "ArrowDown" });
        assert.strictEqual(chatInput.value, "gl hf");
        await chatInput.dispatch("keydown", { key: "ArrowDown" });
        assert.strictEqual(chatInput.value, "!mp listrefs");
        await chatInput.dispatch("keydown", { key: "ArrowDown" });
        assert.strictEqual(chatInput.value, "wip draft");

        // Manual edit exits history navigation; ArrowUp restarts from latest entry
        await chatInput.dispatch("keydown", { key: "ArrowUp" });
        assert.strictEqual(chatInput.value, "!mp listrefs");
        chatInput.value = "edited draft";
        await chatInput.dispatch("input", {});
        await chatInput.dispatch("keydown", { key: "ArrowUp" });
        assert.strictEqual(chatInput.value, "!mp listrefs");
        await chatInput.dispatch("keydown", { key: "ArrowDown" });
        assert.strictEqual(chatInput.value, "edited draft");

        // Resend a recalled message with Enter
        env.sentMessages.length = 0;
        await chatInput.dispatch("keydown", { key: "ArrowUp" });
        await chatInput.dispatch("keydown", { key: "ArrowUp" });
        assert.strictEqual(chatInput.value, "gl hf");
        await chatInput.dispatch("keydown", { key: "Enter" });
        assert.strictEqual(env.sentMessages.length, 1);
        assert.strictEqual(env.sentMessages[0][1], "gl hf");
        assert.strictEqual(chatInput.value, "");

        // Out-of-order score responses do not overwrite the newer match scores
        let resolveFirstScores;
        let resolveSecondScores;
        const origGetScores = window.api.api.GetScores;
        window.api.api.GetScores = (roomId, playlistId) => {
            if (playlistId === 701) return new Promise(r => { resolveFirstScores = r; });
            return new Promise(r => { resolveSecondScores = r; });
        };
        env.emitEvent("MatchCompleted", { room_id: 102, playlist_item_id: 701 });
        env.emitEvent("MatchCompleted", { room_id: 102, playlist_item_id: 702 });
        resolveSecondScores({
            success: true,
            data: { scores: [{ user_id: 10, total_score: 900000, user: { username: "PlayerRed" } }] }
        });
        await env.flush();
        resolveFirstScores({
            success: true,
            data: { scores: [{ user_id: 10, total_score: 100000, user: { username: "PlayerRed" } }] }
        });
        await env.flush();
        assert.strictEqual(window.rooms()[102].last_scores.red_total, 900000);
        window.api.api.GetScores = origGetScores;
    });

    it("isolates event log and verbose mods per room, guards rapid switchRoom, and supports Force Refresh", async () => {
        env.apiState.joinResponses[103] = {
            success: true,
            data: makeRoomResponse(103, {
                players: [
                    { user_id: 10, team: "red", mods: [{ acronym: "DT", settings: { speed_change: 1.25 } }], status: "idle", style: null }
                ],
                playlist: [
                    {
                        id: 603,
                        order: 0,
                        beatmap_id: 55555,
                        ruleset_id: 0,
                        was_played: true,
                        freestyle: false,
                        required_mods: [],
                        allowed_mods: []
                    }
                ]
            })
        };
        env.apiState.scoresResponses["103:603"] = {
            success: true,
            data: {
                scores: [
                    { user_id: 10, total_score: 888888, pp: 410.2, user: { username: "PlayerRed" } }
                ]
            }
        };

        // Switch to 103 (has verbose player mod DT 1.25x, no map required mod settings) then back to 102 (has map DT[1.2], no verbose player mods)
        window.switchRoom(103);
        await env.flush();
        assert.strictEqual(env.byId.get("mods-verbose-container").children.length, 1);
        assert.ok(env.byId.get("req-verbose-mods").classList.contains("hidden"));
        assert.ok(env.byId.get("mod-settings-empty").classList.contains("hidden"));

        // Emit room-scoped events in 103 and 102
        env.emitEvent("MatchAborted", { room_id: 103 });
        env.emitEvent("MatchStarted", { room_id: 102 });
        await env.flush();
        const log103Text = env.byId.get("event-log").children.map(c => c.children[0].textContent).join("|");
        assert.ok(log103Text.includes("MatchAborted"));
        assert.ok(!log103Text.includes("MatchStarted"));

        window.switchRoom(102);
        await env.flush();
        // Verbose mods from 103 must be cleared in 102, while Current Map DT[1.2] stays visible
        assert.strictEqual(env.byId.get("mods-verbose-container").children.length, 0);
        assert.ok(!env.byId.get("req-verbose-mods").classList.contains("hidden"));
        assert.ok(env.byId.get("mod-settings-empty").classList.contains("hidden"));
        const log102Text = env.byId.get("event-log").children.map(c => c.children[0].textContent).join("|");
        assert.ok(log102Text.includes("MatchStarted"));
        assert.ok(!log102Text.includes("MatchAborted"));

        // Rapid switch to unjoined room 104 then back to 102: late JoinRoom(104) must not steal focus
        let resolve104;
        const origJoin = window.osu.JoinRoom;
        window.osu.JoinRoom = (id) => {
            if (id === 104) return new Promise(r => { resolve104 = r; });
            return origJoin(id);
        };
        window.switchRoom(104);
        window.switchRoom(102);
        resolve104({ success: true, data: makeRoomResponse(104) });
        await env.flush();
        assert.strictEqual(window.room().id, 102);
        assert.ok(window.rooms()[104]);
        assert.strictEqual(window.rooms()[104].active, false);
        window.osu.JoinRoom = origJoin;

        // Force Refresh reconnects SignalR first, rejoins open rooms, and keeps actual last completed item (not higher ID)
        window.switchRoom(103);
        await env.flush();
        env.apiState.joinResponses[103] = {
            success: true,
            data: makeRoomResponse(103, {
                name: "Room 103 Force Refreshed",
                playlist: [
                    {
                        id: 603,
                        order: 0,
                        beatmap_id: 55555,
                        ruleset_id: 0,
                        was_played: true,
                        freestyle: false,
                        required_mods: [],
                        allowed_mods: []
                    },
                    {
                        id: 605,
                        order: 1,
                        beatmap_id: 55556,
                        ruleset_id: 0,
                        was_played: true,
                        freestyle: false,
                        required_mods: [],
                        allowed_mods: []
                    }
                ]
            })
        };
        env.sentCommands.length = 0;
        await env.byId.get("refresh-room-btn").click();
        await env.flush();
        assert.strictEqual(env.sentCommands[0][0], "ForceRefreshAllRooms");
        assert.strictEqual(window.rooms()[103].name, "Room 103 Force Refreshed");
        assert.strictEqual(window.rooms()[103].last_completed_playlist_id, 603);
        assert.match(env.byId.get("score-status").textContent, /Check play order.*603/);
        assert.strictEqual(window.rooms()[103].last_scores.red_total, 888888);
        assert.strictEqual(env.root.querySelectorAll(".score")[0].querySelector(".score-player-pp").textContent, "410.200 pp");

        // When neither Current Map nor players have custom mod settings, hide Current Map card and show empty placeholder
        env.emitEvent("UserModsChanged", { room_id: 103, user_id: 10, mods: [{ acronym: "HD" }] });
        await env.flush();
        assert.ok(env.byId.get("req-verbose-mods").classList.contains("hidden"));
        assert.strictEqual(env.byId.get("mods-verbose-container").children.length, 0);
        assert.ok(!env.byId.get("mod-settings-empty").classList.contains("hidden"));

        // Burst of 250 events in room 102 must not evict room 103's event history
        for (let i = 0; i < 250; i++) {
            env.emitEvent("CountdownStopped", { room_id: 102 });
        }
        window.switchRoom(103);
        await env.flush();
        const preserved103 = env.byId.get("event-log").children.map(c => c.children[0].textContent).join("|");
        assert.ok(preserved103.includes("MatchAborted"));

        // Expand/Collapse Events button toggles grid ratio, label, and aria-expanded
        const rightbar = env.byId.get("room-rightbar");
        const expandBtn = env.byId.get("expand-events");
        rightbar.classList.add("grid-rows-[5fr_5fr_2fr]");
        await expandBtn.click();
        assert.strictEqual(expandBtn.textContent, "Collapse");
        assert.strictEqual(expandBtn.getAttribute("aria-expanded"), "true");
        assert.ok(rightbar.classList.contains("grid-rows-[1fr_1fr_4fr]"));
        assert.ok(!rightbar.classList.contains("grid-rows-[5fr_5fr_2fr]"));
        await expandBtn.click();
        assert.strictEqual(expandBtn.textContent, "Expand");
        assert.strictEqual(expandBtn.getAttribute("aria-expanded"), "false");
        assert.ok(rightbar.classList.contains("grid-rows-[5fr_5fr_2fr]"));
        assert.ok(!rightbar.classList.contains("grid-rows-[1fr_1fr_4fr]"));
    });

    it("renders timer & server countdown remaining time, room overview, slot numbers, and status badges", async () => {
        env.apiState.roomsList = [102, 103, 201];
        env.apiState.joinResponses[201] = {
            success: true,
            data: makeRoomResponse(201, {
                name: "Overview Test",
                password: "pw",
                max_participants: 4,
                queue_mode: "all_players_round_robin",
                state: { type: "team_versus", locked: true, slots: [10, null, 20, null] },
                referees: [{ user_id: 1 }, { user_id: 2 }],
                players: [
                    { user_id: 10, team: "red", mods: [], status: "ready", style: null },
                    { user_id: 20, team: "blue", mods: [], status: "spectating", style: null }
                ]
            })
        };
        env.apiState.users[2] = { id: 2, username: "CoRef", avatar_url: "r2.png" };

        window.switchRoom(201);
        await env.flush();

        // Room overview pills (ready count excludes spectating players and referees)
        assert.strictEqual(env.byId.get("overview-players").textContent, "Players 2/4 (1/1 ready)");
        assert.strictEqual(env.byId.get("overview-type").textContent, "Team Versus");
        assert.strictEqual(env.byId.get("overview-queue").textContent, "Round Robin");
        assert.strictEqual(env.byId.get("overview-lock").textContent, "Locked");
        assert.ok(!env.byId.get("overview-password").classList.contains("hidden"));
        assert.strictEqual(env.byId.get("add-referee").textContent, "Referees (2)");

        // Slot numbers (including empty slots) & status color classes
        const playerItems = env.byId.get("player-list").children;
        assert.strictEqual(playerItems.length, 4);
        assert.strictEqual(playerItems[0].querySelector(".player-slot").textContent, "#1");
        assert.strictEqual(playerItems[1].querySelector(".player-slot").textContent, "#2");
        assert.strictEqual(playerItems[2].querySelector(".player-slot").textContent, "#3");
        assert.strictEqual(playerItems[3].querySelector(".player-slot").textContent, "#4");
        assert.ok(playerItems[0].querySelector(".player-status").classList.contains("status-badge-ready"));
        assert.ok(playerItems[2].querySelector(".player-status").classList.contains("status-badge-spectating"));

        // Default Native Server Timer mode & Legacy Chat Timer fallback via App Settings
        env.sentCommands.length = 0;
        await env.byId.get("timer-120").click();
        assert.deepEqual(env.sentCommands, [["StartTimer", 201, { duration: 120 }]]);
        env.emitEvent("CountdownStarted", { room_id: 201, countdown_id: 8, seconds: 120, type: "timer" });
        await env.flush();
        assert.strictEqual(env.byId.get("overview-timer").textContent, "Timer 02:00");
        assert.ok(!env.byId.get("overview-timer").classList.contains("hidden"));

        env.sentCommands.length = 0;
        await env.byId.get("stop-countdown-btn").click();
        assert.deepEqual(env.sentCommands, [["StopTimer", 201]]);
        env.sentCommands.length = 0;
        env.emitEvent("CountdownStopped", { room_id: 201, countdown_id: 8, type: "timer" });
        await env.flush();
        assert.ok(env.byId.get("overview-timer").classList.contains("hidden"));
        // CountdownStopped 仅清理本地状态，绝不能回环再次发送 StopTimer
        assert.deepEqual(env.sentCommands, []);

        // Switch to Legacy Chat Timer fallback and verify local chat announcements
        const timerModeRadios = env.byName.get("setting_timer_mode");
        timerModeRadios[0].checked = false;
        timerModeRadios[1].checked = true;
        await timerModeRadios[1].dispatch("change");
        try {
            env.sentCommands.length = 0;
            env.sentMessages.length = 0;
            await env.byId.get("timer-120").click();
            assert.deepEqual(env.sentCommands, []);
            assert.ok(env.sentMessages.some(m => m[1] === "Started a countdown for 120 seconds"));
            assert.strictEqual(env.byId.get("overview-timer").textContent, "Timer 02:00");
            assert.ok(!env.byId.get("overview-timer").classList.contains("hidden"));
            await env.byId.get("stop-countdown-btn").click();
            assert.deepEqual(env.sentCommands, []);
            assert.ok(env.byId.get("overview-timer").classList.contains("hidden"));
        } finally {
            timerModeRadios[0].checked = true;
            timerModeRadios[1].checked = false;
            await timerModeRadios[0].dispatch("change");
        }

        // Server CountdownStarted & CountdownStopped
        env.emitEvent("CountdownStarted", { room_id: 201, countdown_id: 9, seconds: 10, type: "match_start" });
        await env.flush();
        assert.strictEqual(env.byId.get("cur-match-status").textContent, "Countdown");
        assert.strictEqual(env.byId.get("overview-start-countdown").textContent, "Start 00:10");
        assert.ok(!env.byId.get("overview-start-countdown").classList.contains("hidden"));

        env.emitEvent("CountdownStopped", { room_id: 201, countdown_id: 9, type: "match_start" });
        await env.flush();
        assert.strictEqual(env.byId.get("cur-match-status").textContent, "Idle");
        assert.ok(env.byId.get("overview-start-countdown").classList.contains("hidden"));
    });

    it("colors chat senders by team/ref, supports chat toolbar toggles & Save Log, and preserves scroll position", async () => {
        window.switchRoom(201);
        await env.flush();

        // Populate chat from Red player, Blue player, Ref, and unrelated bystander
        await env.emitChat({
            event: "chat.message.new",
            data: {
                messages: [
                    { message_id: 5001, channel_id: 9201, sender_id: 10, content: "red msg", timestamp: "2026-11-29T08:00:05Z" },
                    { message_id: 5002, channel_id: 9201, sender_id: 20, content: "blue msg", timestamp: "2026-11-29T08:00:10Z" },
                    { message_id: 5003, channel_id: 9201, sender_id: 1, content: "ref msg", timestamp: "2026-11-29T08:00:15Z" },
                    { message_id: 5004, channel_id: 9201, sender_id: 30, content: "bystander msg", timestamp: "2026-11-29T08:00:20Z" }
                ]
            }
        });
        await env.flush();

        const rows = env.byId.get("chat-messages").querySelectorAll(".chat-row");
        assert.ok(rows[0].querySelector(".chat-username").classList.contains("chat-user-red"));
        assert.ok(rows[1].querySelector(".chat-username").classList.contains("chat-user-blue"));
        assert.ok(rows[2].querySelector(".chat-username").classList.contains("chat-user-ref"));
        assert.ok(rows[2].querySelector(".chat-username").textContent.includes("[REF]"));
        // Bystander chatter must NOT be added to referees list or styled as referee
        assert.ok(!rows[3].querySelector(".chat-username").classList.contains("chat-user-ref"));
        assert.strictEqual(window.rooms()[201].getRefereesList().some(r => r.id === 30), false);

        // Team change updates existing message sender color in-place
        env.emitEvent("UserTeamChanged", { room_id: 201, user_id: 10, team: "blue" });
        await env.flush();
        assert.ok(rows[0].querySelector(".chat-username").classList.contains("chat-user-blue"));

        // Toggle UTC and Timestamps inside App Settings modal
        await env.byId.get("app-settings-btn").click();
        assert.ok(env.byId.get("app-settings-modal").classList.contains("visible"));
        const utcCheckbox = env.byId.get("setting-chat-utc");
        utcCheckbox.checked = true;
        await utcCheckbox.dispatch("change");
        assert.strictEqual(rows[0].querySelector(".chat-timestamp").textContent, "08:00:05 UTC");

        const tsCheckbox = env.byId.get("setting-chat-timestamps");
        tsCheckbox.checked = false;
        await tsCheckbox.dispatch("change");
        assert.ok(rows[0].querySelector(".chat-timestamp").classList.contains("hidden"));
        tsCheckbox.checked = true;
        await tsCheckbox.dispatch("change");
        assert.ok(!rows[0].querySelector(".chat-timestamp").classList.contains("hidden"));
        await env.byId.get("app-settings-close").click();
        assert.ok(!env.byId.get("app-settings-modal").classList.contains("visible"));

        // Save Log toolbar button uses current UTC formatting
        env.saveDialogCalls.length = 0;
        await env.byId.get("chat-savelog-btn").click();
        assert.strictEqual(env.saveDialogCalls.length, 1);
        assert.ok(env.saveDialogCalls[0].data.includes("[08:00:05 UTC] PlayerRed: red msg"));

        // AutoScroll toggle disables automatic scroll-to-bottom when turned off
        const chatbox = env.byId.get("chat-messages");
        for (let i = 0; i < 12; i++) {
            window.room().addChatMsg(`pad ${i}`, "Chatter", "p30.png", "2026-11-29T08:01:00Z", 5100 + i, 30);
        }
        await env.byId.get("chat-autoscroll-btn").click(); // turn OFF
        const prevMax = chatbox.scrollHeight - chatbox.clientHeight;
        assert.strictEqual(chatbox.scrollTop, prevMax);
        window.room().addChatMsg("should not yank", "Chatter", "p30.png", "2026-11-29T08:02:00Z", 5200, 30);
        assert.strictEqual(chatbox.scrollTop, prevMax);
        await env.byId.get("chat-autoscroll-btn").click(); // turn ON -> jumps to bottom
        assert.strictEqual(chatbox.scrollTop, chatbox.scrollHeight - chatbox.clientHeight);
    });

    it("manages referees modal (view/remove) and !mp listrefs, plus built-in and custom mod presets", async () => {
        window.switchRoom(201);
        await env.flush();

        // Open referees modal and verify self vs removable co-ref
        await env.byId.get("add-referee").click();
        const refRows = env.byId.get("referee-list").children;
        assert.strictEqual(refRows.length, 2);
        assert.strictEqual(refRows[0].querySelector(".remove-ref-btn"), null); // self cannot be removed
        const removeBtn = refRows[1].querySelector(".remove-ref-btn");
        assert.ok(removeBtn);

        // Remove co-ref with confirmation
        env.sentCommands.length = 0;
        const removePromise = removeBtn.click();
        await env.byId.get("confirm-ok").click();
        await removePromise;
        assert.ok(env.sentCommands.some(c => c[0] === "RemoveReferee" && c[1] === 201 && c[2] === 2));

        // !mp listrefs prints current referees instead of Unimplemented
        env.byId.get("chat-input").value = "!mp listrefs";
        await env.byId.get("chat-send-btn").click();
        await env.flush();
        const lastSys = window.room().msg_history.at(-1).data[0];
        assert.ok(lastSys.includes("Referees (1): RefUser (#1) [You]"));

        // Default presets are concise (NM, HD, HR, DT, FM) and FM applies legal FreeMods
        const defaultLabels = env.byId.get("mod-presets-bar").children.map(b => b.children[0]?.textContent);
        assert.deepStrictEqual(defaultLabels, ["NM", "HD", "HR", "DT", "FM"]);

        env.sentCommands.length = 0;
        const fmBtn = env.byId.get("mod-presets-bar").children.find(b => b.dataset.preset_id === "default-fm");
        assert.ok(fmBtn);
        await fmBtn.click();
        const presetCall = env.sentCommands.find(c => c[0] === "EditCurrentPlaylistItem");
        assert.ok(presetCall);
        assert.deepStrictEqual(presetCall[2].required_mods, []);
        assert.ok(presetCall[2].allowed_mods.length > 0);

        // Any default preset (e.g. DT) can be removed by the user
        const dtBtn = env.byId.get("mod-presets-bar").children.find(b => b.dataset.preset_id === "default-dt");
        await dtBtn.querySelector(".preset-delete-btn").click();
        assert.deepStrictEqual(
            env.byId.get("mod-presets-bar").children.map(b => b.children[0]?.textContent),
            ["NM", "HD", "HR", "FM"]
        );

        // Custom Mod Preset creation via App Settings -> Mod Presets tab, modal autofill, deletion, and reset
        await env.byId.get("manage-mod-presets-btn").click();
        assert.ok(env.byId.get("app-settings-modal").classList.contains("visible"));
        assert.ok(!env.byId.get("settings-panel-mod-presets").classList.contains("hidden"));
        env.byId.get("custom-preset-name").value = "DT1.2";
        env.byId.get("custom-preset-required").value = "DT[1.2]";
        env.byId.get("custom-preset-allowed").value = "HD";
        env.byId.get("custom-preset-freestyle").checked = true;
        await env.byId.get("custom-preset-save").click();
        await env.byId.get("app-settings-close").click();

        const customBtn = env.byId.get("mod-presets-bar").children.find(b => b.children[0]?.textContent === "DT1.2");
        assert.ok(customBtn);

        // Click matching preset inside Edit Playlist Modal to fill fields
        const editModalPresetBtn = env.byId.get("edit-modal-presets").children.find(b => b.textContent === "DT1.2");
        assert.ok(editModalPresetBtn);
        await editModalPresetBtn.click();
        assert.strictEqual(env.byId.get("popup-edit-required-mods").value, "DT[1.2]");
        assert.strictEqual(env.byId.get("popup-edit-allowed-mods").value, "HD");
        assert.strictEqual(env.byId.get("popup-edit-freestyle").checked, true);

        // Delete custom preset & reset back to default 5 presets
        await customBtn.querySelector(".preset-delete-btn").click();
        assert.strictEqual(env.byId.get("mod-presets-bar").children.some(b => b.children[0]?.textContent === "DT1.2"), false);
        await env.byId.get("custom-preset-reset").click();
        assert.deepStrictEqual(
            env.byId.get("mod-presets-bar").children.map(b => b.children[0]?.textContent),
            ["NM", "HD", "HR", "DT", "FM"]
        );
    });

    it("tracks tiered unread alerts across tab refreshes, respects mute, detaches/reattaches tabs, and shows update banner", async () => {
        env.apiState.roomsList = [102, 201];
        await env.byId.get("refresh-room-list").click();
        await env.flush();

        // View room 102 while room 201 stays in background
        window.switchRoom(102);
        await env.flush();

        // General chat in background room 201 -> blue unread dot (no alert chime)
        env.audioPlays.length = 0;
        await env.emitChat({
            event: "chat.message.new",
            data: {
                messages: [{ message_id: 6001, channel_id: 9201, sender_id: 20, content: "gl hf", timestamp: "2026-11-29T08:10:00Z" }]
            }
        });
        const tab201 = env.byId.get("tabs").querySelector('[data-room_id="201"]');
        const dot201 = tab201.querySelector("#notification");
        assert.ok(!dot201.classList.contains("hidden"));
        assert.ok(dot201.classList.contains("bg-sky-400"));
        assert.strictEqual(env.audioPlays.length, 0);

        // Keyword "ref" in background room 201 -> escalates to alert badge & plays sound
        await env.emitChat({
            event: "chat.message.new",
            data: {
                messages: [{ message_id: 6002, channel_id: 9201, sender_id: 20, content: "hey ref please abort", timestamp: "2026-11-29T08:10:05Z" }]
            }
        });
        assert.ok(dot201.classList.contains("ring-red-500"));
        assert.strictEqual(env.audioPlays.length, 1);

        // Refreshing room list rebuilds tabs but preserves unread alert state
        await env.byId.get("refresh-room-list").click();
        await env.flush();
        const rebuiltDot = env.byId.get("tabs").querySelector('[data-room_id="201"]').querySelector("#notification");
        assert.ok(!rebuiltDot.classList.contains("hidden"));
        assert.ok(rebuiltDot.classList.contains("ring-red-500"));

        // Muting sound suppresses future audio alerts
        await env.byId.get("sound-toggle").click();
        assert.strictEqual(env.byId.get("sound-toggle").textContent, "🔇");
        env.audioPlays.length = 0;
        window.rooms()[201].sendNotification("ready");
        assert.strictEqual(env.audioPlays.length, 0);
        await env.byId.get("sound-toggle").click(); // unmute

        // Canceling a pointer drag with Escape must NOT detach the tab
        env.windowCalls.length = 0;
        const tab201After = env.byId.get("tabs").querySelector('[data-room_id="201"]');
        await tab201After.dispatch("pointerdown", { button: 0, clientX: 200, clientY: 20 });
        await env.dispatchWindowEvent("pointermove", { clientX: 240, clientY: 140 });
        await env.dispatchWindowEvent("keydown", { key: "Escape" });
        await env.dispatchWindowEvent("pointerup", { clientX: 240, clientY: 140, screenX: 500, screenY: 220 });
        await env.flush();
        assert.strictEqual(env.windowCalls.some(c => c[0] === "DetachRoom"), false);

        // Completed pointer release outside tab bar detaches the tab with coordinates
        await tab201After.dispatch("pointerdown", { button: 0, clientX: 200, clientY: 20 });
        await env.dispatchWindowEvent("pointermove", { clientX: 400, clientY: 160 });
        await env.dispatchWindowEvent("pointerup", { clientX: 400, clientY: 160, screenX: 500, screenY: 220 });
        await env.flush();
        const detachCall = env.windowCalls.find(c => c[0] === "DetachRoom" && c[1] === 201);
        assert.ok(detachCall);
        assert.strictEqual(window.rooms()[201], undefined);
        const transferredSnapshot = detachCall[2];
        assert.ok(transferredSnapshot.msg_history.some(m => m.id === 6002));
        assert.deepStrictEqual(detachCall[3], { x: 500, y: 220 });

        // Once marked detached, clicking its tab focuses the detached window instead of rejoining
        env.emitDetachedRoomsChanged([201]);
        assert.ok(tab201After.classList.contains("tab-detached"));
        env.windowCalls.length = 0;
        await tab201After.click();
        assert.ok(env.windowCalls.some(c => c[0] === "FocusDetachedRoom" && c[1] === 201));

        // Detached room unread alerts relayed from detached window update and clear the main tab dot
        env.emitRoomUnreadChanged({ roomId: 201, level: 2 });
        assert.ok(!tab201After.querySelector("#notification").classList.contains("hidden"));
        assert.ok(tab201After.querySelector("#notification").classList.contains("ring-red-500"));
        env.emitRoomUnreadChanged({ roomId: 201, level: 0 });
        assert.ok(tab201After.querySelector("#notification").classList.contains("hidden"));

        // Docking back restores snapshot seamlessly into main window
        env.emitDetachedRoomsChanged([]);
        await env.emitRoomReattached({ roomId: 201, snapshot: transferredSnapshot });
        await env.flush();
        assert.ok(window.rooms()[201]);
        assert.strictEqual(window.room().id, 201);
        assert.ok(window.rooms()[201].msg_history.some(m => m.id === 6002));

        // Startup update banner displays, opens trusted release page, and dismisses
        const releaseUrl = "https://github.com/MizuIro-H/apl-ref-mzir/releases/tag/v0.8.0-mzir-4";
        env.emitUpdateAvailable({ hasUpdate: true, latestVersion: "v0.8.0-mzir-4", releaseUrl });
        assert.ok(!env.byId.get("update-banner").classList.contains("hidden"));
        assert.ok(env.byId.get("update-banner-text").textContent.includes("v0.8.0-mzir-4"));
        await env.byId.get("update-banner-download").click();
        assert.deepStrictEqual(env.openedReleaseUrls, [releaseUrl]);
        await env.byId.get("update-banner-dismiss").click();
        assert.ok(env.byId.get("update-banner").classList.contains("hidden"));
    });

    it("handles Codex review edge cases: deduped joins, unopened pop-out hydration, coexisting countdowns, pending ref retention, and cross-window storage sync", async () => {
        // 1. Concurrent switchRoom + detachRoomById on unopened room 205 issues only ONE JoinRoom
        //    and synchronously seeds player state in the snapshot even before GetUser/history finish.
        env.apiState.joinResponses[205] = {
            success: true,
            data: makeRoomResponse(205, {
                name: "Unopened Room 205",
                players: [
                    { user_id: 10, team: "red", mods: [{ acronym: "HD" }], status: "ready", style: null }
                ]
            })
        };
        env.apiState.channelMessages[9205] = [
            { message_id: 7001, sender_id: 10, content: "early history", timestamp: "2026-11-29T09:00:00Z", sender: { id: 10, username: "PlayerRed", avatar_url: "p10.png" } }
        ];
        let resolve205Join;
        const origJoin = window.osu.JoinRoom;
        const origGetChannelMessages = window.api.api.GetChannelMessages;
        let allowHistory205 = false;
        let join205Count = 0;
        window.osu.JoinRoom = (id) => {
            if (id === 205) {
                join205Count++;
                return new Promise(r => { resolve205Join = r; });
            }
            return origJoin(id);
        };
        window.api.api.GetChannelMessages = (ch) => {
            if (ch === 9205 && !allowHistory205) {
                // 模拟首次拆窗瞬间历史请求尚未返回
                return new Promise(() => {});
            }
            return origGetChannelMessages(ch);
        };

        env.windowCalls.length = 0;
        window.switchRoom(205);
        const detachPromise = window.detachRoomById(205);
        resolve205Join(env.apiState.joinResponses[205]);
        await detachPromise;
        window.osu.JoinRoom = origJoin;

        assert.strictEqual(join205Count, 1);
        const detach205 = env.windowCalls.find(c => c[0] === "DetachRoom" && c[1] === 205);
        assert.ok(detach205);
        // Player 10 must already be seeded synchronously in snapshot with team & status
        assert.strictEqual(detach205[2].players["10"].team, "red");
        assert.strictEqual(detach205[2].players["10"].status, "ready");
        assert.strictEqual(detach205[2].history_loaded, false);

        // Restoring that snapshot hydrates chat history & real username in receiving window
        allowHistory205 = true;
        await env.emitRoomReattached({ roomId: 205, snapshot: detach205[2] });
        await env.flush();
        window.api.api.GetChannelMessages = origGetChannelMessages;
        assert.strictEqual(window.rooms()[205].players[10].user.username, "PlayerRed");
        assert.ok(window.rooms()[205].msg_history.some(m => m.id === 7001));

        // 2. Coexisting match_start and server_shutting_down countdowns do not overwrite each other
        env.emitEvent("CountdownStarted", { room_id: 205, countdown_id: 11, seconds: 10, type: "match_start" });
        env.emitEvent("CountdownStarted", { room_id: 205, countdown_id: 12, seconds: 120, type: "server_shutting_down" });
        await env.flush();
        const cdText = env.byId.get("overview-start-countdown").textContent;
        assert.ok(cdText.includes("Start "));
        assert.ok(cdText.includes("Shutdown "));
        // MatchStarted clears only match_start while preserving Shutdown countdown
        env.emitEvent("MatchStarted", { room_id: 205 });
        await env.flush();
        const cdAfterStart = env.byId.get("overview-start-countdown").textContent;
        assert.ok(!cdAfterStart.includes("Start "));
        assert.ok(cdAfterStart.includes("Shutdown "));

        // 3. Refresh (syncFromJoinResponse) preserves granted referees who have not joined the room yet
        env.apiState.users[99] = { id: 99, username: "InvitedRef", avatar_url: "r99.png" };
        env.emitEvent("RefereeAdded", { room_id: 205, user_id: 99 });
        await env.flush();
        assert.ok(window.rooms()[205].getRefereesList().some(r => r.id === 99));
        window.rooms()[205].syncFromJoinResponse(makeRoomResponse(205, { referees: [{ user_id: 1 }] }));
        assert.ok(window.rooms()[205].getRefereesList().some(r => r.id === 99));
        env.emitEvent("RefereeRemoved", { room_id: 205, user_id: 99 });
        await env.flush();
        assert.strictEqual(window.rooms()[205].getRefereesList().some(r => r.id === 99), false);

        // 4. Cross-window localStorage updates sync mute button and UTC setting via storage event
        env.storage.set("apl_ref_sound_muted", "true");
        await env.dispatchWindowEvent("storage", { key: "apl_ref_sound_muted" });
        assert.strictEqual(env.byId.get("sound-toggle").textContent, "🔇");
        env.storage.set("apl_ref_sound_muted", "false");
        await env.dispatchWindowEvent("storage", { key: "apl_ref_sound_muted" });
        assert.strictEqual(env.byId.get("sound-toggle").textContent, "🔔");

        await env.byId.get("app-settings-btn").click();
        env.storage.set("apl_ref_chat_prefs_v1", JSON.stringify({ showTimestamps: true, useUTC: false, autoScroll: true }));
        await env.dispatchWindowEvent("storage", { key: "apl_ref_chat_prefs_v1" });
        assert.strictEqual(env.byId.get("setting-chat-utc").checked, false);
        await env.byId.get("app-settings-close").click();
    });

    it("supports Match Type selection on room creation, Copy Scores formatting/clipboard, and Mod Presets JSON import/export", async () => {
        // 1. Make Room with Team Versus automatically calls ChangeRoomSettings({ type: "team_versus" })
        const makeRadios = env.byName.get("make_match_type");
        makeRadios[0].checked = false;
        makeRadios[1].checked = true;
        env.byId.get("make-ruleset-id").value = "0";
        env.byId.get("make-beatmap-id").value = "23046";
        env.byId.get("make-room-name").value = "TOURNEY: (Team A) vs (Team B)";
        env.apiState.makeRoomImpl = async (req) => ({
            success: true,
            data: makeRoomResponse(301, {
                name: req.name,
                state: { type: "head_to_head", locked: false, slots: [10, 20] },
                max_participants: req.max_participants === 0 ? null : req.max_participants
            })
        });
        env.sentCommands.length = 0;
        await env.byId.get("make-room-btn").click();
        await env.flush();

        assert.ok(env.sentCommands.some(c => c[0] === "MakeRoom" && c[1].name === "TOURNEY: (Team A) vs (Team B)"));
        assert.ok(env.sentCommands.some(c => c[0] === "ChangeRoomSettings" && c[1] === 301 && c[2]?.type === "team_versus"));
        assert.strictEqual(window.rooms()[301].type, "team_versus");
        assert.strictEqual(env.byId.get("cur-match-type").textContent, "team_versus");

        // Make Room with Head-To-Head does NOT call ChangeRoomSettings
        makeRadios[0].checked = true;
        makeRadios[1].checked = false;
        env.apiState.makeRoomImpl = async (req) => ({
            success: true,
            data: makeRoomResponse(302, {
                name: req.name,
                state: { type: "head_to_head", locked: false, slots: [10, 20] }
            })
        });
        env.sentCommands.length = 0;
        await env.byId.get("make-room-btn").click();
        await env.flush();
        assert.ok(env.sentCommands.some(c => c[0] === "MakeRoom"));
        assert.strictEqual(env.sentCommands.some(c => c[0] === "ChangeRoomSettings" && c[1] === 302), false);
        assert.strictEqual(window.rooms()[302].type, "head_to_head");

        // 2. Copy Scores: empty room gives toast without touching clipboard
        env.clipboardWrites.length = 0;
        await env.byId.get("copy-scores-btn").click();
        assert.strictEqual(env.clipboardWrites.length, 0);
        assert.strictEqual(env.byId.get("toast").textContent, "No scores to copy.");

        // Team Versus copy format includes team totals, total PP (~ for estimated), and player lines
        window.switchRoom(301);
        window.rooms()[301].last_scores = {
            head_to_head: false,
            solo: [],
            red: [
                { username: "Alice", score: 982120, pp: 362.451, pp_calculated: false },
                { username: "Bob", score: 870220, pp: 322.672, pp_calculated: true }
            ],
            blue: [
                { username: "Carol", score: 945000, pp: 340.12, pp_calculated: false }
            ],
            unknown: [],
            red_total: 1852340,
            blue_total: 945000,
            red_pp_total: 685.123,
            blue_pp_total: 340.12,
            red_pp_estimated: true,
            blue_pp_estimated: false
        };
        await env.byId.get("copy-scores-btn").click();
        assert.strictEqual(env.clipboardWrites.length, 1);
        const copiedTeam = env.clipboardWrites[0];
        assert.ok(copiedTeam.includes("Red Team: 1,852,340 (~685.123 pp)"));
        assert.ok(copiedTeam.includes("- Alice: 982,120 (362.451 pp)"));
        assert.ok(copiedTeam.includes("- Bob: 870,220 (~322.672 pp)"));
        assert.ok(copiedTeam.includes("Blue Team: 945,000 (340.120 pp)"));
        assert.strictEqual(env.byId.get("toast").textContent, "Scores copied!");

        // Head-To-Head copy format outputs numbered list
        const soloText = window.formatScoresForClipboard({
            head_to_head: true,
            solo: [
                { username: "SoloOne", score: 991200, pp: 412.5, pp_calculated: false },
                { username: "SoloTwo", score: 810000, pp: null, pp_calculated: false }
            ]
        });
        assert.strictEqual(soloText, "1. SoloOne: 991,200 (412.500 pp)\n2. SoloTwo: 810,000");

        // 3. Unified App Settings JSON Export & Import (full settings + legacy Mod Presets compatibility + invalid guard)
        await env.byId.get("custom-preset-reset").click();
        env.saveDialogCalls.length = 0;
        await env.byId.get("app-settings-export").click();
        assert.strictEqual(env.saveDialogCalls.length, 1);
        assert.strictEqual(env.saveDialogCalls[0].filename, "apl_ref_settings.json");
        const exported = JSON.parse(env.saveDialogCalls[0].data);
        assert.strictEqual(exported.version, 1);
        assert.strictEqual(exported.kind, "apl-ref-settings");
        assert.deepStrictEqual(exported.modPresets.map(p => p.name), ["NM", "HD", "HR", "DT", "FM"]);
        assert.strictEqual(exported.timer.mode, "native");

        const importInput = env.byId.get("app-settings-import-file");
        const triggerImportText = async (content) => {
            importInput.files = [{ text: async () => content }];
            await importInput.dispatch("change");
        };

        // Import legacy tournament Mod Presets JSON object (backward compatible)
        await triggerImportText(JSON.stringify({
            version: 1,
            presets: [
                { name: "NM-NF", required: "NF", allowed: "", freestyle: false },
                { name: "DT1.2", required: "NF DT[1.2]", allowed: "", freestyle: false },
                { name: "TB", required: "NF", allowed: "FM", freestyle: false }
            ]
        }));
        const chipsAfterImport = env.byId.get("mod-presets-bar").children.map(c => c.children[0].textContent);
        assert.deepStrictEqual(chipsAfterImport, ["NM-NF", "DT1.2", "TB"]);
        assert.strictEqual(env.byId.get("toast").textContent, "Imported 3 mod presets!");

        // Invalid JSON leaves existing presets untouched
        await triggerImportText("{ not valid json");
        assert.ok(env.byId.get("toast").textContent.includes("Invalid JSON format"));
        assert.deepStrictEqual(
            env.byId.get("mod-presets-bar").children.map(c => c.children[0].textContent),
            ["NM-NF", "DT1.2", "TB"]
        );

        // Invalid mod acronym leaves existing presets untouched
        await triggerImportText(JSON.stringify([{ name: "BadMod", required: "ZZZ", allowed: "", freestyle: false }]));
        assert.ok(env.byId.get("toast").textContent.includes("BadMod"));
        assert.deepStrictEqual(
            env.byId.get("mod-presets-bar").children.map(c => c.children[0].textContent),
            ["NM-NF", "DT1.2", "TB"]
        );

        // Plain array format also imports cleanly
        await triggerImportText(JSON.stringify([
            { name: "HD-NF", required: "NF HD", allowed: "", freestyle: false }
        ]));
        assert.deepStrictEqual(
            env.byId.get("mod-presets-bar").children.map(c => c.children[0].textContent),
            ["HD-NF"]
        );
        assert.strictEqual(env.byId.get("toast").textContent, "Imported 1 mod preset!");

        // Full App Settings JSON imports chat, timer, modPresets, and roomDefaults together
        await triggerImportText(JSON.stringify({
            version: 1,
            kind: "apl-ref-settings",
            chat: { showTimestamps: true, useUTC: true, autoScroll: true },
            timer: {
                mode: "native",
                autoCancelOnStart: false,
                reasonPresets: [
                    { label: "Warmup", color: "neutral" },
                    { label: "Red Pick", color: "red" }
                ]
            },
            modPresets: [{ name: "FM", required: "", allowed: "FM", freestyle: false }],
            roomDefaults: {
                rulesetId: 3,
                beatmapId: 998877,
                matchType: "team_versus",
                unlimited: false,
                maxParticipants: 8,
                roomName: "MUG: () vs ()"
            }
        }));
        assert.strictEqual(env.byId.get("toast").textContent, "App settings imported!");
        assert.strictEqual(env.byId.get("make-ruleset-id").value, "3");
        assert.strictEqual(env.byId.get("make-beatmap-id").value, "998877");
        assert.strictEqual(env.byId.get("make-room-name").value, "MUG: () vs ()");
        assert.strictEqual(env.byId.get("make-room-max-participants").value, "8");
        assert.strictEqual(env.byId.get("make-room-unlimited").getAttribute("aria-pressed"), "false");
        assert.deepStrictEqual(
            env.byId.get("timer-reason-presets").querySelectorAll(".timer-preset-btn").map(b => b.dataset.timerReason),
            ["Warmup", "Red Pick"]
        );

        // Reset All with confirmation restores defaults across all 4 sections
        const resetPromise = env.byId.get("app-settings-reset-all").click();
        await env.byId.get("confirm-ok").click();
        await resetPromise;
        assert.strictEqual(env.byId.get("make-ruleset-id").value, "0");
        assert.strictEqual(env.byId.get("make-room-unlimited").getAttribute("aria-pressed"), "true");
        assert.deepStrictEqual(
            env.byId.get("mod-presets-bar").children.map(c => c.children[0].textContent),
            ["NM", "HD", "HR", "DT", "FM"]
        );
        assert.strictEqual(env.byId.get("timer-reason-presets").querySelectorAll(".timer-preset-btn").length, 7);
        env.apiState.makeRoomImpl = null;
    });
    async function openTestRoom(id) {
        env.apiState.joinResponses[id] = { success: true, data: makeRoomResponse(id) };
        window.switchRoom(id);
        await env.flush();
        return window.rooms()[id];
    }

    const resultRows = [
        { user_id: 10, total_score: 700000, pp: 200 },
        { user_id: 20, total_score: 600000, pp: 220 }
    ];
    async function finish(id, item, rows = resultRows) {
        env.apiState.scoresResponses[id + ":" + item] = { success: true, data: { scores: rows } };
        env.emitEvent("MatchCompleted", { room_id: id, playlist_item_id: item });
        await env.flush();
    }

    it("isolates unsent commands across rooms and Home", async () => {
        await openTestRoom(401);
        const input = env.byId.get("chat-input");
        input.value = "!mp abort";
        await input.dispatch("input");
        await openTestRoom(402);
        assert.equal(input.value, "");
        input.value = "other draft";
        await env.byId.get("home-button").click();
        window.switchRoom(401);
        assert.equal(input.value, "!mp abort");
        window.switchRoom(402);
        assert.equal(input.value, "other draft");
    });

    it("uses played_at to recover a missed finish even with a lower id", async () => {
        const r = await openTestRoom(403);
        await finish(403, 903);
        const data = makeRoomResponse(403);
        data.playlist = [902, 903].map(id => ({ ...data.playlist[0], id, was_played: true,
            played_at: id === 902 ? "2026-12-14T09:05:00Z" : "2026-12-14T09:00:00Z" }));
        env.apiState.scoresResponses["403:902"] = { success: true, data: { scores: resultRows.slice(1) } };
        await env.emitRoomSynced({ roomId: 403, success: true, data });
        assert.equal(r.last_completed_playlist_id, 902);
        assert.equal(r.last_scores.red_total, 0);
        assert.match(env.byId.get("score-status").textContent, /Starting teams unverified/);
        await env.byId.get("copy-scores-btn").click();
        assert.match(env.clipboardWrites.at(-1), /Starting teams unverified/);
    });

    it("keeps the match roster through team changes and refresh", async () => {
        const r = await openTestRoom(404);
        env.emitEvent("MatchStarted", { room_id: 404, playlist_item_id: 904 });
        await env.flush();
        const data = makeRoomResponse(404);
        for (const player of data.players) {
            player.team = player.team === "red" ? "blue" : "red";
            env.emitEvent("UserTeamChanged", { room_id: 404, ...player });
        }
        await env.flush();
        await finish(404, 904);
        assert.equal(r.last_scores.red_total, 700000);
        data.playlist[0].was_played = true;
        await env.emitRoomSynced({ roomId: 404, success: true, data });
        assert.equal(r.last_scores.red_total, 700000);
    });

    it("blocks stale copies while loading and after a failed score request", async () => {
        const r = await openTestRoom(405);
        await finish(405, 905);
        const before = env.clipboardWrites.length;
        env.apiState.scoresResponses["405:906"] = { success: false, error: "offline" };
        env.emitEvent("MatchCompleted", { room_id: 405, playlist_item_id: 906 });
        await env.byId.get("copy-scores-btn").click();
        await env.flush();
        await env.byId.get("copy-scores-btn").click();
        assert.equal(env.clipboardWrites.length, before);
        assert.equal(r.last_scores, null);
        assert.match(env.byId.get("score-status").textContent, /failed/i);
    });

    it("never presents a partial PP sum as a team total", async () => {
        const r = await openTestRoom(406);
        r.known_teams[30] = "red";
        await finish(406, 906, [...resultRows, { user_id: 30, total_score: 500000, pp: null }]);
        assert.equal(r.last_scores.red_pp_total, null);
        assert.equal(r.last_scores.blue_pp_total, 220);
        assert.match(env.byId.get("score-status").textContent, /PP incomplete/i);
        await env.byId.get("copy-scores-btn").click();
        assert.match(env.clipboardWrites.at(-1), /PP incomplete/i);
    });
    it("recovers the starting teams when the finish event was missed offline", async () => {
        const r = await openTestRoom(407);
        env.emitEvent("MatchStarted", { room_id: 407 });
        await env.flush();
        const data = makeRoomResponse(407);
        data.playlist[0].was_played = true;
        data.playlist[0].played_at = "2026-12-14T10:00:00Z";
        data.players[0].team = "blue";
        data.players[1].team = "red";
        env.apiState.scoresResponses["407:907"] = { success: true, data: { scores: resultRows } };
        await env.emitRoomSynced({ roomId: 407, success: true, data });
        assert.equal(r.last_scores.red_total, 700000);
        assert.equal(r.last_scores.blue_total, 600000);
        assert.equal(env.byId.get("score-status").textContent, "");
    });

    it("resumes pending scores and restores the draft after a window transfer", async () => {
        await openTestRoom(408);
        env.emitEvent("MatchStarted", { room_id: 408, playlist_item_id: 908 });
        await env.flush();
        const original = window.api.api.GetScores;
        let resolveOld;
        try {
            window.api.api.GetScores = () => new Promise(resolve => { resolveOld = resolve; });
            env.byId.get("chat-input").value = "room 408 only";
            env.emitEvent("MatchCompleted", { room_id: 408, playlist_item_id: 908 });
            await env.flush();
            await window.detachRoomById(408);
            assert.notEqual(env.byId.get("chat-input").value, "room 408 only");
            const snapshot = env.windowCalls.find(c => c[0] === "DetachRoom" && c[1] === 408)[2];
            window.api.api.GetScores = original;
            env.apiState.scoresResponses["408:908"] = { success: true, data: { scores: resultRows } };
            await env.emitRoomReattached({ roomId: 408, snapshot });
            resolveOld({ success: true, data: { scores: [] } });
            await env.flush();
            assert.equal(env.byId.get("chat-input").value, "room 408 only");
            assert.equal(window.room().last_scores.red_total, 700000);
            assert.equal(env.byId.get("score-status").textContent, "");
        } finally {
            window.api.api.GetScores = original;
        }
    });
    it("copies raw scores and displayed PP in red-blue order without moving totals", async () => {
        await openTestRoom(409);
        await finish(409, 909, [
            { user_id: 10, total_score: 1234567, pp: 123.4501, pp_calculated: true },
            { user_id: 20, total_score: 0, pp: 1000.126 }
        ]);
        const [red, blue] = env.root.querySelectorAll(".score");
        const start = env.clipboardWrites.length;
        const total = red.querySelector(".score-team-total");
        await total.click();
        assert.ok(total.classList.contains("copied"));
        await red.querySelector(".score-team-pp").click();
        await blue.querySelector(".score-player-score").click();
        await blue.querySelector(".score-player-pp").click();
        await env.byId.get("copy-team-scores").click();
        await env.byId.get("copy-team-pp").click();
        assert.deepEqual(env.clipboardWrites.slice(start), [
            "1234567", "123.450", "0", "1000.13", "1234567\t0", "123.450\t1000.13"
        ]);
        const oldPlayer = red.querySelector(".score-player-score");
        await openTestRoom(410);
        await oldPlayer.click();
        await total.click();
        await env.byId.get("copy-team-scores").click();
        assert.equal(env.clipboardWrites.length, start + 6);
    });

    it("allows score-only copying with missing PP and blocks incomplete team totals", async () => {
        const r = await openTestRoom(411);
        await finish(411, 911, [{ ...resultRows[0], pp: null }, resultRows[1]]);
        const red = env.root.querySelectorAll(".score")[0];
        const start = env.clipboardWrites.length;
        await red.querySelector(".score-team-pp").click();
        await red.querySelector(".score-player-pp").click();
        await env.byId.get("copy-team-pp").click();
        await env.byId.get("copy-team-scores").click();
        assert.deepEqual(env.clipboardWrites.slice(start), ["700000\t600000"]);
        r.players[10].status = r.players[20].status = "playing";
        await finish(411, 912, [resultRows[0]]);
        await red.querySelector(".score-team-total").click();
        await red.querySelector(".score-team-pp").click();
        assert.equal(env.clipboardWrites.length, start + 1);
    });

    it("copies individual numbers for head-to-head and handles clipboard failure", async () => {
        const r = await openTestRoom(412);
        r.type = "head_to_head";
        await finish(412, 912);
        const solo = env.root.querySelector(".score-players-solo");
        const start = env.clipboardWrites.length;
        await solo.querySelector(".score-player-score").click();
        await solo.querySelector(".score-player-pp").click();
        assert.deepEqual(env.clipboardWrites.slice(start), ["700000", "200.000"]);
        assert.ok(env.byId.get("copy-team-scores").hidden);
        const original = navigator.clipboard.writeText;
        try {
            navigator.clipboard.writeText = async () => { throw new Error("clipboard unavailable"); };
            await solo.querySelector(".score-player-score").click();
            assert.match(env.byId.get("toast").textContent, /Failed to copy/);
        } finally {
            navigator.clipboard.writeText = original;
        }
    });
    it("updates ready counts and teams while a joining profile is stalled and ignores late completion after leave", async () => {
        const r = await openTestRoom(413);
        const original = window.api.api.GetUser;
        let resolve;
        let calls = 0;
        window.api.api.GetUser = () => { calls++; return new Promise(done => { resolve = done; }); };
        const send = (name, data) => env.emitEvent(name, { room_id: 413, user_id: 30, ...data });
        try {
            send("UserJoined");
            send("MatchStateChanged", { state: { type: "team_versus", slots: [30, 10, 20] } });
            send("UserTeamChanged", { team: "blue" });
            send("UserStatusChanged", { user_id: 20, status: "ready" });
            await env.flush();
            assert.equal(r.players[30]?.team, "blue");
            assert.match(env.byId.get("overview-players").textContent, /1\/3 ready/);
            assert.equal(calls, 1);
            send("UserLeft");
            await env.flush();
            assert.equal(r.players[30], undefined);
        } finally {
            window.api.api.GetUser = original;
            resolve({ success: true, data: { id: 30, username: "Late" } });
            await env.flush();
        }
        assert.equal(r.players[30], undefined);
    });

    it("preserves placeholders and recovers after a failed profile lookup without losing live state", async () => {
        const original = window.api.api.GetUser;
        let attempts = 0;
        window.api.api.GetUser = async id => {
            if (id !== 10) return original(id);
            if (++attempts === 1) return { success: false, error: "offline" };
            return { success: true, data: { id, username: "Recovered" } };
        };
        try {
            const r = await openTestRoom(414);
            assert.equal(r.players[10].user.username, "User #10");
            env.emitEvent("UserStatusChanged", { room_id: 414, user_id: 20, status: "ready" });
            env.emitEvent("UserTeamChanged", { room_id: 414, user_id: 10, team: "blue" });
            await env.flush();
            assert.match(env.byId.get("overview-players").textContent, /1\/2 ready/);
            await wait(1150);
            assert.equal(r.players[10].user.username, "Recovered");
            assert.equal(r.players[10].team, "blue");
            assert.equal(attempts, 2);
        } finally { window.api.api.GetUser = original; }
    });

    it("continues rendering subsequent slots even with missing profile fields", async () => {
        const r = await openTestRoom(415);
        r.players[10].user = undefined;
        r.players[20].status = "ready";
        r.updateUI();
        assert.match(env.byId.get("overview-players").textContent, /1\/2 ready/);
        assert.equal(env.byId.get("player-list").querySelectorAll(".player-item").length, 2);
    });
    it("isolates a malformed mod row and keeps the rest of the room visible", async () => {
        const r = await openTestRoom(416);
        r.players[10].mods = [null];
        r.players[20].status = "ready";
        r.updateUI();
        assert.match(env.byId.get("overview-players").textContent, /1\/2 ready/);
        assert.equal(env.byId.get("player-list").querySelectorAll(".player-item").length, 2);
        r.players[10].mods = [];
    });
    it("keeps Home selected and scopes Shift refresh to the clicked view", async () => {
        const r = await openTestRoom(417);
        const calls = [];
        const prevForceRefresh = window.api.windows.ForceRefreshAllRooms;
        window.api.windows.ForceRefreshAllRooms = async (id, opts) => {
            calls.push([id, opts]);
            return { success: true, data: { connected: true, chatConnected: false, issues: ["chat connection"] } };
        };
        try {
            const refresh = env.byId.get("refresh-room-btn");
            assert.match(refresh.title, /this room/);
            await refresh.click();
            await refresh.click({ shiftKey: true });
            assert.deepEqual(calls[0], [417, { hard: false, ids: [] }]);
            assert.deepEqual(calls[1], [417, { hard: true, ids: [10, 20, 1] }]);
            await env.byId.get("home-button").click();
            assert.match(refresh.title, /all profiles/);
            await refresh.click();
            await refresh.click({ shiftKey: true });
            assert.deepEqual(calls.slice(2), [[null, { hard: false, ids: [] }], [null, { hard: true, ids: [] }]]);
            assert.equal(window.room(), undefined);
            assert.equal(r.active, false);
            assert.match(env.byId.get("toast").textContent, /Partial refresh.*chat connection/);
            assert.equal(refresh.disabled, false);
        } finally { window.api.windows.ForceRefreshAllRooms = prevForceRefresh; }
    });

    it("force reload keeps the current identity until replacement and ignores stale profile and history", async () => {
        const r = await openTestRoom(418);
        const old = window.api.api.GetUser;
        const first = Promise.withResolvers();
        const fresh = Promise.withResolvers();
        let calls = 0;
        const before = r.players[10].user.username;
        window.api.api.GetUser = id => id === 10 ? (++calls === 1 ? first.promise : fresh.promise) : old(id);
        try {
            r.players[10].needsProfileFetch = true;
            r.trackUser(10, true);
            r.addChatMsg("hello", before, "", "2026-12-19T01:00:00Z", 8000, 10);
            const data = makeRoomResponse(418);
            await env.emitRoomSynced({ roomId: 418, success: true, data, reloadProfiles: true });
            assert.equal(calls, 2);
            assert.equal(r.players[10].user.username, before);
            env.emitEvent("UserStatusChanged", { room_id: 418, user_id: 10, status: "ready" });
            fresh.resolve({ success: true, data: { id: 10, username: "New", avatar_url: "avatar" } });
            await env.flush();
            first.resolve({ success: true, data: { id: 10, username: "Old" } });
            env.apiState.channelMessages[r.chat_channel_id] = [{ message_id: 8001, sender_id: 10,
                sender: { id: 10, username: "Stale" }, content: "later", timestamp: "2026-12-19T01:00:01Z" }];
            r.fetchChannelMessages(false);
            await env.flush();
            assert.equal(r.players[10].user.username, "New");
            assert.equal(r.players[10].status, "ready");
            assert.equal(r.players[10].needsProfileFetch, false);
            for (const id of [8000, 8001]) assert.equal(r.msg_history.find(m => m.id === id).data[1], "New");
        } finally { window.api.api.GetUser = old; }
    });

    it("handles duplicate live chat events with embedded users without a profile request", async () => {
        const r = await openTestRoom(419);
        const old = window.api.api.GetUser;
        let calls = 0;
        window.api.api.GetUser = id => { calls++; return old(id); };
        try {
            const event = { event: "chat.message.new", data: {
                users: [{ id: 999, username: "Sender", avatar_url: "pic" }],
                messages: [{ message_id: 9191, channel_id: r.chat_channel_id, sender_id: 999,
                    content: "test", timestamp: "2026-12-19T01:00:01Z" }]
            } };
            await env.emitChat(event);
            await env.emitChat(event);
            assert.equal(calls, 0);
            assert.equal(r.msg_history.filter(m => m.id === 9191).length, 1);
            assert.equal(r.msg_history.find(m => m.id === 9191).data[1], "Sender");
        } finally { window.api.api.GetUser = old; }
    });

    it("renders official scores immediately while local PP calculates in the background, backfills roster placeholders from live chat, guards !mp commands, and skips caching failed beatmaps", async () => {
        const r = await openTestRoom(420);
        // 1. 分数先秒出并可复制，本地 PP 异步算完再无缝刷上
        const ppDeferred = Promise.withResolvers();
        env.apiState.calculateScoresPPImpl = () => ppDeferred.promise;
        try {
            env.apiState.scoresResponses["420:920"] = {
                success: true,
                data: {
                    scores: [
                        { user_id: 10, total_score: 850000, pp: null, user: { username: "PlayerRed" } },
                        { user_id: 20, total_score: 720000, pp: 210, user: { username: "PlayerBlue" } }
                    ]
                }
            };
            env.emitEvent("MatchStarted", { room_id: 420, playlist_item_id: 920 });
            await env.flush();
            env.emitEvent("MatchCompleted", { room_id: 420, playlist_item_id: 920 });
            await env.flush();

            assert.equal(r.last_scores.red_total, 850000);
            assert.equal(r.last_scores.blue_total, 720000);
            assert.equal(r.last_scores.red_pp_total, null);
            assert.match(env.byId.get("score-status").textContent, /Calculating local PP/);
            await env.byId.get("copy-team-scores").click();
            assert.equal(env.clipboardWrites.at(-1), "850000\t720000");

            ppDeferred.resolve({
                success: true,
                data: [
                    { user_id: 10, total_score: 850000, pp: 315.4, pp_calculated: true, user: { username: "PlayerRed" } },
                    { user_id: 20, total_score: 720000, pp: 210, user: { username: "PlayerBlue" } }
                ]
            });
            await env.flush();
            assert.equal(r.last_scores.red_pp_total, 315.4);
            assert.equal(env.byId.get("score-status").textContent, "");
            await env.byId.get("copy-team-pp").click();
            assert.equal(env.clipboardWrites.at(-1), "315.400\t210.000");
        } finally {
            delete env.apiState.calculateScoresPPImpl;
        }

        // 2. 选手资料此前若停留在占位名 User #10，实时聊天发言时同步回填左侧槽位用户名
        r.players[10].user = { id: 10, username: "User #10", avatar_url: "" };
        r.players[10].needsProfileFetch = true;
        r.updateUI();
        assert.equal(env.byId.get("player-list").querySelector('[data-user_id="10"]').querySelector(".player-name").textContent, "User #10");
        await env.emitChat({
            event: "chat.message.new",
            data: {
                users: [{ id: 10, username: "HealedRed", avatar_url: "healed.png" }],
                messages: [{ message_id: 9201, channel_id: r.chat_channel_id, sender_id: 10, content: "hi", timestamp: "2026-12-19T02:00:00Z" }]
            }
        });
        assert.equal(r.players[10].user.username, "HealedRed");
        assert.equal(env.byId.get("player-list").querySelector('[data-user_id="10"]').querySelector(".player-name").textContent, "HealedRed");

        // 3. 多空格指令分词、!roll 默认 100、!mp start 默认 0、!mp allowed_mods 空参数清空
        env.sentCommands.length = 0;
        const input = env.byId.get("chat-input");
        const send = env.byId.get("chat-send-btn");

        input.value = "!roll";
        await send.click();
        input.value = "!mp   start";
        await send.click();
        input.value = "!mp allowed_mods";
        await send.click();
        await env.flush();

        assert.deepEqual(env.sentCommands.find(c => c[0] === "Roll"), ["Roll", 420, { max: 100 }]);
        assert.deepEqual(env.sentCommands.find(c => c[0] === "StartMatch"), ["StartMatch", 420, { countdown: 0 }]);
        assert.deepEqual(env.sentCommands.find(c => c[0] === "EditCurrentPlaylistItem"), ["EditCurrentPlaylistItem", 420, { allowed_mods: [] }]);

        // 4. GetBeatmap 失败时不将错误对象永久写进 window.beatmaps
        env.apiState.getBeatmapImpl = async () => ({ success: false, error: "osu! API HTTP 502" });
        try {
            const { GetBeatmap } = await import("../../src/renderer/utils.js");
            const failedBm = await GetBeatmap(999888);
            assert.equal(failedBm, null);
            assert.equal(window.beatmaps[999888], undefined);
        } finally {
            delete env.apiState.getBeatmapImpl;
        }
    });

    it("updates DOM slot username immediately when async profile lookup resolves", async () => {
        await openTestRoom(421);
        const profileDeferred = Promise.withResolvers();
        const origGetUser = window.api.api.GetUser;
        window.api.api.GetUser = (id) => id === 55 ? profileDeferred.promise : origGetUser(id);
        try {
            env.emitEvent("UserJoined", { room_id: 421, user_id: 55 });
            env.emitEvent("MatchStateChanged", { room_id: 421, state: { type: "team_versus", locked: false, slots: [10, 20, 55] } });
            await env.flush();
            assert.equal(env.byId.get("player-list").querySelector('[data-user_id="55"]').querySelector(".player-name").textContent, "User #55");

            profileDeferred.resolve({ success: true, data: { id: 55, username: "FreshArrival", avatar_url: "p55.png" } });
            await env.flush();
            assert.equal(env.byId.get("player-list").querySelector('[data-user_id="55"]').querySelector(".player-name").textContent, "FreshArrival");
        } finally {
            window.api.api.GetUser = origGetUser;
        }
    });

    it("recovers pending local PP calculation after detaching and reattaching a room", async () => {
        await openTestRoom(422);
        let stalledFirstPP;
        let ppCalls = 0;
        env.apiState.calculateScoresPPImpl = async (scores) => {
            if (++ppCalls === 1) {
                return await new Promise(resolve => { stalledFirstPP = resolve; });
            }
            return {
                success: true,
                data: scores.map(s => s.pp == null ? { ...s, pp: 288.5, pp_calculated: true } : s)
            };
        };
        try {
            env.apiState.scoresResponses["422:922"] = {
                success: true,
                data: {
                    scores: [
                        { user_id: 10, total_score: 780000, pp: null, user: { username: "PlayerRed" } },
                        { user_id: 20, total_score: 690000, pp: 205, user: { username: "PlayerBlue" } }
                    ]
                }
            };
            env.emitEvent("MatchStarted", { room_id: 422, playlist_item_id: 922 });
            await env.flush();
            env.emitEvent("MatchCompleted", { room_id: 422, playlist_item_id: 922 });
            await env.flush();
            assert.match(env.byId.get("score-status").textContent, /Calculating local PP/);

            await window.detachRoomById(422);
            const snap422 = env.windowCalls.find(c => c[0] === "DetachRoom" && c[1] === 422)[2];
            assert.equal(snap422.score_pending, true);
            await env.emitRoomReattached({ roomId: 422, snapshot: snap422 });
            stalledFirstPP({ success: true, data: [] });
            await env.flush();

            assert.equal(window.room().last_scores.red_pp_total, 288.5);
            assert.equal(env.byId.get("score-status").textContent, "");
        } finally {
            delete env.apiState.calculateScoresPPImpl;
        }
    });

    it("keeps 2s missing-score retry unblocked by slow PP calculation and falls back to score.beatmap_id", async () => {
        const rCurrent = await openTestRoom(423);
        rCurrent.players[10].status = "playing";
        rCurrent.players[20].status = "playing";
        let hangFirstPP;
        let ppCalcTriggeredForOrphan = false;
        env.apiState.calculateScoresPPImpl = (scores, fallbackBmId) => {
            if (scores.some(s => s.beatmap_id === 777123) && fallbackBmId == null) {
                ppCalcTriggeredForOrphan = true;
            }
            if (!hangFirstPP) {
                return new Promise(resolve => { hangFirstPP = resolve; });
            }
            return Promise.resolve({
                success: true,
                data: scores.map(s => s.pp == null ? { ...s, pp: 310, pp_calculated: true } : s)
            });
        };
        try {
            let scoreFetchCount = 0;
            const origGetScores = window.api.api.GetScores;
            window.api.api.GetScores = async (rid, pid) => {
                if (rid !== 423 || pid !== 99999) return origGetScores(rid, pid);
                scoreFetchCount++;
                if (scoreFetchCount === 1) {
                    return {
                        success: true,
                        data: { scores: [{ user_id: 10, beatmap_id: 777123, total_score: 800000, pp: null, user: { username: "PlayerRed" } }] }
                    };
                }
                return {
                    success: true,
                    data: {
                        scores: [
                            { user_id: 10, beatmap_id: 777123, total_score: 800000, pp: null, user: { username: "PlayerRed" } },
                            { user_id: 20, beatmap_id: 777123, total_score: 750000, pp: 240, user: { username: "PlayerBlue" } }
                        ]
                    }
                };
            };
            try {
                env.emitEvent("MatchStarted", { room_id: 423, playlist_item_id: 99999 });
                await env.flush();
                env.emitEvent("MatchCompleted", { room_id: 423, playlist_item_id: 99999 });
                await env.flush();
                assert.equal(scoreFetchCount, 1);
                assert.equal(ppCalcTriggeredForOrphan, true);

                await wait(2150);
                assert.equal(scoreFetchCount, 2);
                assert.equal(rCurrent.last_scores.red_total, 800000);
                assert.equal(rCurrent.last_scores.blue_total, 750000);
                assert.equal(rCurrent.last_scores.red_pp_total, 310);
                assert.equal(env.byId.get("score-status").textContent, "");
            } finally {
                window.api.api.GetScores = origGetScores;
                hangFirstPP?.({ success: false });
            }
        } finally {
            delete env.apiState.calculateScoresPPImpl;
        }
    });

    it("supports fullwidth ！mp / ！roll prefixes without leaking to public chat and enforces safe integer bounds", async () => {
        await openTestRoom(424);
        env.sentCommands.length = 0;
        env.sentMessages.length = 0;
        const input = env.byId.get("chat-input");
        const send = env.byId.get("chat-send-btn");

        for (const bad of [
            "!mp start 0.5",
            "!mp start 10s",
            "!mp start -3",
            "!mp start 999999999999999999999",
            "!roll 0",
            "！roll 1.5",
            "！roll 60 90",
            "!roll 999999999999999999999"
        ]) {
            input.value = bad;
            await send.click();
        }
        await env.flush();
        assert.equal(env.sentCommands.some(c => c[0] === "StartMatch" || c[0] === "Roll"), false);
        assert.equal(env.sentMessages.length, 0);

        input.value = "！mp abort";
        await send.click();
        input.value = "！MP\u3000START\u30005";
        await send.click();
        input.value = "！roll 60";
        await send.click();
        await env.flush();

        assert.equal(env.sentMessages.length, 0);
        assert.deepEqual(env.sentCommands.find(c => c[0] === "AbortMatch"), ["AbortMatch", 424]);
        assert.deepEqual(env.sentCommands.find(c => c[0] === "StartMatch"), ["StartMatch", 424, { countdown: 5 }]);
        assert.deepEqual(env.sentCommands.find(c => c[0] === "Roll"), ["Roll", 424, { max: 60 }]);
    });

    it("tracks mid-match playing participants so an early disconnect before MatchCompleted still flags missing scores and retries", async () => {
        env.apiState.joinResponses[425] = {
            success: true,
            data: makeRoomResponse(425, {
                state: { type: "team_versus", locked: true, slots: [10, 11, 20, 21] },
                players: [
                    { user_id: 10, team: "red", mods: [], status: "ready", style: null },
                    { user_id: 11, team: "red", mods: [], status: "ready", style: null },
                    { user_id: 20, team: "blue", mods: [], status: "ready", style: null },
                    { user_id: 21, team: "blue", mods: [], status: "ready", style: null }
                ],
                playlist: [{ id: 925, order: 0, beatmap_id: 12345, ruleset_id: 0, was_played: false, freestyle: false, required_mods: [], allowed_mods: [] }]
            })
        };
        window.switchRoom(425);
        await env.flush();
        const r = window.rooms()[425];

        // 真实 lazer 顺序：MatchStarted 先到达（此时所有人仍是 ready），数秒后才依次收到 playing，随后蓝队 21 在完赛前掉线离房
        env.emitEvent("MatchStarted", {
            room_id: 425,
            playlist_item_id: 925,
            type: "team_versus",
            teams: { 10: "red", 11: "red", 20: "blue", 21: "blue" }
        });
        for (const uid of [10, 11, 20, 21]) {
            env.emitEvent("UserStatusChanged", { room_id: 425, user_id: uid, status: "playing" });
        }
        env.emitEvent("UserLeft", { room_id: 425, user_id: 21 });
        await env.flush();

        let fetchAttempts = 0;
        const origGetScores = window.api.api.GetScores;
        window.api.api.GetScores = async (rid, pid) => {
            if (rid !== 425 || pid !== 925) return origGetScores(rid, pid);
            fetchAttempts++;
            const threePlayers = [
                { user_id: 10, total_score: 700000, pp: 210, user: { username: "RedA" } },
                { user_id: 11, total_score: 600000, pp: 200, user: { username: "RedB" } },
                { user_id: 20, total_score: 800000, pp: 220, user: { username: "BlueC" } }
            ];
            if (fetchAttempts === 1) {
                return { success: true, data: { scores: threePlayers } };
            }
            return {
                success: true,
                data: {
                    scores: [
                        ...threePlayers,
                        { user_id: 21, total_score: 700000, pp: 215, user: { username: "BlueD" } }
                    ]
                }
            };
        };

        try {
            const clipBefore = env.clipboardWrites.length;
            env.emitEvent("MatchCompleted", { room_id: 425, playlist_item_id: 925 });
            await env.flush();

            // 第一次仅返回 3 人时，必须识别为 3/4 未齐、禁止复制残缺双队总分与总 PP，并安排 2 秒重试
            assert.equal(fetchAttempts, 1);
            assert.match(env.byId.get("score-status").textContent, /Scores incomplete \(3\/4\)/);
            await env.byId.get("copy-team-scores").click();
            await env.byId.get("copy-team-pp").click();
            assert.equal(env.clipboardWrites.length, clipBefore);

            // 2 秒自动重试拉回第 4 人迟到成绩后，状态恢复完整，双队总分与总 PP 准确开放复制
            await wait(2150);
            assert.equal(fetchAttempts, 2);
            assert.equal(env.byId.get("score-status").textContent, "");
            assert.equal(r.last_scores.red_total, 1300000);
            assert.equal(r.last_scores.blue_total, 1500000);
            await env.byId.get("copy-team-scores").click();
            await env.byId.get("copy-team-pp").click();
            assert.deepEqual(env.clipboardWrites.slice(clipBefore), ["1300000\t1500000", "410.000\t435.000"]);
        } finally {
            window.api.api.GetScores = origGetScores;
        }
    });

    it("supports native !mp timer with default duration, reason, coexistence, and detach/reattach", async () => {
        env.apiState.joinResponses[426] = {
            success: true,
            data: {
                room_id: 426,
                chat_channel_id: 9426,
                name: "Native Timer Room",
                password: "",
                queue_mode: "host_only",
                max_participants: 4,
                state: { type: "head_to_head", locked: false, slots: [10, 20, null, null] },
                players: [
                    { user_id: 10, team: "none", mods: [], status: "ready" },
                    { user_id: 20, team: "none", mods: [], status: "ready" }
                ],
                referees: [{ user_id: 1 }],
                playlist: []
            }
        };
        window.switchRoom(426);
        await env.flush();

        const sendChat = async (text) => {
            env.byId.get("chat-input").value = text;
            await env.byId.get("chat-send-btn").click();
            await env.flush();
        };

        // 确保处于默认 Native Server Timer 模式测试原生 !mp timer 协议
        const timerModeRadios = env.byName.get("setting_timer_mode");
        timerModeRadios[0].checked = true;
        timerModeRadios[1].checked = false;
        await timerModeRadios[0].dispatch("change");

        try {
            // 非法时长被拦截，不发 StartTimer
            env.sentCommands.length = 0;
            await sendChat("!mp timer 0");
            await sendChat("!mp timer 1.5");
            await sendChat("!mp timer abc");
            assert.equal(env.sentCommands.some(c => c[0] === "StartTimer"), false);

            // 支持默认 30s（含全角感叹号）、纯秒数、带 reason
            env.sentCommands.length = 0;
            await sendChat("！mp timer");
            await sendChat("!mp timer 90 Pick Map");
            assert.deepEqual(
                env.sentCommands.filter(c => c[0] === "StartTimer"),
                [
                    ["StartTimer", 426, { duration: 30 }],
                    ["StartTimer", 426, { duration: 90, reason: "Pick Map" }]
                ]
            );

            // 服务端下发 timer 与 match_start 并存，且新 timer 自动替代旧 timer
            env.emitEvent("CountdownStarted", { room_id: 426, countdown_id: 50, seconds: 60, type: "timer", reason: "Warmup" });
            env.emitEvent("CountdownStarted", { room_id: 426, countdown_id: 51, seconds: 90, type: "timer", reason: "Pick Map" });
            env.emitEvent("CountdownStarted", { room_id: 426, countdown_id: 52, seconds: 10, type: "match_start" });
            await env.flush();
            assert.equal(env.byId.get("overview-timer").textContent, "Pick Map 01:30");
            assert.equal(env.byId.get("overview-start-countdown").textContent, "Start 00:10");
            assert.equal(env.byId.get("cur-match-status").textContent, "Countdown");
            assert.equal(window.rooms()[426].server_countdowns.has("id:50"), false);

            // 拆窗并合回后保留 timer reason 与 match_start 倒计时
            await window.detachRoomById(426);
            const snap426 = env.windowCalls.find(c => c[0] === "DetachRoom" && c[1] === 426)[2];
            await env.emitRoomReattached({ roomId: 426, snapshot: snap426 });
            await env.flush();
            assert.match(env.byId.get("overview-timer").textContent, /^Pick Map 01:(?:29|30)$/);
            assert.match(env.byId.get("overview-start-countdown").textContent, /^Start 00:(?:09|10)$/);

            // 停止 timer 不影响 match_start，也不回环发送 StopTimer
            env.sentCommands.length = 0;
            env.emitEvent("CountdownStopped", { room_id: 426, countdown_id: 51, type: "timer" });
            await env.flush();
            assert.ok(env.byId.get("overview-timer").classList.contains("hidden"));
            assert.ok(!env.byId.get("overview-start-countdown").classList.contains("hidden"));
            assert.equal(env.byId.get("cur-match-status").textContent, "Countdown");
            assert.deepEqual(env.sentCommands, []);

            // 清理残留定时器
            env.emitEvent("CountdownStopped", { room_id: 426, countdown_id: 52, type: "match_start" });
            await env.flush();
        } finally {
            timerModeRadios[0].checked = true;
            timerModeRadios[1].checked = false;
            await timerModeRadios[0].dispatch("change");
        }
    });

    it("routes !mp aborttimer by active countdown type without looping on stop or close", async () => {
        env.apiState.joinResponses[427] = {
            success: true,
            data: {
                room_id: 427,
                chat_channel_id: 9427,
                name: "AbortTimer Dispatch Room",
                password: "",
                queue_mode: "host_only",
                max_participants: 4,
                state: { type: "head_to_head", locked: false, slots: [10, 20, null, null] },
                players: [
                    { user_id: 10, team: "none", mods: [], status: "ready" },
                    { user_id: 20, team: "none", mods: [], status: "ready" }
                ],
                referees: [{ user_id: 1 }],
                playlist: []
            }
        };
        window.switchRoom(427);
        await env.flush();

        const sendChat = async (text) => {
            env.byId.get("chat-input").value = text;
            await env.byId.get("chat-send-btn").click();
            await env.flush();
        };

        // 仅 timer 活跃 -> 只发 StopTimer
        env.emitEvent("CountdownStarted", { room_id: 427, countdown_id: 60, seconds: 60, type: "timer" });
        await env.flush();
        env.sentCommands.length = 0;
        await sendChat("!mp aborttimer");
        assert.deepEqual(env.sentCommands, [["StopTimer", 427]]);

        // timer + match_start 并存 -> 两者都停
        env.emitEvent("CountdownStarted", { room_id: 427, countdown_id: 61, seconds: 10, type: "match_start" });
        await env.flush();
        env.sentCommands.length = 0;
        await sendChat("!mp aborttimer");
        assert.deepEqual(env.sentCommands, [
            ["StopMatchCountdown", 427],
            ["StopTimer", 427]
        ]);

        // 仅 match_start 活跃 -> 只发 StopMatchCountdown
        env.emitEvent("CountdownStopped", { room_id: 427, countdown_id: 60, type: "timer" });
        await env.flush();
        env.sentCommands.length = 0;
        await sendChat("!mp aborttimer");
        assert.deepEqual(env.sentCommands, [["StopMatchCountdown", 427]]);

        // 被踢出房间仅清本地倒计时，不反向向服务端发 StopTimer
        env.sentCommands.length = 0;
        env.emitEvent("UserKicked", { room_id: 427, kicked_user_id: 1 });
        await env.flush();
        assert.deepEqual(env.sentCommands, []);
    });

    it("sends selected timer reason presets with sidebar buttons and clears only on success", async () => {
        env.apiState.joinResponses[428] = {
            success: true,
            data: {
                room_id: 428,
                chat_channel_id: 9428,
                name: "Timer Presets Room",
                password: "",
                queue_mode: "host_only",
                max_participants: 4,
                state: { type: "team_versus", locked: false, slots: [10, 20, null, null] },
                players: [
                    { user_id: 10, team: "red", mods: [], status: "ready" },
                    { user_id: 20, team: "blue", mods: [], status: "ready" }
                ],
                referees: [{ user_id: 1 }],
                playlist: []
            }
        };
        window.switchRoom(428);
        await env.flush();

        const timerModeRadios = env.byName.get("setting_timer_mode");
        timerModeRadios[0].checked = true;
        timerModeRadios[1].checked = false;
        await timerModeRadios[0].dispatch("change");

        const reasonInput = env.byId.get("timer-reason-input");
        const clearBtn = env.byId.get("timer-reason-clear");
        const presetBtns = env.byId.get("timer-reason-presets").querySelectorAll(".timer-preset-btn");
        const redPickBtn = presetBtns.find(b => b.dataset.timerReason === "Red Pick");
        const readyBtn = presetBtns.find(b => b.dataset.timerReason === "Ready Phase");

        try {
            // 点击预设填入并高亮，再次点击同一个预设取消选中
            await redPickBtn.click();
            assert.equal(reasonInput.value, "Red Pick");
            assert.ok(redPickBtn.classList.contains("timer-preset-active"));
            assert.ok(!clearBtn.classList.contains("hidden"));
            await redPickBtn.click();
            assert.equal(reasonInput.value, "");
            assert.ok(!redPickBtn.classList.contains("timer-preset-active"));
            assert.ok(clearBtn.classList.contains("hidden"));

            // 选中 Ready Phase 后点击 90s，携带 reason 发送并在成功后清空输入框
            await readyBtn.click();
            env.sentCommands.length = 0;
            await env.byId.get("timer-90").click();
            assert.deepEqual(env.sentCommands, [["StartTimer", 428, { duration: 90, reason: "Ready Phase" }]]);
            assert.equal(reasonInput.value, "");
            assert.ok(!readyBtn.classList.contains("timer-preset-active"));
            assert.ok(clearBtn.classList.contains("hidden"));

            // StartTimer 失败时保留输入框文字，方便裁判直接重试
            await redPickBtn.click();
            env.apiState.startTimerImpl = async () => ({ success: false, error: "Temporary error" });
            try {
                env.sentCommands.length = 0;
                await env.byId.get("timer-60").click();
                assert.deepEqual(env.sentCommands, [["StartTimer", 428, { duration: 60, reason: "Red Pick" }]]);
                assert.equal(reasonInput.value, "Red Pick");
                assert.ok(redPickBtn.classList.contains("timer-preset-active"));
            } finally {
                env.apiState.startTimerImpl = null;
                await clearBtn.click();
            }
            assert.equal(reasonInput.value, "");
        } finally {
            timerModeRadios[0].checked = true;
            timerModeRadios[1].checked = false;
            await timerModeRadios[0].dispatch("change");
        }
    });

    it("automatically stops active native timer when StartMatch succeeds via button or !mp start", async () => {
        env.apiState.joinResponses[429] = {
            success: true,
            data: {
                room_id: 429,
                chat_channel_id: 9429,
                name: "Start Match Cleanup Room",
                password: "",
                queue_mode: "host_only",
                max_participants: 4,
                state: { type: "head_to_head", locked: false, slots: [10, 20, null, null] },
                players: [
                    { user_id: 10, team: "none", mods: [], status: "ready" },
                    { user_id: 20, team: "none", mods: [], status: "ready" }
                ],
                referees: [{ user_id: 1 }],
                playlist: []
            }
        };
        window.switchRoom(429);
        await env.flush();

        // 无活跃 timer 时开赛，不额外发送 StopTimer
        env.sentCommands.length = 0;
        await env.byId.get("start-0").click();
        assert.deepEqual(env.sentCommands, [["StartMatch", 429, { countdown: 0 }]]);

        // 有活跃 timer 且点击 start-5 成功时，自动补发 StopTimer
        env.emitEvent("CountdownStarted", { room_id: 429, countdown_id: 70, seconds: 90, type: "timer", reason: "Ready Phase" });
        await env.flush();
        env.sentCommands.length = 0;
        await env.byId.get("start-5").click();
        assert.deepEqual(env.sentCommands, [
            ["StartMatch", 429, { countdown: 5 }],
            ["StopTimer", 429]
        ]);

        // 有活跃 timer 且通过 !mp start 10 成功时，同样自动补发 StopTimer
        env.sentCommands.length = 0;
        env.byId.get("chat-input").value = "!mp start 10";
        await env.byId.get("chat-send-btn").click();
        await env.flush();
        assert.deepEqual(env.sentCommands, [
            ["StartMatch", 429, { countdown: 10 }],
            ["StopTimer", 429]
        ]);

        // StartMatch 失败时不得误停当前活跃的 timer
        env.apiState.startMatchImpl = async () => ({ success: false, error: "Not ready" });
        try {
            env.sentCommands.length = 0;
            await env.byId.get("start-10").click();
            assert.deepEqual(env.sentCommands, [["StartMatch", 429, { countdown: 10 }]]);
        } finally {
            env.apiState.startMatchImpl = null;
            env.emitEvent("CountdownStopped", { room_id: 429, countdown_id: 70, type: "timer" });
            await env.flush();
        }
    });

    it("isolates timer reason drafts per room, guards stale async clear, and supports legacy/auto-cancel/custom presets", async () => {
        const roomA = await openTestRoom(430);
        const roomB = await openTestRoom(431);
        const reasonInput = env.byId.get("timer-reason-input");
        const timerModeRadios = env.byName.get("setting_timer_mode");
        const autoCancelEl = env.byId.get("setting-timer-autocancel");

        // 1. P2: 跨房间 Reason 隔离（A 房选 Red Pick，切去 B 房为空且不串用）
        window.switchRoom(430);
        await env.flush();
        const redPickBtn = env.byId.get("timer-reason-presets").querySelectorAll(".timer-preset-btn").find(b => b.dataset.timerReason === "Red Pick");
        await redPickBtn.click();
        assert.equal(reasonInput.value, "Red Pick");
        assert.equal(roomA.timer_reason_draft, "Red Pick");

        window.switchRoom(431);
        await env.flush();
        assert.equal(reasonInput.value, "");
        assert.equal(roomB.timer_reason_draft, "");

        // 2. 切换到 Legacy Chat Timer 测带 Reason 报时、拆合窗续接与 autoCancelOnStart 开关
        timerModeRadios[0].checked = false;
        timerModeRadios[1].checked = true;
        await timerModeRadios[1].dispatch("change");
        try {
            env.sentMessages.length = 0;
            env.sentCommands.length = 0;
            reasonInput.value = "Ready Phase";
            await reasonInput.dispatch("input");
            await env.byId.get("timer-90").click();
            assert.deepEqual(env.sentCommands, []);
            assert.ok(env.sentMessages.some(m => m[1] === "[Ready Phase] Started a countdown for 90 seconds"));
            assert.equal(reasonInput.value, "");
            assert.equal(env.byId.get("overview-timer").textContent, "Ready Phase 01:30");

            // 拆窗并合回后保留 local_timer 与新输入的 timer_reason_draft
            reasonInput.value = "Draft Kept";
            await reasonInput.dispatch("input");
            await window.detachRoomById(431);
            const snap431 = env.windowCalls.find(c => c[0] === "DetachRoom" && c[1] === 431)[2];
            await env.emitRoomReattached({ roomId: 431, snapshot: snap431 });
            await env.flush();
            assert.equal(reasonInput.value, "Draft Kept");
            assert.match(env.byId.get("overview-timer").textContent, /^Ready Phase 01:(?:29|30)$/);

            // 关闭 autoCancelOnStart 后开赛不会停掉当前计时器
            autoCancelEl.checked = false;
            await autoCancelEl.dispatch("change");
            await env.byId.get("start-5").click();
            assert.equal(window.rooms()[431].hasActiveLocalTimer(), true);

            // 重新打开 autoCancelOnStart 后开赛自动静默停止本地计时器（不发 StopTimer）
            autoCancelEl.checked = true;
            await autoCancelEl.dispatch("change");
            env.sentCommands.length = 0;
            await env.byId.get("start-5").click();
            assert.equal(window.rooms()[431].hasActiveLocalTimer(), false);
            assert.deepEqual(env.sentCommands, [["StartMatch", 431, { countdown: 5 }]]);
            assert.ok(env.byId.get("overview-timer").classList.contains("hidden"));
        } finally {
            timerModeRadios[0].checked = true;
            timerModeRadios[1].checked = false;
            await timerModeRadios[0].dispatch("change");
        }

        // 3. P2 异步回包防错清：A 房发送慢速 Native StartTimer 期间切去 B 房，回包后不得清空 B 房输入
        const slowStart = Promise.withResolvers();
        env.apiState.startTimerImpl = async () => slowStart.promise;
        try {
            window.switchRoom(430);
            await env.flush();
            assert.equal(reasonInput.value, "Red Pick");
            const clickPromise = env.byId.get("timer-60").click();
            window.switchRoom(431);
            await env.flush();
            reasonInput.value = "Blue Timeout";
            await reasonInput.dispatch("input");
            slowStart.resolve({ success: true, data: {} });
            await clickPromise;
            assert.equal(roomA.timer_reason_draft, "");
            assert.equal(reasonInput.value, "Blue Timeout");
            assert.equal(window.rooms()[431].timer_reason_draft, "Blue Timeout");
        } finally {
            env.apiState.startTimerImpl = null;
        }

        // 4. App Settings 内自定义新增/编辑/删除/重置 Timer Reason Presets
        await env.byId.get("app-settings-btn").click();
        env.byId.get("setting-timer-preset-label").value = "Warmup";
        env.byId.get("setting-timer-preset-color").value = "red";
        await env.byId.get("setting-timer-preset-add").click();
        assert.ok(
            env.byId.get("timer-reason-presets").querySelectorAll(".timer-preset-btn")
                .some(b => b.dataset.timerReason === "Warmup" && b.classList.contains("timer-preset-red"))
        );

        const warmupRow = env.byId.get("setting-timer-presets-list").children.at(-1);
        const editInput = warmupRow.querySelector(".timer-preset-edit-label");
        editInput.value = "Tech Pause";
        await editInput.dispatch("change");
        assert.ok(
            env.byId.get("timer-reason-presets").querySelectorAll(".timer-preset-btn")
                .some(b => b.dataset.timerReason === "Tech Pause")
        );

        await warmupRow.querySelector(".timer-preset-delete-btn").click();
        assert.equal(
            env.byId.get("timer-reason-presets").querySelectorAll(".timer-preset-btn")
                .some(b => b.dataset.timerReason === "Tech Pause"),
            false
        );

        await env.byId.get("setting-timer-presets-reset").click();
        assert.equal(env.byId.get("timer-reason-presets").querySelectorAll(".timer-preset-btn").length, 7);
        await env.byId.get("app-settings-close").click();
    });

    it("switches UI language between English and zh-CN with symmetric i18n keys and valid HTML refs", async () => {
        const { MESSAGES } = await import("../../src/renderer/i18n.js");
        const enKeys = Object.keys(MESSAGES.en).sort();
        const zhKeys = Object.keys(MESSAGES["zh-CN"]).sort();
        assert.deepEqual(zhKeys, enKeys);
        for (const key of enKeys) {
            assert.ok(MESSAGES.en[key].trim().length > 0, `Empty en key: ${key}`);
            assert.ok(MESSAGES["zh-CN"][key].trim().length > 0, `Empty zh-CN key: ${key}`);
        }

        // 核对 index.html 中所有 data-i18n* 引用的词条键均存在且包含 lazer release / tachyon 最低版本说明
        const { readFileSync } = await import("node:fs");
        const html = readFileSync(new URL("../../src/renderer/index.html", import.meta.url), "utf8");
        assert.ok(html.includes("2026.1223.1") && html.includes("tachyon ≥ 2026.1204.0"));
        assert.ok(
            MESSAGES["zh-CN"]["settings.timerNativeDesc"].includes("2026.1223.1") &&
            MESSAGES["zh-CN"]["settings.timerNativeDesc"].includes("tachyon ≥ 2026.1204.0")
        );
        for (const match of html.matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/g)) {
            const key = match[1];
            assert.ok(Object.hasOwn(MESSAGES.en, key), `Missing i18n key in en: ${key}`);
            assert.ok(Object.hasOwn(MESSAGES["zh-CN"], key), `Missing i18n key in zh-CN: ${key}`);
        }

        const r = await openTestRoom(432);
        const langSel = env.byId.get("setting-language");
        try {
            // 切换到简体中文后，静态标注与动态房间 UI 立即刷新，且锁房按钮不依赖英文文本
            await env.byId.get("app-settings-btn").click();
            langSel.value = "zh-CN";
            await langSel.dispatch("change");
            assert.equal(env.byId.get("refresh-room-btn").textContent, "↻ 刷新");
            assert.equal(env.byId.get("chat-input").placeholder, "输入消息或 !mp 指令…");
            assert.equal(env.byId.get("toggle-lock-btn").textContent, "未锁定");
            assert.equal(env.byId.get("cur-match-status").textContent, "空闲");
            assert.match(env.byId.get("overview-players").textContent, /^玩家 2\/8/);

            env.sentCommands.length = 0;
            r.locked = false;
            await env.byId.get("toggle-lock-btn").click();
            assert.deepEqual(env.sentCommands, [["SetLockState", 432, { locked: true }]]);

            // 导出配置包含 language: "zh-CN"
            env.saveDialogCalls.length = 0;
            await env.byId.get("app-settings-export").click();
            const exported = JSON.parse(env.saveDialogCalls[0].data);
            assert.equal(exported.language, "zh-CN");
        } finally {
            langSel.value = "en";
            await langSel.dispatch("change");
            await env.byId.get("app-settings-close").click();
        }
        assert.equal(env.byId.get("refresh-room-btn").textContent, "↻ Refresh");
        assert.equal(env.byId.get("toggle-lock-btn").textContent, "Unlocked");
    });
});
