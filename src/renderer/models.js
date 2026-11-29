import { idFromUsername, osu, GetBeatmap, MODS, confirmUI, setUnlimited, refreshRoomList, setActiveEventRoom } from './utils.js'
import { formatModForInput } from './modHandler.js'

function hideRoomActions() {
    document.getElementById('room-actions').classList.add('hidden')
    document.getElementById('room-badge').classList.remove('visible')
    document.getElementById('navbar-room-controls').classList.remove('visible')

    document.getElementById('add-referee').classList.remove('visible')
    document.getElementById('room-name').textContent = "APL Ref Client"
}

export class User {
    constructor(id, user, team, mods, style, status) {
        this.id = id; // user id
        this.user = user // user json from api
        this.team = team // team: "red", "blue", "none"
        this.mods = mods; // array of Mods (mod acronym, settings)
        this.style = style; // idek man it's freestyle
        this.status = status // spectating or idle or playing or whatever
    }
}

export class Room {
    // stores all information about a room
    constructor(resp, { autoShow = true } = {}) { // RoomJoinedResponse data 
        this.queue = null
        this.active = autoShow // if it's currently showing itself
        this.id = resp.room_id 
        this.chat_channel_id = resp.chat_channel_id
        this.msg_history = []
        this.fetchChannelMessages(true)
        this.name = resp.name
        this.password = resp.password
        // bumped on every updateUI so async renders can tell whether the DOM
        // they started drawing into is still the current one
        this.ui_generation = 0
        this.playlistItems = {}
        this.played_playlist_items = {}
        this.last_completed_playlist_id = null
        let latestPlayed = null
        for (const item of resp.playlist) {
            if (item.was_played) {
                this.played_playlist_items[item.id] = item
                const prevTime = Date.parse(latestPlayed?.played_at) || 0
                const curTime = Date.parse(item.played_at) || 0
                if (
                    !latestPlayed ||
                    (curTime > 0 && curTime >= prevTime) ||
                    (curTime === 0 && prevTime === 0 && item.id > latestPlayed.id)
                ) {
                    latestPlayed = item
                }
            } else {
                this.playlistItems[item.id] = item
            }
        }
        if (latestPlayed) this.last_completed_playlist_id = latestPlayed.id
        this.mode = this.updateMode()
        this.players = {}
        this.refs = {}
        this.known_teams = {}
        this.last_scores = null
        this.score_generation = 0
        // thank you spaceman 
        // now it's beautiful
        this.max_participants = resp.max_participants || null
        // seed the slot list up front: GetUser calls below are async, and
        // updateUI runs before they resolve. null slots to render
        // an empty player list until every user request comes back.
        this.player_slots = resp.state.slots ?? resp.players.map(p => p.user_id)

        for (const ref of resp.referees) {
            this.GetUser(ref.user_id).then(() => {
                this.updateUI()
                //this.refs[ref.user_id] = u
            })
        }
        for (const p of resp.players) {
            this.known_teams[p.user_id] = p.team ?? "none"
            this.GetUser(p.user_id, true).then(() => {
                this.players[p.user_id].team = p.team ?? "none" // this is also set somewhere else but whatever
                this.players[p.user_id].mods = p.mods
                this.players[p.user_id].status = p.status
                this.players[p.user_id].style = p.style
                this.players[p.user_id].mods = p.mods
                // TODO: maybe there's a cleaner way to do this?
                // since it gets the stuff too slowly so yeah
                this.updateUI()
            })
        }
        this.type = resp.state.type ?? "head_to_head"
        this.queue_mode = resp.queue_mode ?? "host_only" // why do these all have defaults?
        this.locked = resp.state.locked ?? false

        // "playing", "idle", etc
        this.status = resp.players.some(p => p.status === "playing") ? "Playing" : "Idle"
        // i really need to think of a better way to do this
        this.editing_playlist_item = 0;
        if (autoShow) this.showRoomActions()

        this.timer_countdown_id = null
        
    }
    fetchChannelMessages(scrollToBottom = true) {
        if (!this.chat_channel_id) return
        window.api.api.GetChannelMessages(this.chat_channel_id).then(x => {
            console.log(x)
            if (!x?.success || !Array.isArray(x.data)) return
            const existingIds = new Set(this.msg_history.map(m => m.id).filter(id => id != null))
            const fetched = []
            for (let msg of x.data) {
                if (msg.message_id != null && existingIds.has(msg.message_id)) continue
                fetched.push({
                    id: msg.message_id ?? null,
                    type: "chat",
                    data: [msg.content, msg.sender.username, msg.sender.avatar_url, msg.timestamp],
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
    syncFromJoinResponse(resp) {
        this.chat_channel_id = resp.chat_channel_id ?? this.chat_channel_id
        this.name = resp.name
        this.password = resp.password
        this.playlistItems = {}
        const hadCompletedId = this.last_completed_playlist_id != null
        let fallbackLatestPlayed = null
        for (const item of resp.playlist) {
            if (item.was_played) {
                this.played_playlist_items[item.id] = item
                if (!hadCompletedId) {
                    const prevTime = Date.parse(fallbackLatestPlayed?.played_at) || 0
                    const curTime = Date.parse(item.played_at) || 0
                    if (
                        !fallbackLatestPlayed ||
                        (curTime > 0 && curTime >= prevTime) ||
                        (curTime === 0 && prevTime === 0 && item.id > fallbackLatestPlayed.id)
                    ) {
                        fallbackLatestPlayed = item
                    }
                }
            } else {
                this.playlistItems[item.id] = item
            }
        }
        if (!hadCompletedId && fallbackLatestPlayed) {
            this.last_completed_playlist_id = fallbackLatestPlayed.id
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
        const activeRefIds = new Set(resp.referees.map(r => r.user_id))
        for (const rid of Object.keys(this.refs)) {
            if (!activeRefIds.has(Number(rid))) delete this.refs[rid]
        }

        const anyPlaying = resp.players.some(p => p.status === "playing")
        if (anyPlaying) {
            this.status = "Playing"
        } else if (this.status === "Playing") {
            this.status = "Idle"
        }

        for (const ref of resp.referees) {
            this.GetUser(ref.user_id).then(() => {
                if (this.active) this.updateUI()
            })
        }
        for (const p of resp.players) {
            this.known_teams[p.user_id] = p.team ?? "none"
            this.GetUser(p.user_id, true).then(() => {
                if (!this.players[p.user_id]) return
                this.players[p.user_id].team = p.team ?? "none"
                this.players[p.user_id].mods = p.mods
                this.players[p.user_id].status = p.status
                this.players[p.user_id].style = p.style
                if (this.active) this.updateUI()
            })
        }

        this.fetchChannelMessages(false)
        if (this.active) this.updateUI()
    }
    updateMode() {
        // the '?? 0' bound after the property access, so a missing order==0 item
        // threw instead of falling back. that happens whenever the current item was
        // just played or the playlist is momentarily empty between events.
        this.mode = Object.values(this.playlistItems).find(x => x.order == 0)?.ruleset_id ?? 0
        return this.mode
    }
    async GetUser(user_id, normal) {
        normal = normal ?? false
        user_id = idFromUsername(user_id, this.players, this.refs) ?? user_id
        let user = this.players[user_id] ?? this.refs[user_id]
        if (user != undefined) {
            // presence handlers just miss refs all the time so cache refs in players and refs 
            if (normal) this.players[user_id] = user
            return user
        } else {
            console.log("grabbing new player!!", user_id, normal)
            user = (await window.api.api.GetUser(user_id)).data
            let ret = new User(user.id, user, "none", [], null, normal ? null : "referee")
            if (normal) this.players[user.id] = ret
            if (!normal) this.refs[user.id] = ret
            console.log(ret)
            return ret
        }
    }

    showRoomActions() {
        document.getElementById('room-actions').classList.remove('hidden')
        document.getElementById('room-badge').classList.add('visible')
        document.getElementById('navbar-room-controls').classList.add('visible')

        document.getElementById('add-referee').classList.add('visible')
        document.getElementById('room-name').textContent = this.name
    }

    // UI Helpers and stuff
    #addPlayer(user_id, player_status, name, team, is_ref) {
        // "idle", "ready", "playing", "finished_play", "spectating"
        if (is_ref) team = "none"
        const team_class = "team-" + team.toLowerCase() // only red and blue or none
        const template = document.getElementById("player-item")
        const clone = template.content.cloneNode(true);
        clone.querySelector(".player-status").textContent = player_status
        clone.querySelector(".player-name").textContent = name
        const teamSpan = clone.querySelector(".player-team")
        teamSpan.classList.add(team_class)
        clone.getElementById("player-mods").textContent = "N/A"
        if (!is_ref) teamSpan.addEventListener("click", async () => {
            if(this.players[user_id].team == "none") return;
            // hi if this is causing problems just comment it
            // it stops it from erroring of changing team when it's head-to-head
            const result = await osu.MoveUser(this.id, {
                user_id,
                team: this.players[user_id].team == "red" ? "blue" : "red"
            })
            console.log(result)
        })
        teamSpan.style.cursor = 'pointer';

        clone.querySelector(".player-item").dataset.user_id =user_id
        
        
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

        // grab the node before appending: 'clone' empties out once appended 
        // and looking the node up globally after the await runs
        // with another updateUI that already wiped and rebuilt the list.
        // playlist item ids dont change on edit, so old and new nodes share
        // the same class and querySelector would return the stale one.
        const item_el = clone.querySelector(".playlist-item")
        const title_el = item_el.querySelector('.playlist-item-id')
        document.getElementById("playlist-items").appendChild(clone)

        const gen = this.ui_generation
        const beatmap = await GetBeatmap(beatmap_id)
        // a newer updateUI() ran while we were waiting; this node is orphaned
        if (gen !== this.ui_generation || !item_el.isConnected) return
        title_el.textContent = beatmap.beatmapset.title + ` [${beatmap.version}]`
    }
    #addModSettingUI(mod_list, mod, mod_template) {
        this.updateMode()
        let empty = true
        const mod_clone = mod_template.content.cloneNode(true);
        const settings_div = mod_clone.querySelector(".mod-item")
        let mod_name = settings_div.querySelector(".mod-item-name")
        let mod_settings = settings_div.querySelector(".mod-item-settings")
        const mod_info = MODS[this.mode].Mods.find(x => x.Acronym == mod.acronym)
        // settings is in the form of {option: number|string|boolean} im pretty sure
        let settings_text = []
        for (const setting of Object.entries(mod.settings)) {
            // MODS()[0].Mods.find(x => x.Acronym == "DA").Settings.find(x => x.Name == "circle_size").Label
            let label = mod_info.Settings.find(x => x.Name == setting[0]).Label;
            settings_text.push(`${label}:${setting[1]}`)
        }
        settings_text = settings_text.join(", ")
        const undefault_settings = mod.settings != null && Object.entries(mod.settings).length != 0
        if (undefault_settings) {
            empty = false
            
            mod_name.textContent = mod_info.Name
            mod_settings.textContent = settings_text
        }
        if (undefault_settings) mod_list.appendChild(mod_clone)
        return {empty, undefault_settings}
    }
    async #addVerboseMods(user_id, mods) {
        const gen = this.ui_generation
        let user = await this.GetUser(user_id, true)
        // GetUser can hit the api; return if room was switched or UI was rebuilt while we waited
        if (!this.active || gen !== this.ui_generation) return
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
            if (undefault_settings) user_div.textContent = user != undefined ? user.user.username : user_id
        }
        if (empty) {
            if (cur != null) cur.remove() // delete it if previously modded
            return;
        }
        mod_div.dataset.user_id = user_id
        if (cur == null) verboseMods.appendChild(clone)
    }
    startTimer(seconds) {
        clearInterval(this.timer_countdown_id);
        const informTimes = [30, 15, 10, 5]
        window.api.api.SendMessage(this.chat_channel_id, `Started a countdown for ${seconds} seconds`)
        let elapsed = 0
        this.timer_countdown_id = setInterval(() => {
            //console.log(elapsed, seconds)
            if (elapsed >= seconds) {
                clearInterval(this.timer_countdown_id)
                window.api.api.SendMessage(this.chat_channel_id, "The countdown has ended.")
                this.timer_countdown_id = null
                return;
            }
            if (informTimes.includes(seconds - elapsed) || (seconds - elapsed) % 60 == 0) {
                let msg = "The countdown has "
                msg += (seconds-elapsed) >= 60 ? `${Math.floor((seconds - elapsed) / 60)} minutes ` : ""
                msg += (seconds - elapsed) % 60 != 0 ? `${(seconds - elapsed) % 60} seconds remaining.` : "remaining."
                window.api.api.SendMessage(this.chat_channel_id, msg)
            }
            elapsed += 1;
        }, 1000)
        return this.timer_countdown_id;
    }
    stopTimer(silent = false) {
        if (this.timer_countdown_id != null) {
            clearInterval(this.timer_countdown_id);
            if (!silent) this.addSystemMsg("Timer countdown aborted.");
            this.timer_countdown_id = null;
        }
    }
    #createMessageNode(entry) {
        if (entry.type == "chat") {
            const [msg, username, pfp, rawTimestamp] = entry.data
            const timestamp = new Date(rawTimestamp).toLocaleTimeString()
            const template = document.getElementById("chat-message")
            const clone = template.content.cloneNode(true)

            clone.querySelector('.chat-avatar').src = pfp
            clone.querySelector('.chat-username').textContent = username
            clone.querySelector('.chat-message').textContent = msg
            clone.querySelector('.chat-timestamp').textContent = timestamp
            return clone
        }
        const template = document.getElementById("sys-message")
        const clone = template.content.cloneNode(true)
        clone.querySelector('.sys-message').textContent = Array.isArray(entry.data) ? entry.data.join(' ') : entry.data
        return clone
    }
    appendMessage(entry) {
        if (entry.id != null && this.msg_history.some(m => m.id === entry.id)) return
        this.msg_history.push(entry)
        if (!this.active) return

        const chatbox = document.getElementById("chat-messages")
        const wasAtBottom = chatbox.scrollHeight - chatbox.scrollTop - chatbox.clientHeight < 50
        document.getElementById("no-messages")?.remove()
        chatbox.appendChild(this.#createMessageNode(entry))

        if (wasAtBottom) {
            chatbox.scrollTop = chatbox.scrollHeight
        }
    }
    renderChat(scrollToBottom = true) {
        if (!this.active) return
        const chatbox = document.getElementById("chat-messages")
        const wasAtBottom = scrollToBottom || (chatbox.scrollHeight - chatbox.scrollTop - chatbox.clientHeight < 50)
        const prevScrollTop = chatbox.scrollTop

        if (this.msg_history.length === 0) {
            chatbox.innerHTML = '<div id="no-messages" class="text-gray-500 dark:text-gray-400 text-sm italic">No messages yet...</div>'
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
        this.appendMessage({id: null, type: "system", data: [msg], timestamp: new Date().toISOString()})
    }
    addChatMsg(msg, username, pfp, timestamp, messageId = null) {
        this.appendMessage({id: messageId, type: "chat", data: [msg, username, pfp, timestamp], timestamp})
    }
    sendNotification(type) { // type unused for now, all the same
        let tab = document.getElementById("tabs").querySelector(`[data-room_id="${this.id}"]`)
        //if (!this.active) {
        const effect = new Audio("sfx/osu-notification.wav")
        effect.play();
        tab?.querySelector("#notification")?.classList.remove("hidden")
    }
    syncSettingsForm() {
        document.getElementById('settings-name').value = this.name ?? ''
        document.getElementById('settings-password').value = this.password ?? ''
        // unlimited shows as a blank field rather than the string "null"
        document.getElementById('settings-maximum-participants').value = this.max_participants ?? ''
        setUnlimited('settings-unlimited', 'settings-maximum-participants', 'settings-slots-error', this.max_participants == null)
        document.getElementsByName("match_type")[0].checked = this.type == "head_to_head"
        document.getElementsByName("match_type")[1].checked = this.type != "head_to_head"
        const queue_modes = ["host_only", "all_players", "all_players_round_robin"];
        for (let [i, queue_checkbox] of document.getElementsByName("queue_mode").entries()) {
            queue_checkbox.checked = this.queue_mode == queue_modes[i];
        }
    }
    updateUI() {
        if (!this.active) return
        // Players
        console.log("Updating UI")
        // invalidates any async render still on the way from a previous call
        this.ui_generation++
        document.getElementById("player-list").innerHTML = ''
        document.getElementById("mods-verbose-container").innerHTML = ''
        for (const pid of this.player_slots) { // ordered properly
            const player = this.players[pid] ?? this.refs[pid]
            if (!pid || !player) { // empty slot
                const template = document.getElementById("empty-slot")
                const clone = template.content.cloneNode(true);
                document.getElementById("player-list").appendChild(clone)
            } else {
                this.#addPlayer(player.id, player.status, player.user.username, player.team)
                const playerDiv = document.querySelector(`[data-user_id="${player.id}"]`)
                let mod_str = player.mods.map(item => item.acronym).join(" ")
                playerDiv.querySelector(".player-mods").textContent = mod_str ? mod_str : "N/A"
                this.#addVerboseMods(player.id, player.mods)
            }
        }

        // Room Settings
        document.getElementById('room-name').textContent = this.name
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
        if (cur != undefined) { // only happens during inbetween but
            for (const mod of cur.required_mods) {
                this.#addModSettingUI(mod_list, mod, mod_template)
            }
        }
        // Match State
        document.getElementById('toggle-lock-btn').textContent = this.locked ? "Locked" : "Unlocked"

        // Playlist Items
        document.getElementById("playlist-items").innerHTML = ""
        for (const playlist_item of Object.values(this.playlistItems)) {
            this.#addPlaylistItem(playlist_item.id, playlist_item.ruleset_id, playlist_item.beatmap_id, playlist_item.required_mods, playlist_item.allowed_mods, playlist_item.freestyle)
        }

        // Match Status
        document.getElementById('cur-match-status').textContent = this.status

        // Match Control
        if (this.status == "Playing") {
            document.getElementById("abort-match-btn").textContent = "Abort Match";
        } else {
            document.getElementById("abort-match-btn").textContent = "Cancel Start";
        }
    }
    hideUI() {
        this.active = false
        document.getElementById("playlist-items").innerHTML = ""
        const req_mods_div = document.getElementById('req-verbose-mods')
        req_mods_div.querySelector(".mods-list").innerHTML = ""
        document.getElementById("mods-verbose-container").innerHTML = ""
        document.getElementById("player-list").innerHTML = ''
        hideRoomActions()
        document.getElementById('room-setup').classList.remove('hidden')

        document.getElementById("chat-messages").innerHTML = '<div id="no-messages" class="text-gray-500 dark:text-gray-400 text-sm italic">No messages yet...</div>'
        setActiveEventRoom(null)
        refreshRoomList()
    }
    close() {
        this.stopTimer(true)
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

    async #queueLoop() { // TODO maybe add a flag for if we want to update UI
        this.processing = true;
        try {
            await this.#drain()
        } finally {
            // must always clear. if this stays always true, the queue never restarts
            // and every later event is silently dropped while the UI stays frozen
            this.processing = false;
        }
    }

    async #drain() {
        while (this.arr.length > 0) {
            const ev = this.arr.shift()
            const data = ev.data
            try {
                switch (ev.name) {
                case "UserJoined": {
                    const user = await this.room.GetUser(data.user_id, true)
                    console.log(user.user.username, "has joined!!")
                    //addPlayer(info.user_id, "idle", user.user.username, "none")
                    // use what GetUser gave you, why read dict if all data is right here...
                    // andalso  status doubles as the role marker, so don't kill a ref
                    if (user.status != "referee") {
                        user.status = "idle"
                        user.team = "none"
                    }
                    // only track slots when the room is unlimited; 
                    // a sized room gets its slot array from MatchStateChanged
                    if (this.room.max_participants == null) this.room.player_slots.push(data.user_id)
                } break;
                case "UserLeft": {
                    // fix on my stupid attempt
                    delete this.room.players[data.user_id]
                    if (this.room.max_participants == null) this.room.player_slots = this.room.player_slots.filter(x => x != data.user_id)
                } break;
                case "UserKicked": {
                    if (data.kicked_user_id == window.me?.id) {
                        this.arr.length = 0
                        const wasActive = this.room.active
                        this.room.stopTimer(true)
                        this.onSelfKicked?.(this.room.id, wasActive)
                        if (wasActive) this.room.hideUI()
                        return
                    }
                    delete this.room.players[data.kicked_user_id]
                    if (this.room.max_participants == null) this.room.player_slots = this.room.player_slots.filter(x => x != data.kicked_user_id)
                } break;
                case "RefereeAdded": {
                    // privilege, not presence: they may not have joined yet.
                    // without this they get fetched cold by UserJoined as a
                    // normal player and render as "idle" instead of "referee"
                    const user = await this.room.GetUser(data.user_id)
                    user.status = "referee"
                } break;
                case "RefereeRemoved": {
                    delete this.room.refs[data.user_id]
                } break;
                case "UserBanned": {
                    delete this.room.players[data.user_id]
                    delete this.room.refs[data.user_id]
                    if (this.room.max_participants == null) this.room.player_slots = this.room.player_slots.filter(x => x != data.user_id)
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
                    // server reports unlimited as null or 0 depending on
                    // how the room was set up; normalize both to null
                    this.room.max_participants = data.max_participants || null
                    // drop to unlimited: hide the padded empty slots away.
                    // growing or shrinking a sized room is left to MatchStateChanged,
                    // which the server always sends alongside this.
                    if (this.room.max_participants == null) this.room.player_slots = this.room.player_slots.filter(x => x != null)
                } break;
                case "MatchStateChanged": {
                    this.room.locked = data.state.locked;
                    this.room.type = data.state.type
                    // if settings box still show stale count after resizing the room
                    if (data.state.slots) {
                        this.room.player_slots = data.state.slots
                        this.room.max_participants = data.state.slots.length
                    }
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
                    if (Object.values(this.room.players).every(p => p.status == "ready" || p.status == "referee" || p.status == "spectating")) {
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
                // yeah i continue to question your sanity
                // if you need this for your tournament

                // decordy_: bruh if someone makes cross-mode tournament,
                // that would be f*cking sick ngl
                } break;
                case "UserTeamChanged": {
                    this.room.known_teams[data.user_id] = data.team
                    if (this.room.players[data.user_id] == undefined) break;
                    this.room.players[data.user_id].team = data.team
                } break;
                case "CountdownStarted":
                    this.room.stopTimer();
                    break;
                case "CountdownStopped":
                    break;
                case "MatchStarted": {
                    this.room.status = "Playing"
                    for (const player of Object.values(this.room.players)) {
                        this.room.known_teams[player.id] = player.team
                    }
                } break;
                case "MatchAborted": {
                    this.room.status = "Aborted"
                    this.room.sendNotification("aborted")
                } break;
                case "MatchCompleted": {
                    this.room.status = "Idle"
                    this.room.sendNotification("completed")
                } break;
                case "RollCompleted": {
                    let user = await this.room.GetUser(data.user_id)
                    this.room.addSystemMsg(`${user.user.username} rolled ${data.result}/${data.max}`)
                } break;
                }
                this.room.updateMode()
                if (this.room.active) this.room.updateUI()
            } catch (err) {
                // one bad event shouldnt stop the rest of the queue from moving; just log it
                console.error(`Failed to handle ${ev.name}:`, err)
            }
        }
    }
}
