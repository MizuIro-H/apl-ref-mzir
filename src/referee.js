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
    }
    setConnected(val, reconnected = false) {
        this.connected = val
        this.sendToRenderer('connection-update', { connected: val, reconnected })
    }
    scheduleReconnect() {
        if (this.disposing || this.reconnectTimer) return
        const delay = Math.min(1000 * (2 ** this.reconnectAttempts), 16_000)
        this.reconnectAttempts += 1
        console.log(`Scheduling referee server reconnect in ${delay}ms...`)
        this.reconnectTimer = setTimeout(async () => {
            this.reconnectTimer = null
            await this.startConnection()
        }, delay)
    }
    async startConnection() {
        if (this.disposing || !this.connection) return
        try {
            await this.connection.start()
            const isReconnect = this.hasConnectedOnce
            this.hasConnectedOnce = true
            this.reconnectAttempts = 0
            this.setConnected(true, isReconnect)
            console.log(isReconnect ? 'Reconnected to referee server' : 'Connected to referee server')
        } catch (err) {
            console.error('Failed to connect:', err)
            this.setConnected(false)
            this.scheduleReconnect()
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
                if (!this.disposing) this.scheduleReconnect()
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
