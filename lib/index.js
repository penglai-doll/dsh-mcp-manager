// dsh-mcp-manager — Host half.
//
// A formal (composition-mounted) plugin that manages MCP server rows in the
// active profile's cordis.patch.yml. Each row mounts the shipped
// `@deepseek-ai/dsh-mcp-client` bridge, which connects one MCP server
// (stdio child process or Streamable HTTP endpoint) and registers its tools
// as `mcp__<serverName>__<toolName>` on ctx.tools.
//
// This package never speaks the MCP protocol itself: it edits the same
// composition file the launcher reads, then reports which rows are live via
// the Loader and which mcp__* tools are currently registered. Because the Web
// profile ships with the `hmr` row disabled, edits take effect on the next
// `dsh web` restart.
//
// Trust: the routes are served on the same host/port as the Web UI itself and
// perform the same mutations a user could make by editing the patch file.
// No auth is added beyond that boundary; keep this plugin on loopback hosts.

import { join } from 'node:path'
import { homedir } from 'node:os'

export const name = 'mcp-manager'
export const inject = ['webServer', 'fs', 'loader', 'tools']

const MCP_MODULE = '@deepseek-ai/dsh-mcp-client'
const PATCH_FILE = 'cordis.patch.yml'

// Cordis FiberState mirror (same mapping as dsh-host-plugin-inventory).
const FIBER_PHASE = { 0: 'pending', 1: 'loading', 2: 'active', 3: 'failed', 4: null, 5: 'unloading' }

function errText(e) {
  if (e == null) return 'unknown error'
  if (typeof e === 'object' && e.message != null) return String(e.message)
  return String(e)
}

function isBlankOrComment(line) {
  const t = String(line).trim()
  return t === '' || t.startsWith('#')
}

function indentOf(line) {
  const m = /^(\s*)\S/.exec(String(line))
  return m ? m[1].length : Infinity
}

// ---- mini YAML subset ------------------------------------------------------
//
// cordis.patch.yml in this deployment uses a small, predictable YAML subset:
// `- insert:` lists, `- id: x` rows, key/value pairs, scalar lists (args),
// scalar maps (env/headers), nested maps (reconnect), and `!!js` tags. The
// parser below covers exactly that subset; anything else in the file is left
// untouched (and never rewritten) because edits splice line ranges.

function parseScalar(raw) {
  const t = String(raw).trim()
  if (t === '') return { value: '' }
  if (t === 'true' || t === 'True' || t === 'TRUE') return { value: true }
  if (t === 'false' || t === 'False' || t === 'FALSE') return { value: false }
  if (t === 'null' || t === 'Null' || t === '~') return { value: null }
  if (/^-?\d+$/.test(t)) return { value: parseInt(t, 10) }
  if (/^-?\d*\.\d+$/.test(t)) return { value: parseFloat(t) }
  const js = /^!!js\s+(.+)$/.exec(t)
  if (js) return { value: js[1], tag: 'js' }
  if (t.startsWith("'") && t.endsWith("'") && t.length >= 2) return { value: t.slice(1, -1).replace(/''/g, "'") }
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) {
    try { return { value: JSON.parse(t) } } catch { return { value: t.slice(1, -1) } }
  }
  return { value: t }
}

// Parse the indented subtree that follows `lines[start]`'s parent line.
// Returns { value, end } where end is the first index not consumed.
function parseBlock(lines, start, parentIndent) {
  let i = start
  while (i < lines.length) {
    if (isBlankOrComment(lines[i])) { i++; continue }
    const ind = indentOf(lines[i])
    if (ind <= parentIndent) return { value: undefined, end: i }
    if (/^\s*-(\s|$)/.test(lines[i])) return parseList(lines, i, ind)
    return parseMap(lines, i, ind)
  }
  return { value: undefined, end: i }
}

function parseMap(lines, start, ind) {
  const out = {}
  let i = start
  while (i < lines.length) {
    const line = String(lines[i])
    if (isBlankOrComment(line)) { i++; continue }
    const li = indentOf(line)
    if (li !== ind) break
    const km = /^(\s*)([A-Za-z0-9_.-]+):(\s*(.*))?$/.exec(line)
    if (!km) { i++; continue }
    const key = km[2]
    const rest = (km[4] || '').trim()
    if (rest === '') {
      const sub = parseBlock(lines, i + 1, li)
      out[key] = sub.value
      i = sub.end
    } else {
      out[key] = parseScalar(rest).value
      i++
    }
  }
  return { value: out, end: i }
}

function parseList(lines, start, ind) {
  const out = []
  let i = start
  while (i < lines.length) {
    const line = String(lines[i])
    if (isBlankOrComment(line)) { i++; continue }
    if (indentOf(line) !== ind) break
    const m = /^(\s*)-(\s+(.*))?$/.exec(line)
    if (!m) break
    const rest = (m[3] || '').trim()
    if (rest === '') {
      const sub = parseBlock(lines, i + 1, ind)
      out.push(sub.value)
      i = sub.end
    } else {
      out.push(parseScalar(rest).value)
      i++
    }
  }
  return { value: out, end: i }
}

// Scan top-level rows (`- id: x` at any indent <= 8, skipping rows inside a
// config subtree). Each row records its id, indent, line range, and the
// name/disabled/config keys parsed from its own block.
function scanRows(lines) {
  const rows = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)- id:\s*(\S+)\s*$/.exec(String(lines[i]))
    if (!m) continue
    const indent = m[1].length
    if (indent > 8) continue
    const row = { id: m[2], indent, start: i, end: i, name: '', disabled: false, dynamicDisabled: false, config: {} }
    let j = i + 1
    while (j < lines.length) {
      const line = String(lines[j])
      if (isBlankOrComment(line)) { j++; continue }
      const li = indentOf(line)
      if (li <= indent) break
      j++
    }
    row.end = j - 1
    // Never let trailing blank/comment lines (which the extension loop skips
    // over while looking for the terminator) count as part of the row block:
    // replace/remove splice by this range and must not eat the next section's
    // comments.
    while (row.end > row.start && isBlankOrComment(lines[row.end])) row.end--
    for (let k = i + 1; k <= row.end; k++) {
      const line = String(lines[k])
      if (isBlankOrComment(line)) continue
      if (indentOf(line) !== indent + 2) continue
      const km = /^(\s*)([A-Za-z0-9_.-]+):(\s*(.*))?$/.exec(line)
      if (!km) continue
      const key = km[2]
      const rest = (km[4] || '').trim()
      if (key === 'name') row.name = parseScalar(rest).value
      else if (key === 'disabled') {
        const v = parseScalar(rest)
        if (v.value === true) row.disabled = true
        else if (v.value === false) row.disabled = false
        else row.dynamicDisabled = true
      } else if (key === 'config' && rest === '') {
        const sub = parseBlock(lines, k + 1, indentOf(line))
        row.config = sub.value || {}
      }
    }
    rows.push(row)
    i = j - 1
  }
  return rows
}

function isMcpRow(row) {
  return typeof row.name === 'string' && row.name.includes('dsh-mcp-client')
}

// ---- form shaping ------------------------------------------------------------

function numOf(v, d) {
  const n = Number(v)
  return Number.isFinite(n) ? n : d
}

function mapOf(v) {
  const out = {}
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const k of Object.keys(v)) out[k] = String(v[k] ?? '')
  }
  return out
}

function rowToForm(r) {
  const c = r.config || {}
  const rc = c.reconnect && typeof c.reconnect === 'object' ? c.reconnect : {}
  return {
    id: r.id,
    disabled: r.disabled,
    dynamicDisabled: r.dynamicDisabled,
    transport: c.transport === 'streamable-http' ? 'streamable-http' : (c.transport === 'stdio' ? 'stdio' : ''),
    serverName: String(c.serverName ?? ''),
    command: String(c.command ?? ''),
    args: Array.isArray(c.args) ? c.args.map((a) => String(a)) : [],
    env: mapOf(c.env),
    cwd: String(c.cwd ?? ''),
    url: String(c.url ?? ''),
    headers: mapOf(c.headers),
    toolCallTimeoutMs: numOf(c.toolCallTimeoutMs, 60000),
    failOnStartupError: !!c.failOnStartupError,
    reconnect: {
      enabled: rc.enabled !== false,
      initialDelayMs: numOf(rc.initialDelayMs, 500),
      maxDelayMs: numOf(rc.maxDelayMs, 30000),
      maxAttempts: numOf(rc.maxAttempts, 10),
    },
  }
}

function normalizeForm(form) {
  const transport = form.transport === 'streamable-http' ? 'streamable-http' : 'stdio'
  const rc = form.reconnect && typeof form.reconnect === 'object' ? form.reconnect : {}
  return {
    transport,
    serverName: String(form.serverName ?? '').trim(),
    command: String(form.command ?? '').trim(),
    args: Array.isArray(form.args) ? form.args.map((a) => String(a)) : [],
    env: mapOf(form.env),
    cwd: String(form.cwd ?? '').trim(),
    url: String(form.url ?? '').trim(),
    headers: mapOf(form.headers),
    toolCallTimeoutMs: numOf(form.toolCallTimeoutMs, 60000),
    failOnStartupError: !!form.failOnStartupError,
    reconnect: {
      enabled: rc.enabled !== false,
      initialDelayMs: numOf(rc.initialDelayMs, 500),
      maxDelayMs: numOf(rc.maxDelayMs, 30000),
      maxAttempts: numOf(rc.maxAttempts, 10),
    },
  }
}

function validateRow(id, form, others) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    return '行 id 只能包含字母、数字、下划线和连字符（最多 64 字符）'
  }
  if (others.some((r) => r.id === id)) return '行 id 已被占用: ' + id
  const sn = String(form.serverName || '').trim()
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(sn)) return 'serverName 需匹配 [A-Za-z0-9_-]{1,32}'
  if (others.some((r) => r.serverName === sn)) return 'serverName 已被其他 MCP 行占用: ' + sn
  const transport = form.transport
  if (transport !== 'stdio' && transport !== 'streamable-http') return 'transport 只能是 stdio 或 streamable-http'
  if (transport === 'stdio') {
    if (!String(form.command || '').trim()) return 'stdio 传输需要 command'
    if (!Array.isArray(form.args)) return 'args 必须是数组'
    for (const k of Object.keys(form.env || {})) {
      if (!/^[A-Za-z0-9_.-]+$/.test(k)) return 'env 键名非法: ' + k
    }
  } else {
    if (!/^https?:\/\//.test(String(form.url || '').trim())) return 'streamable-http 传输需要合法的 http(s) URL'
    for (const k of Object.keys(form.headers || {})) {
      if (!/^[A-Za-z0-9_.-]+$/.test(k)) return 'headers 键名非法: ' + k
    }
  }
  const tto = Number(form.toolCallTimeoutMs ?? 60000)
  if (!Number.isFinite(tto) || tto < 1 || tto > 3600000) return 'toolCallTimeoutMs 需为 1..3600000 的整数'
  if (typeof form.failOnStartupError !== 'boolean') return 'failOnStartupError 必须是布尔值'
  const rc = form.reconnect || {}
  if (typeof rc.enabled !== 'boolean') return 'reconnect.enabled 必须是布尔值'
  for (const k of ['initialDelayMs', 'maxDelayMs', 'maxAttempts']) {
    const v = Number(rc[k])
    if (!Number.isFinite(v) || v < 0 || v > 86400000) return 'reconnect.' + k + ' 需为 0..86400000 的整数'
  }
  return null
}

// ---- YAML emission ------------------------------------------------------------

function yamlScalar(v) {
  const s = String(v)
  if (/^[A-Za-z0-9_\-./+ ]+$/.test(s) && !/^(true|false|null|yes|no|on|off|~)$/i.test(s) && !/^\d/.test(s) && s.trim() === s) return s
  return "'" + s.replace(/'/g, "''") + "'"
}

// Env/header values: `process.env.X` (or an explicit `!!js ...`) becomes a
// loader js expression, everything else a plain string.
function envScalar(v) {
  const s = String(v).trim()
  if (/^process\.env\.[A-Za-z_][A-Za-z0-9_]*$/.test(s)) return '!!js ' + s
  if (s.startsWith('!!js ')) return s
  return yamlScalar(s)
}

function genRowBlock(id, form) {
  const f = normalizeForm(form)
  const L = []
  L.push('    - id: ' + id)
  L.push("      name: '" + MCP_MODULE + "'")
  L.push('      config:')
  const key = '        '
  L.push(key + 'serverName: ' + yamlScalar(f.serverName))
  L.push(key + 'transport: ' + f.transport)
  if (f.transport === 'stdio') {
    L.push(key + 'command: ' + yamlScalar(f.command))
    if (f.args.length) {
      L.push(key + 'args:')
      for (const a of f.args) L.push(key + '  - ' + yamlScalar(a))
    }
    const envKeys = Object.keys(f.env)
    if (envKeys.length) {
      L.push(key + 'env:')
      for (const k of envKeys) L.push(key + '  ' + k + ': ' + envScalar(f.env[k]))
    }
    if (f.cwd) L.push(key + 'cwd: ' + yamlScalar(f.cwd))
  } else {
    L.push(key + 'url: ' + yamlScalar(f.url))
    const hk = Object.keys(f.headers)
    if (hk.length) {
      L.push(key + 'headers:')
      for (const k of hk) L.push(key + '  ' + k + ': ' + envScalar(f.headers[k]))
    }
  }
  L.push(key + 'toolCallTimeoutMs: ' + f.toolCallTimeoutMs)
  L.push(key + 'failOnStartupError: ' + (f.failOnStartupError ? 'true' : 'false'))
  L.push(key + 'reconnect:')
  L.push(key + '  enabled: ' + (f.reconnect.enabled ? 'true' : 'false'))
  L.push(key + '  initialDelayMs: ' + f.reconnect.initialDelayMs)
  L.push(key + '  maxDelayMs: ' + f.reconnect.maxDelayMs)
  L.push(key + '  maxAttempts: ' + f.reconnect.maxAttempts)
  return L.join('\n')
}

// ---- pure patch-file surgery (no IO; exported for tests) -----------------------

function applyUpsert(text, id, form) {
  if (typeof text !== 'string') return { ok: false, error: '补丁文本不可用（内部错误）' }
  const f = normalizeForm(form)
  const lines = String(text).split(/\r?\n/)
  const rows = scanRows(lines)
  const nonMcp = rows.find((r) => r.id === id && !isMcpRow(r))
  if (nonMcp) return { ok: false, error: '行 id 已存在但不是 MCP 行，拒绝覆盖: ' + id }
  const mcpRows = rows.filter(isMcpRow).map(rowToForm)
  const err = validateRow(id, f, mcpRows.filter((r) => r.id !== id))
  if (err) return { ok: false, error: err }
  const out = lines.slice()
  const ex = rows.find((r) => r.id === id && isMcpRow(r))
  if (ex) out.splice(ex.start, ex.end - ex.start + 1)
  const block = genRowBlock(id, f).split('\n')
  const insertIdx = out.findIndex((l) => /^- insert:\s*$/.test(l))
  let at
  if (insertIdx >= 0) {
    // Insert immediately after the last row of the first insert list; blanks
    // and comments between rows are tolerated, comments belonging to the next
    // section are never swallowed.
    let endIdx = insertIdx + 1
    let lastContent = insertIdx
    while (endIdx < out.length) {
      if (isBlankOrComment(out[endIdx])) { endIdx++; continue }
      if (/^\S/.test(out[endIdx])) break
      if (/^- /.test(out[endIdx])) break
      lastContent = endIdx
      endIdx++
    }
    at = lastContent + 1
  } else {
    if (out.length && out[out.length - 1].trim() !== '') out.push('')
    out.push('- insert:')
    at = out.length
  }
  out.splice(at, 0, ...block)
  return { ok: true, text: out.join('\n') }
}

function applyRemove(text, id) {
  if (typeof text !== 'string') return { ok: false, error: '补丁文本不可用（内部错误）' }
  const lines = String(text).split(/\r?\n/)
  const rows = scanRows(lines)
  const row = rows.find((r) => r.id === id && isMcpRow(r))
  if (row === undefined) return { ok: false, error: 'MCP 行不存在: ' + id }
  const out = lines.slice()
  let end = row.end
  while (end + 1 < out.length && out[end + 1].trim() === '') end++
  out.splice(row.start, end - row.start + 1)
  return { ok: true, text: out.join('\n') }
}

function applySetEnabled(text, id, enabled) {
  if (typeof text !== 'string') return { ok: false, error: '补丁文本不可用（内部错误）' }
  const lines = String(text).split(/\r?\n/)
  const rows = scanRows(lines)
  const row = rows.find((r) => r.id === id && isMcpRow(r))
  if (row === undefined) return { ok: false, error: 'MCP 行不存在: ' + id }
  const keyIndent = ' '.repeat(row.indent + 2)
  const disRe = new RegExp('^' + keyIndent + 'disabled:')
  const nameRe = new RegExp('^' + keyIndent + 'name:')
  let disIdx = -1
  let nameIdx = -1
  for (let k = row.start + 1; k <= row.end; k++) {
    if (disRe.test(lines[k]) && disIdx < 0) disIdx = k
    if (nameRe.test(lines[k]) && nameIdx < 0) nameIdx = k
  }
  const out = lines.slice()
  if (enabled) {
    if (disIdx >= 0) out.splice(disIdx, 1)
  } else if (disIdx >= 0) {
    out[disIdx] = keyIndent + 'disabled: true'
  } else {
    out.splice((nameIdx >= 0 ? nameIdx : row.start) + 1, 0, keyIndent + 'disabled: true')
  }
  return { ok: true, text: out.join('\n') }
}

function mcpRowsOfText(text) {
  return scanRows(String(text).split(/\r?\n/)).filter(isMcpRow).map(rowToForm)
}

export { applyUpsert, applyRemove, applySetEnabled, scanRows, genRowBlock, rowToForm, normalizeForm, validateRow, parseScalar }

export function apply(ctx) {
  const fs = ctx.fs
  const loader = ctx.loader
  const tools = ctx.tools

  // ---- patch file discovery ----------------------------------------------------

  async function locatePatch() {
    const override = process.env.DSH_MCP_MANAGER_PATCH
    if (override && override.trim()) {
      return { profile: '', path: override.trim(), source: 'env' }
    }
    const home = process.env.DSH_HOME && process.env.DSH_HOME.trim()
      ? process.env.DSH_HOME.trim()
      : join(homedir(), '.dsh')
    const profilesDir = join(home, 'profiles')
    let list
    try {
      list = await fs.listDir(await fs.resolve(profilesDir))
    } catch (e) {
      return { error: '无法列出 profiles 目录 ' + profilesDir + ': ' + errText(e) }
    }
    const candidates = []
    const dirs = []
    for (const e of list) {
      if (e.type !== 'directory' && e.type !== 'file') continue
      dirs.push(e.name)
      const patchPath = join(profilesDir, e.name, PATCH_FILE)
      let text
      try {
        text = await fs.readText(await fs.resolve(patchPath))
      } catch {
        continue
      }
      if (/(^|\n)\s*- id:\s*mcp-manager\s*($|\n)/.test(text)) {
        candidates.push({ profile: e.name, path: patchPath })
      }
    }
    if (candidates.length === 1) return { profile: candidates[0].profile, path: candidates[0].path, source: 'self-row' }
    if (candidates.length > 1) {
      const wanted = process.env.DSH_PROFILE
      const hit = wanted ? candidates.find((c) => c.profile === wanted) : undefined
      if (hit) return { profile: hit.profile, path: hit.path, source: 'self-row' }
      return { error: '多个 profile 挂载了 mcp-manager，无法确定编辑目标: ' + candidates.map((c) => c.profile).join(', ') }
    }
    if (dirs.length === 1) return { profile: dirs[0], path: join(profilesDir, dirs[0], PATCH_FILE), source: 'single-profile' }
    if (dirs.length === 0) return { error: 'profiles 目录为空: ' + profilesDir }
    return { error: '无法定位挂载 mcp-manager 的 profile。可设置 DSH_MCP_MANAGER_PATCH 环境变量直接指定 cordis.patch.yml 路径' }
  }

  async function readPatch(loc) {
    return fs.readText(await fs.resolve(loc.path))
  }

  async function writePatch(loc, text) {
    const target = await fs.resolve(loc.path)
    try {
      const old = await fs.readText(target)
      await fs.writeText(await fs.resolve(loc.path + '.bak'), old)
    } catch {
      // backup is best-effort; the write below is the real operation
    }
    await fs.writeText(target, text)
  }

  // ---- live state ----------------------------------------------------------------

  function statusPayload() {
    const entries = {}
    for (const entry of loader.entries()) {
      if (entry.options && entry.options.group) continue
      entries[entry.id] = {
        moduleName: entry.options ? String(entry.options.name || '') : '',
        enabled: !entry.disabled,
        phase: entry.fiber === undefined ? null : (FIBER_PHASE[entry.fiber.state] ?? null),
      }
    }
    const toolMap = {}
    for (const schema of tools.schemas()) {
      const n = schema && typeof schema.name === 'string' ? schema.name : ''
      if (!n.startsWith('mcp__')) continue
      const rest = n.slice(5)
      const idx = rest.indexOf('__')
      if (idx <= 0) continue
      const sn = rest.slice(0, idx)
      ;(toolMap[sn] = toolMap[sn] || []).push(n)
    }
    return { entries, tools: toolMap }
  }

  // ---- handlers -------------------------------------------------------------------

  function sendJson(res, status, payload) {
    res.statusCode = status
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.end(JSON.stringify(payload))
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = []
      let size = 0
      req.on('data', (chunk) => {
        chunks.push(chunk)
        size += chunk.length
        if (size > 1 << 20) {
          reject(new Error('请求体过大'))
          req.destroy()
        }
      })
      req.on('end', () => {
        if (chunks.length === 0) return resolve({})
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        } catch {
          reject(new Error('请求体不是合法 JSON'))
        }
      })
      req.on('error', reject)
    })
  }

  async function handleUpsert(body) {
    const id = String(body.id || '')
    const loc = await locatePatch()
    if (loc.error) return { ok: false, error: loc.error }
    const text = await readPatch(loc)
    const result = applyUpsert(text, id, body.form || {})
    if (!result.ok) return result
    await writePatch(loc, result.text)
    return { ok: true, rows: mcpRowsOfText(result.text) }
  }

  async function handleRemove(body) {
    const id = String(body.id || '')
    if (!id) return { ok: false, error: '缺少 id' }
    const loc = await locatePatch()
    if (loc.error) return { ok: false, error: loc.error }
    const text = await readPatch(loc)
    const result = applyRemove(text, id)
    if (!result.ok) return result
    await writePatch(loc, result.text)
    return { ok: true, rows: mcpRowsOfText(result.text) }
  }

  async function handleSetEnabled(body) {
    const id = String(body.id || '')
    const enabled = !!body.enabled
    if (!id) return { ok: false, error: '缺少 id' }
    const loc = await locatePatch()
    if (loc.error) return { ok: false, error: loc.error }
    const text = await readPatch(loc)
    const result = applySetEnabled(text, id, enabled)
    if (!result.ok) return result
    await writePatch(loc, result.text)
    return { ok: true, rows: mcpRowsOfText(result.text) }
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/mcp-manager',
    handler: async (req, res) => {
      let pathname = req.url || '/'
      const q = pathname.indexOf('?')
      if (q >= 0) pathname = pathname.slice(0, q)
      const method = req.method || 'GET'
      try {
        if (pathname === '/mcp-manager/meta' && method === 'GET') {
          const loc = await locatePatch()
          const st = statusPayload()
          return sendJson(res, 200, {
            ok: !loc.error,
            error: loc.error || null,
            patchPath: loc.path || '',
            profile: loc.profile || '',
            source: loc.source || '',
            backupPath: loc.path ? loc.path + '.bak' : '',
            hmrActive: !!(st.entries.hmr && st.entries.hmr.enabled),
          })
        }
        if (pathname === '/mcp-manager/rows' && method === 'GET') {
          const loc = await locatePatch()
          if (loc.error) return sendJson(res, 200, { ok: false, error: loc.error, rows: [] })
          const text = await readPatch(loc)
          return sendJson(res, 200, { ok: true, rows: mcpRowsOfText(text) })
        }
        if (pathname === '/mcp-manager/status' && method === 'GET') {
          return sendJson(res, 200, statusPayload())
        }
        if (pathname === '/mcp-manager/raw' && method === 'GET') {
          const loc = await locatePatch()
          if (loc.error) return sendJson(res, 200, { ok: false, error: loc.error, text: '' })
          return sendJson(res, 200, { ok: true, text: await readPatch(loc) })
        }
        if (pathname === '/mcp-manager/upsert' && method === 'POST') {
          const body = await readBody(req)
          const result = await handleUpsert(body)
          return sendJson(res, result.ok ? 200 : 400, result)
        }
        if (pathname === '/mcp-manager/remove' && method === 'POST') {
          const body = await readBody(req)
          const result = await handleRemove(body)
          return sendJson(res, result.ok ? 200 : 400, result)
        }
        if (pathname === '/mcp-manager/set-enabled' && method === 'POST') {
          const body = await readBody(req)
          const result = await handleSetEnabled(body)
          return sendJson(res, result.ok ? 200 : 400, result)
        }
        return sendJson(res, 404, { ok: false, error: '未知的 /mcp-manager 路由: ' + method + ' ' + pathname })
      } catch (e) {
        console.error('mcp-manager route failed: %s %s — %s', method, pathname, errText(e))
        return sendJson(res, 500, { ok: false, error: errText(e) })
      }
    },
  }), 'mcp-manager: /mcp-manager routes')
}
