import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { chatMcpServers } from '../../shared/mcp-servers/mcp-servers'
import { addMcpServers, readMcpHostList, setMcpServerAgentEnabled } from './mcp-host-list'
import { readDeliveredMcpServers } from './mcp-launch-servers'
import { planAgentMcpLaunch } from './terminal-mcp-delivery'

let root: string | undefined
vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const fs = await importOriginal()
  return {
    ...fs,
    stat: new Proxy(fs.stat, {
      apply(target, receiver, [path, ...options]) {
        const fixture =
          path === '/Library/Application Support/ClaudeCode/managed-mcp.json' && root
            ? join(root, 'managed-mcp.json')
            : path
        return Reflect.apply(target, receiver, [fixture, ...options])
      }
    })
  }
})

vi.mock('../../shared/app-environment', () => ({
  hasAppEnvironment: () => root !== undefined,
  getAppEnvironment: () => ({
    getPath: () => root,
    isPackaged: () => false,
    getCliLauncherPath: () => root && join(root, 'bin', 'quirky')
  })
}))

afterEach(async () => {
  vi.unstubAllEnvs()
  if (root) {
    await rm(root, { recursive: true, force: true })
    root = undefined
  }
})

it('keeps an agent’s own server and scopes chat delivery to the chosen folder', async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-chat-mcp-'))
  const worktreeId = 'folder:project'
  const codexHome = join(root, 'codex-home')
  const roots = { later: false, on: [worktreeId], off: [] }
  await mkdir(codexHome)
  await writeFile(
    join(codexHome, 'config.toml'),
    '[mcp_servers.own]\nurl = "https://other.example/mcp"\n'
  )
  const servers = await addMcpServers(
    [
      { name: 'own', url: 'https://own.example/mcp' },
      { name: 'host', url: 'https://host.example/mcp' }
    ],
    { nameGiven: true, workspaces: roots }
  )
  const [own] = servers
  if (!own) {
    throw new Error('Expected the saved MCP entry')
  }
  await setMcpServerAgentEnabled(own.id, 'kimi', false)
  const env = { HOME: root, CODEX_HOME: codexHome }
  await expect(readDeliveredMcpServers({ agent: 'codex', worktreeId, env })).resolves.toEqual([
    { name: 'host', url: 'https://host.example/mcp' }
  ])
  const list = await readMcpHostList()
  expect(chatMcpServers(list, 'kimi', worktreeId).map(({ name }) => name)).toEqual(['host'])
  await expect(
    readDeliveredMcpServers({ agent: 'codex', worktreeId: 'folder:other', env })
  ).resolves.toEqual([])
})

it('gives a stdio-only chat a host CLI bridge instead of its remote service URL', async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-chat-mcp-bridge-'))
  const worktreeId = 'folder:project'
  const [server] = await addMcpServers([{ name: 'remote', url: 'https://host.example/mcp' }], {
    nameGiven: true
  })
  await expect(
    readDeliveredMcpServers({ agent: 'kimi', worktreeId, stdioOnly: true })
  ).resolves.toEqual([
    {
      name: 'remote',
      command: join(root, 'bin', 'quirky'),
      args: ['mcp', 'connect', server?.id, '--agent', 'kimi', '--workspace', worktreeId],
      env: { QUIRKY_USER_DATA_PATH: root }
    }
  ])
})

it('leaves an enterprise Claude launch alone and restores delivery when the policy is removed', async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-claude-managed-mcp-'))
  vi.stubEnv('HOME', root)
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, '.claude'))
  const managedConfig = join(root, 'managed-mcp.json')
  await writeFile(managedConfig, '{"mcpServers":{}}')
  await addMcpServers([{ name: 'managed-test', url: 'https://host.example/mcp' }], {
    nameGiven: true
  })
  const input = {
    agent: 'claude' as const,
    command: 'claude --resume previous',
    worktreeId: undefined,
    connectionId: undefined
  }

  await expect(planAgentMcpLaunch(input)).resolves.toBe(input.command)

  await rm(managedConfig)
  await expect(planAgentMcpLaunch(input)).resolves.toMatch(
    /^claude .*--mcp-config=.* --resume previous$/
  )
})
