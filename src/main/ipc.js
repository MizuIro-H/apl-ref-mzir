const { ipcMain, dialog, shell, BrowserWindow } = require('electron')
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
const OSU_SERVER = IS_PROD ? "osu.ppy.sh" : "dev.ppy.sh"

const profiles = createProfiles(OSU_SERVER, {
    onError: error => getLogger(["apl-ref", "profiles"]).error("Batch lookup failed: {reason}", {
        reason: error.name === "Error" ? error.message : error.name
    })
})

/**
 * 统一封装 osu! API v2 JSON 请求（带超时控制与非 2xx 错误拦截）
 */
async function osuFetch(pathname, accessToken, { method = 'GET', body, headers = {}, timeoutMs = 8000, fetchImpl = fetch } = {}) {
    const url = new URL(pathname, `https://${OSU_SERVER}`)
    const reqHeaders = {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
        ...headers
    }
    if (body !== undefined) {
        reqHeaders['Content-Type'] = 'application/json'
    }
    const res = await fetchImpl(url, {
        method,
        headers: reqHeaders,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs)
    })
    if (!res.ok) {
        throw new Error(`osu! API HTTP ${res.status}`)
    }
    return res.json()
}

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
        ipcMain.handle(cmd, createHandler(getRefereeClient, (client, ...args) => client[cmd](...args)))
    })
    ipcMain.handle('Log', createQueryHandler(getRefereeClient, (client, type, text) => {
        const logger = getLogger(["apl-ref", "web"])
        return logger[type]("{text}", { text })
    }))
    ipcMain.handle('SaveDialog', async (event, title, filename, data) => {
        try {
            const owner = BrowserWindow.fromWebContents(event.sender)
            const opts = { title, defaultPath: filename }
            const { canceled, filePath } = owner
                ? await dialog.showSaveDialog(owner, opts)
                : await dialog.showSaveDialog(opts)
            if (canceled || !filePath) return { success: true, data: { cancelled: true } }
            await fs.promises.writeFile(filePath, data, 'utf8')
            return { success: true, data: { saved: true, path: filePath } }
        } catch (err) {
            return { success: false, error: err.message }
        }
    })
    ipcMain.handle('GetUsers', createHandler(getRefereeClient, (client, ids) =>
        profiles.byIds(ids, client.accessToken)))
    ipcMain.handle('GetUser', createHandler(getRefereeClient, (client, name) =>
        profiles.byName(name, client.accessToken)))
    ipcMain.handle('GetSelf', createHandler(getRefereeClient, (client) =>
        osuFetch('/api/v2/me', client.accessToken)))
    ipcMain.handle('GetChannelMessages', createHandler(getRefereeClient, async (client, channel_id) => {
        const started = profiles.generation
        const messages = await osuFetch(`/api/v2/chat/channels/${channel_id}/messages`, client.accessToken, {
            timeoutMs: 10000
        })
        profiles.seedHistory(messages, started)
        return messages
    }))
    ipcMain.handle('SendMessage', createHandler(getRefereeClient, (client, channel_id, message) =>
        osuFetch(`/api/v2/chat/channels/${channel_id}/messages`, client.accessToken, {
            method: 'POST',
            body: { message, is_action: false }
        })))
    ipcMain.handle('GetBeatmap', createHandler(getRefereeClient, (client, beatmap_id) =>
        osuFetch(`/api/v2/beatmaps/${beatmap_id}`, client.accessToken)))
    ipcMain.handle('GetScores', createHandler(getRefereeClient, (client, room_id, playlist_id) =>
        osuFetch(`/api/v2/rooms/${room_id}/playlist/${playlist_id}/scores`, client.accessToken, {
            headers: { 'x-api-version': '20220705' }
        })))
    ipcMain.handle('CalculateScoresPP', createQueryHandler(getRefereeClient, async (client, scores, fallbackBeatmapId = null, fallbackRulesetId = 0) => {
        if (!Array.isArray(scores)) return []
        return await enrichScoresWithPP(scores, fallbackBeatmapId, fallbackRulesetId, OSU_SERVER)
    }))

    ipcMain.handle('CloseWS', createQueryHandler(getRefereeClient, (client) => {
        return client.ws_close()
    }))

    ipcMain.handle('GetConnectionStatus', createQueryHandler(getRefereeClient, (client) => {
        return { connected: client?.connected || false }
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

module.exports = { setupIpcHandlers, createHandler, createQueryHandler, setupWSEvents, profiles, osuFetch }
