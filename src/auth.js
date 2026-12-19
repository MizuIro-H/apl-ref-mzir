const fs = require('fs')
const path = require('path')

const IS_PROD = process.env.DEV_SERVER == null
const OSU_URL = IS_PROD ? 'osu.ppy.sh' : 'dev.ppy.sh'
// 剩余有效期不足 6 小时时启动即静默续期，兼顾隔天免重登与长局比赛不断联
const REFRESH_THRESHOLD_SEC = 6 * 60 * 60
const MIN_USABLE_TTL_SEC = 60

let cachedPaths = null
function getAuthPaths() {
    if (!cachedPaths) {
        const { app } = require('electron')
        const userDataPath = app.getPath('userData')
        cachedPaths = {
            config: path.join(userDataPath, 'config.json'),
            token: path.join(userDataPath, 'token.json')
        }
    }
    return cachedPaths
}

// This URI must match what is registered in the osu! OAuth app settings.
// We never actually listen on this port — Electron intercepts the redirect
// via webContents will-redirect before it hits the network.
const REDIRECT_URI = 'http://localhost:8084'
const OSU_AUTH_BASE = `https://${OSU_URL}/oauth/authorize`
const OSU_TOKEN_URL = `https://${OSU_URL}/oauth/token`
const OAUTH_SCOPES = 'public identify multiplayer.write_manage chat.read chat.write'

function readConfig() {
    const { config: configPath } = getAuthPaths()
    try {
        if (!fs.existsSync(configPath)) return null
        const raw = fs.readFileSync(configPath, 'utf8')
        const config = JSON.parse(raw)
        if (!config.client_id || !config.client_secret) {
            throw new Error('config.json is missing client_id or client_secret')
        }
        return config
    } catch (err) {
        throw new Error(`Failed to read config.json: ${err.message}`, { cause: err })
    }
}

function readToken() {
    const { token: tokenPath } = getAuthPaths()
    try {
        if (!fs.existsSync(tokenPath)) return null
        const raw = fs.readFileSync(tokenPath, 'utf8')
        return JSON.parse(raw)
    } catch (err) {
        console.warn('Could not read token.json, will re-authenticate:', err.message)
        return null
    }
}

function saveToken(tokenData) {
    fs.writeFileSync(getAuthPaths().token, JSON.stringify(tokenData, null, 2), 'utf8')
}

function saveConfig(configData) {
    fs.writeFileSync(getAuthPaths().config, JSON.stringify(configData, null, 2), 'utf8')
}

/**
 * 检查 JWT exp 剩余有效期是否超过给定阈值（秒）
 */
function isTokenValid(tokenData, minTtlSeconds = REFRESH_THRESHOLD_SEC, nowSeconds = Math.floor(Date.now() / 1000)) {
    if (!tokenData || typeof tokenData.access_token !== 'string') return false
    try {
        const payload = tokenData.access_token.split('.')[1]
        if (!payload) return false
        const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
        if (typeof decoded.exp !== 'number') return false
        return decoded.exp > nowSeconds + minTtlSeconds
    } catch (err) {
        console.warn('Could not parse token expiry, treating as invalid:', err.message)
        return false
    }
}

async function requestOAuthToken(params, fetchImpl = fetch) {
    const res = await fetchImpl(OSU_TOKEN_URL, {
        method: 'POST',
        headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams(params).toString(),
        signal: AbortSignal.timeout(10000)
    })
    if (!res.ok) {
        throw new Error(`OAuth token HTTP ${res.status}`)
    }
    const data = await res.json()
    if (!data?.access_token) {
        throw new Error(`OAuth token response missing access_token: ${JSON.stringify(data)}`)
    }
    return data
}

// Exchange an authorization code for an access token via osu! OAuth.
async function exchangeCodeForToken(code, clientId, clientSecret, fetchImpl = fetch) {
    return requestOAuthToken({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: REDIRECT_URI
    }, fetchImpl)
}

/**
 * 使用 refresh_token 静默换取新一组 24 小时 OAuth 凭据
 */
async function refreshAccessToken(refreshToken, clientId, clientSecret, fetchImpl = fetch) {
    const data = await requestOAuthToken({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
        scope: OAUTH_SCOPES
    }, fetchImpl)
    return {
        ...data,
        refresh_token: data.refresh_token || refreshToken
    }
}

// Build the full OAuth authorization URL.
function buildAuthUrl(clientId) {
    const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: REDIRECT_URI,
        response_type: 'code',
        scope: OAUTH_SCOPES,
        state: Math.random().toString(36).slice(2)
    })
    return `${OSU_AUTH_BASE}?${params.toString()}`
}

// Wait for the osu! OAuth redirect to localhost:8084 by intercepting it inside
// the Electron login window via will-redirect. No HTTP server is needed —
// Electron sees the 3xx redirect before it hits the network and we cancel it.
function waitForAuthCode(loginWindow) {
    return new Promise((resolve, reject) => {
        let settled = false

        function settle(fn, value) {
            if (settled) return
            settled = true
            fn(value)
        }

        loginWindow.webContents.on('will-redirect', (event, url) => {
            let parsed
            try { parsed = new URL(url) } catch { return }
            if (parsed.hostname !== 'localhost' || parsed.port !== '8084') return

            event.preventDefault()

            const code = parsed.searchParams.get('code')
            const error = parsed.searchParams.get('error')

            if (error) {
                settle(reject, new Error(`OAuth error: ${error}`))
            } else if (code) {
                settle(resolve, code)
            } else {
                settle(reject, new Error('OAuth redirect contained neither code nor error'))
            }
        })

        loginWindow.on('closed', () => {
            settle(reject, new Error('Login window was closed before authentication completed'))
        })
    })
}

function waitForConfig(configWindow) {
    const { ipcMain } = require('electron')
    return new Promise((resolve, reject) => {
        let settled = false

        function settle(fn, value) {
            if (settled) return
            settled = true
            ipcMain.removeHandler('SendConfig')
            fn(value)
        }

        ipcMain.removeHandler('SendConfig')
        ipcMain.handle('SendConfig', (event, client_id, client_secret) => {
            settle(resolve, { client_id, client_secret })
        })

        configWindow.on('closed', () => {
            settle(reject, new Error('Login window was closed before authentication completed'))
        })
    })
}

// Full OAuth flow: opens the auth URL in a new BrowserWindow, intercepts the
// redirect to localhost:8084, exchanges the code, saves the token, and returns
// the access_token string.
//
// createLoginWindow(url) must be provided by the caller (main process) since
// this module has no Electron dependency.
async function startOAuthFlow(createLoginWindow, createConfigPopup) {
    let config = readConfig()
    let configNeedsSave = false
    if (config == null) {
        const configWindow = createConfigPopup()
        try {
            config = await waitForConfig(configWindow)
            configNeedsSave = true
        } finally {
            if (!configWindow.isDestroyed()) configWindow.close()
        }
    }
    const authUrl = buildAuthUrl(config.client_id)
    const loginWindow = createLoginWindow(authUrl)

    let code
    try {
        code = await waitForAuthCode(loginWindow)
    } finally {
        if (!loginWindow.isDestroyed()) loginWindow.close()
    }

    console.log('Auth code received, exchanging for token...')
    const tokenData = await exchangeCodeForToken(code, config.client_id, config.client_secret)
    console.log('Token exchange response keys:', Object.keys(tokenData))
    if (configNeedsSave) saveConfig(config)
    saveToken(tokenData)
    return tokenData.access_token
}

/**
 * 按“余量充足直接复用 -> refresh_token 静默续期 -> 尚未硬过期时降级复用 -> 重新网页授权”顺序获取 access_token
 */
async function resolveAccessToken({
    readTokenFn = readToken,
    saveTokenFn = saveToken,
    readConfigFn = readConfig,
    refreshFn = refreshAccessToken,
    oauthFn,
    nowSeconds
}) {
    const saved = readTokenFn()
    if (isTokenValid(saved, REFRESH_THRESHOLD_SEC, nowSeconds)) {
        console.log('Using saved access token')
        return saved.access_token
    }
    if (saved?.refresh_token) {
        let config = null
        try {
            config = readConfigFn()
        } catch (err) {
            console.warn('Could not read config.json for token refresh:', err.message)
        }
        if (config?.client_id && config?.client_secret) {
            try {
                console.log('Refreshing access token via refresh_token...')
                const refreshed = await refreshFn(saved.refresh_token, config.client_id, config.client_secret)
                saveTokenFn(refreshed)
                return refreshed.access_token
            } catch (err) {
                console.warn('Token refresh failed:', err.message)
                if (isTokenValid(saved, MIN_USABLE_TTL_SEC, nowSeconds)) {
                    console.warn('Falling back to existing unexpired access token')
                    return saved.access_token
                }
            }
        }
    }
    if (isTokenValid(saved, MIN_USABLE_TTL_SEC, nowSeconds)) {
        return saved.access_token
    }
    console.log('No valid token found, starting OAuth flow')
    return await oauthFn()
}

async function getAccessToken(createLoginWindow, createConfigPopup) {
    return resolveAccessToken({
        oauthFn: () => startOAuthFlow(createLoginWindow, createConfigPopup)
    })
}

module.exports = {
    REFRESH_THRESHOLD_SEC,
    getAccessToken,
    resolveAccessToken,
    refreshAccessToken,
    readConfig,
    readToken,
    saveToken,
    isTokenValid
}
