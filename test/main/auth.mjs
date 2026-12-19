import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
    REFRESH_THRESHOLD_SEC,
    isTokenValid,
    refreshAccessToken,
    resolveAccessToken
} = require('../../src/auth.js')

function makeJwt(exp) {
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
    const payload = Buffer.from(JSON.stringify({ exp })).toString('base64url')
    return `${header}.${payload}.sig`
}

test('reuses saved access_token directly when remaining TTL exceeds 6 hours', async () => {
    const now = 1_700_000_000
    const freshToken = makeJwt(now + REFRESH_THRESHOLD_SEC + 3600)
    let refreshCalled = false
    let oauthCalled = false

    const token = await resolveAccessToken({
        nowSeconds: now,
        readTokenFn: () => ({ access_token: freshToken, refresh_token: 'rt-1' }),
        readConfigFn: () => ({ client_id: '1', client_secret: 'sec' }),
        saveTokenFn: () => {},
        refreshFn: async () => { refreshCalled = true; return {} },
        oauthFn: async () => { oauthCalled = true; return 'oauth-tok' }
    })

    assert.equal(token, freshToken)
    assert.equal(refreshCalled, false)
    assert.equal(oauthCalled, false)
    assert.equal(isTokenValid({ access_token: freshToken }, REFRESH_THRESHOLD_SEC, now), true)
})

test('silently refreshes when token is expired or has less than 6 hours left', async () => {
    const now = 1_700_000_000
    const nearExpiry = makeJwt(now + 1800)
    const renewedJwt = makeJwt(now + 86400)
    let savedData = null

    const token = await resolveAccessToken({
        nowSeconds: now,
        readTokenFn: () => ({ access_token: nearExpiry, refresh_token: 'rt-old' }),
        readConfigFn: () => ({ client_id: '42', client_secret: 'secret' }),
        saveTokenFn: (d) => { savedData = d },
        refreshFn: (rt, cid, sec) => refreshAccessToken(rt, cid, sec, async (url, opts) => {
            assert.match(String(url), /\/oauth\/token$/)
            const params = new URLSearchParams(opts.body)
            assert.equal(params.get('grant_type'), 'refresh_token')
            assert.equal(params.get('refresh_token'), 'rt-old')
            assert.equal(params.get('client_id'), '42')
            assert.equal(params.get('client_secret'), 'secret')
            return Response.json({ access_token: renewedJwt })
        }),
        oauthFn: async () => { throw new Error('Should not trigger browser OAuth') }
    })

    assert.equal(token, renewedJwt)
    assert.deepEqual(savedData, { access_token: renewedJwt, refresh_token: 'rt-old' })
})

test('falls back to unexpired token on transient refresh error, or runs OAuth if expired', async () => {
    const now = 1_700_000_000
    const stillUsable = makeJwt(now + 3600)
    const alreadyExpired = makeJwt(now - 10)

    const fallback = await resolveAccessToken({
        nowSeconds: now,
        readTokenFn: () => ({ access_token: stillUsable, refresh_token: 'rt' }),
        readConfigFn: () => ({ client_id: '1', client_secret: 's' }),
        saveTokenFn: () => {},
        refreshFn: async () => { throw new Error('network down') },
        oauthFn: async () => 'from-browser'
    })
    assert.equal(fallback, stillUsable)

    const browser = await resolveAccessToken({
        nowSeconds: now,
        readTokenFn: () => ({ access_token: alreadyExpired, refresh_token: 'rt' }),
        readConfigFn: () => ({ client_id: '1', client_secret: 's' }),
        saveTokenFn: () => {},
        refreshFn: async () => { throw new Error('invalid_grant') },
        oauthFn: async () => 'from-browser'
    })
    assert.equal(browser, 'from-browser')
})
