import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { chatMcpServers } from '../../shared/mcp-servers/mcp-servers'
import { tokenizeStartupCommand } from '../../shared/tui-agent-startup-shell'
import {
  addMcpServers,
  readMcpHostList,
  removeMcpServer,
  setMcpServerAgentEnabled
} from './mcp-host-list'
import { currentMcpTerminalFingerprint, readDeliveredMcpServers } from './mcp-launch-servers'
import { readMcpHostListFile } from './mcp-host-list-file'
import type { McpTerminalDelivery } from './mcp-terminal-delivery-record'
import { planAgentMcpLaunch } from './terminal-mcp-delivery'
import { planOpenCodeTerminalMcp } from './opencode-terminal-mcp'

const cli = vi.hoisted(() => ({ probe: vi.fn() }))
vi.mock('@quirky/process-host', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  runProcess: cli.probe
}))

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
  cli.probe.mockReset()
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

it.each([
  ['copilot', '--additional-mcp-config'],
  ['amp', '--mcp-config']
] as const)(
  'delivers a session config to supported %s and leaves older versions unchanged',
  async (agent, flag) => {
    root = await mkdtemp(join(tmpdir(), 'quirky-terminal-mcp-'))
    const env = { HOME: root, PATH: root, XDG_CONFIG_HOME: root, COPILOT_HOME: root }
    const executable = join(root, agent)
    await writeFile(executable, '', { mode: 0o700 })
    await addMcpServers([{ name: 'plans', command: '/usr/bin/true', args: [] }], {
      nameGiven: true
    })
    const launch = {
      agent,
      command: `${agent} --resume prior`,
      worktreeId: undefined,
      connectionId: undefined,
      env
    }
    cli.probe.mockResolvedValueOnce({ code: 0, stdout: 'No session MCP flag', stderr: '' })
    await expect(planAgentMcpLaunch(launch)).resolves.toBe(launch.command)

    cli.probe.mockResolvedValueOnce({ code: 0, stdout: `  ${flag} <config>`, stderr: '' })
    const result = await planAgentMcpLaunch(launch)
    const tokens = result ? tokenizeStartupCommand(result) : null
    if (!tokens?.ok) {
      throw new Error('The supported CLI did not get a valid launch command')
    }
    expect(tokens.tokens.slice(0, 2)).toEqual([executable, flag])
    expect(tokens.tokens.slice(3)).toEqual(['--resume', 'prior'])
    const path = tokens.tokens[2]
    const contents: unknown = JSON.parse(
      await readFile(agent === 'copilot' ? path.slice(1) : path, 'utf8')
    )
    expect(contents).toMatchObject(
      agent === 'copilot'
        ? { mcpServers: { plans: { type: 'local', command: '/usr/bin/true', tools: ['*'] } } }
        : { plans: { command: '/usr/bin/true', args: [] } }
    )
  }
)

it('merges OpenCode v2 host servers without taking a name in the launch folder', async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-opencode-terminal-mcp-'))
  await writeFile(join(root, 'opencode.jsonc'), '{"mcp":{"servers":{"owned":{"type":"local"}}}}')
  await addMcpServers(
    [
      { name: 'owned', command: '/usr/bin/true', args: [] },
      { name: 'new', url: 'https://example.test/mcp' }
    ],
    { nameGiven: true }
  )
  const input = {
    command: 'opencode2 --continue',
    worktreeId: 'folder:project',
    cwd: root,
    env: { HOME: root, OPENCODE_CONFIG_CONTENT: '{"model":"keep"}' },
    capabilities: { version: '2.0.16', pluginApi: 'v2', promptMode: 'prefill' } as const
  }
  const launch = await planOpenCodeTerminalMcp(input)
  expect(launch?.command).toBe('opencode2 --standalone --continue')
  expect(JSON.parse(launch?.configContent ?? 'null')).toEqual({
    model: 'keep',
    mcp: { servers: { new: { type: 'remote', url: 'https://example.test/mcp' } } }
  })
  await expect(
    planOpenCodeTerminalMcp({ ...input, command: 'opencode2 --server https://example.test' })
  ).resolves.toBeNull()
})

it('marks only the terminal scopes whose delivered servers changed', async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-mcp-receipt-'))
  const recorded: McpTerminalDelivery[] = []
  for (const worktreeId of ['folder:shared', 'folder:other']) {
    await planAgentMcpLaunch({
      agent: 'codex',
      command: 'codex',
      worktreeId,
      connectionId: undefined,
      env: { HOME: root },
      onTerminalDelivery: (receipt) => recorded.push(receipt)
    })
  }
  const [shared, other] = recorded
  if (!shared || !other) {
    throw new Error('Both terminal launches should record their effective MCP delivery')
  }
  await addMcpServers([{ name: 'shared-only', url: 'https://example.test/mcp' }], {
    nameGiven: true,
    workspaces: { later: false, on: ['folder:shared'], off: [] }
  })
  const snapshot = await readMcpHostListFile()
  await expect(currentMcpTerminalFingerprint(shared, snapshot)).resolves.not.toBe(
    shared.fingerprint
  )
  await expect(currentMcpTerminalFingerprint(other, snapshot)).resolves.toBe(other.fingerprint)
})

it('launches only MCP-compatible Pi versions without replacing user extensions', async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-pi-mcp-'))
  const pi = join(root, 'pi')
  await writeFile(pi, '', { mode: 0o700 })
  await addMcpServers([{ name: 'planner', url: 'https://mcp.example.test/' }], { nameGiven: true })
  const launch = {
    agent: 'pi' as const,
    command: 'pi --extension /user/other.ts',
    env: { HOME: root, PATH: root },
    worktreeId: 'folder:project',
    connectionId: undefined
  }
  cli.probe.mockImplementation(async ({ args }: { args: string[] }) => ({
    code: 0,
    stderr: '',
    stdout: args[0] === '--version' ? '0.98.0' : '  --extension <file>'
  }))
  await expect(planAgentMcpLaunch(launch)).resolves.toBe(launch.command)

  cli.probe.mockImplementation(async ({ args }: { args: string[] }) => ({
    code: 0,
    stderr: '',
    stdout: args[0] === '--version' ? '0.99.0' : '  --extension <file>'
  }))
  const planned = await planAgentMcpLaunch(launch)
  const tokens = planned ? tokenizeStartupCommand(planned) : null
  if (!tokens?.ok) {
    throw new Error('Could not read Pi’s planned launch')
  }
  expect(tokens.tokens).toEqual([
    pi,
    '--extension',
    expect.any(String),
    '--extension',
    '/user/other.ts'
  ])
})

it('gives a hand-added server an id that a launch before Settings opens already uses', async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-mcp-hand-added-'))
  const folder = join(root, 'mcp-servers')
  await mkdir(folder)
  await writeFile(
    join(folder, 'servers.json'),
    JSON.stringify({
      version: 1,
      servers: [
        { name: 'docs', url: 'https://docs.example/mcp' },
        { name: 'local', command: 'local-mcp' }
      ]
    })
  )
  const [bridge] = await readDeliveredMcpServers({
    agent: 'kimi',
    worktreeId: 'folder:project',
    stdioOnly: true
  })
  const { servers } = await readMcpHostList()

  expect(servers).toMatchObject([
    { name: 'docs', detail: 'https://docs.example/mcp' },
    { name: 'local', detail: 'local-mcp' }
  ])
  expect(bridge).toMatchObject({ args: expect.arrayContaining([servers[0]?.id]) })
  await addMcpServers([{ name: 'other', url: 'https://other.example/mcp' }], { nameGiven: true })
  expect((await readMcpHostList()).servers.slice(0, 2)).toEqual(servers)
})

it('keeps entries it can’t read in the file through every rewrite', async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-mcp-unreadable-'))
  const folder = join(root, 'mcp-servers')
  const path = join(folder, 'servers.json')
  const unreadable = [
    { id: 'future-0001', name: 'future', socket: '/tmp/mcp.sock', secrets: { TOKEN: 'sealed' } },
    { name: 'with-headers', url: 'https://keyed.example/mcp', headers: { Authorization: 'key' } }
  ]
  const twin = { id: 'server-0001', name: 'twin', url: 'https://twin.example/mcp' }
  await mkdir(folder)
  await writeFile(
    path,
    JSON.stringify({ version: 1, servers: [...unreadable, twin, { ...twin, name: 'twin-2' }] })
  )
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const stored = async (): Promise<unknown[]> => JSON.parse(await readFile(path, 'utf8')).servers

  try {
    // The duplicate id alone makes this read rewrite the file.
    const { servers } = await readMcpHostList()
    expect(servers.map(({ name }) => name)).toEqual(['twin', 'twin-2'])
    expect(new Set(servers.map(({ id }) => id)).size).toBe(2)
    expect((await stored()).slice(2)).toEqual(unreadable)

    await addMcpServers([{ name: 'added', url: 'https://added.example/mcp' }], { nameGiven: true })
    expect((await stored()).slice(3)).toEqual(unreadable)

    await removeMcpServer(twin.id)
    expect((await stored()).slice(2)).toEqual(unreadable)
    expect(warn.mock.calls).toEqual([[expect.stringContaining('2 unreadable server(s)')]])
  } finally {
    warn.mockRestore()
  }
})
