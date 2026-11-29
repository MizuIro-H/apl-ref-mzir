const { app, BrowserWindow, screen, shell } = require('electron')
const path = require('path')
const { RefereeClient, SPECTATOR_SERVER_URL } = require('../referee')
const { setupIpcHandlers, setupWSEvents } = require('./ipc')
const { getAccessToken } = require('../auth')
const { checkForUpdates } = require('./updater')
const { version } = require('../../package.json')
const { configure, getConsoleSink, getLogger } = require("@logtape/logtape")
const { getFileSink } = require("@logtape/file")

const userDataPath = app.getPath('userData')
const LOG_PATH = path.join(userDataPath, 'apl-ref.log')

const BROADCAST_CHANNELS = new Set([
    'chat-event',
    'connection-update',
    'RefereeInvited',
    'Pong'
])

let mainWindow = null
let refereeClient = null
let appQuitting = false
let latestUpdateInfo = null
let updateCheckStarted = false

// 拆出窗口注册表：roomId -> { win, ready, queuedEvents, initialSnapshot, closingPermanently, dockTimer }
const detachedWindows = new Map()
// 拆出窗口等待拉取的房间快照
const pendingDetachSnapshots = new Map()
// 主窗口上报的已打开房间 ID 集合
const mainOpenRoomIds = new Set()
// 当前 SignalR 连接代次（每次重连递增）与单连接 JoinRoom 并发去重表
let connectionGeneration = 0
const inFlightJoins = new Map()
// 防并发的跨窗口重连与重加房间锁
let rejoinAllPromise = null
let forceRefreshPromise = null

function sendToWindow(win, channel, data) {
    if (win && !win.isDestroyed()) {
        win.webContents.send(channel, data)
    }
}

function sendToAllWindows(channel, data) {
    sendToWindow(mainWindow, channel, data)
    for (const entry of detachedWindows.values()) {
        if (entry.ready) {
            sendToWindow(entry.win, channel, data)
        } else if (channel === 'chat-event' || channel === 'connection-update') {
            entry.queuedEvents.push([channel, data])
        }
    }
}

/**
 * 将事件路由给合适的窗口：拆出房间的专属事件只发往对应独立窗口，避免重复处理
 */
function sendToRenderer(channel, data) {
    if (BROADCAST_CHANNELS.has(channel)) {
        sendToAllWindows(channel, data)
        return
    }
    const roomId = data && typeof data === 'object' && data.room_id != null
        ? Number(data.room_id)
        : null
    if (roomId != null && detachedWindows.has(roomId)) {
        const entry = detachedWindows.get(roomId)
        if (entry.ready) {
            sendToWindow(entry.win, channel, data)
        } else {
            entry.queuedEvents.push([channel, data])
        }
        return
    }
    sendToWindow(mainWindow, channel, data)
}

function notifyDetachedRoomsChanged() {
    sendToWindow(mainWindow, 'detached-rooms-changed', Array.from(detachedWindows.keys()))
}

/**
 * 按拖放坐标计算合理的独立窗口位置，并限制在最近显示器工作区内
 */
function resolveDetachedBounds(bounds) {
    const width = 1360
    const height = 840
    if (!bounds || !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)) {
        return { width, height }
    }
    const display = screen.getDisplayNearestPoint({
        x: Math.round(bounds.x),
        y: Math.round(bounds.y)
    })
    const area = display?.workArea ?? { x: 0, y: 0, width: 1920, height: 1080 }
    const clampedW = Math.min(width, area.width)
    const clampedH = Math.min(height, area.height)
    const targetX = Math.max(area.x, Math.min(Math.round(bounds.x - 160), area.x + area.width - clampedW))
    const targetY = Math.max(area.y, Math.min(Math.round(bounds.y - 24), area.y + area.height - clampedH))
    return { x: targetX, y: targetY, width: clampedW, height: clampedH }
}

/**
 * 创建房间独立窗口并移交快照，共享主进程唯一 SignalR 连接
 */
function detachRoom(roomId, snapshot, bounds = null) {
    const id = Number(roomId)
    if (!Number.isFinite(id)) {
        throw new Error('Invalid room ID')
    }
    if (detachedWindows.has(id)) {
        focusDetachedRoom(id)
        return { detached: true, alreadyDetached: true }
    }
    mainOpenRoomIds.delete(id)
    pendingDetachSnapshots.set(id, snapshot ?? null)

    const winBounds = resolveDetachedBounds(bounds)
    const win = new BrowserWindow({
        ...winBounds,
        autoHideMenuBar: true,
        webPreferences: {
            blinkFeatures: 'OverlayScrollbars',
            preload: path.join(__dirname, '..', '..', 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        },
        icon: path.join(__dirname, '..', '..', 'assets', 'aplreflogo.png')
    })
    if (process.platform !== 'darwin' && app.isPackaged) win.removeMenu()
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

    const entry = {
        win,
        ready: false,
        queuedEvents: [],
        initialSnapshot: snapshot ?? null,
        closingPermanently: false,
        dockTimer: null
    }
    detachedWindows.set(id, entry)

    win.on('close', (event) => {
        if (entry.closingPermanently || appQuitting || !mainWindow || mainWindow.isDestroyed()) {
            return
        }
        // 关闭独立窗口时默认合回主窗口，避免误丢房间监控
        event.preventDefault()
        if (entry.dockTimer) return
        if (!entry.ready) {
            // 窗口尚未完成接管时直接用原始快照无缝归还主窗口
            dockRoom(id, entry.initialSnapshot)
            return
        }
        sendToWindow(win, 'request-dock-room', { roomId: id })
        entry.dockTimer = setTimeout(() => {
            entry.dockTimer = null
            dockRoom(id, entry.initialSnapshot)
        }, 800)
        entry.dockTimer.unref?.()
    })

    win.on('closed', () => {
        if (entry.dockTimer) {
            clearTimeout(entry.dockTimer)
            entry.dockTimer = null
        }
        if (detachedWindows.get(id) === entry) {
            detachedWindows.delete(id)
        }
        pendingDetachSnapshots.delete(id)
        notifyDetachedRoomsChanged()
    })

    win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), {
        query: { detachedRoomId: String(id) }
    })
    notifyDetachedRoomsChanged()
    return { detached: true, roomId: id }
}

/**
 * 独立窗口初始化完成后取走房间快照，并冲刷加载期间缓冲的实时事件
 */
function consumeDetachedSnapshot(roomId) {
    const id = Number(roomId)
    const snapshot = pendingDetachSnapshots.get(id) ?? null
    pendingDetachSnapshots.delete(id)
    const entry = detachedWindows.get(id)
    if (entry) {
        entry.ready = true
        const pending = entry.queuedEvents.splice(0)
        if (pending.length > 0) {
            setImmediate(() => {
                for (const [channel, payload] of pending) {
                    sendToWindow(entry.win, channel, payload)
                }
            })
        }
    }
    return snapshot
}

/**
 * 将独立窗口房间合并回主窗口
 */
function dockRoom(roomId, snapshot = null) {
    const id = Number(roomId)
    const entry = detachedWindows.get(id)
    if (!entry) {
        return { docked: false }
    }
    if (entry.dockTimer) {
        clearTimeout(entry.dockTimer)
        entry.dockTimer = null
    }
    const effectiveSnapshot = snapshot ?? entry.initialSnapshot ?? pendingDetachSnapshots.get(id) ?? null
    entry.closingPermanently = true
    detachedWindows.delete(id)
    pendingDetachSnapshots.delete(id)
    mainOpenRoomIds.add(id)

    sendToWindow(mainWindow, 'room-reattached', { roomId: id, snapshot: effectiveSnapshot })
    if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.show()
        mainWindow.focus()
    }
    if (!entry.win.isDestroyed()) {
        entry.win.close()
    }
    notifyDetachedRoomsChanged()
    return { docked: true, roomId: id }
}

function focusDetachedRoom(roomId) {
    const id = Number(roomId)
    const entry = detachedWindows.get(id)
    if (!entry || entry.win.isDestroyed()) {
        return { focused: false }
    }
    if (entry.win.isMinimized()) entry.win.restore()
    entry.win.show()
    entry.win.focus()
    return { focused: true }
}

function closeDetachedWindow(roomId) {
    const id = Number(roomId)
    const entry = detachedWindows.get(id)
    if (!entry) {
        return { closed: false }
    }
    if (entry.dockTimer) {
        clearTimeout(entry.dockTimer)
        entry.dockTimer = null
    }
    entry.closingPermanently = true
    detachedWindows.delete(id)
    pendingDetachSnapshots.delete(id)
    if (!entry.win.isDestroyed()) {
        entry.win.close()
    }
    notifyDetachedRoomsChanged()
    sendToWindow(mainWindow, 'refresh-room-list')
    return { closed: true }
}

/**
 * 同一连接上对相同 roomId 的并发 JoinRoom 请求去重，防止 UserAlreadyInRoomException
 */
async function joinRoomDeduped(roomId) {
    if (!refereeClient) throw new Error('Client not initialized')
    const id = Number(roomId)
    const gen = connectionGeneration
    const existing = inFlightJoins.get(id)
    if (existing && existing.gen === gen) {
        return await existing.promise
    }
    const promise = (async () => {
        try {
            return await refereeClient.JoinRoom(id)
        } finally {
            const cur = inFlightJoins.get(id)
            if (cur && cur.promise === promise) {
                inFlightJoins.delete(id)
            }
        }
    })()
    inFlightJoins.set(id, { gen, promise })
    return await promise
}

/**
 * 主进程统一顺序重加所有已打开的房间（主窗 + 拆出窗），避免多窗口重复 JoinRoom
 */
async function rejoinAllOpenRooms(extraRoomId = null) {
    if (!refereeClient) return { synced: [] }
    if (rejoinAllPromise) return await rejoinAllPromise

    rejoinAllPromise = (async () => {
        const roomIds = new Set([...mainOpenRoomIds, ...detachedWindows.keys()])
        if (extraRoomId != null && Number.isFinite(Number(extraRoomId))) {
            roomIds.add(Number(extraRoomId))
        }
        const synced = []
        for (const id of roomIds) {
            let payload
            try {
                const data = await joinRoomDeduped(id)
                payload = { roomId: id, success: true, data }
            } catch (err) {
                payload = { roomId: id, success: false, error: err?.message ?? 'JoinRoom failed' }
            }
            synced.push(payload)
            const detached = detachedWindows.get(id)
            if (detached && !detached.win.isDestroyed()) {
                if (detached.ready) {
                    sendToWindow(detached.win, 'room-synced', payload)
                } else {
                    detached.queuedEvents.push(['room-synced', payload])
                }
            } else {
                sendToWindow(mainWindow, 'room-synced', payload)
            }
        }
        sendToWindow(mainWindow, 'refresh-room-list')
        return { synced }
    })()

    try {
        return await rejoinAllPromise
    } finally {
        rejoinAllPromise = null
    }
}

/**
 * 将断线重连与跨窗重加封装在同一把共享锁内，避免多窗口同时点击刷新互相打断
 */
async function forceRefreshAllRooms(requestingRoomId = null) {
    if (!refereeClient) {
        throw new Error('Referee client not initialized')
    }
    if (!forceRefreshPromise) {
        forceRefreshPromise = (async () => {
            connectionGeneration += 1
            inFlightJoins.clear()
            await refereeClient.reconnect()
            return await rejoinAllOpenRooms(requestingRoomId)
        })()
        try {
            const res = await forceRefreshPromise
            const reqId = requestingRoomId != null ? Number(requestingRoomId) : null
            const roomResult = reqId != null ? (res.synced.find(s => s.roomId === reqId) ?? null) : null
            return { synced: res.synced, roomResult }
        } finally {
            forceRefreshPromise = null
        }
    }
    const res = await forceRefreshPromise
    const reqId = requestingRoomId != null ? Number(requestingRoomId) : null
    const roomResult = reqId != null ? (res.synced.find(s => s.roomId === reqId) ?? null) : null
    return { synced: res.synced, roomResult }
}

function scheduleUpdateCheck() {
    if (updateCheckStarted) return
    updateCheckStarted = true
    const logger = getLogger(['apl-ref', 'updater'])
    const timer = setTimeout(async () => {
        const result = await checkForUpdates(version)
        if (result.error) {
            logger.debug('Update check skipped: {err}', { err: result.error })
            return
        }
        if (result.hasUpdate) {
            latestUpdateInfo = result
            logger.info('New version detected: {latest} (current {cur})', {
                latest: result.latestVersion,
                cur: result.currentVersion
            })
            sendToWindow(mainWindow, 'update-available', result)
        }
    }, 2000)
    timer.unref?.()
}

const windowControls = {
    detachRoom,
    consumeDetachedSnapshot,
    dockRoom,
    focusDetachedRoom,
    closeDetachedWindow,
    joinRoomDeduped,
    getDetachedRooms: () => Array.from(detachedWindows.keys()),
    reportMainRooms: (roomIds) => {
        mainOpenRoomIds.clear()
        if (Array.isArray(roomIds)) {
            for (const raw of roomIds) {
                const id = Number(raw)
                if (Number.isFinite(id) && !detachedWindows.has(id)) {
                    mainOpenRoomIds.add(id)
                }
            }
        }
    },
    reportRoomUnread: (roomId, level) => {
        const id = Number(roomId)
        if (!Number.isFinite(id)) return
        sendToWindow(mainWindow, 'room-unread-changed', { roomId: id, level: Number(level) || 0 })
    },
    forceRefreshAllRooms
}

const updateControls = {
    getLatestUpdateInfo: () => latestUpdateInfo
}

function createMainWindow() {
    mainWindow = new BrowserWindow({
        width: 1600,
        height: 900,
        autoHideMenuBar: true,
        webPreferences: {
            blinkFeatures: 'OverlayScrollbars',
            preload: path.join(__dirname, '..', '..', 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        },
        icon: path.join(__dirname, '..', '..', 'assets', 'aplreflogo.png')
    })
    // TODO: if someone wants to make this work on macOS go ahead
    if (process.platform !== 'darwin' && app.isPackaged) mainWindow.removeMenu()
    mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

    mainWindow.on('closed', () => {
        appQuitting = true
        for (const entry of detachedWindows.values()) {
            entry.closingPermanently = true
            if (entry.dockTimer) clearTimeout(entry.dockTimer)
            if (!entry.win.isDestroyed()) entry.win.close()
        }
        detachedWindows.clear()
        mainWindow = null
    })

    mainWindow.webContents.once('did-finish-load', () => {
        scheduleUpdateCheck()
    })

    mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'))
}

// Opens a small window that navigates directly to the osu! OAuth URL.
// The redirect to localhost:8084 is intercepted via will-redirect in auth.js
// before it hits the network — no HTTP server is needed.
function createLoginWindow(authUrl) {
    const win = new BrowserWindow({
        width: 600,
        height: 700,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false
        }
    })

    win.loadURL(authUrl)
    return win
}

function createConfigPopup() {
    const win = new BrowserWindow({
        width: 600,
        height: 700,
        webPreferences: {
            preload: path.join(__dirname, '..', '..', 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        }
    })

    win.loadFile(path.join(__dirname, '..', 'renderer', 'config.html'))
    win.webContents.setWindowOpenHandler(({ url }) => {
        shell.openExternal(url)
        return { action: 'deny' }
    })
    return win
}

async function initializeApp(accessToken) {
    createMainWindow()

    // Replace the startup no-op handler with the real quit-on-close behaviour
    // now that the main window exists.
    app.removeAllListeners('window-all-closed')
    app.on('window-all-closed', async () => {
        await cleanup()
    })
    let ws_close = setupWSEvents(accessToken, sendToRenderer)
    refereeClient = new RefereeClient(SPECTATOR_SERVER_URL, accessToken, sendToRenderer, ws_close)
    refereeClient.callbacks.onAutoReconnected = () => {
        connectionGeneration += 1
        inFlightJoins.clear()
        return rejoinAllOpenRooms()
    }

    try {
        await refereeClient.connect()
    } catch (err) {
        console.error('Failed to connect to referee server:', err)
    }

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
    })
}

async function cleanup() {
    appQuitting = true
    if (refereeClient) {
        await refereeClient.disconnect()
    }
    if (process.platform !== 'darwin') app.quit()
}

function start() {
    setupIpcHandlers(
        () => refereeClient,
        { windowControls, updateControls }
    )
    // Prevent Electron from quitting automatically when windows close during
    // the OAuth flow. Once the main window is open, cleanup() takes over.
    app.on('window-all-closed', (event) => {
        event.preventDefault()
    })
    app.whenReady().then(async () => {
        await configure({
            sinks: {
                console: getConsoleSink(),
                file: getFileSink(LOG_PATH, {
                    lazy: true,
                    bufferSize: 8192,
                    flushInterval: 5000,
                    nonBlocking: true,
                })
            },
            loggers: [
                { category: ["logtape", "meta"], lowestLevel: "warning", sinks: ["console"] },
                { category: "apl-ref", lowestLevel: "debug", sinks: ["file", "console"] }
            ]
        })
        const logger = getLogger(["apl-ref"])
        try {
            logger.info("===== new session started =====")
            const accessToken = await getAccessToken(createLoginWindow, createConfigPopup)
            logger.debug("accessToken obtained")
            await initializeApp(accessToken)
        } catch (err) {
            logger.error('Failed to authenticate:', err)
            setTimeout(() => app.quit(), 500)
        }
    })
}

module.exports = { start }
