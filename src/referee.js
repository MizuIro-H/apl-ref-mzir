const signalR = require('@microsoft/signalr')
const { setupEventHandlers } = require('./referee/events')
const { COMMANDS } = require('./referee/commands')

const IS_PROD = process.env.DEV_SERVER == null
const SPECTATOR_SERVER_URL = IS_PROD ? 'https://spectator.ppy.sh' : 'https://dev.ppy.sh/'

class RefereeClient {
    constructor(url = SPECTATOR_SERVER_URL, accessToken = null, sendToRenderer, ws_close) {
        this.connection = null
        this.url = url
        this.connected = false
        this.callbacks = {}
        this.accessToken = accessToken
        this.sendToRenderer = sendToRenderer
        this.ws_close = ws_close
        this.hasConnectedOnce = false
        this.reconnectAttempts = 0
        this.reconnectTimer = null
        this.disposing = false
        this.manualReconnecting = false
    }
    setConnected(val, reconnected = false) {
        this.connected = val
        const autoReconnected = Boolean(val && reconnected && this.callbacks.onAutoReconnected)
        const handledByMain = Boolean(this.manualReconnecting || autoReconnected)
        this.sendToRenderer('connection-update', { connected: val, reconnected, handledByMain })
        if (autoReconnected) {
            Promise.resolve(this.callbacks.onAutoReconnected()).catch((err) => {
                console.error('Error during main-process auto-rejoin:', err)
            })
        }
    }
    scheduleReconnect() {
        if (this.disposing || this.manualReconnecting || this.reconnectTimer) return
        const delay = Math.min(1000 * (2 ** this.reconnectAttempts), 16_000)
        this.reconnectAttempts += 1
        console.log(`Scheduling referee server reconnect in ${delay}ms...`)
        this.reconnectTimer = setTimeout(async () => {
            this.reconnectTimer = null
            await this.startConnection()
        }, delay)
    }
    async startConnection({ notifyReconnected = true } = {}) {
        if (this.disposing || !this.connection) return false
        try {
            await this.connection.start()
            const isReconnect = this.hasConnectedOnce
            this.hasConnectedOnce = true
            this.reconnectAttempts = 0
            this.setConnected(true, notifyReconnected && isReconnect)
            console.log(isReconnect ? 'Reconnected to referee server' : 'Connected to referee server')
            return true
        } catch (err) {
            console.error('Failed to connect:', err)
            this.setConnected(false)
            this.scheduleReconnect()
            return false
        }
    }
    async reconnect() {
        if (this.disposing || !this.connection) {
            throw new Error('Referee client not initialized')
        }
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer)
            this.reconnectTimer = null
        }
        this.manualReconnecting = true
        try {
            try {
                await this.connection.stop()
            } catch (err) {
                console.warn('Error stopping connection during manual reconnect:', err)
            }
            this.setConnected(false)
            const ok = await this.startConnection({ notifyReconnected: false })
            if (!ok) {
                throw new Error('Failed to reconnect to referee server')
            }
            return { reconnected: true }
        } finally {
            this.manualReconnecting = false
            if (!this.connected) this.scheduleReconnect()
        }
    }
    async connect() {
        this.disposing = false
        this.connection = new signalR.HubConnectionBuilder()
            .withUrl(new URL(IS_PROD ? '/referee' : 'signalr/referee', this.url).toString(), {
                accessTokenFactory: () => this.accessToken
            })
            .withAutomaticReconnect()
            .configureLogging(signalR.LogLevel.Information)
            .build()

        setupEventHandlers(this.connection, {
            onClose: () => {
                this.setConnected(false)
                if (!this.disposing && !this.manualReconnecting) this.scheduleReconnect()
            },
            onReconnecting: () => {
                this.setConnected(false)
                if (this.callbacks.onReconnecting) this.callbacks.onReconnecting()
            },
            onReconnected: () => {
                this.reconnectAttempts = 0
                this.hasConnectedOnce = true
                this.setConnected(true, true)
            }
        }, this.sendToRenderer)

        await this.startConnection()
    }
    isConnected() {
        if (!this.connected) {
            throw new Error('Not connected to server')
        }
    }

    async disconnect() {
        this.disposing = true
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer)
            this.reconnectTimer = null
        }
        if (this.connection) {
            await this.connection.stop()
            this.setConnected(false)
        }
    }
}
Object.assign(RefereeClient.prototype, COMMANDS)
module.exports = { RefereeClient, SPECTATOR_SERVER_URL }
