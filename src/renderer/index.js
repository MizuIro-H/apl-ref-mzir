// ── Theme Toggle ────────────────────────────────────────────────────────────

import { User, Event, EventQueue, Room } from "./models.js"
import { idFromUsername, osu, GetBeatmap, logEvent, MODS, confirmUI, log, showSlotsError, isUnlimited, setUnlimited, refreshRoomList, showToast, setActiveEventRoom } from "./utils.js"
import { handleModChange, parsePlaylistMods } from "./modHandler.js";

window.console.error = (...args) => {
    log.error(args.join(', '))
}
const themeToggle = document.getElementById('theme-toggle')

function updateThemeIcon() {
    const isDark = document.documentElement.classList.contains('dark')
    console.log(isDark)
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

document.title = document.title + ": " + window.version

window.beatmaps = {}; // global cause like
// i cant imagine that will cause problems?

let rooms = {};
let room_ids = [] // TODO: unused? moved to utils.js
let room;
let desiredRoomId = null;
const pendingJoins = new Map();
let connected = false;

window.api.api.GetSelf().then (x => {
    window.me = x.data
})

function ensureRoomInstance(roomData) {
    if (rooms[roomData.room_id]) {
        rooms[roomData.room_id].syncFromJoinResponse(roomData)
        return rooms[roomData.room_id]
    }
    const created = new Room(roomData, { autoShow: false })
    rooms[roomData.room_id] = created
    created.queue = new EventQueue(created, (kickedRoomId, wasActive) => {
        delete rooms[kickedRoomId]
        if (room?.id === kickedRoomId) room = null
        if (desiredRoomId === kickedRoomId) desiredRoomId = null
        if (!wasActive) refreshRoomList()
    })
    return created
}

function showRoom(targetRoom) {
    if (room != undefined && room !== targetRoom) room.active = false
    room = targetRoom
    room.active = true
    desiredRoomId = room.id
    hideRoomCreation()
    room.showRoomActions()
    setActiveEventRoom(room.id)
    room.updateUI()
    room.renderChat(true)
    renderRoomScores(room)
}

function activateNewRoom(roomData) {
    const target = ensureRoomInstance(roomData)
    showRoom(target)
}

function removeRoomLocal(targetRoom) {
    if (!targetRoom) return
    const id = targetRoom.id
    const wasActive = room === targetRoom
    targetRoom.stopTimer(true)
    delete rooms[id]
    if (desiredRoomId === id) desiredRoomId = null
    if (wasActive) {
        targetRoom.hideUI()
        room = null
    } else {
        refreshRoomList()
    }
}

document.getElementById('room-badge').addEventListener('click', () => {
    if (!room) return
    try {
        navigator.clipboard.writeText("https://osu.ppy.sh/multiplayer/rooms/" + room.id)
        showToast("Copied to clipboard!")
    } catch {
        showToast("Failed to copy. idk what happened")
    }
})

let manualRefreshing = false

document.getElementById('refresh-room-btn').addEventListener('click', async () => {
    const target = room
    if (!target) return
    const btn = document.getElementById('refresh-room-btn')
    if (btn.disabled) return
    btn.disabled = true
    btn.textContent = 'Refreshing…'
    manualRefreshing = true
    try {
        // Reconnect SignalR first so the server cleanly leaves existing room
        // associations before rejoining (re-calling JoinRoom on an active
        // connection throws UserAlreadyInRoomException and unsubscribes the ref).
        const reconnectRes = await window.api.Reconnect()
        if (!reconnectRes?.success) {
            showToast(`Refresh failed: ${reconnectRes?.error ?? "Reconnect failed"}`)
            return
        }
        await rejoinOpenRooms()
        if (rooms[target.id]?.last_completed_playlist_id != null) {
            await addScore(target.id, rooms[target.id].last_completed_playlist_id, { allowRetry: false })
        }
        refreshRoomList()
        showToast("Room refreshed!")
    } finally {
        manualRefreshing = false
        btn.disabled = false
        btn.textContent = '↻ Refresh'
    }
})

function switchRoom(id) {
    desiredRoomId = id
    if (rooms[id] == undefined) {
        if (!pendingJoins.has(id)) {
            const joinPromise = osu.JoinRoom(id).then((result) => {
                if (result.success && result.data) {
                    const target = ensureRoomInstance(result.data)
                    if (desiredRoomId === id) {
                        showRoom(target)
                        let tab = document.getElementById("tabs").querySelector(`[data-room_id="${id}"]`)
                        tab?.querySelector("#notification")?.classList.add("hidden")
                    }
                }
            }).finally(() => {
                pendingJoins.delete(id)
            })
            pendingJoins.set(id, joinPromise)
        }
    } else {
        showRoom(rooms[id])
        let tab = document.getElementById("tabs").querySelector(`[data-room_id="${id}"]`)
        tab?.querySelector("#notification")?.classList.add("hidden")
    }
}

async function ircStyleUsername(str, targetRoom = room) { // old mode is #14573534 for user id, and username otherwise
    if (str[0] == '#') {
        return parseInt(str.substring(1))
    }
    return (await targetRoom.GetUser(str, true)).id
}

// TODO: double check that these all update the UI (or will call a UI update)
async function cmdRunner(room_id, cmd, ...args) {
    const targetRoom = rooms[room_id] ?? room
    if (!targetRoom) return false
    const needs_resp = ["invite"]
    const map = { 
        "name": () => {return osu.ChangeRoomSettings(room_id, {name: args.join(' ')})},
        "invite": async () => {return osu.InvitePlayer(room_id, await ircStyleUsername(args[0], targetRoom))},
        "lock": () => {return osu.SetLockState(room_id, {locked: true})},
        "unlock": () => {return osu.SetLockState(room_id, {locked: false})},
        "size": () => {
            const size = slotLimitArg(parseInt(args[0]), targetRoom)
            if (size === undefined) return {success: true}
            return osu.ChangeRoomSettings(room_id, {max_participants: size})
        },
        "set": () => {
            let size = args[2] ?? args[1] // scoremode doesn't exist yet bleh
            if (size) {
                size = slotLimitArg(parseInt(size), targetRoom)
                if (size === undefined) return {success: true}
            }
            return osu.ChangeRoomSettings(room_id, {type: args[0] == 0 ? "head_to_head" : "team_versus", max_participants: size})
        },
        "start": () => {return osu.StartMatch(room_id, {countdown: parseInt(args[0])})},
        "abort": () => {return osu.AbortMatch(room_id)},
        "team": async () => {return osu.MoveUser(room_id, {user_id: await ircStyleUsername(args[0], targetRoom), team: args[1]})},
        "move": async () => {return osu.MoveUser(room_id, {user_id: await ircStyleUsername(args[0], targetRoom), slot: parseInt(args[1])-1})},
        "map": () => {
            const parsedRuleset = parseInt(args[1], 10)
            return osu.EditCurrentPlaylistItem(room_id, {
                beatmap_id: parseInt(args[0], 10),
                ruleset_id: Number.isNaN(parsedRuleset) ? 0 : parsedRuleset
            })
        },
        "mods": () => {
            let mods = handleModChange(args, targetRoom.mode);
            console.log(mods.data)
            if (mods.success) return osu.EditCurrentPlaylistItem(room_id, mods.data)
            return mods; // otherwise failed
        },
        "allowed_mods": () => {
            let mods = args[0].split("+")
            // this is TECHNICALLY not up to spec of lazer tournament
            // but god damnit if stable refs cant have their muscle memory what is even the point
            if (mods.length == 1 && args.length >= 2) mods = args
            
            mods = mods.map(x => {return {acronym: x.toUpperCase()}});
            return osu.EditCurrentPlaylistItem(room_id, {allowed_mods: mods});

        }, // CUSTOM COMMAND
        "timer": () => {
            targetRoom.startTimer(parseInt(args[0]));
        },
        "aborttimer": () => { // TODO for this and the button, dont make it erroneously osu.StopMatchCountdown
            osu.StopMatchCountdown(room_id)
            targetRoom.stopTimer()
        },
        "kick": async () => {return osu.KickPlayer(room_id, await ircStyleUsername(args[0], targetRoom))},
        "ban": async () => {return osu.BanUser(room_id, await ircStyleUsername(args[0], targetRoom))},
        "password": () => {return osu.ChangeRoomSettings(room_id, {password: args[0]})},
        "addref": async () => {return osu.AddReferee(room_id, await ircStyleUsername(args[0], targetRoom))}, // technically needs to be tested
        "removeref": async () => {return osu.RemoveReferee(room_id, await ircStyleUsername(args[0], targetRoom))},
        "listrefs": () => {return targetRoom.addSystemMsg("Unimplemented")}, // need custom logic
        "close": async () => {
            const res = await osu.CloseRoom(targetRoom.id)
            if (res.success) {
                removeRoomLocal(targetRoom)
            }
            return res
        },
        "help": () => {
            // TODO: add explainations for subcommands
            return targetRoom.addSystemMsg(Object.keys(map).join(', '))
        },
    }
    if (!map[cmd]) {
        targetRoom.addSystemMsg(`Invalid command: ${cmd}`)
        return false;
    }
    let suc = await map[cmd]()
    if (suc != undefined) {
        let x = suc.success ? "Succeded" : "Failed"
        let err = suc.error ?? ""
        if (needs_resp.includes(cmd) || !suc.success) {
            targetRoom.addSystemMsg(`Command ${cmd} ${x}. ${err}`)
        }
    }
}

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
    // hide settings
    const dropdown = document.getElementById('settings-dropdown')
    const trigger = document.getElementById('settings-trigger')
    if (!dropdown.contains(e.target) && !trigger.contains(e.target)) {
        hideSettingsDropdown()
    }
    // hide playlist modal
    const addPlaylistModal = document.getElementById('add-playlist-modal')
    let modalContent = addPlaylistModal.querySelector(".modal-content")
    const addPlaylistTrigger = document.getElementById('add-playlist-btn')
    if (!modalContent.contains(e.target) && !addPlaylistTrigger.contains(e.target)) {
        addPlaylistModal.classList.remove('visible')
    }
    // edit playlist modal
    const editPlaylistModal = document.getElementById('edit-playlist-modal')
    modalContent = editPlaylistModal.querySelector(".modal-content")
    //const editPlaylistTrigger = document.getElementById('edit-playlist-btn')
    const editPlaylistTriggers = document.querySelectorAll('.edit-playlist-btn')
    if (Object.values(editPlaylistTriggers) && !modalContent.contains(e.target) && !Object.values(editPlaylistTriggers).some((x) => x.contains(e.target))) {
        editPlaylistModal.classList.remove('visible')
    }

    // hide invite player
    const invitePlayerModal = document.getElementById('invite-player-modal')
    modalContent = invitePlayerModal.querySelector(".modal-content")
    const invitePlayerTrigger = document.getElementById('invite-player-btn')
    if (invitePlayerTrigger && !modalContent.contains(e.target) && !invitePlayerTrigger.contains(e.target)) {
        invitePlayerModal.classList.remove('visible')
    }
    // hide invite ref
    const inviteRefModal = document.getElementById('invite-ref-modal')
    modalContent = inviteRefModal.querySelector(".modal-content")
    const inviteRefTrigger = document.getElementById('add-referee')
    if (inviteRefTrigger && !modalContent.contains(e.target) && !inviteRefTrigger.contains(e.target)) {
        inviteRefModal.classList.remove('visible')
    }
})

// ── Helpers ───────────────────────────────────────────────────────────────

// automatically log all incoming events
let objs = Object.entries(window.api.on)
for (const cmd of objs) {
    cmd[1](info => {
        // ok so dont log it first since logEvent deletes room_id off the event so
        // save it before logging because we need it later
        const room_id = info?.room_id
        
        logEvent(cmd[0], info)
        if (cmd[0] === "RefereeInvited") {
            refreshRoomList()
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

function debugMode() { // this is kinda useless now but wtvs
    document.getElementById('room-setup').classList.remove('hidden')
    document.getElementById('refresh-room-list').classlist.remove('hidden')
    const ping = document.getElementById("debug-menu")
    ping.classList.add('visible')
    document.getElementById('navbar-room-controls').classList.add('visible')
    document.getElementById('settings-dropdown').classList.add('visible')
}

// Scores
function formatPP(pp) {
    return typeof pp === 'number' && Number.isFinite(pp) ? `${pp.toFixed(1)} pp` : '-'
}

function addSoloScore(username, score, pp = null) {
    const template = document.getElementById("player-score")
    const clone = template.content.cloneNode(true);
    
    clone.querySelector('.score-player-name').textContent = username
    clone.querySelector('.score-player-score').textContent = Number(score).toLocaleString()
    const ppEl = clone.querySelector('.score-player-pp')
    if (ppEl) ppEl.textContent = formatPP(pp)
    
    document.querySelector(".score-players-solo").appendChild(clone)
}

function addTeamSoloScore(username, score, team, pp = null) {
    const x = team == "red" ? 0 : 1
    const team_div = document.querySelectorAll(".score")[x].querySelector('.score-players')
    const template = document.getElementById("player-score")
    const clone = template.content.cloneNode(true);
    
    clone.querySelector('.score-player-name').textContent = username
    clone.querySelector('.score-player-score').textContent = Number(score).toLocaleString()
    const ppEl = clone.querySelector('.score-player-pp')
    if (ppEl) ppEl.textContent = formatPP(pp)
    team_div.appendChild(clone)
}

function scoreMode(head_to_head) {
    const teams = document.querySelectorAll(".score")
    if (head_to_head) {
        for (const team of teams) {
            team.classList.remove("visible")
        }
    } else {
        for (const team of teams) {
            team.classList.add("visible")
        }
    }
}

function removeAllScores() {
    document.querySelector(".score-players-solo").innerHTML = ""
    const team_div = document.querySelectorAll(".score");
    for (const team of team_div) {
        team.querySelector('.score-players').innerHTML = ""
        team.querySelector('.score-team-total').textContent = ""
    }
}

function renderRoomScores(targetRoom) {
    removeAllScores()
    if (!targetRoom) return
    const saved = targetRoom.last_scores
    if (!saved) {
        scoreMode(targetRoom.type == "head_to_head")
        return
    }
    scoreMode(saved.head_to_head)
    if (saved.head_to_head) {
        for (const entry of saved.solo) {
            addSoloScore(entry.username, entry.score, entry.pp)
        }
    } else {
        for (const entry of saved.red) {
            addTeamSoloScore(entry.username, entry.score, 'red', entry.pp)
        }
        for (const entry of saved.blue) {
            addTeamSoloScore(entry.username, entry.score, 'blue', entry.pp)
        }
        for (const entry of saved.unknown) {
            addSoloScore(`${entry.username} (unknown team)`, entry.score, entry.pp)
        }
        const teams = document.querySelectorAll(".score")
        teams[0].querySelector('.score-team-total').textContent = saved.red_total.toLocaleString()
        teams[1].querySelector('.score-team-total').textContent = saved.blue_total.toLocaleString()
    }
}

async function addScore(room_id, playlist_id, {
    allowRetry = true,
    teamSnapshot: providedTeamSnapshot = null,
    head_to_head: providedHeadToHead = null,
    expectedPlayers: providedExpectedPlayers = null
} = {}) {
    const targetRoom = rooms[room_id]
    if (!targetRoom) return
    targetRoom.last_completed_playlist_id = playlist_id
    const gen = ++targetRoom.score_generation
    const head_to_head = providedHeadToHead ?? (targetRoom.type == "head_to_head")
    let teamSnapshot = providedTeamSnapshot
    if (!teamSnapshot) {
        teamSnapshot = { ...targetRoom.known_teams }
        for (const player of Object.values(targetRoom.players)) {
            teamSnapshot[player.id] = player.team
        }
    }
    const expectedPlayers = providedExpectedPlayers ?? Object.values(targetRoom.players).filter(
        p => p.status === 'playing' || p.status === 'finished_play'
    ).length
    const playlistItem = targetRoom.played_playlist_items?.[playlist_id] ?? targetRoom.playlistItems?.[playlist_id]
    const fallbackBeatmapId = playlistItem?.beatmap_id ?? null
    const fallbackRulesetId = playlistItem?.ruleset_id ?? targetRoom.mode ?? 0

    const res = await window.api.api.GetScores(room_id, playlist_id, fallbackBeatmapId, fallbackRulesetId)
    if (gen !== targetRoom.score_generation) return
    const scores = res?.data
    log.info(`Got scores from room ${room_id} and playlist ${playlist_id}`)
    console.log(scores)
    if (!res?.success || !scores || scores.error != null || !Array.isArray(scores.scores)) {
        logEvent('GetScores', scores ?? res?.error ?? 'Failed to fetch scores', room_id)
        if (allowRetry) {
            setTimeout(() => {
                if (rooms[room_id] === targetRoom && targetRoom.score_generation === gen) {
                    addScore(room_id, playlist_id, {
                        allowRetry: false,
                        teamSnapshot,
                        head_to_head,
                        expectedPlayers
                    })
                }
            }, 2000)
        }
        return;
    }

    const sortedScores = [...scores.scores].sort((a, b) => (b.total_score ?? 0) - (a.total_score ?? 0))
    const solo = []
    const red = []
    const blue = []
    const unknown = []
    let red_total = 0
    let blue_total = 0

    for (const score of sortedScores) {
        const username = score.user?.username ?? String(score.user_id)
        const pp = typeof score.pp === 'number' && Number.isFinite(score.pp) ? score.pp : null
        if (head_to_head) {
            solo.push({ username, score: score.total_score, pp })
        } else {
            const team = teamSnapshot[score.user_id]
            if (team == 'red') {
                red_total += score.total_score
                red.push({ username, score: score.total_score, pp })
            } else if (team == 'blue') {
                blue_total += score.total_score
                blue.push({ username, score: score.total_score, pp })
            } else {
                unknown.push({ username, score: score.total_score, pp })
            }
        }
    }

    targetRoom.last_scores = {
        head_to_head,
        solo,
        red,
        blue,
        unknown,
        red_total,
        blue_total
    }
    if (targetRoom.active) {
        renderRoomScores(targetRoom)
    }

    if (allowRetry && (sortedScores.length === 0 || (expectedPlayers > 0 && sortedScores.length < expectedPlayers))) {
        setTimeout(() => {
            if (rooms[room_id] === targetRoom && targetRoom.score_generation === gen) {
                addScore(room_id, playlist_id, {
                    allowRetry: false,
                    teamSnapshot,
                    head_to_head,
                    expectedPlayers
                })
            }
        }, 2000)
    }
}

function int(id) { return parseInt(document.getElementById(id).value, 10) }
// womp womp f*ck you servermultiplayerroom for your [2, 16]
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
    desiredRoomId = null
    if (room != undefined) {
        room.hideUI();
        room = undefined;
    }
})


// Refresh Room List
document.getElementById('refresh-room-list').addEventListener('click', refreshRoomList)

// tab list
function addTab(room_id) {
    const template = document.getElementById("tab-template")
    const clone = template.content.cloneNode(true);
    clone.firstElementChild.dataset.room_id = room_id
    clone.querySelector(".tab-label").textContent = room_id
    clone.querySelectorAll('*')[0].addEventListener('click', () => {
        switchRoom(room_id)
    })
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
const editPlaylistModal = document.getElementById('edit-playlist-modal');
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
    expandEventsBtn.textContent = expanded ? "Collapse" : "Expand"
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
        const user = (await window.api.api.GetUser(username)).data;
        console.log("wow,", user)
        user_id = user.id
    }
    const result = await osu.InvitePlayer(room.id, user_id)
    if (result.data == null) {
        result.data = user_id
    }
    setResult('invite-player-result', result)
    document.getElementById('popup-invite-username').value = ""
    document.getElementById('popup-invite-userid').value = ""

    // we probably want to invite a lot at once
    // invitePlayerModal.classList.remove('visible')

    
})
const toggleLockBtn = document.getElementById('toggle-lock-btn')
toggleLockBtn.addEventListener('click', async () => {
    const unlocked = toggleLockBtn.textContent == "Unlocked"
    const result = await osu.SetLockState(room.id, {"locked": unlocked});
    console.log(unlocked)
    ///if (result.success) {
    ///    toggleLockBtn.textContent = (!unlocked) ? "Unlocked" : "Locked";
    ///}
})

document.getElementById('popup-invite-username').addEventListener('keydown', (event) => { // clicks when press enter
    if (event.key === 'Enter') {
        document.getElementById('invite-player-confirm').click()
    }
})
document.getElementById('popup-invite-userid').addEventListener('keydown', (event) => { // clicks when press enter
    if (event.key === 'Enter') {
        document.getElementById('invite-player-confirm').click()
    }
})


const inviteRefModal = document.getElementById('invite-ref-modal')

document.getElementById('add-referee').addEventListener('click', () => {
    inviteRefModal.classList.add('visible')
})
document.getElementById('invite-ref-cancel').addEventListener('click', () => {
    inviteRefModal.classList.remove('visible')
})

document.getElementById('invite-ref-confirm').addEventListener('click', async () => {
    const username = str('ref-invite-username')
    let user_id = int('ref-invite-userid')
    if (username) {
        const user = (await window.api.api.GetUser(username)).data;
        user_id = user.id
    }
    const result = await osu.AddReferee(room.id, user_id)
    //console.log(result)
    setResult('invite-ref-result', result)

    inviteRefModal.classList.remove('visible')
})


// ── Connection status ──────────────────────────────────────────────────────
const statusDot = document.getElementById('status-dot')
const statusText = document.getElementById('status-text')
let rejoiningRooms = false

async function rejoinOpenRooms() {
    if (rejoiningRooms) return
    const openIds = Object.keys(rooms)
    if (openIds.length === 0) return
    rejoiningRooms = true
    try {
        for (const rawId of openIds) {
            const id = Number(rawId)
            const target = rooms[id]
            if (!target) continue
            const result = await osu.JoinRoom(id)
            if (!rooms[id]) continue
            if (result.success && result.data) {
                rooms[id].syncFromJoinResponse(result.data)
            } else {
                rooms[id].addSystemMsg(`Failed to rejoin room after reconnect: ${result.error ?? 'Unknown error'}`)
                showToast(`Room ${id} failed to rejoin`)
            }
        }
    } finally {
        rejoiningRooms = false
    }
}

async function updateStatus(reconnected = false) {
    const status = await window.api.GetConnectionStatus()
    let is_connected = status.data ? status.data.connected : false
    const justConnected = is_connected && !connected
    connected = is_connected;
    statusDot.classList.toggle('connected', connected)
    statusText.textContent = connected ? 'Connected' : 'Disconnected'
    if (justConnected || (is_connected && reconnected)) {
        console.log(is_connected, connected, status)
        if (!manualRefreshing) {
            refreshRoomList()
            if (reconnected || (justConnected && Object.keys(rooms).length > 0)) {
                await rejoinOpenRooms()
            }
        }
    }
}
updateStatus()
setInterval(() => updateStatus(false), 5000)

// ── Room Setup ─────────────────────────────────────────────────────────────
document.getElementById('make-room-btn').addEventListener('click', async () => {
    let max_participants = 0
    if (!isUnlimited('make-room-unlimited')) {
        max_participants = int('make-room-max-participants')
        const err = slotsError(max_participants)
        showSlotsError('make-room-slots-error', err)
        if (err) return
    }
    const result = await osu.MakeRoom({
        ruleset_id: int('make-ruleset-id'),
        beatmap_id: int('make-beatmap-id'),
        name: str('make-room-name'),
        max_participants: max_participants
    })
    if (result.success && result.data) {
        activateNewRoom(result.data)
        refreshRoomList()
    }
})

document.getElementById('join-room-btn').addEventListener('click', async () => {
    const roomId = int('join-room-id')
    const result = await osu.JoinRoom(roomId)
    if (result.success) {
        activateNewRoom(result.data)
        refreshRoomList()
    }
})

// ── Room Settings (navbar dropdown) ───────────────────────────────────────
document.getElementById('change-settings-btn').addEventListener('click', async () => {
    const settings = {}
    const name = str('settings-name')
    const password = str('settings-password')
    settings.type = document.getElementsByName("match_type")[0].checked ? "head_to_head" : "team_versus";
    settings.queue_mode = Array.from(document.getElementsByName("queue_mode")).findIndex(cb => cb.checked)
    // unlimited sends 0, a filled box sends that size, an empty box sends
    // nothing at all so the room keeps the limit it already has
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

const timer_times = [120, 90, 60]
const start_times = [10, 5, 0]
for (let t of timer_times) {
    document.getElementById(`timer-${t}`).addEventListener('click', async () => {
        room.startTimer(t);
    })
}

for (let t of start_times) {
    document.getElementById(`start-${t}`).addEventListener('click', async () => {
        await osu.StartMatch(room.id, {
            'countdown': t
        })
    })
}

document.getElementById('stop-countdown-btn').addEventListener('click', async () => {
    room.stopTimer();
})

document.getElementById('abort-match-btn').addEventListener('click', async () => {
    console.log(room.status)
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
        'Close Room',
        'Are you sure you want to permanently close room ' + target.id + '? This cannot be undone.'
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
    if (commandHandler(text)) {
        input.value = ''
        return;
    }
    const targetRoom = room
    if (targetRoom?.chat_channel_id) {
        const res = await window.api.api.SendMessage(targetRoom.chat_channel_id, text)
        if (res?.success && !res.data?.error) {
            if (room === targetRoom && input.value.trim() === text) input.value = ''
        } else {
            const err = res?.error ?? res?.data?.error ?? 'Unknown error'
            targetRoom.addSystemMsg(`Failed to send message: ${err}`)
        }
    } else {
        console.log("not sending msg")
    }
})

document.getElementById('chat-input').addEventListener('keydown', (event) => { // clicks when press enter
    if (event.key === 'Enter') {
        document.getElementById('chat-send-btn').click()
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
        "/roll": (max) => {
            osu.Roll(room.id, {max: parseInt(max)})
            console.log(room.id)
        },
        "/savelog": () => {
            window.api.api.SaveDialog(
                "Save Chat Logs",
                `apl_ref mp_${room.id}.txt`,
                room.msg_history.map(
                    x => `[${x.timestamp}] ${x.type == "chat" ? x.data[1] : "System"}: ${x.type == "chat" ? x.data[0] : x.data}`
                ).join('\n')
            )
        },
        "!mp": (args) => {
            cmdRunner(room.id, args.shift(), ...args)
        }
    }
    commands["!roll"] = commands["/roll"] // same as bancho
    let cmd = message.trim().split(' ')
    if (commands[cmd[0]] != undefined) {
        commands[cmd.shift()](cmd);
        return true;
    }
    return false;
}

// ── Event listeners ────────────────────────────────────────────────────────
window.api.on.MatchCompleted(info => {
    if (info?.room_id == null) return
    addScore(info.room_id, info.playlist_item_id)
})

window.api.api.onChatMessage(async buffer => {
    // need this for debugging because i suspect the problems are caused *before* making a room
    log.info("Chat Event:" + buffer)
    if (Object.keys(rooms).length === 0) return;
    const data = JSON.parse(buffer)
    if (data.event != "chat.message.new") {
        log.info("Not message:" + JSON.stringify(data))
        return;
    };
    const messages = data.data.messages
    for (const msg of messages) {
        let r = Object.values(rooms).find(x => x.chat_channel_id == msg.channel_id)
        if (r != undefined) {
            console.log(msg.sender_id, msg.content)
            let user = (await r.GetUser(msg.sender_id)).user
            r.addChatMsg(msg.content, user.username, user.avatar_url, msg.timestamp, msg.message_id)
        }
    }
})

window.api.onConnectionUpdate(payload => {
    const isReconnected = typeof payload === 'object' && payload !== null ? Boolean(payload.reconnected) : false
    updateStatus(isReconnected)
})

// just for personal use of testing
window.osu = osu
window.debugMode = () => debugMode()
window.ircStyleUsername = (str) => {return ircStyleUsername(str)}
window.MODS = () => {return MODS};
window.room = () => {return room}
window.rooms = () => {return rooms}
window.switchRoom = (id) => {switchRoom(id)}
window.addTab = (id) => {addTab(id)}
window.log = log
window.sendNotification = (room, type) => {room.sendNotification(room, type)}
