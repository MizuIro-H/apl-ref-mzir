const log = {}
const modes = ['debug', 'info', 'warn', 'error']
modes.forEach(x => log[x] = (text) => {
    window.api.api.Log(x, text)
    console.log(x + ":", text)
})

export const UNREAD_LEVEL = Object.freeze({
    NONE: 0,
    MESSAGE: 1,
    ALERT: 2
})

export const SOUND_MUTE_KEY = "apl_ref_sound_muted"
export const CHAT_PREFS_KEY = "apl_ref_chat_prefs_v1"

export function idFromUsername(username, arr, refs) {
    arr = Object.assign({}, arr, refs)
    let user = Object.keys(arr).find(key => arr[key]?.user?.username == username)
    if (user != undefined) {
        return user;
    } else {
        return null;
    }
}

export async function GetBeatmap(beatmap_id) {
    if (window.beatmaps[beatmap_id]) return window.beatmaps[beatmap_id]
    const res = await window.api.api.GetBeatmap(beatmap_id)
    if (!res?.success || !res.data?.beatmapset) return null
    window.beatmaps[beatmap_id] = res.data
    return res.data
}

/**
 * 格式化聊天时间戳（支持本地时间与 UTC+0）
 */
export function formatChatTimestamp(rawTimestamp, useUTC = false) {
    const date = new Date(rawTimestamp)
    if (Number.isNaN(date.getTime())) return String(rawTimestamp ?? "")
    if (useUTC) {
        const hh = String(date.getUTCHours()).padStart(2, "0")
        const mm = String(date.getUTCMinutes()).padStart(2, "0")
        const ss = String(date.getUTCSeconds()).padStart(2, "0")
        return `${hh}:${mm}:${ss} UTC`
    }
    return date.toLocaleTimeString()
}

/**
 * 格式化倒计时剩余秒数为 MM:SS
 */
export function formatCountdown(totalSeconds) {
    const clamped = Math.max(0, Math.ceil(Number(totalSeconds) || 0))
    const mins = Math.floor(clamped / 60)
    const secs = clamped % 60
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
}

/**
 * 判断聊天内容是否触发高优先级裁判提醒（提及自己用户名或 ref/referee 关键词）
 */
export function classifyChatAlert(content, selfUsername = "") {
    const text = String(content ?? "")
    if (!text) return UNREAD_LEVEL.MESSAGE
    const trimmedUser = String(selfUsername ?? "").trim()
    if (trimmedUser && text.toLowerCase().includes(trimmedUser.toLowerCase())) {
        return UNREAD_LEVEL.ALERT
    }
    if (/\b(?:ref|referee)\b/i.test(text)) {
        return UNREAD_LEVEL.ALERT
    }
    return UNREAD_LEVEL.MESSAGE
}

// ── 聊天偏好设置（实时读取 localStorage，避免多窗口相互覆盖）────────────────

function loadChatPrefs() {
    const defaults = { showTimestamps: true, useUTC: false, autoScroll: true }
    try {
        const raw = localStorage.getItem(CHAT_PREFS_KEY)
        if (!raw) return defaults
        const parsed = JSON.parse(raw)
        return {
            showTimestamps: parsed?.showTimestamps !== false,
            useUTC: Boolean(parsed?.useUTC),
            autoScroll: parsed?.autoScroll !== false
        }
    } catch {
        return defaults
    }
}

export function getChatPrefs() {
    return loadChatPrefs()
}

export function setChatPrefs(partial) {
    const next = { ...loadChatPrefs(), ...partial }
    try {
        localStorage.setItem(CHAT_PREFS_KEY, JSON.stringify(next))
    } catch {
        // 忽略存储异常
    }
    return next
}

// ── 提示音控制（静音持久化 + 500ms 节流）─────────────────────────────────────

let lastSoundPlayedAt = 0

export function isSoundMuted() {
    try {
        return localStorage.getItem(SOUND_MUTE_KEY) === "true"
    } catch {
        return false
    }
}

export function setSoundMuted(muted) {
    try {
        localStorage.setItem(SOUND_MUTE_KEY, muted ? "true" : "false")
    } catch {
        // 忽略存储异常
    }
    return Boolean(muted)
}

export function playNotificationSound(throttleMs = 500) {
    if (isSoundMuted()) return false
    const now = Date.now()
    if (now - lastSoundPlayedAt < throttleMs) return false
    lastSoundPlayedAt = now
    try {
        const effect = new Audio("sfx/osu-notification.wav")
        effect.volume = 0.5
        effect.play()
        return true
    } catch {
        return false
    }
}

// ── Tab 未读分级与独立窗口状态管理 ──────────────────────────────────────────

const roomUnreadLevels = new Map()
const detachedRoomIds = new Set()

export function getRoomUnread(roomId) {
    return roomUnreadLevels.get(Number(roomId)) ?? UNREAD_LEVEL.NONE
}

export function applyTabVisualState(tabEl, roomId) {
    if (!tabEl) return
    const id = Number(roomId)
    const level = getRoomUnread(id)
    const dot = tabEl.querySelector("#notification")
    if (dot) {
        dot.classList.toggle("hidden", level === UNREAD_LEVEL.NONE)
        dot.classList.toggle("bg-sky-400", level === UNREAD_LEVEL.MESSAGE)
        dot.classList.toggle("bg-yellow-400", level === UNREAD_LEVEL.ALERT)
        dot.classList.toggle("ring-2", level === UNREAD_LEVEL.ALERT)
        dot.classList.toggle("ring-red-500", level === UNREAD_LEVEL.ALERT)
    }
    const isDetached = detachedRoomIds.has(id)
    tabEl.classList.toggle("tab-detached", isDetached)
    const detachBtn = tabEl.querySelector(".tab-detach-btn")
    if (detachBtn) {
        detachBtn.textContent = isDetached ? "↗" : "⧉"
        detachBtn.title = isDetached ? "Focus detached window" : "Pop out to window"
    }
}

let unreadRelayCallback = null

export function setUnreadRelayCallback(cb) {
    unreadRelayCallback = typeof cb === "function" ? cb : null
}

export function setRoomUnread(roomId, level, { exact = false, skipRelay = false } = {}) {
    const id = Number(roomId)
    if (!Number.isFinite(id)) return
    const current = getRoomUnread(id)
    const next = (exact || level === UNREAD_LEVEL.NONE) ? level : Math.max(current, level)
    if (next === UNREAD_LEVEL.NONE) {
        roomUnreadLevels.delete(id)
    } else {
        roomUnreadLevels.set(id, next)
    }
    const tab = document.getElementById("tabs")?.querySelector(`[data-room_id="${id}"]`)
    applyTabVisualState(tab, id)
    if (!skipRelay && unreadRelayCallback) {
        unreadRelayCallback(id, next)
    }
}

export function isRoomDetached(roomId) {
    return detachedRoomIds.has(Number(roomId))
}

export function setDetachedRoomIds(ids) {
    detachedRoomIds.clear()
    for (const raw of ids ?? []) {
        const id = Number(raw)
        if (Number.isFinite(id)) detachedRoomIds.add(id)
    }
    const tabsEl = document.getElementById("tabs")
    if (!tabsEl) return
    for (const tab of tabsEl.querySelectorAll(".tab-item")) {
        const id = Number(tab.dataset?.room_id)
        if (Number.isFinite(id)) applyTabVisualState(tab, id)
    }
}

// ── 按房间分桶的 Events 日志（支持跨窗序列化移交）─────────────────────────────

const eventBuckets = new Map();
const MAX_EVENTS_PER_BUCKET = 200;
let eventSeq = 0;
let activeEventRoomId = null;

function shouldShowEventForRoom(entryRoomId, activeRoomId) {
    if (activeRoomId == null) return true;
    return entryRoomId == null || entryRoomId === activeRoomId;
}

function getVisibleEvents(activeRoomId) {
    if (activeRoomId == null) {
        return Array.from(eventBuckets.values())
            .flat()
            .sort((a, b) => b.seq - a.seq);
    }
    const globalEvents = eventBuckets.get(null) ?? [];
    const roomEvents = eventBuckets.get(activeRoomId) ?? [];
    return [...globalEvents, ...roomEvents].sort((a, b) => b.seq - a.seq);
}

function buildEventEntryNode(titleText, lines) {
    const entry = document.createElement('div')
    entry.className = 'event-entry'
    const time = document.createElement('div')
    time.textContent = titleText
    const logData = document.createElement('div')
    if (lines.length === 1 && !lines[0].isPair) {
        logData.textContent = lines[0].text
    } else {
        for (const item of lines) {
            const x = document.createElement('div')
            x.textContent = item.text
            logData.append(x)
        }
    }
    entry.append(time)
    entry.append(logData)
    return entry
}

export function exportRoomEvents(roomId) {
    const bucket = eventBuckets.get(Number(roomId)) ?? []
    return bucket.map(item => ({
        titleText: item.titleText,
        lines: item.lines
    }))
}

export function importRoomEvents(roomId, records) {
    const id = Number(roomId)
    if (!Number.isFinite(id) || !Array.isArray(records) || records.length === 0) return
    // records 为最新在前，按从旧到新依次插入以保持序列号顺序
    const bucket = []
    for (let i = records.length - 1; i >= 0; i--) {
        const rec = records[i]
        const titleText = String(rec?.titleText ?? "")
        const lines = Array.isArray(rec?.lines) ? rec.lines : []
        const entry = buildEventEntryNode(titleText, lines)
        bucket.unshift({ seq: ++eventSeq, roomId: id, titleText, lines, entry })
    }
    if (bucket.length > MAX_EVENTS_PER_BUCKET) {
        bucket.length = MAX_EVENTS_PER_BUCKET
    }
    eventBuckets.set(id, bucket)
    if (activeEventRoomId === id) {
        setActiveEventRoom(id)
    }
}

export function setActiveEventRoom(roomId) {
    activeEventRoomId = roomId ?? null;
    const log_div = document.getElementById('event-log');
    if (!log_div) return;
    const matching = getVisibleEvents(activeEventRoomId);
    if (matching.length === 0) {
        log_div.innerHTML = '<div class="event-placeholder">No events yet…</div>';
        return;
    }
    const fragment = document.createDocumentFragment();
    for (const item of matching) {
        fragment.appendChild(item.entry);
    }
    log_div.replaceChildren(fragment);
}

export async function logEvent(name, data, explicitRoomId = null) {
    let isRes = false;
    const keep_room_id = ["RefereeInvited"]
    const ignore_event = ["ListRooms"]
    let roomId = explicitRoomId ?? (data && typeof data === 'object' && !(data instanceof Promise) ? data.room_id : null) ?? null;
    if (data instanceof Promise) { // if it's a method we sent
        data = await data
        isRes = true;
        if (roomId == null && data?.data && typeof data.data === 'object' && data.data.room_id != null) {
            roomId = data.data.room_id;
        }
    }
    console.log(name, data)
    let titleText = name + ': [' + new Date().toLocaleTimeString() + ']'
    if (isRes) {
        titleText += data.success ? " Succeeded" : " Failed"
        data = data.success ? data.data : data.error
    } else {
        if (data && typeof data === 'object' && !keep_room_id.includes(name)) {
            data = { ...data }
            delete data.room_id // avoid mutating shared event payload
        }
    }
    if (data == null) { data = '' }
    const lines = []
    if (typeof data == 'string') {
        lines.push({ text: data, isPair: false })
    } else {
        for (const [key, value] of Object.entries(data)) {
            lines.push({
                text: key + ": " + (typeof value == 'string' ? value : JSON.stringify(value, null, ' ')),
                isPair: true
            })
        }
    }
    const entry = buildEventEntryNode(titleText, lines)
    if (!ignore_event.includes(name)) {
        const bucketKey = roomId ?? null;
        let bucket = eventBuckets.get(bucketKey);
        if (!bucket) {
            bucket = [];
            eventBuckets.set(bucketKey, bucket);
        }
        bucket.unshift({ seq: ++eventSeq, roomId: bucketKey, titleText, lines, entry });
        if (bucket.length > MAX_EVENTS_PER_BUCKET) {
            bucket.pop();
        }
        if (shouldShowEventForRoom(bucketKey, activeEventRoomId)) {
            const log_div = document.getElementById('event-log');
            const placeholder = log_div.querySelector('.event-placeholder');
            if (placeholder) placeholder.remove();
            log_div.prepend(entry);
        }
    }
    const str = JSON.stringify(data)
    log.info(name + ":" + str);
}

let toastTimer = null
export function showToast(message, duration = 3000) {
    const toast = document.getElementById('toast')
    toast.textContent = message
    toast.classList.remove('hidden')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => toast.classList.add('hidden'), duration)
}

export function confirmUI(title, body) {
    return new Promise((resolve) => {
        document.getElementById('confirm-title').textContent = title
        document.getElementById('confirm-body').textContent = body
        const modal = document.getElementById('confirm-modal')
        modal.classList.add('visible')

        const okBtn = document.getElementById('confirm-ok')
        const cancelBtn = document.getElementById('confirm-cancel')

        function settle(value) {
            modal.classList.remove('visible')
            resolve(value)
        }

        okBtn.onclick = () => settle(true)
        cancelBtn.onclick = () => settle(false)
    })
}

let listGeneration = 0
export async function refreshRoomList(ids) {
    const generation = ++listGeneration
    let room_ids = ids
    if (!Array.isArray(room_ids)) {
        const result = await osu.ListRooms()
        room_ids = result?.data?.room_ids
    }
    if (generation !== listGeneration || !Array.isArray(room_ids)) return
    const tabsEl = document.getElementById("tabs")
    if (!tabsEl) return
    tabsEl.innerHTML = ""
    for (let id of room_ids) {
        window.addTab(id) // exposed in index.js
    }
}

export const osu = (() => {
    if (typeof window === "undefined") return {}
    let out = {}
    let objs = Object.entries(window.api.send)
    for (const cmd of objs) {
        out[cmd[0]] = (...args) => {
            const res = cmd[1](...args)
            const roomId = typeof args[0] === "number" ? args[0] : null
            logEvent(cmd[0], res, roomId)
            return res
        }
    }
    return out;
})()
export const MODS = await (await fetch('mods.json')).json();

export { log }

export function showSlotsError(id, msg) {
    const el = document.getElementById(id)
    el.textContent = msg ?? ""
    el.classList.toggle("hidden", !msg)
}

export function isUnlimited(id) { return document.getElementById(id).getAttribute('aria-pressed') === 'true' }

// unlimited and count are mutually exclusive; gray out instead of leaving a number
export function setUnlimited(button_id, input_id, error_id, on) {
    const btn = document.getElementById(button_id)
    btn.setAttribute('aria-pressed', String(on))
    btn.classList.toggle('bg-pink-500', on)
    btn.classList.toggle('hover:bg-pink-600', on)
    btn.classList.toggle('bg-gray-400', !on)
    btn.classList.toggle('hover:bg-gray-500', !on)
    document.getElementById(input_id).disabled = on
    if (on) showSlotsError(error_id, null)
}
