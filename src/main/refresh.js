// Manual refresh is shared by Home, tabs and detached windows.
async function refreshRooms({ client, chat, profiles, roomIds, join, deliver, publishList },
    requested = null, { hard = false, ids = [] } = {}) {
    const issues = []
    const synced = []
    const chatReady = Promise.resolve().then(() => chat.ensure()).catch(() => false)
    const all = requested == null
    const scope = new Set(roomIds)
    if (!all) scope.add(requested)
    const refreshed = new Set()
    const requests = []
    if (hard && all) profiles.invalidate()
    let connected = false
    try {
        await client.reconnect()
        connected = true
    } catch {
        issues.push('referee connection')
    }
    if (connected) {
        for (const roomId of scope) {
            const reload = hard && (all || roomId === requested)
            const payload = { roomId, success: false, reloadProfiles: reload }
            try {
                payload.data = await join(roomId)
                if (!payload.data) throw new Error('No room data')
                payload.success = true
            } catch (error) {
                payload.error = error.message
                issues.push('room ' + roomId)
            }
            if (reload) {
                const roster = [...(payload.data?.players ?? []), ...(payload.data?.referees ?? [])]
                const targets = new Set(roster.map(p => p.user_id))
                if (!all) for (const id of ids) targets.add(id)
                const fresh = [...targets].filter(id => !refreshed.has(id))
                for (const id of fresh) refreshed.add(id)
                if (fresh.length) {
                    profiles.invalidate(fresh)
                    requests.push(profiles.byIds(fresh, client.accessToken).then(result =>
                        fresh.filter(id => !result[id]).length).catch(() => fresh.length))
                }
            }
            synced.push(payload)
            deliver(payload)
        }
        try {
            const list = await client.ListRooms()
            if (!Array.isArray(list?.room_ids)) throw new Error('Invalid room list')
            publishList(list.room_ids)
        } catch {
            issues.push('room list')
        }
    }
    const chatConnected = await chatReady
    if (!chatConnected) issues.push('chat connection')
    const missing = (await Promise.all(requests)).reduce((a, b) => a + b, 0)
    if (missing) issues.push(missing + ' profile(s) unavailable')
    return { synced, roomResult: synced.find(r => r.roomId === requested) ?? null,
        issues, connected, chatConnected }
}

module.exports = { refreshRooms }
