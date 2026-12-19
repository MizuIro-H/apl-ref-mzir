const { ipcMain, dialog, shell } = require('electron')
const { WebSocket } = require('ws')
const { createChat } = require('./chat')
const fs = require('fs')
const { CMDS_SET } = require('../referee/commands')
const { EVENTS } = require('../referee/events')
const { version } = require('../../package.json')
const { getLogger } = require("@logtape/logtape")
const { enrichScoresWithPP } = require('./pp')
const { isSafeReleaseUrl } = require('./updater')
const { createProfiles } = require('./profiles')
const IS_PROD = process.env.DEV_SERVER == null
const  OSU_SERVER = IS_PROD ? "osu.ppy.sh" : "dev.ppy.sh"

const profiles = createProfiles(OSU_SERVER, {
    onError: error => getLogger(["apl-ref", "profiles"]).error("Batch lookup failed: {reason}", {
        reason: error.name === "Error" ? error.message : error.name
    })
})

function createHandler(getRefereeClient, handlerFn) {
    return async (event, ...args) => {
        const refereeClient = getRefereeClient()
        if (!refereeClient) {
            return { success: false, error: 'Client not initialized' }
        }
        try {
            const result = await handlerFn(refereeClient, ...args)
            return { success: true, data: result }
        } catch (err) {
            return { success: false, error: err.message }
        }
    }
}

function genericHandler(getRefereeClient, cmd) {
    return async (event, ...args) => {
        const refereeClient = getRefereeClient();
        if (!refereeClient) {
            return { success: false, error: 'Client not initialized' }
        }
        try {
            const result = await refereeClient[cmd](...args)
            return { success: true, data: result }
        } catch (err) {
            console.log(err, "oh")
            console.log(cmd);
            console.log(...args)
            //console.log(refereeClient)
            return { success: false, error: err.message }
        }

    }
}

function createQueryHandler(getRefereeClient, queryFn) {
    return async (event, ...args) => {
        const refereeClient = getRefereeClient()
        try {
            return { success: true, data: await queryFn(refereeClient, ...args) }
        } catch (err) {
            return { success: false, error: err.message }
        }
    }
}

function setupIpcHandlers(getRefereeClient, { windowControls = null, updateControls = null } = {}) {
    ipcMain.handle('get-api-data', async () => {
        return [CMDS_SET, EVENTS, version]
    })
    CMDS_SET.forEach(cmd => {
        if (cmd === 'JoinRoom') {
            ipcMain.handle('JoinRoom', createHandler(getRefereeClient, async (client, roomId) => {
                if (windowControls?.joinRoomDeduped) {
                    return await windowControls.joinRoomDeduped(roomId)
                }
                return await client.JoinRoom(roomId)
            }))
            return
        }
        ipcMain.handle(cmd, genericHandler(getRefereeClient, cmd));
    })
    ipcMain.handle('Log', createQueryHandler(getRefereeClient, (client, type, text) => {
        const logger = getLogger(["apl-ref", "web"]);
        return logger[type]("{text}", {text})
    }))
    ipcMain.handle('SaveDialog', createQueryHandler(getRefereeClient, (client, title, filename, data) => {
        const file = dialog.showSaveDialogSync({title:title, defaultPath: filename})
        if (!file) return { cancelled: true }
        fs.writeFileSync(file, data, { encoding: 'utf8', flag: 'w' })
        return { saved: true, path: file }
    }))
    ipcMain.handle('GetUsers', createQueryHandler(getRefereeClient, (client, ids) =>
        profiles.byIds(ids, client.accessToken)))
    ipcMain.handle('GetUser', createQueryHandler(getRefereeClient, (client, name) =>
        profiles.byName(name, client.accessToken)))
    ipcMain.handle('GetSelf', createQueryHandler(getRefereeClient, (client) => {
        const accessToken = client.accessToken;
        const url = new URL(`https://${OSU_SERVER}/api/v2/me`);
        const headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            Authorization: `Bearer ${accessToken}`,
        }

        const x = fetch(url, {
            method: "GET",
            headers,
        }).then(response => response.json())
        //console.log(x)
        return x;
    }))
    ipcMain.handle('GetChannelMessages', createQueryHandler(getRefereeClient, (client, channel_id) => {
        const started = profiles.generation
        const url = new URL(`https://${OSU_SERVER}/api/v2/chat/channels/${channel_id}/messages`)
        return fetch(url, {
            headers: { Accept: 'application/json', Authorization: 'Bearer ' + client.accessToken },
            signal: AbortSignal.timeout(10000)
        }).then(async response => {
            if (!response.ok) throw new Error('Chat history HTTP ' + response.status)
            const messages = await response.json()
            profiles.seedHistory(messages, started)
            return messages
        })
    }))
    ipcMain.handle('SendMessage', createQueryHandler(getRefereeClient, (client, channel_id, message) => {
        const accessToken = client.accessToken;
        const url = new URL(`https://${OSU_SERVER}/api/v2/chat/channels/${channel_id}/messages`);
        const headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            Authorization: `Bearer ${accessToken}`,
        }
        
        const body = {
            "message": message,
            "is_action": false
        };
        return fetch(url, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
        }).then(response => response.json());
    }))
    ipcMain.handle('GetBeatmap', createQueryHandler(getRefereeClient, (client, beatmap_id) => {
        const accessToken = client.accessToken;
        const url = new URL(`https://${OSU_SERVER}/api/v2/beatmaps/${beatmap_id}`);
        const headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            Authorization: `Bearer ${accessToken}`,
        }
        
        return fetch(url, {
            method: "GET",
            headers,
        }).then(response => response.json());
    }))
    ipcMain.handle('GetScores', createQueryHandler(getRefereeClient, async (client, room_id, playlist_id, fallbackBeatmapId = null, fallbackRulesetId = 0) => {
        const accessToken = client.accessToken;
        const url = new URL(`https://${OSU_SERVER}/api/v2/rooms/${room_id}/playlist/${playlist_id}/scores`);
        const headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "x-api-version": "20220705",
            Authorization: `Bearer ${accessToken}`,
        }

        const data = await fetch(url, {
            method: "GET",
            headers,
        }).then(response => response.json());
        if (Array.isArray(data?.scores)) {
            await enrichScoresWithPP(data.scores, fallbackBeatmapId, fallbackRulesetId, OSU_SERVER)
        }
        return data;
    }))

    ipcMain.handle('CloseWS', createQueryHandler(getRefereeClient, (client) => {
        return client.ws_close();
    }))

    ipcMain.handle('GetConnectionStatus', createQueryHandler(getRefereeClient, (client) => {
        return { connected: client?.connected || false }
    }))

    ipcMain.handle('Reconnect', createHandler(getRefereeClient, async (client) => {
        return await client.reconnect()
    }))

    // 多窗口 Tab 拆分与统一重连协调 IPC
    ipcMain.handle('DetachRoom', createQueryHandler(getRefereeClient, (client, roomId, snapshot, bounds) => {
        if (!windowControls) throw new Error('Window manager not initialized')
        return windowControls.detachRoom(roomId, snapshot, bounds)
    }))
    ipcMain.handle('ConsumeDetachedSnapshot', createQueryHandler(getRefereeClient, (client, roomId) => {
        if (!windowControls) return null
        return windowControls.consumeDetachedSnapshot(roomId)
    }))
    ipcMain.handle('DockRoom', createQueryHandler(getRefereeClient, (client, roomId, snapshot) => {
        if (!windowControls) throw new Error('Window manager not initialized')
        return windowControls.dockRoom(roomId, snapshot)
    }))
    ipcMain.handle('FocusDetachedRoom', createQueryHandler(getRefereeClient, (client, roomId) => {
        if (!windowControls) return { focused: false }
        return windowControls.focusDetachedRoom(roomId)
    }))
    ipcMain.handle('CloseDetachedWindow', createQueryHandler(getRefereeClient, (client, roomId) => {
        if (!windowControls) return { closed: false }
        return windowControls.closeDetachedWindow(roomId)
    }))
    ipcMain.handle('GetDetachedRooms', createQueryHandler(getRefereeClient, () => {
        if (!windowControls) return []
        return windowControls.getDetachedRooms()
    }))
    ipcMain.handle('ReportMainRooms', createQueryHandler(getRefereeClient, (client, roomIds) => {
        if (!windowControls) return { ok: false }
        windowControls.reportMainRooms(roomIds)
        return { ok: true }
    }))
    ipcMain.handle('ReportRoomUnread', createQueryHandler(getRefereeClient, (client, roomId, level) => {
        if (!windowControls) return { ok: false }
        windowControls.reportRoomUnread(roomId, level)
        return { ok: true }
    }))
    ipcMain.handle('ForceRefreshAllRooms', createHandler(getRefereeClient, async (client, requestingRoomId = null, options = {}) => {
        if (!windowControls) {
            return await client.reconnect()
        }
        return await windowControls.forceRefreshAllRooms(requestingRoomId, options)
    }))

    // 启动版本更新检查 IPC
    ipcMain.handle('GetUpdateInfo', createQueryHandler(getRefereeClient, () => {
        return updateControls?.getLatestUpdateInfo?.() ?? null
    }))
    ipcMain.handle('OpenReleasePage', createQueryHandler(getRefereeClient, async (client, url) => {
        if (!isSafeReleaseUrl(url)) {
            throw new Error('Blocked untrusted release URL')
        }
        await shell.openExternal(url)
        return { opened: true }
    }))

}

function setupWSEvents(accessToken, sendFunc) {
    const headers = { Authorization: 'Bearer ' + accessToken }
    const url = IS_PROD ? "wss://notify.ppy.sh" : "wss://dev.ppy.sh/home/notifications/feed"
    return createChat({
        connect: () => new WebSocket(url, [], { headers }),
        onMessage: raw => {
            let event
            try { event = JSON.parse(raw) } catch { return }
            if (event?.event === 'chat.message.new') profiles.seedChat(event.data)
            sendFunc('chat-event', raw)
        }
    })
}

module.exports = { setupIpcHandlers, createHandler, createQueryHandler, setupWSEvents, profiles }
