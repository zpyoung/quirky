import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { chatMcpServers } from '../../shared/mcp-servers/mcp-servers'
import { addMcpServers, readMcpHostList, setMcpServerAgentEnabled } from './mcp-host-list'
import { readDeliveredMcpServers } from './mcp-launch-servers'

let root: string | undefined
vi.mock('../../shared/app-environment', () => ({
  hasAppEnvironment: () => root !== undefined,
  getAppEnvironment: () => ({
    getPath: () => root,
    isPackaged: () => false,
    getCliLauncherPath: () => root && join(root, 'bin', 'quirky')
  })
}))

afterEach(async () => {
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
