const MAX_BATCH = 50
const CACHE_LIMIT = 512
const TTL = 30 * 60 * 1000

function compact(user) {
    if (!Number.isSafeInteger(user?.id) || user.id <= 0 ||
        typeof user.username !== 'string' || !user.username.trim()) return null
    return Object.freeze({
        id: user.id,
        username: user.username,
        avatar_url: typeof user.avatar_url === 'string' ? user.avatar_url : ''
    })
}

/**
 * 主进程级共享用户资料缓存（仅存只读身份字段，各房间状态仍由渲染层独立维护）
 */
function createProfiles(server, { fetchImpl = fetch, now = Date.now, onError = () => {} } = {}) {
    const cache = new Map()
    const pending = new Map()
    let generation = 0

    function getFresh(id) {
        const hit = cache.get(id)
        return hit && hit.expires > now() ? hit.profile : null
    }

    function remember(profile) {
        cache.delete(profile.id)
        cache.set(profile.id, { profile, expires: now() + TTL })
        if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value)
    }

    function invalidate(ids = null) {
        generation++
        if (ids === null) {
            cache.clear()
            pending.clear()
            return
        }
        for (const id of ids) {
            cache.delete(id)
            pending.delete(id)
        }
    }

    function seedChat(data) {
        if (!Array.isArray(data?.messages) || !Array.isArray(data.users)) return
        const senders = new Set(data.messages.map(m => m?.sender_id))
        for (const row of data.users) {
            const profile = compact(row)
            if (profile?.avatar_url && senders.has(profile.id)) {
                remember(profile)
            }
        }
    }

    function seedHistory(messages, started) {
        if (started !== generation || !Array.isArray(messages)) return
        for (const message of messages) {
            const profile = compact(message?.sender)
            if (!profile?.avatar_url || (message.sender_id != null && message.sender_id !== profile.id)) continue
            if (!pending.has(profile.id) && !getFresh(profile.id)) remember(profile)
        }
    }

    async function request(url, token) {
        const response = await fetchImpl(url, {
            headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
            signal: AbortSignal.timeout(6000),
            redirect: 'error'
        })
        if (!response.ok) throw new Error('HTTP ' + response.status)
        return response.json()
    }

    async function byName(name, token) {
        if (typeof name !== 'string' || !name.trim()) throw new Error('Invalid username')
        const url = new URL('https://' + server + '/api/v2/users/' + encodeURIComponent(name) + '/osu')
        url.searchParams.set('key', 'username')
        const started = generation
        const profile = compact(await request(url, token))
        if (!profile) throw new Error('Invalid profile')
        if (started === generation) remember(profile)
        return profile
    }

    async function loadBatch(ids, token) {
        const url = new URL('https://' + server + '/api/v2/users')
        for (const id of ids) url.searchParams.append('ids[]', id)
        const promise = (async () => {
            const found = new Map()
            try {
                const data = await request(url, token)
                if (!Array.isArray(data?.users)) throw new Error('Invalid users response')
                for (const user of data.users) {
                    const profile = compact(user)
                    if (!profile || pending.get(profile.id) !== promise) continue
                    // 若请求途中实时聊天已写入更新的缓存，直接复用最新缓存而不覆盖
                    const live = getFresh(profile.id)
                    if (live) {
                        found.set(profile.id, live)
                    } else {
                        remember(profile)
                        found.set(profile.id, profile)
                    }
                }
            } catch (error) {
                onError(error)
            } finally {
                for (const id of ids) {
                    if (pending.get(id) === promise) {
                        const live = getFresh(id)
                        if (live && !found.has(id)) found.set(id, live)
                        pending.delete(id)
                    }
                }
            }
            return found
        })()
        for (const id of ids) pending.set(id, promise)
        return promise
    }

    async function byIds(ids, token) {
        if (!Array.isArray(ids) || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
            throw new Error('Invalid user IDs')
        }
        const output = {}
        const missing = []
        const waiting = new Map()
        for (const id of new Set(ids)) {
            const hit = getFresh(id)
            if (hit) output[id] = hit
            else if (pending.has(id)) waiting.set(id, pending.get(id))
            else missing.push(id)
        }
        for (let i = 0; i < missing.length; i += MAX_BATCH) {
            const chunk = missing.slice(i, i + MAX_BATCH)
            const promise = loadBatch(chunk, token)
            for (const id of chunk) waiting.set(id, promise)
        }
        await Promise.all(Array.from(waiting, async ([id, promise]) => {
            const profile = (await promise).get(id)
            if (profile) output[id] = profile
        }))
        return output
    }

    return { byIds, byName, invalidate, seedChat, seedHistory, get generation() { return generation } }
}

module.exports = { createProfiles }
