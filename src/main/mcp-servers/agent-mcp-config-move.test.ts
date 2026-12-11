import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentMcpConfigKey } from './agent-mcp-config-read'
import { moveAgentMcpServer } from './agent-mcp-config-move'
import { readMcpHostList } from './mcp-host-list'

const replacement = vi.hoisted(() => ({ text: null as string | null }))
vi.mock(import('node:fs/promises'), async (original) => {
  const fs = await original()
  return {
    ...fs,
    async rename(from, to) {
      if (replacement.text !== null && String(to).includes('.quirky-mcp-move-')) {
        await fs.writeFile(from, replacement.text)
        replacement.text = null
      }
      await fs.rename(from, to)
    }
  }
})

let root: string
let config: string
const current = '{"mcpServers":{"plans":{"command":"/usr/bin/true"}},"other":1}\n'
const key = agentMcpConfigKey({ name: 'plans', command: '/usr/bin/true', args: [] })

vi.mock('../../shared/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => root })
}))

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-mcp-move-'))
  vi.stubEnv('HOME', root)
  vi.stubEnv('CLAUDE_CONFIG_DIR', root)
  vi.stubEnv('CLAUDE_CODE_CUSTOM_OAUTH_URL', '')
  vi.stubEnv('CODEX_HOME', join(root, 'codex'))
  vi.stubEnv('COPILOT_HOME', join(root, 'copilot'))
  vi.stubEnv('XDG_CONFIG_HOME', join(root, 'config'))
  vi.stubEnv('CURSOR_CONFIG_DIR', join(root, 'cursor'))
  config = join(root, '.claude.json')
  await writeFile(config, current)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  replacement.text = null
  await rm(root, { recursive: true, force: true })
})

it('stores the host server before publishing the source without its entry', async () => {
  await expect(moveAgentMcpServer(key)).resolves.toMatchObject({ failedSources: 0 })
  expect(JSON.parse(await readFile(config, 'utf8'))).toEqual({ mcpServers: {}, other: 1 })
  expect((await readMcpHostList()).servers.map(({ name }) => name)).toEqual(['plans'])
  const backup = (await readdir(root)).find((name) => name.startsWith('.quirky-mcp-move-'))
  if (!backup) {
    throw new Error('Missing private backup')
  }
  expect(await readFile(join(root, backup, '.claude.json'), 'utf8')).toBe(current)
})

it('retains a plain user save made while moving and reports the surviving source', async () => {
  const newer = current.replace('"other":1', '"other":2')
  replacement.text = newer
  await expect(moveAgentMcpServer(key)).resolves.toMatchObject({ failedSources: 1 })
  expect(await readFile(config, 'utf8')).toBe(newer)
  expect((await readMcpHostList()).servers.map(({ name }) => name)).toEqual(['plans'])
})
