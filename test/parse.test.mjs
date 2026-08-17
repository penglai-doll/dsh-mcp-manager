// dsh-mcp-manager — pure-logic regression tests.
// Run: node test/parse.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  applyUpsert,
  applyRemove,
  applySetEnabled,
  scanRows,
  genRowBlock,
  rowToForm,
  normalizeForm,
  validateRow,
  parseScalar,
} from '../lib/index.js'

const here = dirname(fileURLToPath(import.meta.url))
const home = process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || '', '.dsh')
const realPatch = join(home, 'profiles', 'web', 'cordis.patch.yml')
// NOTE: the path above is the deployment's live file; the test only READS it.

let text = ''
let usedReal = false
try {
  text = readFileSync(realPatch, 'utf8')
  usedReal = true
} catch {
  // Fall back to a fixture matching the shipped profile shape.
  text = [
    '# Your patch layer for this dsh profile, applied after every bundle layer:',
    '# a top-level YAML array of loader patch entries.',
    '',
    '- insert:',
    "    - id: plugin-manager",
    "      name: 'dsh-plugin-manager'",
    '',
  ].join('\n')
}

function mcpRows(t) {
  return scanRows(t.split(/\r?\n/)).filter((r) => r.name.includes('dsh-mcp-client')).map(rowToForm)
}

// ---- parseScalar --------------------------------------------------------------

assert.deepEqual(parseScalar("'a''b'"), { value: "a'b" })
assert.deepEqual(parseScalar('!!js process.env.X'), { value: 'process.env.X', tag: 'js' })
assert.deepEqual(parseScalar('42'), { value: 42 })
assert.deepEqual(parseScalar('true'), { value: true })
assert.deepEqual(parseScalar('60000'), { value: 60000 })

// ---- existing file parses; plugin-manager row intact, no MCP rows -------------

const baseRows = scanRows(text.split(/\r?\n/))
assert.ok(baseRows.some((r) => r.id === 'plugin-manager'), 'plugin-manager row found')
assert.equal(baseRows.filter((r) => r.name.includes('dsh-mcp-client')).length, 0, 'no MCP rows yet')

// ---- upsert: stdio row with process.env token ----------------------------------

const github = {
  transport: 'stdio',
  serverName: 'github',
  command: 'npx',
  args: ['-y', '@modelcontextprotocol/server-github'],
  env: { GITHUB_TOKEN: 'process.env.GITHUB_TOKEN' },
  cwd: '',
  url: '',
  headers: {},
  toolCallTimeoutMs: 60000,
  failOnStartupError: false,
  reconnect: { enabled: true, initialDelayMs: 500, maxDelayMs: 30000, maxAttempts: 10 },
}

let t = text
let r = applyUpsert(t, 'mcp-github', github)
assert.equal(r.ok, true, r.error)
t = r.text
let rows = mcpRows(t)
assert.equal(rows.length, 1)
assert.equal(rows[0].id, 'mcp-github')
assert.equal(rows[0].serverName, 'github')
assert.equal(rows[0].transport, 'stdio')
assert.deepEqual(rows[0].args, ['-y', '@modelcontextprotocol/server-github'])
assert.equal(rows[0].env.GITHUB_TOKEN, 'process.env.GITHUB_TOKEN')
assert.ok(/!!js process\.env\.GITHUB_TOKEN/.test(t), 'env token emitted as !!js')

// The non-MCP row survives byte-for-byte.
const pmLines = ['    - id: plugin-manager', "      name: 'dsh-plugin-manager'"]
assert.ok(t.includes(pmLines.join('\n')), 'plugin-manager row untouched')

// ---- upsert same id: replaces, no duplicate ------------------------------------

const github2 = { ...github, toolCallTimeoutMs: 120000, args: ['-y', '@modelcontextprotocol/server-github', '--verbose'] }
r = applyUpsert(t, 'mcp-github', github2)
assert.equal(r.ok, true, r.error)
t = r.text
rows = mcpRows(t)
assert.equal(rows.length, 1)
assert.equal(rows[0].toolCallTimeoutMs, 120000)
assert.deepEqual(rows[0].args, ['-y', '@modelcontextprotocol/server-github', '--verbose'])
assert.equal((t.match(/- id: mcp-github/g) || []).length, 1, 'exactly one mcp-github row')
// Trailing comments of the next section must survive a replace.
if (usedReal) assert.ok(t.includes('# dsh-soul: SOUL.md-backed'), 'next section comments preserved on replace')

// ---- duplicate serverName rejected ---------------------------------------------

const githubClone = { ...github, serverName: 'github', command: 'uvx' }
r = applyUpsert(t, 'mcp-github-2', githubClone)
assert.equal(r.ok, false)
assert.match(r.error, /serverName/)
assert.equal(r.text, undefined, 'failed upsert returns no text')

// ---- non-MCP id conflict rejected -----------------------------------------------

r = applyUpsert(t, 'plugin-manager', github)
assert.equal(r.ok, false)
assert.match(r.error, /不是 MCP 行/)

// ---- validation errors ------------------------------------------------------------

assert.match(validateRow('bad id!', github, []), /行 id/)
assert.match(validateRow('mcp-x', { ...github, serverName: 'bad name!' }, []), /serverName/)
assert.match(validateRow('mcp-x', { ...github, command: '' }, []), /command/)
assert.match(validateRow('mcp-x', { ...github, transport: 'sse' }, []), /transport/)
assert.equal(validateRow('mcp-x', { ...github, transport: 'streamable-http', url: 'http://localhost:9/mcp' }, []), null)
assert.match(validateRow('mcp-x', { ...github, transport: 'streamable-http', url: 'ftp://x' }, []), /URL/)

// ---- streamable-http row ----------------------------------------------------------

const web = {
  transport: 'streamable-http',
  serverName: 'web',
  command: '',
  args: [],
  env: {},
  cwd: '',
  url: 'http://localhost:3000/mcp',
  headers: { Authorization: 'Bearer abc' },
  toolCallTimeoutMs: 60000,
  failOnStartupError: true,
  reconnect: { enabled: false, initialDelayMs: 500, maxDelayMs: 30000, maxAttempts: 10 },
}
r = applyUpsert(t, 'mcp-web', web)
assert.equal(r.ok, true, r.error)
t = r.text
rows = mcpRows(t)
assert.equal(rows.length, 2)
const webRow = rows.find((x) => x.id === 'mcp-web')
assert.equal(webRow.url, 'http://localhost:3000/mcp')
assert.equal(webRow.headers.Authorization, 'Bearer abc')
assert.equal(webRow.failOnStartupError, true)
assert.equal(webRow.reconnect.enabled, false)

// ---- disable / enable ---------------------------------------------------------------

r = applySetEnabled(t, 'mcp-github', false)
assert.equal(r.ok, true, r.error)
t = r.text
rows = mcpRows(t)
assert.equal(rows.find((x) => x.id === 'mcp-github').disabled, true)
assert.equal((t.match(/disabled: true/g) || []).length, 1)
// idempotent disable
r = applySetEnabled(t, 'mcp-github', false)
assert.equal((r.text.match(/disabled: true/g) || []).length, 1)
t = r.text
// enable removes the line
r = applySetEnabled(t, 'mcp-github', true)
t = r.text
rows = mcpRows(t)
assert.equal(rows.find((x) => x.id === 'mcp-github').disabled, false)

// ---- remove ----------------------------------------------------------------------------

r = applyRemove(t, 'mcp-web')
assert.equal(r.ok, true, r.error)
t = r.text
rows = mcpRows(t)
assert.equal(rows.length, 1)
assert.equal(rows[0].id, 'mcp-github')
r = applyRemove(t, 'mcp-web')
assert.equal(r.ok, false)

// ---- file without an insert list --------------------------------------------------------

const bare = '# bare patch\n- id: something-else\n  name: other-pkg\n'
r = applyUpsert(bare, 'mcp-x', github)
assert.equal(r.ok, true, r.error)
assert.ok(/^- insert:$/m.test(r.text), 'insert list created')
assert.ok(/- id: something-else/.test(r.text), 'existing top-level row kept')
rows = mcpRows(r.text)
assert.equal(rows.length, 1)

// ---- generated block round-trips through the parser --------------------------------------

const blockText = genRowBlock('mcp-rt', {
  ...github,
  command: 'C:\\Program Files\\node\\node.exe',
  cwd: 'C:\\work\\repo',
})
const parsed = mcpRows('- insert:\n' + blockText + '\n')
assert.equal(parsed.length, 1)
assert.equal(parsed[0].command, 'C:\\Program Files\\node\\node.exe')
assert.equal(parsed[0].cwd, 'C:\\work\\repo')
const nf = normalizeForm(parsed[0])
assert.equal(nf.serverName, 'github')
assert.equal(nf.toolCallTimeoutMs, 60000)

console.log('all parse tests passed')
