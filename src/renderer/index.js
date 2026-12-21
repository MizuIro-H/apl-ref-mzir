// ── Theme & Preferences ────────────────────────────────────────────────────

import { Event, EventQueue, Room } from "./models.js"
import {
    osu,
    GetBeatmap,
    logEvent,
    MODS,
    confirmUI,
    log,
    showSlotsError,
    isUnlimited,
    setUnlimited,
    refreshRoomList,
    showToast,
    setActiveEventRoom,
    formatChatTimestamp,
    classifyChatAlert,
    getChatPrefs,
    setChatPrefs,
    isSoundMuted,
    setSoundMuted,
    playNotificationSound,
    setRoomUnread,
    setUnreadRelayCallback,
    UNREAD_LEVEL,
    SOUND_MUTE_KEY,
    CHAT_PREFS_KEY,
    applyTabVisualState,
    isRoomDetached,
    setDetachedRoomIds
} from "./utils.js"
import { handleModChange, parsePlaylistMods } from "./modHandler.js"
import {
    PRESETS_STORAGE_KEY,
    getAllModPresets,
    addCustomModPreset,
    removeCustomModPreset,
    resetModPresets,
    resolvePresetForMode
} from "./presets.js"
import {
    APP_SETTINGS_STORAGE_KEY,
    getAppSettings,
    updateLanguage,
    updateTimerSettings,
    updateRoomDefaults,
    addTimerReasonPreset,
    updateTimerReasonPreset,
    removeTimerReasonPreset,
    resetTimerReasonPresets,
    resetAllAppSettings,
    exportAppSettingsJson,
    importAppSettingsJson
} from "./appSettings.js"
import { setLocale, t, applyI18n } from "./i18n.js"

window.console.error = (...args) => {
    log.error(args.join(', '))
}

const urlParams = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams()
const detachedRoomIdParam = urlParams.get('detachedRoomId')
const DETACHED_ROOM_ID = detachedRoomIdParam != null && /^\d+$/.test(detachedRoomIdParam)
    ? Number(detachedRoomIdParam)
    : null
const IS_DETACHED_WINDOW = DETACHED_ROOM_ID != null

const themeToggle = document.getElementById('theme-toggle')

function updateThemeIcon() {
    const isDark = document.documentElement.classList.contains('dark')
    themeToggle.textContent = isDark ? '☀️' : '🌙'
}

themeToggle.addEventListener('click', () => {
    const html = document.documentElement
    html.classList.toggle('dark')
    localStorage.setItem('theme', html.classList.contains('dark') ? 'dark' : 'light')
    updateThemeIcon()
})

// Load saved theme
const savedTheme = localStorage.getItem('theme')
if (savedTheme === 'light') {
    document.documentElement.classList.remove('dark')
}
updateThemeIcon()

// 静音开关初始化
const soundToggle = document.getElementById('sound-toggle')
function updateSoundIcon() {
    if (!soundToggle) return
    const muted = isSoundMuted()
    soundToggle.textContent = muted ? '🔇' : '🔔'
    soundToggle.title = muted ? t('nav.soundMutedTitle') : t('nav.soundOnTitle')
}
soundToggle?.addEventListener('click', () => {
    setSoundMuted(!isSoundMuted())
    updateSoundIcon()
})
updateSoundIcon()

document.title = document.title + ": " + window.version

window.beatmaps = {}

let rooms = {}
let room
let desiredRoomId = null
const pendingJoins = new Map()
const pendingDetaches = new Set()
let connected = false
let hasLoadedInitialRooms = false
let dockingInProgress = false

/**
 * 统一房间加入入口：复用已有房间实例并去重并发 JoinRoom，防止同一连接重复 JoinRoom 被踢
 */
async function joinRoomOnce(id) {
    const numId = Number(id)
    if (!Number.isFinite(numId)) {
        return { success: false, error: 'Invalid room ID' }
    }
    if (rooms[numId]) {
        return { success: true, room: rooms[numId], reused: true }
    }
    if (!pendingJoins.has(numId)) {
        const joinPromise = osu.JoinRoom(numId).then((result) => {
            if (result?.success && result.data) {
                const target = ensureRoomInstance(result.data)
                return { success: true, room: target, data: result.data }
            }
            return { success: false, error: result?.error ?? 'JoinRoom failed' }
        }).finally(() => {
            pendingJoins.delete(numId)
        })
        pendingJoins.set(numId, joinPromise)
    }
    return await pendingJoins.get(numId)
}

window.api.api.GetSelf().then(x => {
    window.me = x?.data
    if (room?.active) {
        room.updateOverviewUI()
        room.refreshChatSenderStyles()
        renderRefereesModal()
    }
})

function reportMainOpenRooms() {
    if (IS_DETACHED_WINDOW) return
    window.api.windows.ReportMainRooms(Object.keys(rooms).map(Number))
}

function attachEventQueue(targetRoom) {
    targetRoom.queue = new EventQueue(targetRoom, (kickedRoomId, wasActive) => {
        delete rooms[kickedRoomId]
        setRoomUnread(kickedRoomId, UNREAD_LEVEL.NONE)
        if (room?.id === kickedRoomId) {
            room = null
            if (timerReasonInput) {
                timerReasonInput.value = ''
                syncTimerReasonUI()
            }
            syncRefreshButtonTitle()
        }
        if (desiredRoomId === kickedRoomId) desiredRoomId = null
        reportMainOpenRooms()
        if (IS_DETACHED_WINDOW && kickedRoomId === DETACHED_ROOM_ID) {
            window.api.windows.CloseDetachedWindow(kickedRoomId)
            return
        }
        if (!wasActive) refreshRoomList()
    })
}

function ensureRoomInstance(roomData) {
    if (rooms[roomData.room_id]) {
        rooms[roomData.room_id].syncFromJoinResponse(roomData)
        return rooms[roomData.room_id]
    }
    const created = new Room(roomData, { autoShow: false })
    rooms[roomData.room_id] = created
    attachEventQueue(created)
    reportMainOpenRooms()
    return created
}

const MAX_SENT_HISTORY = 100
let chatHistoryIndex = -1
let chatHistoryDraft = ''

function resetChatHistoryNav() {
    chatHistoryIndex = -1
    chatHistoryDraft = ''
}

function recordSentHistory(targetRoom, text) {
    if (!targetRoom || !text) return
    if (!Array.isArray(targetRoom.sent_history)) targetRoom.sent_history = []
    if (targetRoom.sent_history.at(-1) !== text) {
        targetRoom.sent_history.push(text)
        if (targetRoom.sent_history.length > MAX_SENT_HISTORY) {
            targetRoom.sent_history.shift()
        }
    }
}

const timerReasonInput = document.getElementById('timer-reason-input')
const timerReasonClearBtn = document.getElementById('timer-reason-clear')
const timerReasonPresetsEl = document.getElementById('timer-reason-presets')

function syncTimerReasonUI() {
    const current = timerReasonInput?.value?.trim() ?? ''
    timerReasonClearBtn?.classList.toggle('hidden', !current)
    const btns = timerReasonPresetsEl?.querySelectorAll('.timer-preset-btn') ?? []
    for (const btn of btns) {
        btn.classList.toggle('timer-preset-active', current !== '' && current === btn.dataset.timerReason)
    }
}

function renderTimerReasonPresets() {
    if (!timerReasonPresetsEl) return
    const presets = getAppSettings().timer.reasonPresets
    timerReasonPresetsEl.innerHTML = ''
    for (const preset of presets) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.dataset.timerReason = preset.label
        btn.className = 'timer-preset-btn'
        if (preset.color === 'red') btn.classList.add('timer-preset-red')
        else if (preset.color === 'blue') btn.classList.add('timer-preset-blue')
        else btn.classList.add('col-span-2')
        btn.textContent = preset.label
        btn.addEventListener('click', () => {
            if (!timerReasonInput) return
            const nextVal = timerReasonInput.value.trim() === preset.label ? '' : preset.label
            timerReasonInput.value = nextVal
            if (room) room.timer_reason_draft = nextVal
            syncTimerReasonUI()
        })
        timerReasonPresetsEl.appendChild(btn)
    }
    syncTimerReasonUI()
}

function showRoom(targetRoom) {
    const switchedRoom = room !== targetRoom
    if (room && switchedRoom) {
        room.chat_draft = chatInputEl.value
        if (timerReasonInput) room.timer_reason_draft = timerReasonInput.value
        room.active = false
    }
    room = targetRoom
    room.active = true
    desiredRoomId = room.id
    if (switchedRoom) {
        resetChatHistoryNav()
        chatInputEl.value = room.chat_draft
        if (timerReasonInput) {
            timerReasonInput.value = room.timer_reason_draft ?? ''
            syncTimerReasonUI()
        }
    }
    hideRoomCreation()
    room.showRoomActions()
    setActiveEventRoom(room.id)
    setRoomUnread(room.id, UNREAD_LEVEL.NONE)
    room.updateUI()
    room.renderChat(true)
    renderRoomScores(room)
    syncRefreshButtonTitle()
    if (IS_DETACHED_WINDOW) {
        document.title = `${room.name} (#${room.id}) - APL Ref Client`
    }
}

function activateNewRoom(roomData) {
    const target = ensureRoomInstance(roomData)
    showRoom(target)
}

function removeRoomLocal(targetRoom) {
    if (!targetRoom) return
    const id = targetRoom.id
    const wasActive = room === targetRoom
    targetRoom.stopLocalTimer(true)
    targetRoom.stopServerCountdown()
    delete rooms[id]
    setRoomUnread(id, UNREAD_LEVEL.NONE)
    if (desiredRoomId === id) desiredRoomId = null
    reportMainOpenRooms()
    if (IS_DETACHED_WINDOW && id === DETACHED_ROOM_ID) {
        room = null
        window.api.windows.CloseDetachedWindow(id)
        return
    }
    if (wasActive) {
        targetRoom.hideUI()
        room = null
        if (timerReasonInput) {
            timerReasonInput.value = ''
            syncTimerReasonUI()
        }
        syncRefreshButtonTitle()
    } else {
        refreshRoomList()
    }
}

// ── 窗口聚焦清未读 & 跨窗口偏好同步 ─────────────────────────────────────────
window.addEventListener('focus', () => {
    if (room?.active) {
        setRoomUnread(room.id, UNREAD_LEVEL.NONE)
    }
})
window.addEventListener('storage', (e) => {
    if (!e?.key || e.key === SOUND_MUTE_KEY) {
        updateSoundIcon()
    }
    if (!e?.key || e.key === CHAT_PREFS_KEY) {
        syncChatToolbarUI()
        room?.refreshChatMetadata()
        if (appSettingsModal?.classList.contains('visible')) syncAppSettingsModalUI()
    }
    if (!e?.key || e.key === PRESETS_STORAGE_KEY) {
        renderModPresets()
        if (appSettingsModal?.classList.contains('visible')) renderSettingsModPresetsList()
    }
    if (!e?.key || e.key === APP_SETTINGS_STORAGE_KEY) {
        applyLanguage(getAppSettings().language)
        renderTimerReasonPresets()
        applyRoomDefaultsToForm()
        if (appSettingsModal?.classList.contains('visible')) syncAppSettingsModalUI()
    }
    if (!e?.key || e.key === 'theme') {
        document.documentElement.classList.toggle('dark', localStorage.getItem('theme') !== 'light')
        updateThemeIcon()
    }
})

// ── 独立窗口模式初始化与 Tab 拆合 ───────────────────────────────────────────

function restoreRoom(snapshot) {
    const restored = Room.fromSnapshot(snapshot, { autoShow: false })
    rooms[restored.id] = restored
    attachEventQueue(restored)
    reportMainOpenRooms()
    showRoom(restored)
    if (restored.score_pending) addScore(restored.id, restored.last_completed_playlist_id)
}

async function dockCurrentRoom() {
    if (!IS_DETACHED_WINDOW || dockingInProgress) return
    dockingInProgress = true
    try {
        const target = rooms[DETACHED_ROOM_ID] ?? room
        let snapshot = null
        if (target) {
            target.pauseTimersForTransfer()
            target.chat_draft = chatInputEl.value
            if (timerReasonInput) target.timer_reason_draft = timerReasonInput.value
            snapshot = target.serialize()
            delete rooms[target.id]
            room = null
        }
        await window.api.windows.DockRoom(DETACHED_ROOM_ID, snapshot)
    } finally {
        dockingInProgress = false
    }
}

async function detachRoomById(id, bounds = null) {
    if (IS_DETACHED_WINDOW) return
    const numId = Number(id)
    if (!Number.isFinite(numId)) return
    if (isRoomDetached(numId)) {
        await window.api.windows.FocusDetachedRoom(numId)
        return
    }
    if (pendingDetaches.has(numId)) return
    pendingDetaches.add(numId)
    try {
        if (!rooms[numId]) {
            const joinRes = await joinRoomOnce(numId)
            if (!joinRes?.success || !rooms[numId]) {
                showToast(`Failed to pop out room ${numId}: ${joinRes?.error ?? 'JoinRoom failed'}`)
                return
            }
        }
        const target = rooms[numId]
        const wasActive = room === target
        const prevLocalTimer = target.local_timer && target.local_timer.endAt > Date.now()
            ? { endAt: target.local_timer.endAt, reason: target.local_timer.reason, lastAnnounced: target.local_timer.lastAnnounced }
            : null
        const prevServerCountdowns = Array.from(target.server_countdowns.values()).map(cd => ({ ...cd }))
        target.pauseTimersForTransfer()
        if (wasActive) {
            target.chat_draft = chatInputEl.value
            if (timerReasonInput) target.timer_reason_draft = timerReasonInput.value
        }
        const snapshot = target.serialize()
        const res = await window.api.windows.DetachRoom(numId, snapshot, bounds)
        if (!res?.success) {
            // 拆出失败时恢复定时器，避免丢失
            if (prevLocalTimer && prevLocalTimer.endAt > Date.now()) {
                target.startLocalTimer(Math.ceil((prevLocalTimer.endAt - Date.now()) / 1000), prevLocalTimer.reason, {
                    announceStart: false,
                    endAt: prevLocalTimer.endAt,
                    lastAnnounced: prevLocalTimer.lastAnnounced
                })
            }
            for (const cd of prevServerCountdowns) {
                if (cd.endAt > Date.now()) {
                    target.startServerCountdown((cd.endAt - Date.now()) / 1000, cd.type, cd.id, cd.endAt, cd.reason ?? "")
                }
            }
            showToast(`Failed to pop out room ${numId}: ${res?.error ?? 'Unknown error'}`)
            return
        }
        delete rooms[numId]
        if (desiredRoomId === numId) desiredRoomId = null
        reportMainOpenRooms()
        if (wasActive) {
            const remainingRooms = Object.values(rooms)
            if (remainingRooms.length > 0) {
                showRoom(remainingRooms[0])
            } else {
                target.hideUI()
                room = null
                if (timerReasonInput) {
                    timerReasonInput.value = ''
                    syncTimerReasonUI()
                }
                syncRefreshButtonTitle()
            }
        }
    } finally {
        pendingDetaches.delete(numId)
    }
}

document.getElementById('dock-room-btn')?.addEventListener('click', () => {
    dockCurrentRoom()
})

if (IS_DETACHED_WINDOW) {
    setUnreadRelayCallback((rid, lvl) => {
        window.api.windows.ReportRoomUnread(rid, lvl)
    })
    document.getElementById('dock-room-btn')?.classList.remove('hidden')
    document.getElementById('home-button')?.classList.add('hidden')
    const detachedTabs = document.getElementById('tabs')
    if (detachedTabs) detachedTabs.innerHTML = ''
    document.getElementById('room-setup')?.classList.add('hidden')
    window.api.windows.onRequestDockRoom(() => {
        dockCurrentRoom()
    })
    ;(async () => {
        const res = await window.api.windows.ConsumeDetachedSnapshot(DETACHED_ROOM_ID)
        const snapshot = res?.success ? res.data : null
        if (snapshot) {
            restoreRoom(snapshot)
        } else {
            const refreshRes = await window.api.windows.ForceRefreshAllRooms(DETACHED_ROOM_ID)
            const roomResult = refreshRes?.data?.roomResult
            if (roomResult?.success && roomResult.data) {
                activateNewRoom(roomResult.data)
            } else {
                showToast(`Failed to load room ${DETACHED_ROOM_ID}`)
            }
        }
    })()
} else {
    window.api.windows.GetDetachedRooms().then(res => {
        if (res?.success && Array.isArray(res.data)) {
            setDetachedRoomIds(res.data)
        }
    })
    window.api.windows.onDetachedRoomsChanged((ids) => {
        setDetachedRoomIds(ids)
    })
    window.api.windows.onRoomUnreadChanged(({ roomId, level }) => {
        setRoomUnread(roomId, level, { exact: true, skipRelay: true })
    })
    window.api.windows.onRoomReattached(async ({ roomId, snapshot }) => {
        if (snapshot) {
            restoreRoom(snapshot)
        } else if (rooms[roomId]) {
            showRoom(rooms[roomId])
        } else {
            const refreshRes = await window.api.windows.ForceRefreshAllRooms(roomId)
            const roomResult = refreshRes?.data?.roomResult
            if (roomResult?.success && roomResult.data) {
                activateNewRoom(roomResult.data)
            }
        }
    })
    window.api.windows.onRefreshRoomList((ids) => {
        refreshRoomList(ids)
    })
}

window.api.windows.onRoomSynced(async ({ roomId, success, data, error, reloadProfiles }) => {
    const target = rooms[roomId]
    if (!target) return
    if (success && data) {
        target.syncFromJoinResponse(data, reloadProfiles)
        if (target.last_completed_playlist_id != null) {
            await addScore(roomId, target.last_completed_playlist_id, { allowRetry: false })
        }
    } else {
        target.addSystemMsg(`Failed to rejoin room after reconnect: ${error ?? 'Unknown error'}`)
        showToast(`Room ${roomId} failed to rejoin`)
    }
})

// ── 启动版本更新提示条（仅主窗口）───────────────────────────────────────────

let pendingUpdateUrl = null
let pendingUpdateInfo = null

function showUpdateBanner(info) {
    if (IS_DETACHED_WINDOW || !info?.hasUpdate || !info.releaseUrl) return
    const banner = document.getElementById('update-banner')
    const textEl = document.getElementById('update-banner-text')
    if (!banner || !textEl) return
    pendingUpdateUrl = info.releaseUrl
    pendingUpdateInfo = info
    textEl.textContent = t('update.availableDetail', {
        latest: info.latestVersion,
        current: `v${window.version}`
    })
    banner.classList.remove('hidden')
}

document.getElementById('update-banner-download')?.addEventListener('click', async () => {
    if (!pendingUpdateUrl) return
    await window.api.updater.OpenReleasePage(pendingUpdateUrl)
})

document.getElementById('update-banner-dismiss')?.addEventListener('click', () => {
    document.getElementById('update-banner')?.classList.add('hidden')
})

if (!IS_DETACHED_WINDOW) {
    window.api.updater.onUpdateAvailable((info) => {
        showUpdateBanner(info)
    })
    window.api.updater.GetUpdateInfo().then(res => {
        if (res?.success && res.data?.hasUpdate) {
            showUpdateBanner(res.data)
        }
    })
}

// ── 复制房间链接 & 强制刷新 ─────────────────────────────────────────────────

document.getElementById('room-badge').addEventListener('click', () => {
    if (!room) return
    try {
        navigator.clipboard.writeText("https://osu.ppy.sh/multiplayer/rooms/" + room.id)
        showToast(t('toast.copied'))
    } catch {
        showToast(t('toast.copyFailed'))
    }
})

let manualRefreshing = false

function syncRefreshButtonTitle() {
    const btn = document.getElementById('refresh-room-btn')
    if (!btn) return
    btn.title = room ? t('nav.refreshTitleRoom') : t('nav.refreshTitleHome')
}

async function refreshClient(target, hard) {
    if (manualRefreshing) return
    const btn = document.getElementById('refresh-room-btn')
    btn.disabled = true
    btn.textContent = t('nav.refreshing')
    manualRefreshing = true
    try {
        const ids = hard && target ? [...new Set([...Object.keys(target.players).map(Number), ...target.ref_ids])] : []
        const result = await window.api.windows.ForceRefreshAllRooms(target?.id ?? null, { hard, ids })
        if (!result?.success) throw new Error(result?.error ?? 'Reconnect failed')
        const { issues = [], connected: refOk, chatConnected } = result.data
        if (issues.length) {
            const key = !refOk && !chatConnected ? 'toast.refreshFailedIssues' : 'toast.partialRefresh'
            showToast(t(key, { issues: issues.join(', ') }), 6000)
            return
        }
        showToast(target ? t('toast.roomRefreshed') : t('toast.roomListRefreshed'))
    } catch (error) {
        showToast(t('toast.refreshFailed', { error: error.message }))
    } finally {
        manualRefreshing = false
        btn.disabled = false
        btn.textContent = t('nav.refresh')
    }
}

document.getElementById('refresh-room-btn').addEventListener('click', event =>
    refreshClient(room ?? null, !!event.shiftKey))
syncRefreshButtonTitle()

function switchRoom(id) {
    if (isRoomDetached(id)) {
        window.api.windows.FocusDetachedRoom(id)
        return
    }
    desiredRoomId = id
    if (rooms[id] == undefined) {
        joinRoomOnce(id).then((res) => {
            if (res.success && res.room && desiredRoomId === id && !isRoomDetached(id)) {
                showRoom(res.room)
            }
        })
    } else {
        showRoom(rooms[id])
    }
}

async function ircStyleUsername(str, targetRoom = room) { // old mode is #14573534 for user id, and username otherwise
    if (str[0] == '#') {
        return parseInt(str.substring(1))
    }
    return (await targetRoom.GetUser(str)).id
}

async function cmdRunner(room_id, cmd, ...args) {
    const targetRoom = rooms[room_id] ?? room
    if (!targetRoom) return false
    const needs_resp = ["invite"]
    const map = {
        "name": () => { return osu.ChangeRoomSettings(room_id, { name: args.join(' ') }) },
        "invite": async () => { return osu.InvitePlayer(room_id, await ircStyleUsername(args[0], targetRoom)) },
        "lock": () => { return osu.SetLockState(room_id, { locked: true }) },
        "unlock": () => { return osu.SetLockState(room_id, { locked: false }) },
        "size": () => {
            const size = slotLimitArg(parseInt(args[0]), targetRoom)
            if (size === undefined) return { success: true }
            return osu.ChangeRoomSettings(room_id, { max_participants: size })
        },
        "set": () => {
            let size = args[2] ?? args[1]
            if (size) {
                size = slotLimitArg(parseInt(size), targetRoom)
                if (size === undefined) return { success: true }
            }
            return osu.ChangeRoomSettings(room_id, { type: args[0] == 0 ? "head_to_head" : "team_versus", max_participants: size })
        },
        "start": () => {
            const secs = args[0] !== undefined ? Number(args[0]) : 0
            if (args.length > 1 || (args[0] !== undefined && !/^\d+$/.test(args[0])) || !Number.isSafeInteger(secs)) {
                targetRoom.addSystemMsg('Usage: !mp start [seconds]')
                return
            }
            return startMatchWithTimerCleanup(targetRoom, secs)
        },
        "abort": () => { return osu.AbortMatch(room_id) },
        "team": async () => { return osu.MoveUser(room_id, { user_id: await ircStyleUsername(args[0], targetRoom), team: args[1] }) },
        "move": async () => { return osu.MoveUser(room_id, { user_id: await ircStyleUsername(args[0], targetRoom), slot: parseInt(args[1]) - 1 }) },
        "map": () => {
            const parsedRuleset = parseInt(args[1], 10)
            return osu.EditCurrentPlaylistItem(room_id, {
                beatmap_id: parseInt(args[0], 10),
                ruleset_id: Number.isNaN(parsedRuleset) ? 0 : parsedRuleset
            })
        },
        "mods": () => {
            let mods = handleModChange(args, targetRoom.mode)
            console.log(mods.data)
            if (mods.success) return osu.EditCurrentPlaylistItem(room_id, mods.data)
            return mods
        },
        "allowed_mods": () => {
            const raw = args.join(' ').trim()
            if (!raw) return osu.EditCurrentPlaylistItem(room_id, { allowed_mods: [] })
            const tokens = raw.includes('+') ? raw.split('+') : args
            const mods = tokens.map(x => x.trim().toUpperCase()).filter(Boolean).map(acronym => ({ acronym }))
            return osu.EditCurrentPlaylistItem(room_id, { allowed_mods: mods })
        },
        "timer": () => {
            const duration = args[0] !== undefined ? Number(args[0]) : 30
            if (
                (args[0] !== undefined && !/^\d+$/.test(args[0])) ||
                !Number.isSafeInteger(duration) ||
                duration <= 0
            ) {
                targetRoom.addSystemMsg('Usage: !mp timer [seconds] [reason]')
                return
            }
            const reason = args.slice(1).join(' ').trim()
            return targetRoom.startTimer(duration, reason)
        },
        "aborttimer": async () => {
            const hasMatchStart = targetRoom.hasServerCountdownType("match_start") || targetRoom.status === "Countdown"
            const hasTimer = targetRoom.hasActiveTimer()
            if (hasMatchStart && hasTimer) {
                const [matchRes, timerRes] = await Promise.all([
                    osu.StopMatchCountdown(room_id),
                    targetRoom.stopTimer()
                ])
                return !matchRes?.success ? matchRes : timerRes
            }
            if (hasMatchStart) return osu.StopMatchCountdown(room_id)
            return targetRoom.stopTimer()
        },
        "kick": async () => { return osu.KickPlayer(room_id, await ircStyleUsername(args[0], targetRoom)) },
        "ban": async () => { return osu.BanUser(room_id, await ircStyleUsername(args[0], targetRoom)) },
        "password": () => { return osu.ChangeRoomSettings(room_id, { password: args[0] }) },
        "addref": async () => { return osu.AddReferee(room_id, await ircStyleUsername(args[0], targetRoom)) },
        "removeref": async () => { return osu.RemoveReferee(room_id, await ircStyleUsername(args[0], targetRoom)) },
        "listrefs": () => {
            const list = targetRoom.getRefereesList()
            if (list.length === 0) {
                return targetRoom.addSystemMsg("No referees recorded in this room.")
            }
            const formatted = list.map(r => `${r.username} (#${r.id})${r.isSelf ? " [You]" : ""}`).join(", ")
            return targetRoom.addSystemMsg(`Referees (${list.length}): ${formatted}`)
        },
        "close": async () => {
            const ok = await confirmUI(
                t('confirm.closeRoomTitle'),
                t('confirm.closeRoomBody', { id: targetRoom.id })
            )
            if (!ok) return
            const res = await osu.CloseRoom(targetRoom.id)
            if (res.success) {
                removeRoomLocal(targetRoom)
            }
            return res
        },
        "help": () => {
            return targetRoom.addSystemMsg(Object.keys(map).join(', '))
        },
    }
    if (!map[cmd]) {
        targetRoom.addSystemMsg(`Invalid command: ${cmd}`)
        return false
    }
    let suc
    try {
        suc = await map[cmd]()
    } catch (error) {
        targetRoom.addSystemMsg(`Command ${cmd} failed. ${error.message}`)
        return false
    }
    if (suc != undefined) {
        let x = suc.success ? "Succeded" : "Failed"
        let err = suc.error ?? ""
        if (needs_resp.includes(cmd) || !suc.success) {
            targetRoom.addSystemMsg(`Command ${cmd} ${x}. ${err}`)
        }
    }
}

// ── 聊天工具栏按钮与导出日志 ───────────────────────────────────────────────

function syncChatToolbarUI() {
    const prefs = getChatPrefs()
    const autoBtn = document.getElementById('chat-autoscroll-btn')
    if (autoBtn) {
        autoBtn.classList.toggle('chat-toolbar-active', prefs.autoScroll)
    }
}

async function saveCurrentChatLog() {
    if (!room) return
    const { useUTC } = getChatPrefs()
    const content = room.msg_history.map(x => {
        const ts = formatChatTimestamp(x.timestamp, useUTC)
        return `[${ts}] ${x.type == "chat" ? x.data[1] : "System"}: ${x.type == "chat" ? x.data[0] : x.data}`
    }).join('\n')
    const res = await window.api.api.SaveDialog(
        "Save Chat Logs",
        `apl_ref mp_${room.id}.txt`,
        content
    )
    if (res?.success && !res.data?.cancelled) {
        showToast(t('toast.chatLogSaved'))
    } else if (res && !res.success) {
        showToast(t('toast.chatLogSaveFailed', { error: res.error ?? 'Unknown error' }))
    }
}

document.getElementById('chat-autoscroll-btn')?.addEventListener('click', () => {
    const next = setChatPrefs({ autoScroll: !getChatPrefs().autoScroll })
    syncChatToolbarUI()
    if (next.autoScroll) {
        const chatbox = document.getElementById('chat-messages')
        if (chatbox) chatbox.scrollTop = chatbox.scrollHeight
    }
})

document.getElementById('chat-savelog-btn')?.addEventListener('click', () => {
    saveCurrentChatLog()
})

syncChatToolbarUI()

// ── Mod 快捷预设渲染与交互 ─────────────────────────────────────────────────

async function applyPresetToCurrentMap(preset) {
    if (!room) return
    const curItem = Object.values(room.playlistItems).find(y => y.order == 0)
    const mode = curItem?.ruleset_id ?? room.mode ?? 0
    const resolved = resolvePresetForMode(preset, mode)
    if (!resolved.success) {
        showToast(t('toast.presetError', { error: resolved.error }))
        return
    }
    const res = await osu.EditCurrentPlaylistItem(room.id, {
        required_mods: resolved.data.required_mods,
        allowed_mods: resolved.data.allowed_mods,
        freestyle: resolved.data.freestyle
    })
    if (res?.success) {
        showToast(t('toast.presetApplied', { name: preset.name }))
    } else {
        showToast(t('toast.presetApplyFailed', { error: res?.error ?? 'Unknown error' }))
    }
}

function fillModalFromPreset(preset, reqInputId, allowInputId, freestyleInputId) {
    const reqEl = document.getElementById(reqInputId)
    const allowEl = document.getElementById(allowInputId)
    const fsEl = document.getElementById(freestyleInputId)
    if (reqEl) reqEl.value = preset.required ?? ''
    if (allowEl) allowEl.value = preset.allowed ?? ''
    if (fsEl) fsEl.checked = Boolean(preset.freestyle)
}

function renderModPresets() {
    const presets = getAllModPresets()

    const bar = document.getElementById('mod-presets-bar')
    if (bar) {
        bar.innerHTML = ''
        for (const preset of presets) {
            const btn = document.createElement('button')
            btn.type = 'button'
            btn.className = 'mod-preset-chip'
            btn.dataset.preset_id = preset.id
            const descParts = []
            if (preset.required) descParts.push(`Req: ${preset.required}`)
            if (preset.allowed) descParts.push(`Allow: ${preset.allowed}`)
            if (preset.freestyle) descParts.push('Freestyle')
            btn.title = descParts.length > 0 ? descParts.join(' | ') : 'No Mod'

            const label = document.createElement('span')
            label.textContent = preset.name
            btn.appendChild(label)

            btn.addEventListener('click', () => applyPresetToCurrentMap(preset))

            const del = document.createElement('span')
            del.className = 'preset-delete-btn ml-0.5 text-gray-500 hover:text-red-500 dark:text-gray-400 dark:hover:text-red-400 font-bold'
            del.textContent = '×'
            del.title = 'Remove preset'
            del.addEventListener('click', (e) => {
                e.stopPropagation()
                removeCustomModPreset(preset.id)
                renderModPresets()
                renderSettingsModPresetsList()
            })
            btn.appendChild(del)
            bar.appendChild(btn)
        }
    }

    const modalTargets = [
        ['add-modal-presets', 'popup-required-mods', 'popup-allowed-mods', 'popup-freestyle'],
        ['edit-modal-presets', 'popup-edit-required-mods', 'popup-edit-allowed-mods', 'popup-edit-freestyle']
    ]
    for (const [containerId, reqId, allowId, fsId] of modalTargets) {
        const container = document.getElementById(containerId)
        if (!container) continue
        container.innerHTML = ''
        for (const preset of presets) {
            const btn = document.createElement('button')
            btn.type = 'button'
            btn.className = 'mod-preset-chip'
            btn.textContent = preset.name
            btn.addEventListener('click', () => fillModalFromPreset(preset, reqId, allowId, fsId))
            container.appendChild(btn)
        }
    }
}

document.getElementById('manage-mod-presets-btn')?.addEventListener('click', () => {
    openAppSettingsModal('mod-presets')
})

document.getElementById('custom-preset-reset')?.addEventListener('click', () => {
    resetModPresets()
    renderModPresets()
    renderSettingsModPresetsList()
    showToast(t('toast.modPresetsReset'))
})

document.getElementById('custom-preset-save')?.addEventListener('click', () => {
    const nameEl = document.getElementById('custom-preset-name')
    const reqEl = document.getElementById('custom-preset-required')
    const allowEl = document.getElementById('custom-preset-allowed')
    const fsEl = document.getElementById('custom-preset-freestyle')
    const name = nameEl?.value?.trim() ?? ''
    const required = reqEl?.value?.trim() ?? ''
    const allowed = allowEl?.value?.trim() ?? ''
    const freestyle = Boolean(fsEl?.checked)

    if (!name) {
        showToast(t('toast.enterPresetLabel'))
        return
    }
    const mode = room?.mode ?? 0
    const validation = resolvePresetForMode({ required, allowed, freestyle }, mode)
    if (!validation.success) {
        showToast(t('toast.invalidPresetMods', { error: validation.error }))
        return
    }
    const added = addCustomModPreset({ name, required, allowed, freestyle })
    if (!added.success) {
        showToast(added.error)
        return
    }
    if (nameEl) nameEl.value = ''
    if (reqEl) reqEl.value = ''
    if (allowEl) allowEl.value = ''
    if (fsEl) fsEl.checked = false
    renderModPresets()
    renderSettingsModPresetsList()
    showToast(t('toast.presetSaved', { name }))
})

renderModPresets()

// ── 统一全局设置面板（General/Chat · Timer · Mod Presets · Room Defaults）────

const appSettingsModal = document.getElementById('app-settings-modal')
const appSettingsTabsEl = document.getElementById('app-settings-tabs')
const SETTINGS_TABS = ['chat', 'timer', 'mod-presets', 'room-defaults']
let activeSettingsTab = 'chat'

function selectAppSettingsTab(tabName) {
    activeSettingsTab = SETTINGS_TABS.includes(tabName) ? tabName : 'chat'
    for (const btn of appSettingsTabsEl?.querySelectorAll('.app-settings-tab') ?? []) {
        btn.classList.toggle('app-settings-tab-active', btn.dataset.settingsTab === activeSettingsTab)
    }
    for (const key of SETTINGS_TABS) {
        document.getElementById(`settings-panel-${key}`)?.classList.toggle('hidden', key !== activeSettingsTab)
    }
}

function renderSettingsTimerPresetsList() {
    const listEl = document.getElementById('setting-timer-presets-list')
    if (!listEl) return
    const presets = getAppSettings().timer.reasonPresets
    listEl.innerHTML = ''
    if (presets.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'text-xs text-gray-500 dark:text-gray-400 italic'
        empty.textContent = t('settings.noReasonPresets')
        listEl.appendChild(empty)
        return
    }
    for (const preset of presets) {
        const row = document.createElement('div')
        row.className = 'flex items-center gap-1.5'
        row.dataset.timerPresetId = preset.id

        const input = document.createElement('input')
        input.type = 'text'
        input.value = preset.label
        input.className = 'timer-preset-edit-label flex-1 min-w-0 text-xs px-2 py-1 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-100'
        input.addEventListener('change', () => {
            const nextLabel = input.value.trim()
            if (!nextLabel) {
                input.value = preset.label
                return
            }
            updateTimerReasonPreset(preset.id, { label: nextLabel })
            renderTimerReasonPresets()
        })

        const colorSel = document.createElement('select')
        colorSel.className = 'timer-preset-edit-color text-xs px-1.5 py-1 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-100'
        for (const [val, textKey] of [['neutral', 'settings.colorNeutral'], ['red', 'settings.colorRed'], ['blue', 'settings.colorBlue']]) {
            const opt = document.createElement('option')
            opt.value = val
            opt.textContent = t(textKey)
            colorSel.appendChild(opt)
        }
        colorSel.value = preset.color
        colorSel.addEventListener('change', () => {
            updateTimerReasonPreset(preset.id, { color: colorSel.value })
            renderTimerReasonPresets()
        })

        const delBtn = document.createElement('button')
        delBtn.type = 'button'
        delBtn.className = 'timer-preset-delete-btn text-xs px-2 py-1 rounded bg-red-600/15 hover:bg-red-600/30 text-red-700 dark:text-red-300 cursor-pointer shrink-0'
        delBtn.textContent = '×'
        delBtn.title = 'Remove reason preset'
        delBtn.addEventListener('click', () => {
            removeTimerReasonPreset(preset.id)
            renderTimerReasonPresets()
            renderSettingsTimerPresetsList()
        })

        row.appendChild(input)
        row.appendChild(colorSel)
        row.appendChild(delBtn)
        listEl.appendChild(row)
    }
}

function renderSettingsModPresetsList() {
    const listEl = document.getElementById('setting-mod-presets-list')
    if (!listEl) return
    const presets = getAllModPresets()
    listEl.innerHTML = ''
    if (presets.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'text-xs text-gray-500 dark:text-gray-400 italic'
        empty.textContent = t('settings.noModPresets')
        listEl.appendChild(empty)
        return
    }
    for (const preset of presets) {
        const row = document.createElement('div')
        row.className = 'flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-gray-100 dark:bg-gray-700/70 text-xs'
        const meta = []
        if (preset.required) meta.push(`Req: ${preset.required}`)
        if (preset.allowed) meta.push(`Allow: ${preset.allowed}`)
        if (preset.freestyle) meta.push('Freestyle')
        const info = document.createElement('span')
        info.className = 'truncate text-gray-800 dark:text-gray-100'
        info.textContent = `${preset.name}${meta.length ? ` (${meta.join(' · ')})` : ' (No Mod)'}`

        const delBtn = document.createElement('button')
        delBtn.type = 'button'
        delBtn.className = 'settings-mod-preset-delete px-2 py-0.5 rounded bg-red-600/15 hover:bg-red-600/30 text-red-700 dark:text-red-300 cursor-pointer shrink-0'
        delBtn.textContent = t('modal.remove')
        delBtn.addEventListener('click', () => {
            removeCustomModPreset(preset.id)
            renderModPresets()
            renderSettingsModPresetsList()
        })

        row.appendChild(info)
        row.appendChild(delBtn)
        listEl.appendChild(row)
    }
}

function applyRoomDefaultsToForm() {
    const d = getAppSettings().roomDefaults
    const rulesetEl = document.getElementById('make-ruleset-id')
    const beatmapEl = document.getElementById('make-beatmap-id')
    const nameEl = document.getElementById('make-room-name')
    const maxEl = document.getElementById('make-room-max-participants')
    if (rulesetEl) rulesetEl.value = String(d.rulesetId)
    if (beatmapEl) beatmapEl.value = String(d.beatmapId)
    if (nameEl) nameEl.value = d.roomName
    for (const radio of Array.from(document.getElementsByName('make_match_type') ?? [])) {
        radio.checked = radio.value === d.matchType
    }
    if (document.getElementById('make-room-unlimited') && maxEl) {
        if (d.unlimited) {
            maxEl.value = ''
            setUnlimited('make-room-unlimited', 'make-room-max-participants', 'make-room-slots-error', true)
        } else {
            maxEl.value = String(d.maxParticipants)
            setUnlimited('make-room-unlimited', 'make-room-max-participants', 'make-room-slots-error', false)
        }
    }
}

function applyLanguage(locale) {
    setLocale(locale)
    applyI18n(document)
    updateSoundIcon()
    syncRefreshButtonTitle()
    const statusEl = document.getElementById('status-text')
    if (statusEl) {
        statusEl.textContent = connected ? t('nav.connected') : t('nav.disconnected')
    }
    const expandBtn = document.getElementById('expand-events')
    if (expandBtn) {
        const expanded = expandBtn.getAttribute('aria-expanded') === 'true'
        expandBtn.textContent = expanded ? t('right.collapse') : t('right.expand')
    }
    if (pendingUpdateInfo) {
        showUpdateBanner(pendingUpdateInfo)
    }
    if (room?.active) {
        room.updateUI()
        if (room.msg_history.length === 0) room.renderChat(false)
    }
    if (appSettingsModal?.classList.contains('visible')) {
        renderSettingsTimerPresetsList()
        renderSettingsModPresetsList()
    }
    window.refreshRefereesModal?.()
}

function syncAppSettingsModalUI() {
    const s = getAppSettings()
    const langEl = document.getElementById('setting-language')
    if (langEl) langEl.value = s.language
    const tsEl = document.getElementById('setting-chat-timestamps')
    const utcEl = document.getElementById('setting-chat-utc')
    if (tsEl) tsEl.checked = s.chat.showTimestamps
    if (utcEl) utcEl.checked = s.chat.useUTC

    for (const radio of Array.from(document.getElementsByName('setting_timer_mode') ?? [])) {
        radio.checked = radio.value === s.timer.mode
    }
    const autoCancelEl = document.getElementById('setting-timer-autocancel')
    if (autoCancelEl) autoCancelEl.checked = s.timer.autoCancelOnStart
    renderSettingsTimerPresetsList()
    renderSettingsModPresetsList()

    const rd = s.roomDefaults
    const rdRuleset = document.getElementById('setting-default-ruleset')
    const rdBeatmap = document.getElementById('setting-default-beatmap')
    const rdUnlim = document.getElementById('setting-default-unlimited')
    const rdMax = document.getElementById('setting-default-max-participants')
    const rdName = document.getElementById('setting-default-room-name')
    if (rdRuleset) rdRuleset.value = String(rd.rulesetId)
    if (rdBeatmap) rdBeatmap.value = String(rd.beatmapId)
    for (const radio of Array.from(document.getElementsByName('setting_default_match_type') ?? [])) {
        radio.checked = radio.value === rd.matchType
    }
    if (rdUnlim) rdUnlim.checked = rd.unlimited
    if (rdMax) {
        rdMax.value = String(rd.maxParticipants)
        rdMax.disabled = rd.unlimited
    }
    if (rdName) rdName.value = rd.roomName
}

function openAppSettingsModal(tabName = activeSettingsTab) {
    selectAppSettingsTab(tabName)
    syncAppSettingsModalUI()
    appSettingsModal?.classList.add('visible')
}

function closeAppSettingsModal() {
    appSettingsModal?.classList.remove('visible')
}

document.getElementById('app-settings-btn')?.addEventListener('click', () => {
    openAppSettingsModal()
})
document.getElementById('app-settings-close')?.addEventListener('click', closeAppSettingsModal)
document.getElementById('app-settings-close-x')?.addEventListener('click', closeAppSettingsModal)
appSettingsModal?.addEventListener('click', (e) => {
    if (e.target === appSettingsModal) closeAppSettingsModal()
})
window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && appSettingsModal?.classList.contains('visible')) {
        closeAppSettingsModal()
    }
})
for (const btn of appSettingsTabsEl?.querySelectorAll('.app-settings-tab') ?? []) {
    btn.addEventListener('click', () => selectAppSettingsTab(btn.dataset.settingsTab))
}

// General / Chat 设置项
document.getElementById('setting-language')?.addEventListener('change', (e) => {
    const next = updateLanguage(e.target.value)
    applyLanguage(next.language)
})
document.getElementById('setting-chat-timestamps')?.addEventListener('change', (e) => {
    setChatPrefs({ showTimestamps: Boolean(e.target.checked) })
    room?.refreshChatMetadata()
})
document.getElementById('setting-chat-utc')?.addEventListener('change', (e) => {
    setChatPrefs({ useUTC: Boolean(e.target.checked) })
    room?.refreshChatMetadata()
})

// Timer 设置项
for (const radio of Array.from(document.getElementsByName('setting_timer_mode') ?? [])) {
    radio.addEventListener('change', () => {
        if (radio.checked) {
            updateTimerSettings({ mode: radio.value })
        }
    })
}
document.getElementById('setting-timer-autocancel')?.addEventListener('change', (e) => {
    updateTimerSettings({ autoCancelOnStart: Boolean(e.target.checked) })
})
document.getElementById('setting-timer-preset-add')?.addEventListener('click', () => {
    const labelEl = document.getElementById('setting-timer-preset-label')
    const colorEl = document.getElementById('setting-timer-preset-color')
    const label = labelEl?.value?.trim() ?? ''
    const color = colorEl?.value ?? 'neutral'
    const res = addTimerReasonPreset({ label, color })
    if (!res.success) {
        showToast(res.error)
        return
    }
    if (labelEl) labelEl.value = ''
    renderTimerReasonPresets()
    renderSettingsTimerPresetsList()
})
document.getElementById('setting-timer-presets-reset')?.addEventListener('click', () => {
    resetTimerReasonPresets()
    renderTimerReasonPresets()
    renderSettingsTimerPresetsList()
    showToast(t('toast.timerPresetsReset'))
})

// Room Defaults 设置项
function saveRoomDefaultsFromModal() {
    const rulesetId = parseInt(document.getElementById('setting-default-ruleset')?.value, 10)
    const beatmapId = parseInt(document.getElementById('setting-default-beatmap')?.value, 10)
    const matchTypeRadio = Array.from(document.getElementsByName('setting_default_match_type') ?? []).find(r => r.checked)
    const unlimited = Boolean(document.getElementById('setting-default-unlimited')?.checked)
    const maxEl = document.getElementById('setting-default-max-participants')
    if (maxEl) maxEl.disabled = unlimited
    const maxParticipants = parseInt(maxEl?.value, 10)
    const roomName = document.getElementById('setting-default-room-name')?.value ?? ''
    updateRoomDefaults({
        rulesetId,
        beatmapId,
        matchType: matchTypeRadio?.value ?? 'head_to_head',
        unlimited,
        maxParticipants,
        roomName
    })
    applyRoomDefaultsToForm()
}

for (const id of ['setting-default-ruleset', 'setting-default-beatmap', 'setting-default-unlimited', 'setting-default-max-participants', 'setting-default-room-name']) {
    document.getElementById(id)?.addEventListener('change', saveRoomDefaultsFromModal)
}
for (const radio of Array.from(document.getElementsByName('setting_default_match_type') ?? [])) {
    radio.addEventListener('change', saveRoomDefaultsFromModal)
}

// 整套配置导入 / 导出 / 重置
document.getElementById('app-settings-export')?.addEventListener('click', async () => {
    const json = exportAppSettingsJson()
    const res = await window.api.api.SaveDialog(
        'Export App Settings',
        'apl_ref_settings.json',
        json
    )
    if (res?.success && !res.data?.cancelled) {
        showToast(t('toast.settingsExported'))
    } else if (res && !res.success) {
        showToast(t('toast.settingsExportFailed', { error: res.error ?? 'Unknown error' }))
    }
})

const appSettingsImportFile = document.getElementById('app-settings-import-file')
document.getElementById('app-settings-import')?.addEventListener('click', () => {
    if (!appSettingsImportFile) return
    appSettingsImportFile.value = ''
    appSettingsImportFile.click()
})
appSettingsImportFile?.addEventListener('change', async () => {
    const file = appSettingsImportFile.files?.[0]
    if (!file) return
    try {
        const text = await file.text()
        const mode = room?.mode ?? 0
        const res = importAppSettingsJson(text, { mode })
        if (!res.success) {
            showToast(t('toast.importFailed', { error: res.error }))
            return
        }
        applyLanguage(getAppSettings().language)
        syncChatToolbarUI()
        room?.refreshChatMetadata()
        renderTimerReasonPresets()
        renderModPresets()
        applyRoomDefaultsToForm()
        syncAppSettingsModalUI()
        showToast(res.scope === 'modPresets'
            ? (res.count === 1 ? t('toast.modPresetsImportedOne') : t('toast.modPresetsImportedMany', { count: res.count }))
            : t('toast.settingsImported'))
    } catch (err) {
        showToast(t('toast.importFailed', { error: err?.message ?? 'Unable to read file.' }))
    } finally {
        appSettingsImportFile.value = ''
    }
})

document.getElementById('app-settings-reset-all')?.addEventListener('click', async () => {
    const ok = await confirmUI(
        t('confirm.resetAllTitle'),
        t('confirm.resetAllBody')
    )
    if (!ok) return
    resetAllAppSettings()
    applyLanguage(getAppSettings().language)
    syncChatToolbarUI()
    room?.refreshChatMetadata()
    renderTimerReasonPresets()
    renderModPresets()
    applyRoomDefaultsToForm()
    syncAppSettingsModalUI()
    showToast(t('toast.allSettingsReset'))
})

// ── UI helpers ──────────────────────────────────────────────────────────────

let settingsInitialPassword = ''

function showSettingsDropdown() {
    if (room) {
        room.syncSettingsForm()
        settingsInitialPassword = room.password ?? ''
    }
    document.getElementById('settings-dropdown').classList.add('visible')
}

function hideSettingsDropdown() {
    document.getElementById('settings-dropdown').classList.remove('visible')
}

document.getElementById('settings-trigger').addEventListener('click', (e) => {
    e.stopPropagation()
    const dropdown = document.getElementById('settings-dropdown')
    if (dropdown.classList.contains('visible')) {
        hideSettingsDropdown()
    } else {
        showSettingsDropdown()
    }
})

document.addEventListener('click', (e) => {
    const dropdown = document.getElementById('settings-dropdown')
    const trigger = document.getElementById('settings-trigger')
    if (!dropdown.contains(e.target) && !trigger.contains(e.target)) {
        hideSettingsDropdown()
    }
    const addPlaylistModal = document.getElementById('add-playlist-modal')
    let modalContent = addPlaylistModal.querySelector(".modal-content")
    const addPlaylistTrigger = document.getElementById('add-playlist-btn')
    if (!modalContent.contains(e.target) && !addPlaylistTrigger.contains(e.target)) {
        addPlaylistModal.classList.remove('visible')
    }
    const editPlaylistModal = document.getElementById('edit-playlist-modal')
    modalContent = editPlaylistModal.querySelector(".modal-content")
    const editPlaylistTriggers = document.querySelectorAll('.edit-playlist-btn')
    if (Object.values(editPlaylistTriggers) && !modalContent.contains(e.target) && !Object.values(editPlaylistTriggers).some((x) => x.contains(e.target))) {
        editPlaylistModal.classList.remove('visible')
    }

    const invitePlayerModal = document.getElementById('invite-player-modal')
    modalContent = invitePlayerModal.querySelector(".modal-content")
    const invitePlayerTrigger = document.getElementById('invite-player-btn')
    if (invitePlayerTrigger && !modalContent.contains(e.target) && !invitePlayerTrigger.contains(e.target)) {
        invitePlayerModal.classList.remove('visible')
    }
    const inviteRefModal = document.getElementById('invite-ref-modal')
    modalContent = inviteRefModal.querySelector(".modal-content")
    const inviteRefTrigger = document.getElementById('add-referee')
    const confirmModal = document.getElementById('confirm-modal')
    const inConfirm = confirmModal && confirmModal.contains(e.target)
    if (inviteRefTrigger && !inConfirm && !modalContent.contains(e.target) && !inviteRefTrigger.contains(e.target)) {
        inviteRefModal.classList.remove('visible')
    }
})

// ── Helpers ───────────────────────────────────────────────────────────────

// automatically log all incoming events
let objs = Object.entries(window.api.on)
for (const cmd of objs) {
    cmd[1](info => {
        const room_id = info?.room_id

        logEvent(cmd[0], info)
        if (cmd[0] === "RefereeInvited") {
            if (!IS_DETACHED_WINDOW) refreshRoomList()
            if (room_id != null) {
                showToast(`Invited to referee room ${room_id}`)
            }
            return
        }
        if (room_id == null || !rooms[room_id]) return
        rooms[room_id].queue.add(new Event(cmd[0], info))
    })
}

function setResult(id, result) {
    const el = document.getElementById(id)
    if (!el) return
    if (result.success) {
        el.className = 'result-msg ok'
        el.textContent = 'OK' + (result.data !== undefined ? ': ' + JSON.stringify(result.data) : '')
    } else {
        el.className = 'result-msg err'
        el.textContent = 'Error: ' + result.error
    }
}

function hideRoomCreation() {
    document.getElementById('room-setup').classList.add('hidden')
}

function debugMode() {
    document.getElementById('room-setup').classList.remove('hidden')
    document.getElementById('refresh-room-list').classList.remove('hidden')
    const ping = document.getElementById("debug-menu")
    ping.classList.add('visible')
    document.getElementById('navbar-room-controls').classList.add('visible')
    document.getElementById('settings-dropdown').classList.add('visible')
}

// Scores
/**
 * 格式化 PP：精确到最多 3 位小数，且最多 6 位有效数字（不输出科学计数法）。
 * @param {number|null|undefined} pp
 * @param {boolean} [estimated] 是否为本地现算（而非 osu! 服务端官方返回值）
 * @returns {string}
 */
function formatPP(pp, estimated = false) {
    if (typeof pp !== 'number' || !Number.isFinite(pp)) return '-'
    const calcDecimals = (val) => {
        const abs = Math.abs(val)
        if (abs < 1) return 3
        const intDigits = Math.floor(Math.log10(abs)) + 1
        return Math.max(0, Math.min(3, 6 - intDigits))
    }
    let decimals = calcDecimals(pp)
    const rounded = Number(pp.toFixed(decimals))
    const postDecimals = calcDecimals(rounded)
    if (postDecimals < decimals) {
        decimals = postDecimals
    }
    const normalized = Object.is(rounded, -0) ? 0 : pp
    return `${estimated ? '~' : ''}${normalized.toFixed(decimals)} pp`
}

/**
 * 将最近一局计分板结果格式化为适合粘贴到裁判表或聊天群的纯文本
 * @param {object|null|undefined} lastScores
 * @returns {string|null}
 */
function formatScoresForClipboard(lastScores) {
    if (!lastScores) return null
    const warning = lastScores.warning ? lastScores.warning + '\n' : ''
    const fmtEntry = (entry) => {
        const scoreStr = Number(entry.score ?? 0).toLocaleString()
        const hasPP = typeof entry.pp === 'number' && Number.isFinite(entry.pp)
        return hasPP
            ? `${entry.username}: ${scoreStr} (${formatPP(entry.pp, Boolean(entry.pp_calculated))})`
            : `${entry.username}: ${scoreStr}`
    }

    if (lastScores.head_to_head) {
        const solo = Array.isArray(lastScores.solo) ? lastScores.solo : []
        if (solo.length === 0) return null
        return warning + solo.map((entry, idx) => `${idx + 1}. ${fmtEntry(entry)}`).join('\n')
    }

    const red = Array.isArray(lastScores.red) ? lastScores.red : []
    const blue = Array.isArray(lastScores.blue) ? lastScores.blue : []
    const unknown = Array.isArray(lastScores.unknown) ? lastScores.unknown : []
    if (red.length === 0 && blue.length === 0 && unknown.length === 0) return null

    const fmtTeamHeader = (label, total, ppTotal, ppEstimated) => {
        const totalStr = Number(total ?? 0).toLocaleString()
        const hasPP = typeof ppTotal === 'number' && Number.isFinite(ppTotal)
        return hasPP
            ? `${label}: ${totalStr} (${formatPP(ppTotal, Boolean(ppEstimated))})`
            : `${label}: ${totalStr}`
    }

    const sections = []
    sections.push([
        fmtTeamHeader('Red Team', lastScores.red_total, lastScores.red_pp_total, lastScores.red_pp_estimated),
        ...red.map(entry => `- ${fmtEntry(entry)}`)
    ].join('\n'))
    sections.push([
        fmtTeamHeader('Blue Team', lastScores.blue_total, lastScores.blue_pp_total, lastScores.blue_pp_estimated),
        ...blue.map(entry => `- ${fmtEntry(entry)}`)
    ].join('\n'))
    if (unknown.length > 0) {
        sections.push([
            'Unknown Team:',
            ...unknown.map(entry => `- ${fmtEntry(entry)}`)
        ].join('\n'))
    }
    return warning + sections.join('\n\n')
}

const copyMenu = document.getElementById('score-copy-menu')
document.addEventListener('click', event => {
    if (copyMenu.open && !copyMenu.contains(event.target)) copyMenu.open = false
})
copyMenu.addEventListener('keydown', event => {
    if (event.key === 'Escape') copyMenu.open = false
})

function currentScores() {
    const saved = room?.last_scores
    if (!room?.active || (saved?.playlist_id != null && saved.playlist_id !== room.last_completed_playlist_id)) return null
    return saved
}

function numericText(value, pp) {
    if (!Number.isFinite(value)) return null
    return pp ? formatPP(value).replace(/ pp$/, '') : String(value)
}

function setCopyValue(el, text, title = '') {
    const saved = room?.last_scores
    el.disabled = text == null
    el.title = text == null ? '' : [title, 'Copy ' + text].filter(Boolean).join(' · ')
    el.classList.remove('copied')
    el.onclick = text == null ? null : async () => {
        copyMenu.open = false
        if (!saved || saved !== currentScores()) return
        try {
            await navigator.clipboard.writeText(text)
        } catch {
            showToast('Failed to copy value.')
            return
        }
        if (saved !== currentScores()) return
        if (text.includes('\t')) {
            showToast('Copied red → blue: ' + text.replace('\t', ' / '), 1400)
        } else {
            el.classList.add('copied')
            clearTimeout(el.copyTimeout)
            el.copyTimeout = setTimeout(() => el.classList.remove('copied'), 900)
        }
    }
}

function setScoreDisplay(el, score, available = true) {
    el.textContent = Number.isFinite(score) ? score.toLocaleString() : '-'
    setCopyValue(el, available ? numericText(score, false) : null)
}

function setTeamCopy(saved) {
    copyMenu.open = false
    const available = saved && !saved.head_to_head && !saved.incomplete && saved.red.length && saved.blue.length
    for (const pp of [false, true]) {
        const button = document.getElementById(pp ? 'copy-team-pp' : 'copy-team-scores')
        button.hidden = !saved || saved.head_to_head
        const red = available ? numericText(pp ? saved.red_pp_total : saved.red_total, pp) : null
        const blue = available ? numericText(pp ? saved.blue_pp_total : saved.blue_total, pp) : null
        setCopyValue(button, red != null && blue != null ? red + '\t' + blue : null)
    }
}

document.getElementById('copy-scores-btn')?.addEventListener('click', async () => {
    copyMenu.open = false
    const text = formatScoresForClipboard(currentScores())
    if (!text) {
        showToast(t('toast.noScoresToCopy'))
        return
    }
    try {
        await navigator.clipboard.writeText(text)
        showToast(t('toast.scoresCopied'))
    } catch {
        showToast(t('toast.copyFailed'))
    }
})

function setPPDisplay(el, pp, estimated = false, available = true) {
    if (!el) return
    el.textContent = formatPP(pp, estimated)
    const source = estimated ? 'Calculated locally via rosu-pp (server PP unavailable)' : 'Official osu! server PP'
    setCopyValue(el, available ? numericText(pp, true) : null, source)
}

function addSoloScore(username, score, pp = null, ppEstimated = false) {
    const template = document.getElementById("player-score")
    const clone = template.content.cloneNode(true)

    clone.querySelector('.score-player-name').textContent = username
    setScoreDisplay(clone.querySelector('.score-player-score'), score)
    setPPDisplay(clone.querySelector('.score-player-pp'), pp, ppEstimated)

    const soloWrap = document.querySelector(".score-players-solo")
    soloWrap.classList.remove("hidden")
    soloWrap.appendChild(clone)
}

function addTeamSoloScore(username, score, team, pp = null, ppEstimated = false) {
    const x = team == "red" ? 0 : 1
    const team_div = document.querySelectorAll(".score")[x].querySelector('.score-players')
    const template = document.getElementById("player-score")
    const clone = template.content.cloneNode(true)

    const rowEl = clone.querySelector('.score-row') ?? clone.firstElementChild
    const nameEl = clone.querySelector('.score-player-name')
    const metricsEl = clone.querySelector('.score-player-metrics')
    const scoreEl = clone.querySelector('.score-player-score')
    const ppEl = clone.querySelector('.score-player-pp')

    nameEl.textContent = username
    setScoreDisplay(scoreEl, score)
    setPPDisplay(ppEl, pp, ppEstimated)

    // 蓝队按中轴线与红队镜像对称：PP（靠中轴）→ 分数 → 用户名（最右）
    if (team === "blue") {
        rowEl?.classList.add('flex-row-reverse')
        nameEl.classList.add('text-right')
        metricsEl?.classList.add('flex-row-reverse')
        scoreEl.classList.remove('text-right')
        scoreEl.classList.add('text-left')
        if (ppEl) {
            ppEl.classList.remove('text-right')
            ppEl.classList.add('text-left')
        }
    }

    team_div.appendChild(clone)
}

function scoreMode(head_to_head) {
    const teamsWrap = document.getElementById("score-teams")
    const teams = document.querySelectorAll(".score")
    const soloWrap = document.querySelector(".score-players-solo")
    if (head_to_head) {
        teamsWrap?.classList.add("hidden")
        for (const team of teams) {
            team.classList.remove("visible")
        }
        soloWrap?.classList.remove("hidden")
    } else {
        teamsWrap?.classList.remove("hidden")
        for (const team of teams) {
            team.classList.add("visible")
        }
        if (soloWrap) {
            soloWrap.classList.toggle("hidden", soloWrap.children.length === 0)
        }
    }
}

function removeAllScores() {
    document.querySelector(".score-players-solo").innerHTML = ""
    const team_div = document.querySelectorAll(".score")
    for (const team of team_div) {
        team.querySelector('.score-players').innerHTML = ""
        for (const selector of ['.score-team-total', '.score-team-pp']) {
            const el = team.querySelector(selector)
            el.textContent = ''
            setCopyValue(el, null)
        }
    }
}

function renderRoomScores(targetRoom) {
    removeAllScores()
    setTeamCopy(targetRoom?.last_scores)
    if (!targetRoom) return
    document.getElementById('score-status').textContent = targetRoom.score_status
    const saved = targetRoom.last_scores
    if (!saved) {
        scoreMode(targetRoom.type == "head_to_head")
        return
    }
    scoreMode(saved.head_to_head)
    if (saved.head_to_head) {
        for (const entry of saved.solo) {
            addSoloScore(entry.username, entry.score, entry.pp, Boolean(entry.pp_calculated))
        }
    } else {
        for (const entry of saved.red) {
            addTeamSoloScore(entry.username, entry.score, 'red', entry.pp, Boolean(entry.pp_calculated))
        }
        for (const entry of saved.blue) {
            addTeamSoloScore(entry.username, entry.score, 'blue', entry.pp, Boolean(entry.pp_calculated))
        }
        for (const entry of saved.unknown) {
            addSoloScore(`${entry.username} (unknown team)`, entry.score, entry.pp, Boolean(entry.pp_calculated))
        }
        const teams = document.querySelectorAll(".score")
        for (const [index, side] of ['red', 'blue'].entries()) {
            const available = !saved.incomplete && saved[side].length > 0
            setScoreDisplay(teams[index].querySelector('.score-team-total'), saved[side + '_total'], available)
            setPPDisplay(teams[index].querySelector('.score-team-pp'), saved[side + '_pp_total'], saved[side + '_pp_estimated'], available)
        }
    }
}

async function addScore(room_id, playlist_id, { allowRetry = true } = {}) {
    const targetRoom = rooms[room_id]
    if (!targetRoom || playlist_id == null) return
    targetRoom.last_completed_playlist_id = playlist_id
    const gen = ++targetRoom.score_generation
    const context = targetRoom.score_contexts[playlist_id] ??= targetRoom.captureScoreContext()
    const { teams: teamSnapshot, headToHead: head_to_head, expected: expectedPlayers = 0, participants = [] } = context
    targetRoom.last_scores = null
    targetRoom.score_pending = true
    targetRoom.score_status = 'Loading scores…'
    if (targetRoom.active) renderRoomScores(targetRoom)

    const isCurrent = () => rooms[room_id] === targetRoom && targetRoom.score_generation === gen &&
        targetRoom.last_completed_playlist_id === playlist_id
    let retryScheduled = false
    const retry = () => {
        if (!allowRetry) return
        retryScheduled = true
        targetRoom.score_pending = true
        setTimeout(() => {
            if (isCurrent()) addScore(room_id, playlist_id, { allowRetry: false })
        }, 2000)
    }
    const playlistItem = targetRoom.played_playlist_items?.[playlist_id] ?? targetRoom.playlistItems?.[playlist_id]
    const fallbackBeatmapId = playlistItem?.beatmap_id ?? null
    const fallbackRulesetId = playlistItem?.ruleset_id ?? targetRoom.mode ?? 0

    let res
    try {
        res = await window.api.api.GetScores(room_id, playlist_id)
    } catch (error) {
        res = { success: false, error: error.message }
    }
    if (!isCurrent()) return
    const scores = res?.data
    log.info(`Got scores from room ${room_id} and playlist ${playlist_id}`)
    console.log(scores)
    if (!res?.success || !scores || scores.error != null || !Array.isArray(scores.scores)) {
        targetRoom.score_pending = false
        logEvent('GetScores', scores ?? res?.error ?? 'Failed to fetch scores', room_id)
        targetRoom.score_status = allowRetry ? 'Score request failed. Retrying…' : 'Score request failed. Refresh to retry.'
        if (targetRoom.active) renderRoomScores(targetRoom)
        retry()
        return
    }

    const applyScoreList = (rawList, { ppPending = false } = {}) => {
        const sortedScores = [...rawList].sort((a, b) => (b.total_score ?? 0) - (a.total_score ?? 0))
        const solo = []
        const red = []
        const blue = []
        const unknown = []
        let red_total = 0
        let blue_total = 0
        let red_pp_sum = 0
        let blue_pp_sum = 0
        let red_pp_estimated = false
        let blue_pp_estimated = false

        for (const score of sortedScores) {
            const username = score.user?.username ?? String(score.user_id)
            const pp = typeof score.pp === 'number' && Number.isFinite(score.pp) ? score.pp : null
            const pp_calculated = Boolean(score.pp_calculated)
            if (head_to_head) {
                solo.push({ username, score: score.total_score, pp, pp_calculated })
            } else {
                const team = teamSnapshot[score.user_id]
                if (team == 'red') {
                    red_total += score.total_score
                    if (pp != null) {
                        red_pp_sum += pp
                        if (pp_calculated) red_pp_estimated = true
                    }
                    red.push({ username, score: score.total_score, pp, pp_calculated })
                } else if (team == 'blue') {
                    blue_total += score.total_score
                    if (pp != null) {
                        blue_pp_sum += pp
                        if (pp_calculated) blue_pp_estimated = true
                    }
                    blue.push({ username, score: score.total_score, pp, pp_calculated })
                } else {
                    unknown.push({ username, score: score.total_score, pp, pp_calculated })
                }
            }
        }

        const returnedIds = new Set(sortedScores.map(s => Number(s.user_id)))
        const missingParticipantIds = participants.filter(uid => !returnedIds.has(Number(uid)))
        const targetExpected = Math.max(expectedPlayers, participants.length)
        const missingScores = sortedScores.length === 0 || sortedScores.length < targetExpected || missingParticipantIds.length > 0
        const warnings = []
        if (missingScores) {
            const presentCount = participants.length > 0
                ? participants.length - missingParticipantIds.length
                : sortedScores.length
            warnings.push(targetExpected ? `Scores incomplete (${presentCount}/${targetExpected})` : 'No scores received')
        }
        if (targetRoom.score_order_uncertain) warnings.push('Check play order (playlist #' + playlist_id + ')')
        if (!head_to_head && !context.hasStartingTeams) warnings.push('Starting teams unverified')
        if (unknown.length) warnings.push('Unknown team')
        if (sortedScores.some(score => !Number.isFinite(score.pp))) {
            warnings.push(ppPending ? 'Calculating local PP…' : 'PP incomplete')
        }
        const warning = warnings.join(' · ')
        targetRoom.score_status = warning
        targetRoom.last_scores = {
            playlist_id,
            warning,
            incomplete: missingScores || unknown.length > 0 || sortedScores.some(score => !Number.isFinite(score.total_score)),
            head_to_head,
            solo,
            red,
            blue,
            unknown,
            red_total,
            blue_total,
            red_pp_total: red.length && red.every(p => p.pp != null) ? red_pp_sum : null,
            blue_pp_total: blue.length && blue.every(p => p.pp != null) ? blue_pp_sum : null,
            red_pp_estimated,
            blue_pp_estimated
        }
        if (targetRoom.active) {
            renderRoomScores(targetRoom)
        }
        return missingScores
    }

    const needsLocalPP = Boolean(
        typeof window.api.api.CalculateScoresPP === 'function' &&
        scores.scores.some(s => !Number.isFinite(s?.pp) && (s?.beatmap_id || fallbackBeatmapId))
    )
    const missingScores = applyScoreList(scores.scores, { ppPending: needsLocalPP })
    targetRoom.score_pending = needsLocalPP
    if (missingScores) retry()

    if (needsLocalPP) {
        let ppRes
        try {
            ppRes = await window.api.api.CalculateScoresPP(scores.scores, fallbackBeatmapId, fallbackRulesetId)
        } catch {
            ppRes = { success: false }
        }
        if (!isCurrent()) return
        targetRoom.score_pending = retryScheduled
        const enriched = ppRes?.success && Array.isArray(ppRes.data) ? ppRes.data : scores.scores
        applyScoreList(enriched, { ppPending: false })
    }
}

function int(id) { return parseInt(document.getElementById(id).value, 10) }
const MIN_SLOTS = 2
const MAX_SLOTS = 16
function slotsError(n) {
    if (Number.isNaN(n)) return "Enter a slot count between 2 and 16."
    if (n < MIN_SLOTS || n > MAX_SLOTS) return `Slot count must be between ${MIN_SLOTS} and ${MAX_SLOTS}.`
    return null
}
function slotLimitArg(n, targetRoom = room) {
    if (n === 0) return 0
    const err = slotsError(n)
    if (err) {
        targetRoom?.addSystemMsg(err)
        return undefined
    }
    return n
}
function str(id) { return document.getElementById(id).value.trim() }

// Go back to Home Menu
document.getElementById('home-button').addEventListener('click', async () => {
    if (IS_DETACHED_WINDOW) return
    desiredRoomId = null
    resetChatHistoryNav()
    if (room != undefined) {
        room.chat_draft = chatInputEl.value
        chatInputEl.value = ''
        if (timerReasonInput) {
            room.timer_reason_draft = timerReasonInput.value
            timerReasonInput.value = ''
            syncTimerReasonUI()
        }
        room.hideUI()
        room = undefined
    }
    applyRoomDefaultsToForm()
    syncRefreshButtonTitle()
})

// Refresh Room List
document.getElementById('refresh-room-list').addEventListener('click', refreshRoomList)

// Tab 列表（支持分级未读、点击拆出、Pointer 拖离 Tab 栏拆出独立窗口，按 Esc 取消不拆窗）
function addTab(room_id) {
    const template = document.getElementById("tab-template")
    const clone = template.content.cloneNode(true)
    const tabEl = clone.firstElementChild
    tabEl.dataset.room_id = room_id
    tabEl.querySelector(".tab-label").textContent = room_id

    let suppressNextClick = false
    tabEl.addEventListener('click', () => {
        if (suppressNextClick) {
            suppressNextClick = false
            return
        }
        switchRoom(room_id)
    })

    const detachBtn = tabEl.querySelector(".tab-detach-btn")
    if (detachBtn) {
        detachBtn.addEventListener('click', (e) => {
            e.stopPropagation()
            detachRoomById(room_id)
        })
    }

    tabEl.addEventListener('pointerdown', (e) => {
        if (IS_DETACHED_WINDOW || e.button !== 0) return
        if (detachBtn && (e.target === detachBtn || detachBtn.contains?.(e.target))) return
        const startX = e.clientX
        const startY = e.clientY
        let dragging = false

        const cleanup = () => {
            tabEl.classList.remove('tab-dragging')
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onUp)
            window.removeEventListener('pointercancel', onCancel)
            window.removeEventListener('keydown', onKeyDown)
        }

        const onMove = (ev) => {
            if (!dragging && Math.hypot((ev.clientX ?? startX) - startX, (ev.clientY ?? startY) - startY) > 8) {
                dragging = true
                tabEl.classList.add('tab-dragging')
            }
        }

        const armClickSuppression = () => {
            suppressNextClick = true
            setTimeout(() => { suppressNextClick = false }, 0)
        }

        const onCancel = () => {
            if (dragging) armClickSuppression()
            cleanup()
        }

        const onKeyDown = (ev) => {
            if (ev.key === 'Escape') {
                onCancel()
            }
        }

        const onUp = (ev) => {
            const wasDragging = dragging
            cleanup()
            if (!wasDragging) return
            armClickSuppression()
            const tabsEl = document.getElementById('tabs')
            const rect = tabsEl ? tabsEl.getBoundingClientRect() : { top: 0, bottom: 56 }
            const w = window.innerWidth
            const outsideTabBar = (typeof ev.clientY === 'number' && (ev.clientY > rect.bottom + 24 || ev.clientY < rect.top - 24))
                || (typeof ev.clientX === 'number' && (ev.clientX < 0 || ev.clientX > w))
            if (outsideTabBar) {
                detachRoomById(room_id, { x: ev.screenX, y: ev.screenY })
            }
        }

        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        window.addEventListener('pointercancel', onCancel)
        window.addEventListener('keydown', onKeyDown)
    })

    applyTabVisualState(tabEl, room_id)
    document.getElementById("tabs").appendChild(clone)
}

function bindUnlimitedToggle(button_id, input_id, error_id) {
    const btn = document.getElementById(button_id)
    btn.addEventListener('click', () => {
        setUnlimited(button_id, input_id, error_id, !isUnlimited(button_id))
    })
    setUnlimited(button_id, input_id, error_id, isUnlimited(button_id))
}
bindUnlimitedToggle('make-room-unlimited', 'make-room-max-participants', 'make-room-slots-error')
bindUnlimitedToggle('settings-unlimited', 'settings-maximum-participants', 'settings-slots-error')

// ── Add Playlist Modal ───────────────────────────────────────────────────
const addPlaylistModal = document.getElementById('add-playlist-modal')
document.getElementById('add-playlist-btn').addEventListener('click', () => {
    const resEl = document.getElementById('add-playlist-result')
    if (resEl) {
        resEl.textContent = ''
        resEl.className = 'result-msg text-sm'
    }
    addPlaylistModal.classList.add('visible')
})
document.getElementById('add-playlist-cancel').addEventListener('click', () => {
    addPlaylistModal.classList.remove('visible')
})
document.getElementById('add-playlist-confirm').addEventListener('click', async () => {
    const beatmap_id = parseInt(document.getElementById('popup-beatmap-id').value, 10) || 0
    const rawRuleset = String(document.getElementById('popup-ruleset-id').value ?? '').trim()
    let ruleset_id = 0
    if (rawRuleset !== '') {
        ruleset_id = parseInt(rawRuleset, 10)
    } else if (beatmap_id > 0) {
        const bm = await GetBeatmap(beatmap_id)
        ruleset_id = Number.isInteger(bm?.mode_int) ? bm.mode_int : 0
    }
    const parsedMods = parsePlaylistMods(
        document.getElementById('popup-required-mods').value,
        document.getElementById('popup-allowed-mods').value,
        ruleset_id
    )
    if (!parsedMods.success) {
        setResult('add-playlist-result', parsedMods)
        return
    }
    const { required_mods, allowed_mods } = parsedMods.data
    const freestyle = document.getElementById('popup-freestyle').checked

    const result = await osu.AddPlaylistItem(room.id, {
        beatmap_id,
        ruleset_id,
        required_mods,
        allowed_mods,
        freestyle
    })
    if (!result.success) {
        setResult('add-playlist-result', result)
        return
    }

    addPlaylistModal.classList.remove('visible')
    document.getElementById('popup-beatmap-id').value = ''
    document.getElementById('popup-ruleset-id').value = ''
    document.getElementById('popup-required-mods').value = ''
    document.getElementById('popup-allowed-mods').value = ''
    document.getElementById('popup-freestyle').checked = false
})

// edit playlist
const editPlaylistModal = document.getElementById('edit-playlist-modal')
document.getElementById('edit-playlist-cancel').addEventListener('click', () => {
    editPlaylistModal.classList.remove('visible')
})

document.getElementById('edit-playlist-remove').addEventListener('click', async () => {
    await osu.RemovePlaylistItem(room.id, {
        playlist_item_id: room.editing_playlist_item
    })
    editPlaylistModal.classList.remove('visible')
})

document.getElementById('edit-playlist-confirm').addEventListener('click', async () => {
    const beatmap_id = parseInt(document.getElementById('popup-edit-beatmap-id').value, 10) || 0
    const existingItem = room.playlistItems[room.editing_playlist_item]
    const rawRuleset = String(document.getElementById('popup-edit-ruleset-id').value ?? '').trim()
    const ruleset_id = rawRuleset === '' ? (existingItem?.ruleset_id ?? room?.mode ?? 0) : parseInt(rawRuleset, 10)
    const parsedMods = parsePlaylistMods(
        document.getElementById('popup-edit-required-mods').value,
        document.getElementById('popup-edit-allowed-mods').value,
        ruleset_id
    )
    if (!parsedMods.success) {
        setResult('edit-playlist-result', parsedMods)
        return
    }
    const { required_mods, allowed_mods } = parsedMods.data
    const freestyle = document.getElementById('popup-edit-freestyle').checked

    const result = await osu.EditPlaylistItem(room.id, {
        playlist_item_id: room.editing_playlist_item,
        beatmap_id,
        ruleset_id,
        required_mods,
        allowed_mods,
        freestyle
    })
    if (!result.success) {
        setResult('edit-playlist-result', result)
        return
    }

    editPlaylistModal.classList.remove('visible')
    document.getElementById('popup-edit-beatmap-id').value = ''
    document.getElementById('popup-edit-ruleset-id').value = ''
    document.getElementById('popup-edit-required-mods').value = ''
    document.getElementById('popup-edit-allowed-mods').value = ''
    document.getElementById('popup-edit-freestyle').checked = false
})

// Expand / Collapse Event Log
const expandEventsBtn = document.getElementById("expand-events")
expandEventsBtn.addEventListener('click', () => {
    const rightbar = document.getElementById("room-rightbar")
    const expanded = rightbar.classList.toggle("grid-rows-[1fr_1fr_4fr]")
    rightbar.classList.toggle("grid-rows-[5fr_5fr_2fr]", !expanded)
    expandEventsBtn.textContent = expanded ? t("right.collapse") : t("right.expand")
    expandEventsBtn.setAttribute("aria-expanded", String(expanded))
})

const invitePlayerModal = document.getElementById('invite-player-modal')

document.getElementById('invite-player-btn').addEventListener('click', () => {
    invitePlayerModal.classList.add('visible')
})
document.getElementById('invite-player-cancel').addEventListener('click', () => {
    invitePlayerModal.classList.remove('visible')
})

document.getElementById('invite-player-confirm').addEventListener('click', async () => {
    const username = str('popup-invite-username')
    let user_id = int('popup-invite-userid')
    if (username) {
        const user = (await window.api.api.GetUser(username)).data
        if (!user?.id) {
            setResult('invite-player-result', { success: false, error: 'User lookup failed. Try a user ID.' })
            return
        }
        user_id = user.id
    }
    const result = await osu.InvitePlayer(room.id, user_id)
    if (result.data == null) {
        result.data = user_id
    }
    setResult('invite-player-result', result)
    document.getElementById('popup-invite-username').value = ""
    document.getElementById('popup-invite-userid').value = ""
})

const toggleLockBtn = document.getElementById('toggle-lock-btn')
toggleLockBtn.addEventListener('click', async () => {
    if (!room) return
    await osu.SetLockState(room.id, { "locked": !room.locked })
})

document.getElementById('popup-invite-username').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
        document.getElementById('invite-player-confirm').click()
    }
})
document.getElementById('popup-invite-userid').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
        document.getElementById('invite-player-confirm').click()
    }
})

// ── Referees 管理弹窗（列表展示 + 移除 + 新增）───────────────────────────────

const inviteRefModal = document.getElementById('invite-ref-modal')

function renderRefereesModal() {
    const listEl = document.getElementById('referee-list')
    if (!listEl) return
    if (!room) {
        listEl.innerHTML = '<div class="text-xs text-gray-500 italic">No active room.</div>'
        return
    }
    const refs = room.getRefereesList()
    listEl.innerHTML = ''
    if (refs.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'text-xs text-gray-500 italic'
        empty.textContent = 'No referees listed.'
        listEl.appendChild(empty)
        return
    }
    for (const ref of refs) {
        const row = document.createElement('div')
        row.className = 'referee-row flex items-center justify-between gap-2 px-2 py-1 rounded bg-white dark:bg-gray-800'
        row.dataset.user_id = ref.id

        const info = document.createElement('span')
        info.className = 'truncate'
        info.textContent = `${ref.username} (#${ref.id})`
        row.appendChild(info)

        if (ref.isSelf) {
            const badge = document.createElement('span')
            badge.className = 'text-xs px-1.5 py-0.5 rounded bg-purple-600 text-white shrink-0'
            badge.textContent = t('referees.you')
            row.appendChild(badge)
        } else {
            const rmBtn = document.createElement('button')
            rmBtn.type = 'button'
            rmBtn.className = 'remove-ref-btn text-xs px-2 py-0.5 rounded bg-red-600 hover:bg-red-700 text-white cursor-pointer shrink-0'
            rmBtn.textContent = t('modal.remove')
            rmBtn.addEventListener('click', async () => {
                const targetRoom = room
                if (!targetRoom) return
                const confirmed = await confirmUI(
                    t('referees.removeTitle'),
                    t('referees.removeBody', { username: ref.username, id: ref.id })
                )
                if (!confirmed) return
                const res = await osu.RemoveReferee(targetRoom.id, ref.id)
                setResult('invite-ref-result', res)
                if (res?.success) {
                    targetRoom.ref_ids.delete(ref.id)
                    delete targetRoom.refs[ref.id]
                    targetRoom.updateOverviewUI()
                    renderRefereesModal()
                }
            })
            row.appendChild(rmBtn)
        }
        listEl.appendChild(row)
    }
}
window.refreshRefereesModal = () => {
    if (inviteRefModal.classList.contains('visible')) {
        renderRefereesModal()
    }
}

document.getElementById('add-referee').addEventListener('click', () => {
    const resEl = document.getElementById('invite-ref-result')
    if (resEl) {
        resEl.textContent = ''
        resEl.className = 'result-msg'
    }
    renderRefereesModal()
    inviteRefModal.classList.add('visible')
})
document.getElementById('invite-ref-cancel').addEventListener('click', () => {
    inviteRefModal.classList.remove('visible')
})

document.getElementById('invite-ref-confirm').addEventListener('click', async () => {
    if (!room) return
    const username = str('ref-invite-username')
    let user_id = int('ref-invite-userid')
    if (username) {
        const user = (await window.api.api.GetUser(username)).data
        user_id = user?.id
    }
    if (!Number.isFinite(user_id)) {
        setResult('invite-ref-result', { success: false, error: 'Enter a valid username or user ID.' })
        return
    }
    const result = await osu.AddReferee(room.id, user_id)
    setResult('invite-ref-result', result)
    if (result?.success) {
        document.getElementById('ref-invite-username').value = ''
        document.getElementById('ref-invite-userid').value = ''
        room.ref_ids.add(Number(user_id))
        room.GetUser(user_id, 'ref').then(() => {
            room?.updateOverviewUI()
            renderRefereesModal()
        })
        renderRefereesModal()
    }
})

// ── Connection status（由主进程事件推送，重连同步统一由主进程 room-synced 投递）──
const statusDot = document.getElementById('status-dot')
const statusText = document.getElementById('status-text')

async function updateStatus() {
    const status = await window.api.GetConnectionStatus()
    connected = Boolean(status.data?.connected)
    statusDot.classList.toggle('connected', connected)
    statusText.textContent = connected ? t('nav.connected') : t('nav.disconnected')
    if (connected && !hasLoadedInitialRooms) {
        hasLoadedInitialRooms = true
        if (!IS_DETACHED_WINDOW && !manualRefreshing) {
            refreshRoomList()
        }
    }
}
updateStatus()

// ── Room Setup ─────────────────────────────────────────────────────────────
function getSelectedMakeMatchType() {
    const radios = Array.from(document.getElementsByName('make_match_type') ?? [])
    const checked = radios.find(r => r.checked)
    return checked?.value === 'team_versus' ? 'team_versus' : 'head_to_head'
}

document.getElementById('make-room-btn').addEventListener('click', async () => {
    let max_participants = 0
    if (!isUnlimited('make-room-unlimited')) {
        max_participants = int('make-room-max-participants')
        const err = slotsError(max_participants)
        showSlotsError('make-room-slots-error', err)
        if (err) return
    }
    const desiredMatchType = getSelectedMakeMatchType()
    const result = await osu.MakeRoom({
        ruleset_id: int('make-ruleset-id'),
        beatmap_id: int('make-beatmap-id'),
        name: str('make-room-name'),
        max_participants: max_participants
    })
    if (result.success && result.data) {
        activateNewRoom(result.data)
        const createdRoom = rooms[result.data.room_id]
        if (desiredMatchType === 'team_versus' && createdRoom && createdRoom.type !== 'team_versus') {
            const typeRes = await osu.ChangeRoomSettings(createdRoom.id, { type: 'team_versus' })
            if (typeRes?.success) {
                createdRoom.type = 'team_versus'
                createdRoom.updateUI()
                renderRoomScores(createdRoom)
            } else {
                createdRoom.addSystemMsg(`Room created, but failed to switch Match Type to Team Versus: ${typeRes?.error ?? 'Unknown error'}`)
            }
        }
        refreshRoomList()
    }
})

document.getElementById('join-room-btn').addEventListener('click', async () => {
    const roomId = int('join-room-id')
    if (isRoomDetached(roomId)) {
        window.api.windows.FocusDetachedRoom(roomId)
        return
    }
    desiredRoomId = roomId
    const res = await joinRoomOnce(roomId)
    if (res.success && res.room) {
        showRoom(res.room)
        refreshRoomList()
    }
})

// ── Room Settings (navbar dropdown) ───────────────────────────────────────
document.getElementById('change-settings-btn').addEventListener('click', async () => {
    const settings = {}
    const name = str('settings-name')
    const password = str('settings-password')
    settings.type = document.getElementsByName("match_type")[0].checked ? "head_to_head" : "team_versus"
    settings.queue_mode = Array.from(document.getElementsByName("queue_mode")).findIndex(cb => cb.checked)
    if (isUnlimited('settings-unlimited')) {
        showSlotsError('settings-slots-error', null)
        settings.max_participants = 0
    } else {
        const max_participants = int('settings-maximum-participants')
        if (!Number.isNaN(max_participants)) {
            const err = slotsError(max_participants)
            showSlotsError('settings-slots-error', err)
            if (err) return
            settings.max_participants = max_participants
        } else {
            showSlotsError('settings-slots-error', null)
        }
    }
    if (name) settings.name = name
    if (password !== settingsInitialPassword) settings.password = password
    const result = await osu.ChangeRoomSettings(room.id, settings)
    if (!result.success) room.addSystemMsg(`Settings change failed. ${result.error ?? ""}`)
    hideSettingsDropdown()
})

// ── Match Control ──────────────────────────────────────────────────────────

timerReasonInput?.addEventListener('input', () => {
    if (room) room.timer_reason_draft = timerReasonInput.value
    syncTimerReasonUI()
})
timerReasonClearBtn?.addEventListener('click', () => {
    if (!timerReasonInput) return
    timerReasonInput.value = ''
    if (room) room.timer_reason_draft = ''
    syncTimerReasonUI()
})

renderTimerReasonPresets()
if (!IS_DETACHED_WINDOW) {
    applyRoomDefaultsToForm()
}
applyLanguage(getAppSettings().language)

const timer_times = [120, 90, 60]
const start_times = [10, 5, 0]
for (let t of timer_times) {
    document.getElementById(`timer-${t}`).addEventListener('click', async () => {
        if (!room) return
        const targetRoom = room
        const sentReason = timerReasonInput ? timerReasonInput.value.trim() : ''
        const res = await targetRoom.startTimer(t, sentReason)
        if (res?.success !== false && sentReason) {
            if (targetRoom.timer_reason_draft.trim() === sentReason) {
                targetRoom.timer_reason_draft = ''
            }
            if (room === targetRoom && timerReasonInput && timerReasonInput.value.trim() === sentReason) {
                timerReasonInput.value = ''
                syncTimerReasonUI()
            }
        }
    })
}

/**
 * 发送开赛指令；成功后按设置自动停止当前房间活跃的普通计时器，避免开局后干扰游玩
 */
async function startMatchWithTimerCleanup(targetRoom, countdown) {
    const res = await osu.StartMatch(targetRoom.id, { countdown })
    if (res?.success && getAppSettings().timer.autoCancelOnStart && targetRoom.hasActiveTimer()) {
        await targetRoom.stopTimer({ silent: true }).catch(() => {})
    }
    return res
}

for (let t of start_times) {
    document.getElementById(`start-${t}`).addEventListener('click', async () => {
        if (!room) return
        await startMatchWithTimerCleanup(room, t)
    })
}

document.getElementById('stop-countdown-btn').addEventListener('click', async () => {
    await room?.stopTimer()
})

document.getElementById('abort-match-btn').addEventListener('click', async () => {
    if (!room) return
    if (room.status == "Playing") {
        await osu.AbortMatch(room.id)
    } else {
        await osu.StopMatchCountdown(room.id)
    }
})

document.getElementById('close-room-btn').addEventListener('click', async () => {
    if (!room) return
    const target = room
    const ok = await confirmUI(
        t('confirm.closeRoomTitle'),
        t('confirm.closeRoomBody', { id: target.id })
    )
    if (!ok) return
    const result = await osu.CloseRoom(target.id)
    if (result.success) {
        removeRoomLocal(target)
    } else {
        target.addSystemMsg(`Failed to close room. ${result.error ?? ""}`)
    }
})

// Messaging

document.getElementById('chat-send-btn').addEventListener('click', async () => {
    const input = document.getElementById('chat-input')
    const text = str('chat-input')
    if (!text) return
    const targetRoom = room
    if (commandHandler(text)) {
        recordSentHistory(targetRoom, text)
        resetChatHistoryNav()
        input.value = ''
        return
    }
    if (targetRoom?.chat_channel_id) {
        // 发送前立即清空输入框，防止请求未返回时重复按 Enter/Send 发出两条相同消息
        recordSentHistory(targetRoom, text)
        resetChatHistoryNav()
        input.value = ''
        const res = await window.api.api.SendMessage(targetRoom.chat_channel_id, text)
        if (!res?.success || res.data?.error) {
            const err = res?.error ?? res?.data?.error ?? 'Unknown error'
            if (room === targetRoom && input.value.trim() === '') {
                input.value = text
                targetRoom.addSystemMsg(`Failed to send message: ${err}`)
            } else {
                targetRoom.addSystemMsg(`Failed to send message ("${text}"): ${err}`)
            }
        }
    } else {
        console.log("not sending msg")
    }
})

const chatInputEl = document.getElementById('chat-input')
chatInputEl.addEventListener('input', () => {
    chatHistoryIndex = -1
    chatHistoryDraft = chatInputEl.value
})

chatInputEl.addEventListener('keydown', (event) => {
    if (event.isComposing) return
    if (event.key === 'Enter' && !event.repeat) {
        document.getElementById('chat-send-btn').click()
        return
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'ArrowUp') {
        const history = room?.sent_history
        if (!Array.isArray(history) || history.length === 0) return
        event.preventDefault()
        if (chatHistoryIndex === -1) {
            chatHistoryDraft = chatInputEl.value
            chatHistoryIndex = history.length - 1
        } else if (chatHistoryIndex > 0) {
            chatHistoryIndex--
        }
        chatInputEl.value = history[chatHistoryIndex]
        const len = chatInputEl.value.length
        chatInputEl.setSelectionRange(len, len)
    } else if (event.key === 'ArrowDown') {
        if (chatHistoryIndex === -1) return
        const history = room?.sent_history ?? []
        event.preventDefault()
        if (chatHistoryIndex < history.length - 1) {
            chatHistoryIndex++
            chatInputEl.value = history[chatHistoryIndex]
        } else {
            chatHistoryIndex = -1
            chatInputEl.value = chatHistoryDraft
        }
        const len = chatInputEl.value.length
        chatInputEl.setSelectionRange(len, len)
    }
})

// ── Debug ──────────────────────────────────────────────────────────────────
document.getElementById('ping-btn').addEventListener('click', async () => {
    const result = await osu.Ping('PING TEST WORKING YAY')
    setResult('ping-result', result)
})

// chat parsing
function commandHandler(message) {
    const commands = {
        "/roll": (args) => {
            if (!room) return
            const max = args[0] !== undefined ? Number(args[0]) : 100
            if (args.length > 1 || (args[0] !== undefined && !/^\d+$/.test(args[0])) || !Number.isSafeInteger(max) || max <= 0) {
                room.addSystemMsg('Usage: !roll [max]')
                return
            }
            osu.Roll(room.id, { max })
        },
        "/savelog": () => {
            saveCurrentChatLog()
        },
        "!mp": (args) => {
            if (!room) return
            const sub = args.shift()?.toLowerCase()
            if (!sub) {
                room.addSystemMsg('Usage: !mp <command> (try !mp help)')
                return
            }
            cmdRunner(room.id, sub, ...args)
        }
    }
    commands["!roll"] = commands["/roll"]
    const parts = message.trim().split(/\s+/)
    const trigger = parts[0]?.replace(/^！/, '!').toLowerCase()
    if (commands[trigger] != undefined) {
        commands[trigger](parts.slice(1))
        return true
    }
    return false
}

// ── Event listeners ────────────────────────────────────────────────────────
window.api.on.MatchCompleted(info => {
    if (info?.room_id == null || !rooms[info.room_id]) return
    rooms[info.room_id].score_order_uncertain = false
    rooms[info.room_id].finishScoreContext(info.playlist_item_id)
    addScore(info.room_id, info.playlist_item_id)
})

window.api.api.onChatMessage(async buffer => {
    log.info("Chat Event:" + buffer)
    if (Object.keys(rooms).length === 0) return
    const data = JSON.parse(buffer)
    if (data.event != "chat.message.new") {
        log.info("Not message:" + JSON.stringify(data))
        return
    }
    const messages = data.data?.messages
    if (!Array.isArray(messages)) return
    const users = Array.isArray(data.data.users) ? data.data.users : []
    const senders = new Map(users.filter(u => u?.id && typeof u.username === 'string' &&
        u.username.trim() && typeof u.avatar_url === 'string' && u.avatar_url).map(u => [u.id, u]))
    for (const msg of messages) {
        let r = Object.values(rooms).find(x => x.chat_channel_id == msg.channel_id)
        if (r != undefined) {
            if (msg.message_id != null && r.msg_history.some(m => m.id === msg.message_id)) continue
            const sender = senders.get(msg.sender_id)
            if (sender) r.applyUserProfile(sender)
            const user = sender ?? (await r.GetUser(msg.sender_id)).user
            if (msg.message_id != null && r.msg_history.some(m => m.id === msg.message_id)) continue
            r.addChatMsg(msg.content, user.username, user.avatar_url, msg.timestamp, msg.message_id, msg.sender_id)
            const isSelf = window.me?.id != null && Number(msg.sender_id) === Number(window.me.id)
            if (!isSelf) {
                const alertLevel = classifyChatAlert(msg.content, window.me?.username)
                const isVisible = r.active && document.hasFocus()
                if (!isVisible) {
                    setRoomUnread(r.id, alertLevel)
                }
                if (alertLevel === UNREAD_LEVEL.ALERT) {
                    playNotificationSound()
                }
            }
        }
    }
})

window.api.onConnectionUpdate(() => {
    updateStatus()
})

// just for personal use of testing
window.osu = osu
window.debugMode = () => debugMode()
window.ircStyleUsername = (str) => ircStyleUsername(str)
window.MODS = () => MODS
window.room = () => room
window.rooms = () => rooms
window.switchRoom = (id) => switchRoom(id)
window.addTab = (id) => addTab(id)
window.detachRoomById = (id, bounds) => detachRoomById(id, bounds)
window.formatPP = formatPP
window.formatScoresForClipboard = formatScoresForClipboard
window.log = log
window.sendNotification = (r, type) => r.sendNotification(type)
