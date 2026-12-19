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

// One instance per main process. Never share a room's mutable User objects.
function createProfiles(server, { fetchImpl = fetch, now = Date.now, onError = () => {} } = {}) {
    const cache = new Map()
    const pending = new Map()
    let generation = 0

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
            if (!profile?.avatar_url || !senders.has(profile.id)) continue
            remember(profile)
            // A lookup started before this live event must not replace its sender.
            pending.get(profile.id)?.live.set(profile.id, profile)
        }
    }

    function seedHistory(messages, started) {
        if (started !== generation || !Array.isArray(messages)) return
        for (const message of messages) {
            const profile = compact(message?.sender)
            if (!profile?.avatar_url || (message.sender_id != null && message.sender_id !== profile.id)) continue
            if (!pending.has(profile.id) && !(cache.get(profile.id)?.expires > now())) remember(profile)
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

    function remember(profile) {
        cache.delete(profile.id)
        cache.set(profile.id, { profile, expires: now() + TTL })
        if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value)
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

    async function load(ids, token, batch) {
        const url = new URL('https://' + server + '/api/v2/users')
        for (const id of ids) url.searchParams.append('ids[]', id)
        const found = new Map()
        try {
            const data = await request(url, token)
            if (!Array.isArray(data?.users)) throw new Error('Invalid users response')
            for (const user of data.users) {
                const profile = compact(user)
                if (!profile || pending.get(profile.id) !== batch || batch.live.has(profile.id)) continue
                remember(profile)
                found.set(profile.id, profile)
            }
        } catch (error) {
            onError(error)
        } finally {
            for (const id of ids) {
                if (pending.get(id) !== batch) continue
                if (batch.live.has(id)) found.set(id, batch.live.get(id))
                pending.delete(id)
            }
        }
        return found
    }

    async function byIds(ids, token) {
        if (!Array.isArray(ids) || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
            throw new Error('Invalid user IDs')
        }
        const output = {}
        const missing = []
        const waiting = new Map()
        for (const id of new Set(ids)) {
            const hit = cache.get(id)
            if (hit && hit.expires > now()) output[id] = hit.profile
            else if (pending.has(id)) waiting.set(id, pending.get(id))
            else missing.push(id)
        }
        for (let i = 0; i < missing.length; i += MAX_BATCH) {
            const chunk = missing.slice(i, i + MAX_BATCH)
            const batch = { live: new Map() }
            for (const id of chunk) {
                pending.set(id, batch)
                waiting.set(id, batch)
            }
            batch.promise = load(chunk, token, batch)
        }
        await Promise.all(Array.from(waiting, async ([id, batch]) => {
            const profile = (await batch.promise).get(id)
            if (profile) output[id] = profile
        }))
        return output
    }

    return { byIds, byName, invalidate, seedChat, seedHistory, get generation() { return generation } }
}

module.exports = { createProfiles }
