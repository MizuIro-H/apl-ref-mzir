import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createProfiles } from '../../src/main/profiles.js'

function user(id) {
    return { id, username: 'U' + id, avatar_url: 'a', team: 'red', mods: ['HD'], status: 'ready' }
}

function mock(respond = ids => ids.map(user), now) {
    const calls = []
    const errors = []
    const api = createProfiles('example.test', {
        now,
        onError: e => errors.push(e),
        fetchImpl: async (url, options) => {
            const ids = url.searchParams.getAll('ids[]').map(Number)
            calls.push(ids)
            assert.ok(options.signal)
            assert.equal(options.headers.Authorization, 'Bearer mock')
            const users = await respond(ids, url)
            return users instanceof Response ? users : Response.json({ users })
        }
    })
    return { calls, errors, query: ids => api.byIds(ids, 'mock'), name: str => api.byName(str, 'mock') }
}

test('deduplicates overlapping windows and retains only public identity fields', async () => {
    const { calls, query } = mock(ids => [...ids].reverse().map(user))
    const [a, b] = await Promise.all([query([1, 2, 1]), query([2, 3])])
    assert.deepEqual(calls, [[1, 2], [3]])
    assert.deepEqual(a[2], { id: 2, username: 'U2', avatar_url: 'a' })
    assert.deepEqual(b[2], a[2])
    assert.ok(Object.isFrozen(a[2]))
    await query([3, 2, 1])
    assert.equal(calls.length, 2)
})

test('splits large rosters, skips empty queries and rejects invalid ids', async () => {
    const { calls, query } = mock()
    assert.deepEqual(await query([]), {})
    await assert.rejects(query([1, '2']))
    const all = await query(Array.from({ length: 101 }, (_, i) => i + 1))
    assert.equal(Object.keys(all).length, 101)
    assert.deepEqual(calls.map(c => c.length), [50, 50, 1])
})

test('missing, malformed and unsolicited profiles are never cached', async () => {
    const { query, calls } = mock(() => [user(1), { id: 2 }, user(4)])
    assert.deepEqual(Object.keys(await query([1, 2, 3])), ['1'])
    await query([1, 2, 3, 4])
    assert.deepEqual(calls[1], [2, 3, 4])
})

test('timeout and HTTP failure release pending lookups for retry', async () => {
    let count = 0
    const { query, errors } = mock(ids => {
        if (++count === 1) throw new DOMException('Timed out', 'TimeoutError')
        if (count === 2) return new Response(null, { status: 503 })
        return ids.map(user)
    })
    assert.deepEqual(await query([1]), {})
    assert.deepEqual(await query([1]), {})
    assert.equal((await query([1]))[1].username, 'U1')
    assert.equal(errors.length, 2)
})

test('expires entries after 30 minutes and bounds cache at 512', async () => {
    let time = 0
    const { query, calls } = mock(undefined, () => time)
    await query([1])
    time = 1799999
    await query([1])
    assert.equal(calls.length, 1)
    time++
    await query([1])
    assert.equal(calls.length, 2)
    await query(Array.from({ length: 512 }, (_, i) => i + 2))
    await query([1, 513])
    assert.deepEqual(calls.at(-1), [1])
})

test('numeric names stay names and prime the correct ID only', async () => {
    const { name, calls, query } = mock((ids, url) => {
        if (ids.length) return ids.map(user)
        assert.equal(url.searchParams.get('key'), 'username')
        assert.equal(url.pathname, '/api/v2/users/123/osu')
        return Response.json({ ...user(9), username: '123' })
    })
    assert.equal((await name('123')).id, 9)
    assert.equal((await query([9, 123]))[9].username, '123')
    assert.deepEqual(calls, [[], [123]])
})
