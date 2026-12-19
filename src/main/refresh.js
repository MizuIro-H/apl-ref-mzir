/**
 * 统一处理 Home、标签页与拆出窗口的手动刷新（Shift 强刷仅失效对应范围缓存，由各房间渲染层统一按需拉取）
 */
async function refreshRooms({ client, chat, profiles, roomIds, join, deliver, publishList },
    requested = null, { hard = false, ids = [] } = {}) {
    const issues = []
    const synced = []
    const chatReady = Promise.resolve().then(() => chat.ensure()).catch(() => false)
    const all = requested == null
    const scope = new Set(roomIds)
    if (!all) scope.add(requested)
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
            if (reload && !all) {
                const roster = [...(payload.data?.players ?? []), ...(payload.data?.referees ?? [])]
                const targets = new Set([...roster.map(p => p.user_id), ...ids])
                if (targets.size > 0) profiles.invalidate(targets)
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
    return {
        synced,
        roomResult: synced.find(r => r.roomId === requested) ?? null,
        issues,
        connected,
        chatConnected
    }
}

module.exports = { refreshRooms }
