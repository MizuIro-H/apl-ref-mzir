import {
    idFromUsername,
    osu,
    GetBeatmap,
    MODS,
    confirmUI,
    setUnlimited,
    refreshRoomList,
    setActiveEventRoom,
    formatChatTimestamp,
    formatCountdown,
    getChatPrefs,
    playNotificationSound,
    setRoomUnread,
    UNREAD_LEVEL,
    exportRoomEvents,
    importRoomEvents
} from './utils.js'
import { formatModForInput } from './modHandler.js'
import { getAppSettings } from './appSettings.js'
import { t } from './i18n.js'

const STATUS_BADGE_CLASSES = {
    idle: 'status-badge-idle',
    ready: 'status-badge-ready',
    playing: 'status-badge-playing',
    finished_play: 'status-badge-finished',
    spectating: 'status-badge-spectating',
    referee: 'status-badge-referee'
}
const ALL_STATUS_BADGE_CLASSES = Object.values(STATUS_BADGE_CLASSES)

const QUEUE_MODE_KEYS = {
    host_only: 'roomSettings.hostOnly',
    all_players: 'roomSettings.allPlayers',
    all_players_round_robin: 'roomSettings.roundRobinShort'
}

const MATCH_TYPE_KEYS = {
    head_to_head: 'roomSettings.h2h',
    team_versus: 'roomSettings.teamVersus'
}

const ROOM_STATUS_KEYS = {
    Idle: 'status.idle',
    Countdown: 'status.countdown',
    Playing: 'status.playing'
}

function formatRoomStatus(status) {
    return ROOM_STATUS_KEYS[status] ? t(ROOM_STATUS_KEYS[status]) : status
}

function hideRoomActions() {
    document.getElementById('room-actions').classList.add('hidden')
    document.getElementById('room-badge').classList.remove('visible')
    document.getElementById('navbar-room-controls').classList.remove('visible')

    document.getElementById('add-referee').classList.remove('visible')
    document.getElementById('room-name').textContent = "APL Ref Client"
}

function placeholder(id) {
    return { id, username: 'User #' + id, avatar_url: '' }
}

export class User {
    constructor(id, user, team, mods, style, status, needsProfileFetch = false) {
        this.id = id; // user id
        this.user = user?.username ? user : placeholder(id)
        this.team = team // team: "red", "blue", "none"
        this.mods = mods; // array of Mods (mod acronym, settings)
        this.style = style; // idek man it's freestyle
        this.status = status // spectating or idle or playing or whatever
        this.needsProfileFetch = Boolean(needsProfileFetch || !user?.username)
    }
}

export class Room {
    // stores all information about a room
    constructor(resp, { autoShow = true, fromSnapshot = false } = {}) { // RoomJoinedResponse data
        this.queue = null
        this.active = autoShow // if it's currently showing itself
        this.id = resp.room_id
        this.chat_channel_id = resp.chat_channel_id
        this.msg_history = []
        this.sent_history = []
        this.chat_draft = ''
        this.timer_reason_draft = ''
        this.score_contexts = {}
        this.current_match = null
        this.score_status = ''
        this.score_pending = false
        this.score_order_uncertain = false
        this.history_loaded = false
        this.name = resp.name
        this.password = resp.password
        // bumped on every updateUI so async renders can tell whether the DOM
        // they started drawing into is still the current one
        this.ui_generation = 0
        this.playlistItems = {}
        this.played_playlist_items = {}
        this.last_completed_playlist_id = null
        this.players = {}
        this.refs = {}
        this.user_cache = {}
        this.ref_ids = new Set()
        this.known_teams = {}
        this.last_scores = null
        this.score_generation = 0
        this.editing_playlist_item = 0
        this.local_timer = null
        this.server_countdowns = new Map()
        this.server_countdown_interval = null

        if (fromSnapshot) {
            return
        }

        this.fetchChannelMessages(true)
        this.syncPlaylist(resp.playlist)
        this.mode = this.updateMode()
        this.max_participants = resp.max_participants || null
        this.player_slots = resp.state.slots ?? resp.players.map(p => p.user_id)

        for (const ref of resp.referees ?? []) {
            this.ref_ids.add(Number(ref.user_id))
            this.trackUser(ref.user_id, 'ref')
        }
        // 同步预填充玩家状态/队伍/Mods，确保立即拆窗快照不会丢失玩家列表
        for (const p of resp.players) {
            this.known_teams[p.user_id] = p.team ?? "none"
            this.players[p.user_id] = new User(
                p.user_id,
                placeholder(p.user_id),
                p.team ?? "none",
                p.mods ?? [],
                p.style ?? null,
                p.status,
                true
            )
            this.trackUser(p.user_id, true)
        }
        this.type = resp.state.type ?? "head_to_head"
        this.queue_mode = resp.queue_mode ?? "host_only"
        this.locked = resp.state.locked ?? false

        this.status = resp.players.some(p => p.status === "playing") ? "Playing" : "Idle"
        if (autoShow) this.showRoomActions()
    }

    /**
     * 从跨窗口移交的纯 JSON 快照重建 Room 实例，并补完尚未完成的资料与聊天历史加载
     */
    static fromSnapshot(snapshot, { autoShow = true } = {}) {
        const room = new Room({
            room_id: snapshot.id,
            chat_channel_id: snapshot.chat_channel_id,
            name: snapshot.name,
            password: snapshot.password
        }, { autoShow, fromSnapshot: true })

        room.type = snapshot.type ?? "head_to_head"
        room.queue_mode = snapshot.queue_mode ?? "host_only"
        room.locked = Boolean(snapshot.locked)
        room.status = snapshot.status ?? "Idle"
        room.max_participants = snapshot.max_participants ?? null
        room.player_slots = Array.isArray(snapshot.player_slots) ? [...snapshot.player_slots] : []
        room.playlistItems = structuredClone(snapshot.playlistItems ?? {})
        room.played_playlist_items = structuredClone(snapshot.played_playlist_items ?? {})
        room.last_completed_playlist_id = snapshot.last_completed_playlist_id ?? null
        room.known_teams = { ...(snapshot.known_teams ?? {}) }
        room.chat_draft = snapshot.chat_draft ?? ''
        room.timer_reason_draft = snapshot.timer_reason_draft ?? ''
        room.score_contexts = structuredClone(snapshot.score_contexts ?? {})
        room.current_match = structuredClone(snapshot.current_match ?? null)
        room.score_status = snapshot.score_status ?? ''
        room.score_pending = Boolean(snapshot.score_pending)
        room.score_order_uncertain = Boolean(snapshot.score_order_uncertain)
        room.last_scores = snapshot.last_scores ? structuredClone(snapshot.last_scores) : null
        room.msg_history = Array.isArray(snapshot.msg_history) ? structuredClone(snapshot.msg_history) : []
        room.sent_history = Array.isArray(snapshot.sent_history) ? [...snapshot.sent_history] : []
        room.history_loaded = Boolean(snapshot.history_loaded)
        room.ref_ids = new Set((snapshot.ref_ids ?? []).map(Number))

        for (const [id, p] of Object.entries(snapshot.players ?? {})) {
            const u = new User(p.id, p.user, p.team, p.mods ?? [], p.style ?? null, p.status, Boolean(p.needsProfileFetch))
            room.players[id] = u
            room.user_cache[id] = u
        }
        for (const [id, r] of Object.entries(snapshot.refs ?? {})) {
            const u = new User(r.id, r.user, r.team ?? "none", r.mods ?? [], r.style ?? null, r.status ?? "referee", Boolean(r.needsProfileFetch))
            room.refs[id] = u
            room.user_cache[id] = u
            room.ref_ids.add(Number(r.id))
        }

        room.mode = room.updateMode()
        if (Array.isArray(snapshot.events) && snapshot.events.length > 0) {
            importRoomEvents(room.id, snapshot.events)
        }

        // 若拆窗发生在聊天历史或用户资料加载完成之前，由接收窗口继续补完
        if (!room.history_loaded && room.chat_channel_id) {
            room.fetchChannelMessages(true)
        }
        for (const p of Object.values(room.players)) {
            if (p.needsProfileFetch) {
                room.trackUser(p.id, true)
            }
        }
        for (const rid of room.ref_ids) {
            const existingRef = room.refs[rid]
            if (!existingRef || existingRef.needsProfileFetch) {
                room.trackUser(rid, 'ref')
            }
        }

        // 无缝续接未结束的本地聊天倒计时与服务端倒计时（拆合窗不重复发送开播消息）
        if (snapshot.local_timer?.endAt && snapshot.local_timer.endAt > Date.now()) {
            const remaining = Math.ceil((snapshot.local_timer.endAt - Date.now()) / 1000)
            if (remaining > 0) {
                room.startLocalTimer(remaining, snapshot.local_timer.reason ?? "", {
                    announceStart: false,
                    endAt: snapshot.local_timer.endAt,
                    lastAnnounced: snapshot.local_timer.lastAnnounced ?? null
                })
            }
        }
        for (const cd of snapshot.server_countdowns ?? []) {
            if (cd?.endAt && cd.endAt > Date.now()) {
                room.startServerCountdown((cd.endAt - Date.now()) / 1000, cd.type, cd.id, cd.endAt, cd.reason ?? "")
            }
        }

        if (autoShow) room.showRoomActions()
        return room
    }

    /**
     * 导出当前房间的可序列化完整状态快照（供 Tab 拆出/合回主窗口使用）
     */
    serialize() {
        const serializeUsers = (map) => {
            const out = {}
            for (const [id, u] of Object.entries(map)) {
                if (!u) continue
                out[id] = {
                    id: u.id,
                    user: u.user,
                    team: u.team,
                    mods: u.mods,
                    style: u.style,
                    status: u.status,
                    needsProfileFetch: Boolean(u.needsProfileFetch)
                }
            }
            return out
        }
        return {
            id: this.id,
            chat_channel_id: this.chat_channel_id,
            name: this.name,
            password: this.password,
            type: this.type,
            queue_mode: this.queue_mode,
            locked: this.locked,
            status: this.status,
            max_participants: this.max_participants,
            player_slots: [...this.player_slots],
            players: serializeUsers(this.players),
            refs: serializeUsers(this.refs),
            ref_ids: Array.from(this.ref_ids),
            known_teams: { ...this.known_teams },
            playlistItems: structuredClone(this.playlistItems),
            played_playlist_items: structuredClone(this.played_playlist_items),
            last_completed_playlist_id: this.last_completed_playlist_id,
            last_scores: this.last_scores ? structuredClone(this.last_scores) : null,
            msg_history: structuredClone(this.msg_history),
            sent_history: [...this.sent_history],
            chat_draft: this.chat_draft,
            timer_reason_draft: this.timer_reason_draft,
            score_contexts: structuredClone(this.score_contexts),
            current_match: structuredClone(this.current_match),
            score_status: this.score_status,
            score_pending: this.score_pending,
            score_order_uncertain: this.score_order_uncertain,
            history_loaded: this.history_loaded,
            local_timer: this.local_timer && this.local_timer.endAt > Date.now()
                ? {
                    endAt: this.local_timer.endAt,
                    reason: this.local_timer.reason,
                    lastAnnounced: this.local_timer.lastAnnounced
                }
                : null,
            server_countdowns: Array.from(this.server_countdowns.values()).map(cd => ({ ...cd })),
            events: exportRoomEvents(this.id)
        }
    }

    /**
     * 移交窗口前停止本窗口的定时器句柄，避免源窗口与目标窗口重复播报或刷新
     */
    pauseTimersForTransfer() {
        if (this.local_timer?.intervalId != null) {
            clearInterval(this.local_timer.intervalId)
            this.local_timer.intervalId = null
        }
        if (this.server_countdown_interval != null) {
            clearInterval(this.server_countdown_interval)
            this.server_countdown_interval = null
        }
    }

    fetchChannelMessages(scrollToBottom = true) {
        if (!this.chat_channel_id) return
        window.api.api.GetChannelMessages(this.chat_channel_id).then(x => {
            console.log(x)
            if (!x?.success || !Array.isArray(x.data)) return
            this.history_loaded = true
            const existingIds = new Set(this.msg_history.map(m => m.id).filter(id => id != null))
            const fetched = []
            for (let msg of x.data) {
                if (msg.message_id != null && existingIds.has(msg.message_id)) continue
                const senderId = msg.sender_id ?? msg.sender?.id ?? null
                if (msg.message_id != null) existingIds.add(msg.message_id)
                const known = this.players[senderId] ?? this.refs[senderId] ?? this.user_cache[senderId]
                const sender = known?.user?.username && known.user.username !== placeholder(senderId).username
                    ? known.user : msg.sender
                fetched.push({
                    id: msg.message_id ?? null,
                    type: "chat",
                    data: [msg.content, sender?.username ?? placeholder(senderId).username, sender?.avatar_url ?? "", msg.timestamp, senderId],
                    timestamp: msg.timestamp
                })
            }
            if (fetched.length === 0) return
            this.msg_history = [...fetched, ...this.msg_history].sort((a, b) => {
                const ta = Date.parse(a.timestamp) || 0
                const tb = Date.parse(b.timestamp) || 0
                return ta - tb
            })
            if (this.active) this.renderChat(scrollToBottom)
        })
    }

    captureScoreContext(startedData = null) {
        const players = Object.values(this.players)
        const teams = { ...this.known_teams }
        for (const player of players) teams[player.id] = player.team
        if (startedData?.teams && typeof startedData.teams === 'object') {
            for (const [uid, team] of Object.entries(startedData.teams)) {
                teams[uid] = team
            }
        }
        const participants = players
            .filter(p => ["playing", "finished_play"].includes(p.status))
            .map(p => Number(p.id))
        const matchType = startedData?.type ?? this.type
        return {
            teams,
            headToHead: matchType === "head_to_head",
            participants,
            expected: participants.length
        }
    }

    recordMatchParticipant(userId, status) {
        if (!["playing", "finished_play"].includes(status)) return
        const context = this.current_match?.context
        if (!context) return
        const id = Number(userId)
        if (!Number.isInteger(id)) return
        context.participants ??= []
        if (!context.participants.includes(id)) {
            context.participants.push(id)
        }
        if (this.players[id]?.team) {
            context.teams[id] ??= this.players[id].team
        }
        context.expected = Math.max(context.expected ?? 0, context.participants.length)
    }

    finishScoreContext(id) {
        const match = this.current_match
        if (match && (match.id == null || match.id === id)) {
            for (const player of Object.values(this.players)) {
                this.recordMatchParticipant(player.id, player.status)
            }
            const context = match.context
            context.expected = Math.max(context.expected ?? 0, context.participants?.length ?? 0)
            context.hasStartingTeams = true
            this.score_contexts[id] = context
            this.current_match = null
        }
    }

    syncPlaylist(playlist) {
        this.playlistItems = {}
        const previous = this.last_completed_playlist_id
        for (const item of playlist) {
            if (item.was_played) this.played_playlist_items[item.id] = item
            else this.playlistItems[item.id] = item
        }
        // IDs follow creation order. Only a later play time supersedes a known finish.
        let latest = this.played_playlist_items[previous]
        for (const item of playlist) {
            if (!item.was_played) continue
            const time = Date.parse(item.played_at) || 0
            const best = Date.parse(latest?.played_at) || 0
            if (time > best || (previous == null && time === best && (!latest || item.id > latest.id))) {
                latest = item
            }
        }
        if (latest) this.last_completed_playlist_id = latest.id
        // A rejoin may contain several completed maps without a reliable play order.
        this.score_order_uncertain = playlist.some(item => item.was_played &&
            item.id !== this.last_completed_playlist_id &&
            (!Date.parse(item.played_at) || !Date.parse(latest?.played_at) ||
                Date.parse(item.played_at) === Date.parse(latest.played_at)))
    }

    syncFromJoinResponse(resp, reloadProfiles = false) {
        if (reloadProfiles) {
            for (const user of new Set([...Object.values(this.user_cache), ...Object.values(this.players), ...Object.values(this.refs)])) {
                user.profileGeneration = (user.profileGeneration ?? 0) + 1
                user.profileRequest = null
                user.needsProfileFetch = true
            }
            this.user_cache = {}
        }
        this.chat_channel_id = resp.chat_channel_id ?? this.chat_channel_id
        this.name = resp.name
        this.password = resp.password
        this.syncPlaylist(resp.playlist)
        const matchId = this.current_match?.id
        if (matchId != null && this.played_playlist_items[matchId]) {
            this.finishScoreContext(matchId)
        }
        this.mode = this.updateMode()
        this.max_participants = resp.max_participants || null
        this.player_slots = resp.state.slots ?? resp.players.map(p => p.user_id)
        this.type = resp.state.type ?? "head_to_head"
        this.queue_mode = resp.queue_mode ?? this.queue_mode ?? "host_only"
        this.locked = resp.state.locked ?? false

        const activePlayerIds = new Set(resp.players.map(p => p.user_id))
        for (const pid of Object.keys(this.players)) {
            if (!activePlayerIds.has(Number(pid))) delete this.players[pid]
        }
        // 合并服务端在房裁判，保留已授权但尚未进房的裁判（仅由 RefereeRemoved / 主动移除删除）
        for (const ref of resp.referees ?? []) {
            this.ref_ids.add(Number(ref.user_id))
        }

        const anyPlaying = resp.players.some(p => p.status === "playing")
        if (anyPlaying) {
            this.status = "Playing"
            this.stopServerCountdown(null, { type: "match_start" })
        } else if (this.status === "Playing") {
            this.status = "Idle"
        }

        for (const id of this.ref_ids) this.trackUser(id, 'ref')
        for (const p of resp.players) {
            this.known_teams[p.user_id] = p.team ?? "none"
            const existing = this.players[p.user_id]
            if (existing) {
                existing.team = p.team ?? "none"
                existing.mods = p.mods ?? []
                existing.status = p.status
                existing.style = p.style ?? null
            } else {
                this.players[p.user_id] = new User(
                    p.user_id,
                    placeholder(p.user_id),
                    p.team ?? "none",
                    p.mods ?? [],
                    p.style ?? null,
                    p.status,
                    true
                )
            }
            this.trackUser(p.user_id, true)
            this.recordMatchParticipant(p.user_id, p.status)
        }

        this.fetchChannelMessages(false)
        if (this.active) {
            this.updateUI()
            this.refreshChatSenderStyles()
        }
    }

    updateMode() {
        this.mode = Object.values(this.playlistItems).find(x => x.order == 0)?.ruleset_id ?? 0
        return this.mode
    }

    // Membership is authoritative immediately. HTTP responses only enrich the profile.
    trackUser(id, role = false) {
        const user = this.players[id] ?? this.refs[id] ?? this.user_cache[id] ??
            new User(id, placeholder(id), "none", [], null, role === 'ref' ? "referee" : null, true)
        if (role === true) this.players[id] = user
        if (role === 'ref') this.refs[id] = user
        this.user_cache[id] = user
        if (user.needsProfileFetch && !user.profileRequest) {
            const generation = user.profileGeneration
            user.profileRequest = this.#loadProfile(user, generation).finally(() => {
                if (generation === user.profileGeneration) user.profileRequest = null
            })
        }
        return user
    }

    /**
     * 将已确认的用户身份信息同步回填至当前房间成员、缓存与历史聊天记录
     */
    applyUserProfile(profile) {
        const id = profile?.id
        if (!Number.isInteger(id) || typeof profile.username !== 'string' || !profile.username.trim()) return false
        let updatedMember = false
        for (const target of new Set([this.players[id], this.refs[id], this.user_cache[id]])) {
            if (!target) continue
            const changed = target.needsProfileFetch ||
                target.user?.username !== profile.username ||
                target.user?.avatar_url !== profile.avatar_url
            target.user = profile
            target.needsProfileFetch = false
            if (changed && (this.players[id] === target || this.refs[id] === target)) {
                updatedMember = true
            }
        }
        let updatedChat = false
        for (const entry of this.msg_history) {
            if (entry.type !== 'chat' || entry.data[4] !== id) continue
            if (entry.data[1] !== profile.username || entry.data[2] !== profile.avatar_url) {
                entry.data[1] = profile.username
                entry.data[2] = profile.avatar_url
                updatedChat = true
            }
        }
        if (this.active) {
            if (updatedChat) this.renderChat(false)
            if (updatedMember) {
                this.updateUI()
                this.refreshChatSenderStyles()
            }
        }
        return updatedMember || updatedChat
    }

    async #loadProfile(user, generation) {
        const id = user.id
        const present = () => this.players[id] === user || this.refs[id] === user
        for (const delay of [0, 1000, 4000]) {
            if (delay) {
                await new Promise(resolve => setTimeout(resolve, delay))
                if (!present() || generation !== user.profileGeneration) return
            }
            let result
            try {
                result = await window.api.api.GetUser(id)
            } catch {
                result = { success: false }
            }
            if (generation !== user.profileGeneration) return
            const profile = result?.data
            if (result?.success && profile?.id === id && typeof profile.username === 'string' && profile.username.trim()) {
                if (!this.applyUserProfile(profile)) {
                    user.user = profile
                    user.needsProfileFetch = false
                }
                return
            }
            if (!present()) return
        }
        console.error('Player profile unavailable after 3 attempts. Keeping placeholder.')
    }

    async GetUser(id, role = false) {
        if (typeof id === 'string') {
            const cached = idFromUsername(id, this.players, this.refs) ?? idFromUsername(id, this.user_cache)
            if (cached != null) return this.trackUser(Number(cached), role)
            const result = await window.api.api.GetUser(id)
            const profile = result?.data
            if (!result?.success || !profile?.id || !profile.username) throw new Error('User lookup failed')
            this.user_cache[profile.id] ??= new User(profile.id, profile, "none", [], null, null)
            return this.trackUser(profile.id, role)
        }
        const user = this.trackUser(id, role)
        if (!this.players[id] && !this.refs[id]) await user.profileRequest
        return user
    }

    /**
     * 获取当前房间全部裁判列表（自己置顶，其余按用户名排序）
     */
    getRefereesList() {
        const selfId = window.me?.id != null ? Number(window.me.id) : null
        const list = []
        for (const id of this.ref_ids) {
            if (!Number.isFinite(id)) continue
            const cached = this.refs[id] ?? this.players[id] ?? this.user_cache[id]
            const username = cached?.user?.username
                ?? (selfId === id ? window.me?.username : null)
                ?? `User #${id}`
            list.push({
                id,
                username,
                isSelf: selfId === id
            })
        }
        return list.sort((a, b) => {
            if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1
            return a.username.localeCompare(b.username)
        })
    }

    showRoomActions() {
        document.getElementById('room-actions').classList.remove('hidden')
        document.getElementById('room-badge').classList.add('visible')
        document.getElementById('navbar-room-controls').classList.add('visible')

        document.getElementById('add-referee').classList.add('visible')
        document.getElementById('room-name').textContent = this.name
    }

    // UI Helpers and stuff
    #addPlayer(user_id, player_status, name, team, is_ref, slotNumber = null) {
        // "idle", "ready", "playing", "finished_play", "spectating", "referee"
        if (is_ref) team = "none"
        const team_class = "team-" + team.toLowerCase() // only red and blue or none
        const template = document.getElementById("player-item")
        const clone = template.content.cloneNode(true);
        const slotEl = clone.querySelector(".player-slot")
        if (slotEl && slotNumber != null) {
            slotEl.textContent = `#${slotNumber}`
        }
        const statusEl = clone.querySelector(".player-status")
        const normalizedStatus = String(player_status ?? "-").toLowerCase()
        statusEl.textContent = player_status ?? "-"
        for (const cls of ALL_STATUS_BADGE_CLASSES) {
            statusEl.classList.remove(cls)
        }
        if (STATUS_BADGE_CLASSES[normalizedStatus]) {
            statusEl.classList.add(STATUS_BADGE_CLASSES[normalizedStatus])
        }
        clone.querySelector(".player-name").textContent = name
        const teamSpan = clone.querySelector(".player-team")
        teamSpan.classList.add(team_class)
        clone.getElementById("player-mods").textContent = "N/A"
        if (!is_ref) teamSpan.addEventListener("click", async () => {
            if (!this.players[user_id] || this.players[user_id].team == "none") return;
            const result = await osu.MoveUser(this.id, {
                user_id,
                team: this.players[user_id].team == "red" ? "blue" : "red"
            })
            console.log(result)
        })
        teamSpan.style.cursor = 'pointer';

        clone.querySelector(".player-item").dataset.user_id = user_id

        const kickBtn = clone.querySelector(".kick-btn")
        kickBtn.addEventListener("click", async () => {
            const confirmed = await confirmUI("Kick Player", "Are you sure you want to kick " + name + "?")
            if (confirmed) {
                await osu.KickPlayer(this.id, user_id)
            }
        })

        document.getElementById("player-list").appendChild(clone)
    }

    async #addPlaylistItem(playlist_id, ruleset_id, beatmap_id, required_mods, allowed_mods, freestyle) {
        const modes = ["osu!", "taiko", "catch", "mania"]
        const template = document.getElementById("playlist-item")
        const textTemplate = document.getElementById("playlist-text")
        const beatmap_text = textTemplate.content.cloneNode(true);
        const clone = template.content.cloneNode(true);
        beatmap_text.querySelector(".label").textContent = "Beatmap ID"
        beatmap_text.querySelector(".value").textContent = beatmap_id
        clone.querySelector(".playlist-item").appendChild(beatmap_text);

        const req_mods_text = textTemplate.content.cloneNode(true);
        req_mods_text.querySelector(".label").textContent = "Required Mods"
        let req_mod_readable = required_mods.map(item => formatModForInput(item, ruleset_id)).join(" ");
        req_mods_text.querySelector(".value").textContent = req_mod_readable
        clone.querySelector(".playlist-item").appendChild(req_mods_text);

        const alw_mods_text = textTemplate.content.cloneNode(true);
        alw_mods_text.querySelector(".label").textContent = "Allowed Mods"
        let alw_mod_readable = allowed_mods.map(item => formatModForInput(item, ruleset_id)).join(" ");
        alw_mods_text.querySelector(".value").textContent = alw_mod_readable
        clone.querySelector(".playlist-item").appendChild(alw_mods_text);

        const freestyle_text = textTemplate.content.cloneNode(true);
        freestyle_text.querySelector(".label").textContent = "Freestyle"
        freestyle_text.querySelector(".value").textContent = freestyle.toString()
        clone.querySelector(".playlist-item").appendChild(freestyle_text);

        clone.querySelector(".playlist-item-ruleset").textContent = modes[ruleset_id]

        clone.querySelector(".playlist-item").classList.add(playlist_id)

        const edit_btn = clone.querySelector(".edit-playlist-btn")
        edit_btn.addEventListener('click', () => {
            const item = this.playlistItems[playlist_id]
            const currentBeatmapId = item?.beatmap_id ?? beatmap_id
            const currentRulesetId = item?.ruleset_id ?? ruleset_id
            const currentRequiredMods = (item?.required_mods ?? required_mods)
                .map(m => formatModForInput(m, currentRulesetId))
                .join(" ")
            const currentAllowedMods = (item?.allowed_mods ?? allowed_mods)
                .map(m => formatModForInput(m, currentRulesetId))
                .join(" ")
            const currentFreestyle = Boolean(item?.freestyle ?? freestyle)

            const editResult = document.getElementById("edit-playlist-result")
            if (editResult) {
                editResult.textContent = ""
                editResult.className = "result-msg text-sm"
            }
            document.getElementById("popup-edit-beatmap-id").value = currentBeatmapId
            document.getElementById("popup-edit-ruleset-id").value = currentRulesetId >= 0 ? currentRulesetId : ""
            document.getElementById("popup-edit-required-mods").value = currentRequiredMods
            document.getElementById("popup-edit-allowed-mods").value = currentAllowedMods
            document.getElementById("popup-edit-freestyle").checked = currentFreestyle
            this.editing_playlist_item = playlist_id
            document.getElementById('edit-playlist-modal').classList.add('visible')
        })

        const item_el = clone.querySelector(".playlist-item")
        const title_el = item_el.querySelector('.playlist-item-id')
        document.getElementById("playlist-items").appendChild(clone)

        const gen = this.ui_generation
        const beatmap = await GetBeatmap(beatmap_id)
        if (!beatmap || gen !== this.ui_generation || !item_el.isConnected) return
        title_el.textContent = beatmap.beatmapset.title + ` [${beatmap.version}]`
    }

    #addModSettingUI(mod_list, mod, mod_template) {
        this.updateMode()
        let empty = true
        const mod_clone = mod_template.content.cloneNode(true);
        const settings_div = mod_clone.querySelector(".mod-item")
        let mod_name = settings_div.querySelector(".mod-item-name")
        let mod_settings = settings_div.querySelector(".mod-item-settings")
        const mod_info = MODS[this.mode]?.Mods.find(x => x.Acronym == mod.acronym)
        let settings_text = []
        if (mod.settings && mod_info) {
            for (const setting of Object.entries(mod.settings)) {
                const settingMeta = mod_info.Settings.find(x => x.Name == setting[0])
                let label = settingMeta ? settingMeta.Label : setting[0]
                settings_text.push(`${label}:${setting[1]}`)
            }
        }
        settings_text = settings_text.join(", ")
        const undefault_settings = mod.settings != null && Object.entries(mod.settings).length != 0
        if (undefault_settings && mod_info) {
            empty = false
            mod_name.textContent = mod_info.Name
            mod_settings.textContent = settings_text
        }
        if (undefault_settings && mod_info) mod_list.appendChild(mod_clone)
        return { empty, undefault_settings }
    }

    #updateModSettingsEmptyState() {
        const emptyEl = document.getElementById("mod-settings-empty")
        if (!emptyEl) return
        const reqModsDiv = document.getElementById("req-verbose-mods")
        const verboseMods = document.getElementById("mods-verbose-container")
        const hasReq = Boolean(reqModsDiv && !reqModsDiv.classList.contains("hidden"))
        const hasPlayerMods = Boolean(verboseMods && verboseMods.children.length > 0)
        emptyEl.classList.toggle("hidden", hasReq || hasPlayerMods)
    }

    #addVerboseMods(user_id, mods, name) {
        const verboseMods = document.getElementById("mods-verbose-container");
        const cur = verboseMods.querySelector(`[data-user_id="${user_id}"]`)
        const template = document.getElementById("player-mods-verbose");
        const mod_template = document.getElementById("player-mod-item")
        const clone = template.content.cloneNode(true);
        const mod_div = cur != null ? cur : clone.querySelector(".mods-container")
        const mod_list = mod_div.querySelector(".mods-list")
        let user_div = mod_div.querySelector(".mods-user")
        let empty = true
        mod_list.innerHTML = ""
        for (const mod of mods) {
            let res = this.#addModSettingUI(mod_list, mod, mod_template)
            empty = empty && res.empty
            let undefault_settings = res.undefault_settings
            if (undefault_settings) user_div.textContent = name
        }
        if (empty) {
            if (cur != null) cur.remove()
            this.#updateModSettingsEmptyState()
            return;
        }
        mod_div.dataset.user_id = user_id
        if (cur == null) verboseMods.appendChild(clone)
        this.#updateModSettingsEmptyState()
    }

    /**
     * 启动 Legacy Chat Timer（聊天报时，兼容 2026.1215.0-lazer 正式版，基于绝对截止时间防漂移）
     */
    startLocalTimer(seconds, reason = "", { announceStart = true, endAt = null, lastAnnounced = null } = {}) {
        this.stopLocalTimer(true)
        const duration = Math.max(1, Math.round(Number(seconds) || 0))
        const trimmedReason = String(reason ?? "").trim()
        const prefix = trimmedReason ? `[${trimmedReason}] ` : ""
        const targetEndAt = endAt ?? (Date.now() + duration * 1000)
        const remainingNow = Math.max(1, Math.ceil((targetEndAt - Date.now()) / 1000))
        const informTimes = [30, 15, 10, 5]

        const timer = {
            endAt: targetEndAt,
            reason: trimmedReason,
            lastRemaining: remainingNow,
            lastAnnounced: lastAnnounced ?? remainingNow,
            intervalId: null
        }
        this.local_timer = timer

        if (announceStart && this.chat_channel_id) {
            window.api.api.SendMessage(this.chat_channel_id, `${prefix}Started a countdown for ${duration} seconds`)
        }
        this.updateTimerUI()

        timer.intervalId = setInterval(() => {
            if (this.local_timer !== timer) {
                clearInterval(timer.intervalId)
                return
            }
            const remaining = Math.max(0, Math.ceil((timer.endAt - Date.now()) / 1000))
            if (remaining <= 0) {
                clearInterval(timer.intervalId)
                this.local_timer = null
                this.updateTimerUI()
                if (this.chat_channel_id) {
                    window.api.api.SendMessage(this.chat_channel_id, `${prefix}The countdown has ended.`)
                }
                return
            }
            if (remaining !== timer.lastRemaining) {
                timer.lastRemaining = remaining
                this.updateTimerUI()
                if (
                    remaining !== timer.lastAnnounced &&
                    (informTimes.includes(remaining) || remaining % 60 === 0)
                ) {
                    timer.lastAnnounced = remaining
                    let msg = `${prefix}The countdown has `
                    msg += remaining >= 60 ? `${Math.floor(remaining / 60)} minutes ` : ""
                    msg += remaining % 60 !== 0 ? `${remaining % 60} seconds remaining.` : "remaining."
                    if (this.chat_channel_id) {
                        window.api.api.SendMessage(this.chat_channel_id, msg)
                    }
                }
            }
        }, 500)

        return { success: true, data: { mode: "legacy" } }
    }

    hasActiveLocalTimer() {
        return Boolean(this.local_timer && this.local_timer.endAt > Date.now())
    }

    hasActiveTimer() {
        return this.hasActiveLocalTimer() || this.hasServerCountdownType("timer")
    }

    stopLocalTimer(silent = false) {
        if (!this.local_timer) return false
        const hadRunning = this.local_timer.intervalId != null || this.local_timer.endAt > Date.now()
        if (this.local_timer.intervalId != null) {
            clearInterval(this.local_timer.intervalId)
        }
        this.local_timer = null
        if (!silent && hadRunning) {
            this.addSystemMsg("Timer countdown aborted.")
        }
        this.updateTimerUI()
        return hadRunning
    }

    /**
     * 按当前设置模式启动计时器（legacy 为聊天报时，native 为 osu!lazer 原生 StartTimer）
     */
    startTimer(seconds, reason = "") {
        const duration = Math.max(1, Math.round(Number(seconds) || 0))
        const trimmedReason = String(reason ?? "").trim()
        const timerMode = getAppSettings().timer.mode
        if (timerMode === "native") {
            this.stopLocalTimer(true)
            const request = trimmedReason ? { duration, reason: trimmedReason } : { duration }
            return osu.StartTimer(this.id, request)
        }
        return this.startLocalTimer(duration, trimmedReason)
    }

    /**
     * 停止当前房间的普通计时器（优先清理本地计时器；仅在原生模式或存在服务端 timer 时调用 StopTimer）
     */
    stopTimer({ silent = false } = {}) {
        const stoppedLocal = this.stopLocalTimer(silent)
        const hasServerTimer = this.hasServerCountdownType("timer")
        const isNativeMode = getAppSettings().timer.mode === "native"
        if (hasServerTimer || (!stoppedLocal && isNativeMode)) {
            return osu.StopTimer(this.id)
        }
        return Promise.resolve({ success: true, data: { mode: "legacy" } })
    }

    /**
     * 按 ID 并发跟踪多个服务端倒计时（支持 timer、match_start 与 server_shutting_down 共存）
     */
    startServerCountdown(seconds, type = "match_start", countdownId = null, endAt = null, reason = "") {
        const secs = Math.max(0, Number(seconds) || 0)
        const key = countdownId != null ? `id:${countdownId}` : `type:${type}`
        const targetEndAt = endAt ?? (Date.now() + secs * 1000)
        if (targetEndAt <= Date.now()) {
            this.stopServerCountdown(countdownId, { type })
            return
        }
        if (type === "timer") {
            for (const [k, entry] of this.server_countdowns.entries()) {
                if (entry.type === "timer") this.server_countdowns.delete(k)
            }
        }
        this.server_countdowns.set(key, {
            id: countdownId,
            type,
            endAt: targetEndAt,
            reason: typeof reason === "string" ? reason.trim() : ""
        })
        this.updateTimerUI()
        if (this.server_countdown_interval == null) {
            this.server_countdown_interval = setInterval(() => {
                const now = Date.now()
                let expiredMatchStart = false
                for (const [k, entry] of this.server_countdowns.entries()) {
                    if (entry.endAt <= now) {
                        if (entry.type === "match_start") expiredMatchStart = true
                        this.server_countdowns.delete(k)
                    }
                }
                if (this.server_countdowns.size === 0) {
                    clearInterval(this.server_countdown_interval)
                    this.server_countdown_interval = null
                }
                if (expiredMatchStart && this.status === "Countdown" && !this.hasServerCountdownType("match_start")) {
                    this.status = "Idle"
                    const statusEl = document.getElementById("cur-match-status")
                    if (this.active && statusEl) statusEl.textContent = formatRoomStatus(this.status)
                }
                this.updateTimerUI()
            }, 500)
        }
    }

    hasServerCountdownType(type) {
        const now = Date.now()
        for (const entry of this.server_countdowns.values()) {
            if (entry.type === type && entry.endAt > now) return true
        }
        return false
    }

    stopServerCountdown(countdownId = null, { type = null } = {}) {
        if (countdownId != null) {
            this.server_countdowns.delete(`id:${countdownId}`)
        } else if (type != null) {
            for (const [k, entry] of this.server_countdowns.entries()) {
                if (entry.type === type) this.server_countdowns.delete(k)
            }
        } else {
            this.server_countdowns.clear()
        }
        if (this.server_countdowns.size === 0 && this.server_countdown_interval != null) {
            clearInterval(this.server_countdown_interval)
            this.server_countdown_interval = null
        }
        this.updateTimerUI()
    }

    updateTimerUI() {
        if (!this.active) return
        const now = Date.now()
        const timerBadge = document.getElementById("overview-timer")
        if (timerBadge) {
            let activeTimer = null
            for (const entry of this.server_countdowns.values()) {
                if (entry.type !== "timer") continue
                const rem = Math.max(0, Math.ceil((entry.endAt - now) / 1000))
                if (rem > 0) {
                    activeTimer = { rem, reason: entry.reason }
                    break
                }
            }
            if (!activeTimer && this.local_timer) {
                const rem = Math.max(0, Math.ceil((this.local_timer.endAt - now) / 1000))
                if (rem > 0) {
                    activeTimer = { rem, reason: this.local_timer.reason }
                }
            }
            if (activeTimer) {
                const label = activeTimer.reason || t("overview.timerDefault")
                timerBadge.textContent = `${label} ${formatCountdown(activeTimer.rem)}`
                timerBadge.classList.remove("hidden")
            } else {
                timerBadge.textContent = ""
                timerBadge.classList.add("hidden")
            }
        }
        const startBadge = document.getElementById("overview-start-countdown")
        if (startBadge) {
            const parts = []
            for (const entry of this.server_countdowns.values()) {
                if (entry.type === "timer") continue
                const rem = Math.max(0, Math.ceil((entry.endAt - now) / 1000))
                if (rem <= 0) continue
                const label = entry.type === "server_shutting_down" ? t("overview.shutdownCountdown") : t("overview.startCountdown")
                parts.push({ order: entry.type === "match_start" ? 0 : 1, text: `${label} ${formatCountdown(rem)}` })
            }
            parts.sort((a, b) => a.order - b.order)
            if (parts.length > 0) {
                startBadge.textContent = parts.map(p => p.text).join(" · ")
                startBadge.classList.remove("hidden")
            } else {
                startBadge.textContent = ""
                startBadge.classList.add("hidden")
            }
        }
    }

    /**
     * 解析聊天发言者在当前房间的队伍颜色与裁判角色
     */
    resolveSenderRole(username, senderId = null) {
        let uid = senderId != null ? Number(senderId) : null
        if (!Number.isFinite(uid)) {
            const found = idFromUsername(username, this.players, this.refs)
            uid = found != null ? Number(found) : null
        }
        let team = "none"
        if (uid != null && this.type === "team_versus") {
            const candidate = this.players[uid]?.team ?? this.known_teams[uid] ?? "none"
            if (candidate === "red" || candidate === "blue") {
                team = candidate
            }
        }
        const isRef = uid != null && (this.ref_ids.has(uid) || Boolean(this.refs[uid]))
        return { team, isRef }
    }

    #applySenderStyle(usernameEl, username, senderId = null) {
        if (!usernameEl) return
        const { team, isRef } = this.resolveSenderRole(username, senderId)
        usernameEl.classList.remove("chat-user-red", "chat-user-blue", "chat-user-ref")
        if (team === "red") {
            usernameEl.classList.add("chat-user-red")
        } else if (team === "blue") {
            usernameEl.classList.add("chat-user-blue")
        } else if (isRef) {
            usernameEl.classList.add("chat-user-ref")
        }
        usernameEl.textContent = isRef ? `${username} [REF]` : username
    }

    #createMessageNode(entry) {
        if (entry.type == "chat") {
            const [msg, username, pfp, rawTimestamp, senderId = null] = entry.data
            const prefs = getChatPrefs()
            const timestamp = formatChatTimestamp(rawTimestamp, prefs.useUTC)
            const template = document.getElementById("chat-message")
            const clone = template.content.cloneNode(true)
            const row = clone.firstElementChild
            if (row) {
                row.dataset.sender_name = username ?? ""
                if (senderId != null) row.dataset.sender_id = String(senderId)
                row.dataset.raw_timestamp = rawTimestamp ?? ""
            }

            clone.querySelector('.chat-avatar').src = pfp
            this.#applySenderStyle(clone.querySelector('.chat-username'), username, senderId)
            clone.querySelector('.chat-message').textContent = msg
            const tsEl = clone.querySelector('.chat-timestamp')
            tsEl.textContent = timestamp
            tsEl.classList.toggle("hidden", !prefs.showTimestamps)
            return clone
        }
        const template = document.getElementById("sys-message")
        const clone = template.content.cloneNode(true)
        clone.querySelector('.sys-message').textContent = Array.isArray(entry.data) ? entry.data.join(' ') : entry.data
        return clone
    }

    /**
     * 原地刷新聊天消息的队伍/裁判着色，不破坏滚动条位置
     */
    refreshChatSenderStyles() {
        if (!this.active) return
        const chatbox = document.getElementById("chat-messages")
        if (!chatbox) return
        for (const row of chatbox.children) {
            const usernameEl = row.querySelector?.('.chat-username')
            if (!usernameEl) continue
            const username = row.dataset?.sender_name ?? usernameEl.textContent.replace(/\s+\[REF\]$/, "")
            const senderId = row.dataset?.sender_id ? Number(row.dataset.sender_id) : null
            this.#applySenderStyle(usernameEl, username, senderId)
        }
    }

    /**
     * 原地刷新聊天时间戳格式（UTC/本地）与显隐，不破坏滚动条位置
     */
    refreshChatMetadata() {
        if (!this.active) return
        const chatbox = document.getElementById("chat-messages")
        if (!chatbox) return
        const prefs = getChatPrefs()
        for (const row of chatbox.children) {
            const tsEl = row.querySelector?.('.chat-timestamp')
            if (!tsEl) continue
            if (row.dataset?.raw_timestamp) {
                tsEl.textContent = formatChatTimestamp(row.dataset.raw_timestamp, prefs.useUTC)
            }
            tsEl.classList.toggle("hidden", !prefs.showTimestamps)
        }
    }

    appendMessage(entry) {
        if (entry.id != null && this.msg_history.some(m => m.id === entry.id)) return
        this.msg_history.push(entry)
        if (!this.active) return

        const chatbox = document.getElementById("chat-messages")
        const prefs = getChatPrefs()
        const wasAtBottom = chatbox.scrollHeight - chatbox.scrollTop - chatbox.clientHeight < 50
        document.getElementById("no-messages")?.remove()
        chatbox.appendChild(this.#createMessageNode(entry))

        if (prefs.autoScroll && wasAtBottom) {
            chatbox.scrollTop = chatbox.scrollHeight
        }
    }

    renderChat(scrollToBottom = true) {
        if (!this.active) return
        const chatbox = document.getElementById("chat-messages")
        const prefs = getChatPrefs()
        const wasAtBottom = (scrollToBottom && prefs.autoScroll) || (prefs.autoScroll && chatbox.scrollHeight - chatbox.scrollTop - chatbox.clientHeight < 50)
        const prevScrollTop = chatbox.scrollTop

        if (this.msg_history.length === 0) {
            chatbox.innerHTML = `<div id="no-messages" class="text-gray-500 dark:text-gray-400 text-sm italic">${t("chat.noMessages")}</div>`
            return
        }

        const fragment = document.createDocumentFragment()
        for (const entry of this.msg_history) {
            fragment.appendChild(this.#createMessageNode(entry))
        }
        chatbox.replaceChildren(fragment)

        if (wasAtBottom) {
            chatbox.scrollTop = chatbox.scrollHeight
        } else {
            chatbox.scrollTop = prevScrollTop
        }
    }

    addSystemMsg(msg) {
        this.appendMessage({ id: null, type: "system", data: [msg], timestamp: new Date().toISOString() })
    }

    addChatMsg(msg, username, pfp, timestamp, messageId = null, senderId = null) {
        this.appendMessage({ id: messageId, type: "chat", data: [msg, username, pfp, timestamp, senderId], timestamp })
    }

    sendNotification(type, level = UNREAD_LEVEL.ALERT) {
        playNotificationSound()
        const isVisible = this.active && document.hasFocus()
        if (!isVisible) {
            setRoomUnread(this.id, level)
        }
    }

    syncSettingsForm() {
        document.getElementById('settings-name').value = this.name ?? ''
        document.getElementById('settings-password').value = this.password ?? ''
        document.getElementById('settings-maximum-participants').value = this.max_participants ?? ''
        setUnlimited('settings-unlimited', 'settings-maximum-participants', 'settings-slots-error', this.max_participants == null)
        document.getElementsByName("match_type")[0].checked = this.type == "head_to_head"
        document.getElementsByName("match_type")[1].checked = this.type != "head_to_head"
        const queue_modes = ["host_only", "all_players", "all_players_round_robin"];
        for (let [i, queue_checkbox] of document.getElementsByName("queue_mode").entries()) {
            queue_checkbox.checked = this.queue_mode == queue_modes[i];
        }
    }

    /**
     * 更新房间总览信息条（人数/上限/Ready 数、赛制、队列模式、锁房/密码、裁判数量与倒计时）
     */
    updateOverviewUI() {
        if (!this.active) return
        const isReferee = (p) => !p || p.status === "referee" || this.ref_ids.has(Number(p.id))
        const nonRefPlayers = Object.values(this.players).filter(p => !isReferee(p))
        const activeParticipants = nonRefPlayers.filter(p => p.status !== "spectating")
        const readyCount = activeParticipants.filter(p => p.status === "ready").length
        const capLabel = this.max_participants != null ? String(this.max_participants) : "∞"

        const playersEl = document.getElementById("overview-players")
        if (playersEl) {
            playersEl.textContent = t("overview.players", {
                cur: nonRefPlayers.length,
                max: capLabel,
                ready: readyCount,
                eligible: activeParticipants.length
            })
        }
        const typeEl = document.getElementById("overview-type")
        if (typeEl) {
            typeEl.textContent = MATCH_TYPE_KEYS[this.type] ? t(MATCH_TYPE_KEYS[this.type]) : this.type
        }
        const queueEl = document.getElementById("overview-queue")
        if (queueEl) {
            queueEl.textContent = QUEUE_MODE_KEYS[this.queue_mode] ? t(QUEUE_MODE_KEYS[this.queue_mode]) : this.queue_mode
        }
        const lockEl = document.getElementById("overview-lock")
        if (lockEl) {
            lockEl.textContent = this.locked ? t("sidebar.locked") : t("sidebar.unlocked")
            lockEl.classList.toggle("overview-pill-warn", this.locked)
        }
        const pwEl = document.getElementById("overview-password")
        if (pwEl) {
            const hasPassword = Boolean(this.password && String(this.password).length > 0)
            pwEl.classList.toggle("hidden", !hasPassword)
        }
        const refBtn = document.getElementById("add-referee")
        if (refBtn) {
            const count = this.ref_ids.size
            refBtn.textContent = count > 0 ? t("nav.refereesCount", { count }) : t("nav.referees")
        }
        this.updateTimerUI()
    }

    updateUI() {
        if (!this.active) return
        console.log("Updating UI")
        this.ui_generation++
        document.getElementById("player-list").innerHTML = ''
        document.getElementById("mods-verbose-container").innerHTML = ''
        for (const [idx, pid] of this.player_slots.entries()) { // ordered properly
            const slotNumber = idx + 1
            const player = this.players[pid] ?? this.refs[pid]
            if (!pid || !player) { // empty slot
                const template = document.getElementById("empty-slot")
                const clone = template.content.cloneNode(true);
                const slotEl = clone.querySelector(".player-slot")
                if (slotEl) slotEl.textContent = `#${slotNumber}`
                document.getElementById("player-list").appendChild(clone)
            } else {
                const name = player.user?.username || placeholder(pid).username
                try {
                    this.#addPlayer(player.id, player.status, name, player.team ?? "none", player.status === "referee", slotNumber)
                    const playerDiv = document.querySelector(`[data-user_id="${player.id}"]`)
                    const mods = player.mods ?? []
                    playerDiv.querySelector(".player-mods").textContent = mods.map(item => item.acronym).join(" ") || "N/A"
                    this.#addVerboseMods(player.id, mods, name)
                } catch (error) {
                    console.error('Failed to render player slot ' + slotNumber, error)
                }
            }
        }

        // Room Settings
        const roomNameEl = document.getElementById('room-name')
        roomNameEl.textContent = this.name
        roomNameEl.title = this.name ?? ''
        document.getElementById('cur-match-type').textContent = this.type
        if (!document.getElementById('settings-dropdown').classList.contains('visible')) {
            this.syncSettingsForm()
        }
        // Required Mods
        let cur = Object.values(this.playlistItems).filter(y => y.order == 0)[0];
        const req_mods_div = document.getElementById('req-verbose-mods')
        const mod_list = req_mods_div.querySelector(".mods-list")
        const mod_template = document.getElementById("player-mod-item")
        mod_list.innerHTML = ""
        let hasReqModSettings = false
        if (cur != undefined) {
            for (const mod of cur.required_mods) {
                const res = this.#addModSettingUI(mod_list, mod, mod_template)
                if (!res.empty) hasReqModSettings = true
            }
        }
        req_mods_div.classList.toggle("hidden", !hasReqModSettings)
        this.#updateModSettingsEmptyState()
        // Match State
        document.getElementById('toggle-lock-btn').textContent = this.locked ? t("sidebar.locked") : t("sidebar.unlocked")

        // Playlist Items
        document.getElementById("playlist-items").innerHTML = ""
        for (const playlist_item of Object.values(this.playlistItems)) {
            this.#addPlaylistItem(playlist_item.id, playlist_item.ruleset_id, playlist_item.beatmap_id, playlist_item.required_mods, playlist_item.allowed_mods, playlist_item.freestyle)
        }

        // Match Status
        document.getElementById('cur-match-status').textContent = formatRoomStatus(this.status)

        // Match Control
        if (this.status == "Playing") {
            document.getElementById("abort-match-btn").textContent = t("sidebar.abortMatch");
        } else {
            document.getElementById("abort-match-btn").textContent = t("sidebar.cancelStart");
        }

        // Room Overview Bar & Referees count
        this.updateOverviewUI()
        window.refreshRefereesModal?.()
    }

    hideUI() {
        this.active = false
        document.getElementById("playlist-items").innerHTML = ""
        const req_mods_div = document.getElementById('req-verbose-mods')
        req_mods_div.querySelector(".mods-list").innerHTML = ""
        req_mods_div.classList.add("hidden")
        document.getElementById("mods-verbose-container").innerHTML = ""
        this.#updateModSettingsEmptyState()
        document.getElementById("player-list").innerHTML = ''
        hideRoomActions()
        document.getElementById('room-setup').classList.remove('hidden')

        document.getElementById("chat-messages").innerHTML = `<div id="no-messages" class="text-gray-500 dark:text-gray-400 text-sm italic">${t("chat.noMessages")}</div>`
        setActiveEventRoom(null)
        refreshRoomList()
    }

    close() {
        this.stopLocalTimer(true)
        this.stopServerCountdown()
        this.hideUI()
    }
}

export class Event {
    name;
    data;
    constructor(name, data) {
        this.name = name
        this.data = data
    }
}

export class EventQueue {
    constructor(room, onSelfKicked = null) {
        this.room = room
        this.onSelfKicked = onSelfKicked
        this.arr = [] // array of Event
        this.processing = false
    }
    add(ev) {
        this.arr.push(ev)
        if (!this.processing) this.#queueLoop()
    }

    async #queueLoop() {
        this.processing = true;
        try {
            while (this.arr.length > 0) {
                await this.#drain()
            }
        } finally {
            this.processing = false;
            if (this.arr.length > 0) {
                this.#queueLoop()
            }
        }
    }

    async #drain() {
        while (this.arr.length > 0) {
            const ev = this.arr.shift()
            const data = ev.data
            let refreshSenderColors = false
            try {
                switch (ev.name) {
                case "UserJoined": {
                    const user = this.room.trackUser(data.user_id, true)
                    if (user.status != "referee") {
                        user.status = "idle"
                        user.team = "none"
                    }
                    if (this.room.max_participants == null && !this.room.player_slots.includes(data.user_id)) {
                        this.room.player_slots.push(data.user_id)
                    }
                    refreshSenderColors = true
                } break;
                case "UserLeft": {
                    delete this.room.players[data.user_id]
                    if (this.room.max_participants == null) this.room.player_slots = this.room.player_slots.filter(x => x != data.user_id)
                } break;
                case "UserKicked": {
                    if (data.kicked_user_id == window.me?.id) {
                        this.arr.length = 0
                        const wasActive = this.room.active
                        this.room.stopLocalTimer(true)
                        this.room.stopServerCountdown()
                        this.onSelfKicked?.(this.room.id, wasActive)
                        if (wasActive) this.room.hideUI()
                        return
                    }
                    delete this.room.players[data.kicked_user_id]
                    if (this.room.max_participants == null) this.room.player_slots = this.room.player_slots.filter(x => x != data.kicked_user_id)
                } break;
                case "RefereeAdded": {
                    this.room.ref_ids.add(Number(data.user_id))
                    const user = this.room.trackUser(data.user_id, 'ref')
                    user.status = "referee"
                    refreshSenderColors = true
                } break;
                case "RefereeRemoved": {
                    this.room.ref_ids.delete(Number(data.user_id))
                    delete this.room.refs[data.user_id]
                    refreshSenderColors = true
                } break;
                case "UserBanned": {
                    delete this.room.players[data.user_id]
                    delete this.room.refs[data.user_id]
                    this.room.ref_ids.delete(Number(data.user_id))
                    if (this.room.max_participants == null) this.room.player_slots = this.room.player_slots.filter(x => x != data.user_id)
                    refreshSenderColors = true
                } break;
                case "RoomSettingsChanged": {
                    this.room.name = data.name
                    this.room.password = data.password
                    this.room.type = data.type
                    this.room.queue_mode = data.queue_mode;
                    if (this.room.type == "head_to_head") {
                        for (const player of Object.values(this.room.players)) {
                            player.team = "none"
                            this.room.known_teams[player.id] = "none"
                        }
                    }
                    this.room.max_participants = data.max_participants || null
                    if (this.room.max_participants == null) this.room.player_slots = this.room.player_slots.filter(x => x != null)
                    refreshSenderColors = true
                } break;
                case "MatchStateChanged": {
                    this.room.locked = data.state.locked;
                    this.room.type = data.state.type
                    if (data.state.slots) {
                        this.room.player_slots = data.state.slots
                        this.room.max_participants = data.state.slots.length
                    }
                    refreshSenderColors = true
                } break;
                case "PlaylistItemAdded": {
                    if (data.playlist_item.was_played) {
                        this.room.played_playlist_items[data.playlist_item.id] = data.playlist_item
                        this.room.last_completed_playlist_id = data.playlist_item.id
                        delete this.room.playlistItems[data.playlist_item.id]
                    } else {
                        this.room.playlistItems[data.playlist_item.id] = data.playlist_item
                    }
                } break;
                case "PlaylistItemChanged": {
                    if (data.playlist_item.was_played) {
                        this.room.played_playlist_items[data.playlist_item.id] = {
                            ...(this.room.playlistItems[data.playlist_item.id] ?? {}),
                            ...data.playlist_item
                        }
                        this.room.last_completed_playlist_id = data.playlist_item.id
                        delete this.room.playlistItems[data.playlist_item.id]
                    } else {
                        this.room.playlistItems[data.playlist_item.id] ??= {}
                        Object.keys(data.playlist_item).forEach(key => {
                            this.room.playlistItems[data.playlist_item.id][key] = data.playlist_item[key]
                        })
                    }
                } break;
                case "PlaylistItemRemoved": {
                    delete this.room.playlistItems[data.playlist_item_id]
                } break;
                case "UserStatusChanged": {
                    if (this.room.players[data.user_id] == undefined) break;
                    this.room.players[data.user_id].status = data.status
                    this.room.recordMatchParticipant(data.user_id, data.status)
                    const list = Object.values(this.room.players)
                    const hasPlayer = list.some(p => p.status !== "referee" && p.status !== "spectating")
                    if (hasPlayer && list.every(p => p.status == "ready" || p.status == "referee" || p.status == "spectating")) {
                        const msg = "All Players are ready"
                        this.room.addSystemMsg(msg)
                        this.room.sendNotification("ready")
                    }
                } break;
                case "UserModsChanged": {
                    if (this.room.players[data.user_id] == undefined) break;
                    this.room.players[data.user_id].mods = data.mods
                } break;
                case "UserStyleChanged": {
                    break;
                }
                case "UserTeamChanged": {
                    this.room.known_teams[data.user_id] = data.team
                    if (this.room.players[data.user_id] == undefined) break;
                    this.room.players[data.user_id].team = data.team
                    refreshSenderColors = true
                } break;
                case "CountdownStarted": {
                    const cType = data?.type ?? "match_start"
                    if (data?.seconds > 0) {
                        this.room.startServerCountdown(data.seconds, cType, data.countdown_id ?? null, null, data.reason ?? "")
                    }
                    if (cType === "match_start" && this.room.status !== "Playing") {
                        this.room.status = "Countdown"
                    }
                } break;
                case "CountdownStopped": {
                    const cType = data?.type ?? null
                    this.room.stopServerCountdown(data?.countdown_id ?? null, { type: cType })
                    if (this.room.status === "Countdown" && !this.room.hasServerCountdownType("match_start")) {
                        this.room.status = "Idle"
                    }
                } break;
                case "MatchStarted": {
                    this.room.stopServerCountdown(null, { type: "match_start" })
                    this.room.status = "Playing"
                    if (data?.teams && typeof data.teams === "object") {
                        for (const [uid, team] of Object.entries(data.teams)) {
                            this.room.known_teams[uid] = team
                        }
                    }
                    this.room.current_match = {
                        id: data.playlist_item_id ?? Object.values(this.room.playlistItems).find(item => item.order === 0)?.id ?? null,
                        context: this.room.captureScoreContext(data)
                    }
                    for (const player of Object.values(this.room.players)) {
                        this.room.known_teams[player.id] = player.team
                    }
                } break;
                case "MatchAborted": {
                    this.room.stopServerCountdown(null, { type: "match_start" })
                    this.room.current_match = null
                    this.room.status = "Aborted"
                    this.room.sendNotification("aborted")
                } break;
                case "MatchCompleted": {
                    this.room.stopServerCountdown(null, { type: "match_start" })
                    this.room.status = "Idle"
                    this.room.sendNotification("completed")
                } break;
                case "RollCompleted": {
                    const user = this.room.trackUser(data.user_id)
                    this.room.addSystemMsg(`${user.user?.username ?? placeholder(data.user_id).username} rolled ${data.result}/${data.max}`)
                } break;
                }
                this.room.updateMode()
                if (this.room.active) {
                    this.room.updateUI()
                    if (refreshSenderColors) this.room.refreshChatSenderStyles()
                }
            } catch (err) {
                console.error(`Failed to handle ${ev.name}:`, err)
            }
        }
    }
}
