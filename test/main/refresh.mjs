import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { createChat } from '../../src/main/chat.js'
import { refreshRooms } from '../../src/main/refresh.js'
import { createProfiles } from '../../src/main/profiles.js'

function sockets() {
    const opened = []
    const messages = []
    const chat = createChat({
        retryMs: 30, timeoutMs: 25,
        onMessage: msg => messages.push(msg),
        connect() {
            const ws = Object.assign(new EventEmitter(), {
                readyState: 0, subscriptions: 0, probes: 0,
                send(text) { assert.equal(JSON.parse(text).event, 'chat.start'); this.subscriptions++ },
                ping() { this.probes++; queueMicrotask(() => this.emit('pong')) },
                terminate() { this.readyState = 3; this.emit('close') }
            })
            opened.push(ws)
            queueMicrotask(() => { ws.readyState = 1; ws.emit('open') })
            return ws
        }
    })
    return { chat, opened, messages }
}

test('chat shares a connection and probe, cancels backoff and ignores old messages', async () => {
    const { chat, opened, messages } = sockets()
    assert.equal(await chat.ensure(), true)
    await Promise.all([chat.ensure(), chat.ensure()])
    assert.equal(opened.length, 1)
    assert.equal(opened[0].probes, 1)
    assert.equal(opened[0].subscriptions, 1)
    opened[0].terminate()
    await Promise.all([chat.ensure(), chat.ensure()])
    opened[0].emit('message', 'stale')
    opened[1].emit('message', 'new')
    assert.deepEqual(messages, ['new'])
    assert.equal(opened[1].subscriptions, 1)
    chat.stop()
    await wait(50)
    assert.equal(opened.length, 2)
})

test('an open but unresponsive socket is replaced exactly once', async () => {
    const { chat, opened } = sockets()
    await chat.ensure()
    opened[0].ping = () => {}
    assert.equal(await chat.ensure(), true)
    assert.equal(opened.length, 2)
    assert.equal(opened[1].subscriptions, 1)
    chat.stop()
})

const user = id => ({ id, username: 'U' + id, avatar_url: 'url' })

function fixture() {
    const log = []
    const profiles = createProfiles('example.test', { fetchImpl: async url => {
        const ids = url.searchParams.getAll('ids[]').map(Number)
        log.push(ids)
        return Response.json({ users: ids.map(user) })
    } })
    const api = {
        profiles, roomIds: [],
        client: {
            reconnect: async () => log.push('connect'),
            ListRooms: async () => ({ room_ids: [1, 2] })
        },
        chat: { ensure: async () => { log.push('chat'); return true } },
        join: async id => ({ players: [{ user_id: id }], referees: [{ user_id: 10 }] }),
        deliver: payload => log.push('sync' + payload.roomId),
        publishList: ids => log.push('list' + ids.length)
    }
    return { api, log, profiles }
}

test('Home reconnects and refreshes the list with zero open rooms', async () => {
    const { api, log } = fixture()
    const result = await refreshRooms(api)
    assert.deepEqual(result.issues, [])
    assert.deepEqual(log.sort(), ['chat', 'connect', 'list2'])
})

test('Home and scoped refresh deliver all open rooms and only reload selected profiles', async () => {
    const { api, log, profiles } = fixture()
    api.roomIds = [1, 2, 2]
    await profiles.byIds([1, 2, 10, 77], 'mock')
    log.length = 0
    const normal = await refreshRooms(api, 2)
    assert.deepEqual(normal.synced.map(s => s.reloadProfiles), [false, false])
    assert.equal(log.some(Array.isArray), false)
    const scoped = await refreshRooms(api, 2, { hard: true, ids: [2, 10, 99] })
    assert.deepEqual(scoped.synced.map(s => s.reloadProfiles), [false, true])
    assert.equal(scoped.roomResult.roomId, 2)
    assert.equal(log.some(Array.isArray), false)
    // 房间 2 的名单与额外传入 ID 已被精准失效，而房间 1 与 77 的缓存依然保留
    await profiles.byIds([1, 2, 10, 77], 'mock')
    assert.deepEqual(log.filter(Array.isArray), [[2, 10]])
    log.length = 0
    const all = await refreshRooms(api, null, { hard: true })
    assert.deepEqual(all.synced.map(s => s.reloadProfiles), [true, true])
    await profiles.byIds([1, 2, 77], 'mock')
    assert.deepEqual(log.filter(Array.isArray), [[1, 2, 77]])
})

test('chat recovery runs even on reconnect failure and partial failures are reported', async () => {
    const { api } = fixture()
    api.roomIds = [1, 2]
    const fail = async () => { throw new Error('offline') }
    api.chat.ensure = fail
    api.client.ListRooms = fail
    const join = api.join
    api.join = id => id === 1 ? fail() : join(id)
    const result = await refreshRooms(api, 1)
    assert.deepEqual(result.issues, ['room 1', 'room list', 'chat connection'])
    assert.equal(result.synced[1].success, true)
    api.client.reconnect = fail
    assert.deepEqual((await refreshRooms(api)).issues, ['referee connection', 'chat connection'])
})

test('sender data primes other rooms without HTTP and stale history cannot replace it', async () => {
    const { profiles, log } = fixture()
    const old = { ...user(1), username: 'old' }
    profiles.seedChat({ users: [user(1), user(3)], messages: [{ sender_id: 1 }] })
    profiles.seedChat({ users: [{ id: 1, username: 'bad' }], messages: [{ sender_id: 1 }] })
    profiles.seedHistory([{ sender: old }, { sender: user(2) }], profiles.generation)
    const result = await profiles.byIds([1, 2], 'mock')
    assert.equal(result[1].username, 'U1')
    assert.equal(result[2].username, 'U2')
    assert.deepEqual(log, [])
    await profiles.byIds([3], 'mock')
    assert.deepEqual(log, [[3]])
})

test('old HTTP and history cannot repopulate a forced refresh or delete its pending request', async () => {
    const requests = []
    const profiles = createProfiles('example.test', { fetchImpl: () => {
        const next = Promise.withResolvers()
        requests.push(next)
        return next.promise
    } })
    const first = profiles.byIds([1])
    const start = profiles.generation
    profiles.invalidate([1])
    profiles.seedHistory([{ sender: user(1) }], start)
    const second = profiles.byIds([1])
    requests[0].resolve(Response.json({ users: [user(1)] }))
    assert.deepEqual(await first, {})
    const third = profiles.byIds([1])
    assert.equal(requests.length, 2)
    requests[1].resolve(Response.json({ users: [{ ...user(1), username: 'new' }] }))
    for (const result of await Promise.all([second, third])) assert.equal(result[1].username, 'new')
})

test('live chat beats older roster HTTP and the first response still resolves', async () => {
    const response = Promise.withResolvers()
    const profiles = createProfiles('example.test', { fetchImpl: () => response.promise })
    const first = profiles.byIds([1])
    profiles.seedChat({ users: [{ ...user(1), username: 'Live' }], messages: [{ sender_id: 1 }] })
    response.resolve(Response.json({ users: [user(1)] }))
    assert.equal((await first)[1].username, 'Live')
    assert.equal((await profiles.byIds([1]))[1].username, 'Live')
})

test('periodic heartbeat probes and replaces a dead chat socket automatically', async () => {
    const opened = []
    const chat = createChat({
        retryMs: 20,
        timeoutMs: 20,
        heartbeatMs: 35,
        onMessage: () => {},
        connect() {
            const ws = Object.assign(new EventEmitter(), {
                readyState: 0,
                send() {},
                ping() {
                    if (opened.length > 1) queueMicrotask(() => this.emit('pong'))
                },
                terminate() { this.readyState = 3; this.emit('close') }
            })
            opened.push(ws)
            queueMicrotask(() => { ws.readyState = 1; ws.emit('open') })
            return ws
        }
    })
    await wait(95)
    chat.stop()
    assert.ok(opened.length >= 2, 'Expected dead socket to be replaced by background heartbeat')
})
