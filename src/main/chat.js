/**
 * 管理唯一的聊天 WebSocket 连接、Ping/Pong 健康探针、后台心跳与指数退避重连
 */
function createChat({ connect, onMessage, retryMs = 1000, timeoutMs = 6000, heartbeatMs = 60000 }) {
    let socket, opening, checking, timer, heartbeat
    let stopped = false
    let failures = 0

    function retry() {
        if (stopped || timer) return
        timer = setTimeout(() => {
            timer = null
            open()
        }, Math.min(retryMs * 2 ** failures++, 16000))
    }

    function open() {
        if (opening) return opening
        if (stopped) return Promise.resolve(false)
        clearTimeout(timer)
        timer = null
        let ws
        try {
            ws = connect()
        } catch {
            retry()
            return Promise.resolve(false)
        }
        socket = ws
        const ready = Promise.withResolvers()
        opening = ready.promise
        const timeout = setTimeout(failed, timeoutMs)
        function failed() {
            if (socket !== ws) return
            clearTimeout(timeout)
            socket = null
            opening = null
            ready.resolve(false)
            if (ws.readyState !== 3) ws.terminate()
            retry()
        }
        ws.once('open', () => {
            if (socket !== ws) return
            try {
                ws.send(JSON.stringify({ event: 'chat.start' }))
            } catch {
                failed()
                return
            }
            clearTimeout(timeout)
            failures = 0
            opening = null
            ready.resolve(true)
        })
        ws.on('message', buffer => {
            if (socket === ws && !stopped) onMessage(buffer.toString())
        })
        ws.once('close', failed)
        ws.on('error', failed)
        return ready.promise
    }

    async function probe() {
        if (opening) return opening
        if (!socket || socket.readyState !== 1) return open()
        const ws = socket
        const alive = await new Promise(resolve => {
            const timeout = setTimeout(() => finish(false), timeoutMs)
            const pong = () => finish(true)
            const close = () => finish(false)
            function finish(ok) {
                clearTimeout(timeout)
                ws.off('pong', pong)
                ws.off('close', close)
                resolve(ok)
            }
            ws.once('pong', pong)
            ws.once('close', close)
            try { ws.ping() } catch { close() }
        })
        if (alive && socket === ws && !stopped) return true
        if (socket === ws) ws.terminate()
        if (socket && socket !== ws && socket.readyState === 1) return true
        return open()
    }

    function ensure() {
        if (!checking) checking = probe().finally(() => { checking = null })
        return checking
    }

    function stop() {
        stopped = true
        clearTimeout(timer)
        clearInterval(heartbeat)
        socket?.terminate()
    }

    if (heartbeatMs > 0) {
        heartbeat = setInterval(() => {
            if (!stopped) ensure()
        }, heartbeatMs)
        heartbeat.unref?.()
    }

    open()
    return { ensure, stop }
}

module.exports = { createChat }
