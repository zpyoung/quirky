import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { MCP_AGENT_CONFIG_WORKSPACE_ENV } from '../../shared/mcp-servers/mcp-servers'
import { mayConnectFromMcpAgentFile } from './mcp-agent-file-connection'
import { planAgentFileMcpLaunch, setMcpAgentFileDelivery } from './mcp-agent-file-delivery'
import { readMcpAgentFileGrants } from './mcp-agent-file-grants'
import { userMcpAgentConfigPath } from './mcp-agent-file-locations'
import { addMcpServers } from './mcp-host-list'

const probe = vi.hoisted(() => vi.fn())
vi.mock('@quirky/process-host', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  runProcess: probe
}))
let root: string
vi.mock('../../shared/app-environment', () => ({
  hasAppEnvironment: () => true,
  getAppEnvironment: () => ({
    getPath: () => root,
    isPackaged: () => false,
    getCliLauncherPath: () => join(root, 'quirky')
  })
}))

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-agent-file-delivery-'))
  vi.stubEnv('HOME', root)
  vi.stubEnv('PATH', root)
  vi.stubEnv('GROK_HOME', '')
  vi.stubEnv('FACTORY_HOME_OVERRIDE', '')
  vi.stubEnv('CURSOR_CONFIG_DIR', '')
  probe.mockResolvedValue({
    code: 0,
    stdout: 'Commands:\n  list    List configured MCP servers\n',
    stderr: ''
  })
})
afterEach(async () => {
  vi.unstubAllEnvs()
  probe.mockReset()
  await rm(root, { recursive: true, force: true })
})

const cases = [
  ['cursor', 'cursor-agent', '.cursor/mcp.json'],
  ['droid', 'droid', '.factory/mcp.json'],
  ['grok', 'grok', '.grok/config.toml'],
  ['antigravity', 'agy', '.gemini/config/mcp_config.json']
] as const
const argsOf = z.object({ args: z.array(z.string()) })

it.each(cases)(
  'checks the %s CLI, writes only approved entries, and withdraws them without rewriting user settings',
  async (agent, executable, relative) => {
    await writeFile(join(root, executable), '', { mode: 0o700 })
    const path = userMcpAgentConfigPath(agent)
    expect(path).toBe(join(root, relative))
    await mkdir(dirname(path), { recursive: true })
    const personal =
      agent === 'grok'
        ? '# Personal settings\n[mcp_servers.personal]\ncommand = "/usr/bin/true"\n'
        : '{\n  "mcpServers": { "personal": { "command": "/usr/bin/true" } },\n  "mySetting": 12\n}\n'
    await writeFile(path, personal)
    await addMcpServers([{ name: 'planner', url: 'https://example.test/mcp' }], { nameGiven: true })
    await planAgentFileMcpLaunch({ agent, command: executable, envToDelete: [] })
    expect(await readFile(path, 'utf8')).toBe(personal)

    const approved = await setMcpAgentFileDelivery({ agent, path, enabled: true })
    expect(approved).toMatchObject({ enabled: true, needsReview: false })
    expect(probe).toHaveBeenCalledWith(
      expect.objectContaining({ program: join(root, executable), args: ['mcp', '--help'] })
    )
    const configured = await readFile(path, 'utf8')
    expect(configured).toContain('personal')
    expect(configured).toContain('planner-quirky-')
    expect(configured).toContain('--agent-file')
    expect(configured).not.toContain('https://example.test/mcp')
    const launch = await planAgentFileMcpLaunch({
      agent,
      command: executable,
      envToDelete: [],
      worktreeId: 'folder:work'
    })
    expect(launch?.env?.[MCP_AGENT_CONFIG_WORKSPACE_ENV]).toContain('folder:work')

    await expect(setMcpAgentFileDelivery({ agent, path, enabled: false })).resolves.toMatchObject({
      enabled: false,
      needsReview: false
    })
    const final = await readFile(path, 'utf8')
    expect(agent === 'grok' ? parseToml(final) : JSON.parse(final)).toEqual(
      agent === 'grok' ? parseToml(personal) : JSON.parse(personal)
    )
  }
)

it('declines an older CLI without writing or granting file delivery', async () => {
  const path = userMcpAgentConfigPath('cursor')
  await writeFile(join(root, 'cursor-agent'), '', { mode: 0o700 })
  probe.mockResolvedValueOnce({ code: 1, stdout: '', stderr: '' })
  await expect(setMcpAgentFileDelivery({ agent: 'cursor', enabled: true, path })).rejects.toThrow(
    'compatible agent CLI'
  )
  expect((await readMcpAgentFileGrants()).get('cursor')).toBeUndefined()
  await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
})

it('requires the launched terminal’s scope and leaves a user-edited entry in place on withdrawal', async () => {
  const agent = 'cursor'
  const path = userMcpAgentConfigPath(agent)
  await writeFile(join(root, 'cursor-agent'), '', { mode: 0o700 })
  const [server] = await addMcpServers([{ name: 'planner', url: 'https://example.test/mcp' }], {
    nameGiven: true
  })
  if (!server) {
    throw new Error('Missing server fixture')
  }
  await setMcpAgentFileDelivery({ agent, path, enabled: true })
  const launch = await planAgentFileMcpLaunch({
    agent,
    command: 'cursor-agent',
    envToDelete: [],
    worktreeId: 'folder:work'
  })
  const marker = z
    .tuple([z.string(), z.string(), z.string()])
    .parse(JSON.parse(launch?.env?.[MCP_AGENT_CONFIG_WORKSPACE_ENV] ?? 'null'))
  const config = z
    .object({ mcpServers: z.record(z.string(), argsOf) })
    .parse(JSON.parse(await readFile(path, 'utf8')))
  const [entry] = Object.entries(config.mcpServers)
  if (!entry || !entry[1].args[6]) {
    throw new Error('Missing managed bridge identity')
  }
  const request = {
    agent,
    id: server.id,
    workspaceId: marker[1],
    agentFile: { workspaceSeal: marker[2], proof: entry[1].args[6] }
  }
  // SAFETY: the connection check uses only this exact folder's id, path and local execution scope.
  const workspace = {
    showTerminalWorkspaceLaunchScope: vi
      .fn()
      .mockResolvedValue({ id: 'folder:work', path: root, connectionId: null })
  }
  expect(await mayConnectFromMcpAgentFile(workspace, request)).toBe(true)
  expect(
    await mayConnectFromMcpAgentFile(workspace, { ...request, workspaceId: 'folder:other' })
  ).toBe(false)
  await writeFile(
    path,
    JSON.stringify({ mcpServers: { [entry[0]]: { ...entry[1], command: '/usr/bin/true' } } })
  )
  await expect(setMcpAgentFileDelivery({ agent, path, enabled: false })).resolves.toMatchObject({
    enabled: false,
    needsReview: true
  })
  expect(await readFile(path, 'utf8')).toContain('/usr/bin/true')
  expect(await mayConnectFromMcpAgentFile(workspace, request)).toBe(false)
})
