const REPO_OWNER = 'MizuIro-H'
const REPO_NAME = 'apl-ref-mzir'
const LATEST_RELEASE_API = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`
const ALLOWED_RELEASE_URL_PREFIX = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/`

/**
 * 解析版本号（支持标准 SemVer 与 `-mzir` / `-mzir-N` 修订后缀）
 * @param {string} raw
 * @returns {{ major: number, minor: number, patch: number, mzirRev: number } | null}
 */
function parseVersion(raw) {
    if (typeof raw !== 'string') return null
    const cleaned = raw.trim().replace(/^v/i, '')
    const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-mzir(?:-(\d+))?)?$/i)
    if (!match) return null
    const hasMzir = /-mzir/i.test(cleaned)
    let mzirRev = 0
    if (hasMzir) {
        mzirRev = match[4] != null ? parseInt(match[4], 10) : 1
    }
    return {
        major: parseInt(match[1], 10),
        minor: parseInt(match[2], 10),
        patch: parseInt(match[3], 10),
        mzirRev
    }
}

/**
 * 比较两个版本字符串；a > b 返回 1，a < b 返回 -1，相等或无法解析返回 0
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareVersions(a, b) {
    const va = parseVersion(a)
    const vb = parseVersion(b)
    if (!va || !vb) return 0
    for (const key of ['major', 'minor', 'patch', 'mzirRev']) {
        if (va[key] > vb[key]) return 1
        if (va[key] < vb[key]) return -1
    }
    return 0
}

/**
 * 校验 Release 链接是否属于当前 Fork 的官方发布页，避免打开不受信任 URL
 * @param {string} url
 * @returns {boolean}
 */
function isSafeReleaseUrl(url) {
    return typeof url === 'string' && url.startsWith(ALLOWED_RELEASE_URL_PREFIX)
}

/**
 * 检查 GitHub Releases 是否有更新版本（失败静默返回，不抛出异常）
 * @param {string} currentVersion
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 */
async function checkForUpdates(currentVersion, { fetchImpl = fetch, timeoutMs = 5000 } = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()
    try {
        const res = await fetchImpl(LATEST_RELEASE_API, {
            method: 'GET',
            headers: {
                Accept: 'application/vnd.github+json',
                'User-Agent': `apl-ref-mzir/${currentVersion}`
            },
            signal: controller.signal
        })
        if (!res.ok) {
            return { hasUpdate: false, currentVersion, error: `HTTP ${res.status}` }
        }
        const data = await res.json()
        if (!data || data.draft) {
            return { hasUpdate: false, currentVersion }
        }
        const latestVersion = typeof data.tag_name === 'string' ? data.tag_name.trim() : ''
        const releaseUrl = typeof data.html_url === 'string' ? data.html_url.trim() : ''
        if (!latestVersion || !isSafeReleaseUrl(releaseUrl)) {
            return { hasUpdate: false, currentVersion }
        }
        const hasUpdate = compareVersions(latestVersion, currentVersion) > 0
        return {
            hasUpdate,
            currentVersion,
            latestVersion,
            releaseUrl,
            name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : latestVersion
        }
    } catch (err) {
        return { hasUpdate: false, currentVersion, error: err?.message ?? String(err) }
    } finally {
        clearTimeout(timer)
    }
}

module.exports = {
    LATEST_RELEASE_API,
    ALLOWED_RELEASE_URL_PREFIX,
    parseVersion,
    compareVersions,
    isSafeReleaseUrl,
    checkForUpdates
}
