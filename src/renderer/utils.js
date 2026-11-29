const log = {}
const modes = ['debug', 'info', 'warn', 'error']
modes.forEach(x => log[x] = (text) => {
    window.api.api.Log(x, text)
    console.log(x + ":", text)
})

export function idFromUsername(username, arr, refs) {
    arr = Object.assign({}, arr, refs)
    let user = Object.keys(arr).find(key => arr[key].user.username == username)
    if (user != undefined) {
        return user;
    } else {
        return null;
    }
}

export async function GetBeatmap(beatmap_id) {
    if (window.beatmaps[beatmap_id]) return window.beatmaps[beatmap_id]
    let map = await window.api.api.GetBeatmap(beatmap_id)
    console.log("grabbing beatmap data")
    window.beatmaps[beatmap_id] = map.data
    return map.data
}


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
    const entry = document.createElement('div')
    entry.className = 'event-entry'
    const time = document.createElement('div');
    time.textContent = name + ': [' + new Date().toLocaleTimeString() + ']'
    if (isRes) {
        time.textContent += data.success ? " Succeeded" : " Failed"
        data = data.success ? data.data : data.error
    } else {
        if (data && typeof data === 'object' && !keep_room_id.includes(name)) {
            data = { ...data }
            delete data.room_id // avoid mutating shared event payload
        }
    }
    const logData = document.createElement('div');
    if (data == null) {data = ''}
    if (typeof data == 'string') {
        logData.textContent = data
    } else {
        for(const [key, value] of Object.entries(data)) {
            const x = document.createElement('div');
            x.textContent = key + ": " + (typeof value == 'string' ? value : JSON.stringify(value, null, ' '))
            logData.append(x)
        }
    }
    entry.append(time)
    entry.append(logData)
    if (!ignore_event.includes(name)) {
        const bucketKey = roomId ?? null;
        let bucket = eventBuckets.get(bucketKey);
        if (!bucket) {
            bucket = [];
            eventBuckets.set(bucketKey, bucket);
        }
        bucket.unshift({ seq: ++eventSeq, roomId: bucketKey, entry });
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

export function showToast(message, duration = 3000) {
    const toast = document.getElementById('toast')
    toast.textContent = message
    toast.classList.remove('hidden')
    setTimeout(() => toast.classList.add('hidden'), duration)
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

export async function refreshRoomList() {
    const rooms_data = await osu.ListRooms()
    let room_ids = rooms_data.data.room_ids
    document.getElementById("tabs").innerHTML = ""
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
