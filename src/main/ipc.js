const { ipcMain, dialog, shell } = require('electron')
const { WebSocket } = require('ws')
const fs = require('fs')
const { CMDS_SET } = require('../referee/commands')
const { EVENTS } = require('../referee/events')
const { version } = require('../../package.json')
const { getLogger } = require("@logtape/logtape")
const { enrichScoresWithPP } = require('./pp')
const { isSafeReleaseUrl } = require('./updater')
const IS_PROD = process.env.DEV_SERVER == null
const  OSU_SERVER = IS_PROD ? "osu.ppy.sh" : "dev.ppy.sh"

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
    ipcMain.handle('GetUser', createQueryHandler(getRefereeClient, (client, user_id) => {
        const accessToken = client.accessToken;
        const url = new URL(`https://${OSU_SERVER}/api/v2/users/${user_id}/osu`);
        //url.searchParams.append("key", "at")
        // ^ technically we want either or so...
        const headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            Authorization: `Bearer ${accessToken}`,
        }

        return fetch(url, {
            method: "GET",
            headers,
            signal: AbortSignal.timeout(6000)
        }).then(async response => {
            if (!response.ok) throw new Error('HTTP ' + response.status)
            const profile = await response.json()
            if (!profile?.id || !profile.username) throw new Error('Invalid profile')
            return profile
        }).catch(error => {
            getLogger(["apl-ref", "profiles"]).error("User lookup failed: {reason}", {
                reason: error.name === "Error" ? error.message : error.name
            })
            throw error
        })
    }))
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
        const accessToken = client.accessToken;
        const url = new URL(`https://${OSU_SERVER}/api/v2/chat/channels/${channel_id}/messages`);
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
    ipcMain.handle('ForceRefreshAllRooms', createHandler(getRefereeClient, async (client, requestingRoomId = null) => {
        if (!windowControls) {
            return await client.reconnect()
        }
        return await windowControls.forceRefreshAllRooms(requestingRoomId)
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
    const logger  = getLogger (["apl-ref", "WS"]);
    const headers = { Authorization: `Bearer ${accessToken}`};
    const url = IS_PROD ? "wss://notify.ppy.sh" : "wss://dev.ppy.sh/home/notifications/feed"
    let ws;
    let reconnectTimer = null
    let attempts = 0;
    function connect() {
        ws = new WebSocket(url, [], { headers });
        ws.on('open', () => {
            ws.send(JSON.stringify({ event: 'chat.start' }));
            logger.info("Opened!")
            attempts = 0
        })
        ws.on('message', (buffer) => {
            //console.log(buffer.toString())
            sendFunc('chat-event', buffer.toString())
        });
        ws.on('close', (ev) => {
            logger.error("Closed: {ev}", ev)
            const delay = Math.min(1000 * (2 ** attempts), 16_000) // exponential backoff i think, max 16sec
            attempts += 1
            logger.info(`Attempting reconnection in ${delay}ms..`)
            clearTimeout(reconnectTimer);
            reconnectTimer = setTimeout(connect, delay)

        })
        ws.on('error', (ev) => {
            logger.error("Error: {ev}", ev)
            ws.close() // i assume i need this??
        })
    }
    connect()
    return () => {
        ws.close()
    }
}

module.exports = { setupIpcHandlers, createHandler, createQueryHandler, setupWSEvents }
