import assert from "node:assert/strict";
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
    async click() {
        for (const fn of this.listeners.click ?? []) {
            await fn({ target: this, stopPropagation() {} });
        }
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
        "timer-90", "timer-60", "start-10", "start-5", "start-0",
        "stop-countdown-btn", "abort-match-btn", "close-room-btn", "refresh-room-btn", "chat-send-btn",
        "chat-input", "ping-btn", "home-button", "refresh-room-list", "room-setup",
        "room-actions", "room-badge", "navbar-room-controls", "room-name",
        "cur-match-type", "cur-match-status", "player-list", "playlist-items",
        "mods-verbose-container", "event-log", "toast", "tabs", "chat-messages",
        "popup-beatmap-id", "popup-ruleset-id", "popup-required-mods",
        "popup-allowed-mods", "popup-freestyle", "popup-edit-beatmap-id",
        "popup-edit-ruleset-id", "popup-edit-required-mods",
        "popup-edit-allowed-mods", "popup-edit-freestyle", "confirm-modal",
        "confirm-title", "confirm-body", "confirm-ok", "confirm-cancel"
    ];
    for (const id of ids) reg(makeEl("div", id));

    for (const modalId of ["add-playlist-modal", "edit-playlist-modal", "invite-player-modal", "invite-ref-modal"]) {
        byId.get(modalId).appendChild(makeEl("div", "", ["modal-content"]));
    }

    const reqVerbose = reg(makeEl("div", "req-verbose-mods"));
    reqVerbose.appendChild(makeEl("div", "", ["mods-list"]));

    // Scores container
    const scoresContainer = reg(makeEl("div", "scores-container"));
    for (let i = 0; i < 2; i++) {
        const teamBox = makeEl("div", "", ["score"]);
        teamBox.appendChild(makeEl("div", "", ["score-team-total"]));
        teamBox.appendChild(makeEl("div", "", ["score-players"]));
        scoresContainer.appendChild(teamBox);
    }
    scoresContainer.appendChild(makeEl("div", "", ["score-players-solo"]));

    // Radio buttons
    for (let i = 0; i < 2; i++) reg(makeEl("input", "", [], { name: "match_type", value: String(i) }));
    for (let i = 0; i < 3; i++) reg(makeEl("input", "", [], { name: "queue_mode", value: String(i) }));
    byId.get("make-room-unlimited").setAttribute("aria-pressed", "true");
    byId.get("settings-unlimited").setAttribute("aria-pressed", "false");

    // Templates
    reg(makeTemplate("tab-template", (frag) => {
        const div = makeEl("div", "", ["tab-item"]);
        div.appendChild(makeEl("span", "notification", ["hidden"]));
        div.appendChild(makeEl("span", "", ["tab-label"]));
        frag.appendChild(div);
    }));
    reg(makeTemplate("player-item", (frag) => {
        const div = makeEl("div", "", ["player-item"]);
        div.appendChild(makeEl("span", "", ["player-team"]));
        div.appendChild(makeEl("span", "", ["player-name"]));
        div.appendChild(makeEl("span", "", ["player-status"]));
        div.appendChild(makeEl("button", "", ["kick-btn"]));
        div.appendChild(makeEl("div", "player-mods", ["player-mods"]));
        frag.appendChild(div);
    }));
    reg(makeTemplate("empty-slot", (frag) => frag.appendChild(makeEl("div", "", ["player-item"]))));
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
        div.appendChild(makeEl("span", "", ["score-player-score"]));
        div.appendChild(makeEl("span", "", ["score-player-pp"]));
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
        addEventListener: (type, fn) => {
            docListeners[type] ??= [];
            docListeners[type].push(fn);
        }
    };

    const clipboardWrites = [];
    const sentCommands = [];
    const sentMessages = [];
    const eventHandlers = {};
    let chatHandler = null;
    let connectionUpdateHandler = null;

    const apiState = {
        connected: true,
        roomsList: [],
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
        MakeRoom: async (r) => ({ success: true, data: r }),
        InvitePlayer: async () => ({ success: true, data: {} }),
        KickPlayer: async () => ({ success: true, data: {} }),
        BanUser: async () => ({ success: true, data: {} }),
        AddReferee: async () => ({ success: true, data: {} }),
        RemoveReferee: async () => ({ success: true, data: {} }),
        AddPlaylistItem: async (id, req) => {
            sentCommands.push(["AddPlaylistItem", id, req]);
            return { success: true, data: {} };
        },
        RemovePlaylistItem: async () => ({ success: true, data: {} }),
        Roll: async () => ({ success: true, data: {} }),
        MoveUser: async () => ({ success: true, data: {} }),
        SetLockState: async () => ({ success: true, data: {} }),
        StartMatch: async () => ({ success: true, data: {} }),
        StopMatchCountdown: async () => ({ success: true, data: {} }),
        AbortMatch: async () => ({ success: true, data: {} })
    };

    const windowStub = {
        version: "0.8.0-test",
        console: { error: () => {} },
        api: {
            send: sendApi,
            on: onApi,
            GetConnectionStatus: async () => ({ success: true, data: { connected: apiState.connected } }),
            Reconnect: async () => {
                sentCommands.push(["Reconnect"]);
                return { success: true, data: { reconnected: true } };
            },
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
                GetBeatmap: async (id) => ({ success: true, data: { beatmapset: { title: `Map ${id}` }, version: "Insane", mode_int: 0 } }),
                GetScores: async (roomId, playlistId) => {
                    sentCommands.push(["GetScores", roomId, playlistId]);
                    return apiState.scoresResponses[`${roomId}:${playlistId}`] ?? { success: true, data: { scores: [] } };
                },
                Log: async () => ({ success: true }),
                SaveDialog: async () => ({ success: true })
            }
        }
    };

    globalThis.window = windowStub;
    globalThis.document = documentStub;
    globalThis.localStorage = { getItem: () => null, setItem: () => {} };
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
    globalThis.Audio = class { play() {} };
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
        clipboardWrites,
        emitEvent,
        emitChat: async (payload) => chatHandler(JSON.stringify(payload)),
        emitConnectionUpdate: (payload) => connectionUpdateHandler(payload),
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
        assert.strictEqual(teamBoxes[0].querySelector(".score-player-score").textContent, (700000).toLocaleString());
        assert.strictEqual(teamBoxes[0].querySelector(".score-player-pp").textContent, "345.7 pp");
        assert.strictEqual(teamBoxes[1].querySelector(".score-player-pp").textContent, "-");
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

        // !mp close failure keeps room open locally
        env.apiState.closeRoomImpl = async () => ({ success: false, error: "Server rejected" });
        env.byId.get("chat-input").value = "!mp close";
        await env.byId.get("chat-send-btn").click();
        await env.flush();
        assert.ok(window.rooms()[101]);
        assert.strictEqual(window.room().id, 101);
        env.apiState.closeRoomImpl = async () => ({ success: true, data: {} });

        // Reconnect triggers JoinRoom for open rooms and refreshes state
        env.sentCommands.length = 0;
        env.apiState.joinResponses[101] = {
            success: true,
            data: makeRoomResponse(101, { name: "Room 101 Rejoined" })
        };
        env.emitConnectionUpdate({ connected: true, reconnected: true });
        await env.flush();
        assert.ok(env.sentCommands.some(c => c[0] === "JoinRoom" && c[1] === 101));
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
        env.emitConnectionUpdate({ connected: true, reconnected: true });
        await env.flush();
        assert.strictEqual(window.rooms()[102].queue_mode, "all_players");

        // Typing a new draft while a previous SendMessage is in flight does not get wiped
        let resolveSend;
        env.apiState.sendMessageImpl = () => new Promise(r => { resolveSend = r; });
        env.byId.get("chat-input").value = "first message";
        const sendPromise = env.byId.get("chat-send-btn").click();
        env.byId.get("chat-input").value = "next draft";
        resolveSend({ success: true, data: {} });
        await sendPromise;
        assert.strictEqual(env.byId.get("chat-input").value, "next draft");
        env.apiState.sendMessageImpl = async () => ({ success: true, data: {} });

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

        // Switch to 103 (has verbose player mod DT 1.25x) then back to 102 (no verbose player mods)
        window.switchRoom(103);
        await env.flush();
        assert.strictEqual(env.byId.get("mods-verbose-container").children.length, 1);

        // Emit room-scoped events in 103 and 102
        env.emitEvent("MatchAborted", { room_id: 103 });
        env.emitEvent("MatchStarted", { room_id: 102 });
        await env.flush();
        const log103Text = env.byId.get("event-log").children.map(c => c.children[0].textContent).join("|");
        assert.ok(log103Text.includes("MatchAborted"));
        assert.ok(!log103Text.includes("MatchStarted"));

        window.switchRoom(102);
        await env.flush();
        // Verbose mods from 103 must be cleared in 102
        assert.strictEqual(env.byId.get("mods-verbose-container").children.length, 0);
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
        assert.strictEqual(env.sentCommands[0][0], "Reconnect");
        assert.strictEqual(window.rooms()[103].name, "Room 103 Force Refreshed");
        assert.strictEqual(window.rooms()[103].last_completed_playlist_id, 603);
        assert.strictEqual(window.rooms()[103].last_scores.red_total, 888888);
        assert.strictEqual(env.root.querySelectorAll(".score")[0].querySelector(".score-player-pp").textContent, "410.2 pp");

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
});
