const { contextBridge, ipcRenderer } = require('electron')

// Collect synchronous roster lookups before crossing the IPC boundary.
let queued = new Map()
async function flushProfiles() {
    const batch = queued
    queued = new Map()
    let result
    try {
        result = await ipcRenderer.invoke('GetUsers', [...batch.keys()])
    } catch {
        result = { success: false, error: 'Profile request failed' }
    }
    for (const [id, entry] of batch) {
        const user = result?.success && result.data?.[id]
        entry.resolve(user ? { success: true, data: user } :
            { success: false, error: result?.error ?? 'Profile unavailable' })
    }
}

function getUser(value) {
    if (typeof value === 'string') return ipcRenderer.invoke('GetUser', value)
    if (!queued.size) queueMicrotask(flushProfiles)
    if (!queued.has(value)) queued.set(value, Promise.withResolvers())
    return queued.get(value).promise
}

ipcRenderer.invoke('get-api-data').then(API_DATA => {
    const COMMANDS = API_DATA[0];
    const EVENTS = API_DATA[1];
    const VERSION = API_DATA[2];
    
    const api = {}
    for (const cmd of COMMANDS) {
        api[cmd] = (...args) => ipcRenderer.invoke(cmd, ...args);
    }
    const on = {}
    for (const ev of EVENTS) {
        on[ev] = (callback) => {
            ipcRenderer.on(ev, (event, info) => callback(info))
        }
    }
    contextBridge.exposeInMainWorld('api', {
        send: api,
    
        GetConnectionStatus: () => ipcRenderer.invoke('GetConnectionStatus'),
        onConnectionUpdate: (callback) => {
            ipcRenderer.on('connection-update', (event, is_connected) => callback(is_connected))
        },
        api: { // calls to the osu api the normal way
            onChatMessage :(callback) => {
                ipcRenderer.on('chat-event', (event, buffer) => callback(buffer))
            },
            GetUser: getUser,
            GetSelf: () => ipcRenderer.invoke('GetSelf'),
            SendMessage: (channel_id, message) => ipcRenderer.invoke('SendMessage', channel_id, message),
            GetChannelMessages: (channel_id) => ipcRenderer.invoke('GetChannelMessages', channel_id),
            GetBeatmap: (beatmap_id) => ipcRenderer.invoke('GetBeatmap', beatmap_id),
            GetScores: (room_id, playlist_id) => ipcRenderer.invoke('GetScores', room_id, playlist_id),
            CalculateScoresPP: (scores, beatmap_id, ruleset_id) => ipcRenderer.invoke('CalculateScoresPP', scores, beatmap_id, ruleset_id),
            Log: (type, text) => ipcRenderer.invoke('Log', type, text),
            SaveDialog: (title, filename, data) => ipcRenderer.invoke('SaveDialog', title, filename, data),
        },
        windows: {
            DetachRoom: (roomId, snapshot, bounds) => ipcRenderer.invoke('DetachRoom', roomId, snapshot, bounds),
            ConsumeDetachedSnapshot: (roomId) => ipcRenderer.invoke('ConsumeDetachedSnapshot', roomId),
            DockRoom: (roomId, snapshot) => ipcRenderer.invoke('DockRoom', roomId, snapshot),
            FocusDetachedRoom: (roomId) => ipcRenderer.invoke('FocusDetachedRoom', roomId),
            CloseDetachedWindow: (roomId) => ipcRenderer.invoke('CloseDetachedWindow', roomId),
            GetDetachedRooms: () => ipcRenderer.invoke('GetDetachedRooms'),
            ReportMainRooms: (roomIds) => ipcRenderer.invoke('ReportMainRooms', roomIds),
            ReportRoomUnread: (roomId, level) => ipcRenderer.invoke('ReportRoomUnread', roomId, level),
            ForceRefreshAllRooms: (roomId, options) => ipcRenderer.invoke('ForceRefreshAllRooms', roomId, options),
            onDetachedRoomsChanged: (callback) => {
                ipcRenderer.on('detached-rooms-changed', (event, roomIds) => callback(roomIds))
            },
            onRoomUnreadChanged: (callback) => {
                ipcRenderer.on('room-unread-changed', (event, payload) => callback(payload))
            },
            onRoomReattached: (callback) => {
                ipcRenderer.on('room-reattached', (event, payload) => callback(payload))
            },
            onRequestDockRoom: (callback) => {
                ipcRenderer.on('request-dock-room', (event, payload) => callback(payload))
            },
            onRoomSynced: (callback) => {
                ipcRenderer.on('room-synced', (event, payload) => callback(payload))
            },
            onRefreshRoomList: (callback) => {
                ipcRenderer.on('refresh-room-list', (_, ids) => callback(ids))
            },
        },
        updater: {
            GetUpdateInfo: () => ipcRenderer.invoke('GetUpdateInfo'),
            OpenReleasePage: (url) => ipcRenderer.invoke('OpenReleasePage', url),
            onUpdateAvailable: (callback) => {
                ipcRenderer.on('update-available', (event, info) => callback(info))
            },
        },
        dev: { // dev stuff
            CloseWS: () => ipcRenderer.invoke('CloseWS')
        },
        config: {
            SendConfig: (client_id, client_secret) => ipcRenderer.invoke('SendConfig', client_id, client_secret),
        },
        on: on,
    })
    contextBridge.exposeInMainWorld('version', VERSION)
})
