import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import type { HookInput } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  readAgentSessionLaunchBounds,
  type AgentSessionLaunchBounds
} from '../../shared/agent-session-launch-bounds'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { READ_ONLY_CHAT_REASON } from '../native-chat/read-only-session-gate'
import {
  createClaudeStructuredLaunchResolver,
  createCodexStructuredLaunchResolver
} from '../runtime/structured-agent-launch-composition.test-support'
import { CLAUDE_ISOLATION } from './claude-isolated-launch'
import { heldForkSeed } from '../runtime/rpc/methods/structured-agent-session-fork-seed'

const SESSION_ID = 'quirky-session-1'

let root: string
let home: string
let project: string
let workspace: string
let configDir: string
let dataDirectory: string

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' })

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value))
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'quirky-isolated-')))
  home = join(root, 'home')
  project = join(home, 'project')
  workspace = join(home, 'worktrees', 'trial')
  configDir = join(home, '.claude')
  dataDirectory = join(home, 'app-data')
  for (const folder of [project, configDir, dataDirectory, join(root, 'tmp')]) {
    mkdirSync(folder, { recursive: true })
  }
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = Ada\n\temail = ada@example.com\n')
  vi.stubEnv('HOME', home)
  vi.stubEnv('TMPDIR', join(root, 'tmp'))
  git(project, 'init', '--quiet')
  git(project, 'commit', '--quiet', '--allow-empty', '-m', 'First')
  git(project, 'worktree', 'add', '--quiet', workspace)
  git(project, 'worktree', 'add', '--quiet', join(root, 'other-worktree'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

function record(overrides: Partial<AgentSessionRecord> = {}): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a launch reads only these fields of a chat that never started.
  return {
    sessionId: SESSION_ID,
    provider: 'claude',
    location: {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      wslDistro: null,
      workspaceId: 'workspace-1',
      workspaceKind: 'git-worktree'
    },
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: configDir },
    providerHandleChain: [],
    launchBounds: { v: 1, isIsolated: true } satisfies AgentSessionLaunchBounds,
    ...overrides
  } as AgentSessionRecord
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a first launch reads only the id of the identity.
const IDENTITY = { sessionId: SESSION_ID } as Parameters<
  ReturnType<typeof createClaudeStructuredLaunchResolver>
>[0]['identity']

function launch(env: Record<string, string> = {}, value = record(), supportsIsolation = true) {
  return createClaudeStructuredLaunchResolver({
    store: { getRecord: () => value, pinLaunchDirectory: vi.fn() },
    resolveWorkspacePath: async () => workspace,
    resolveCommand: () => '/usr/local/bin/claude',
    resolveAuthPolicy: () => ({ account: 'system' }),
    resolveLaunchArgs: () => ['--add-dir', '/etc', '--settings', '{"sandbox":{}}'],
    resolveInheritedEnv: async () => ({ PATH: process.env.PATH ?? '', HOME: home, ...env }),
    resolveEnv: () => ({ PROJECT_KEY: 'from-the-agent-settings' }),
    attachmentDirectory: '/attachments',
    dataDirectory,
    cliFlags: { supports: async (flag) => flag === CLAUDE_ISOLATION && supportsIsolation }
  })({ identity: IDENTITY })
}

function settingsOf({ options }: Awaited<ReturnType<typeof launch>>) {
  const { settings } = options
  if (typeof settings !== 'object') {
    throw new Error('Expected settings')
  }
  return settings
}

describe('an isolated Claude launch', () => {
  it("keeps Claude's sign-in and drops every other key", async () => {
    const { env, inheritsNoEnv } = await launch({
      ANTHROPIC_API_KEY: 'sign-in',
      ANTHROPIC_BASE_URL: 'https://gateway.example',
      HTTPS_PROXY: 'http://proxy.example',
      LC_ALL: 'en_US.UTF-8',
      GITHUB_TOKEN: 'secret',
      SSH_AUTH_SOCK: '/tmp/agent.sock',
      AWS_SECRET_ACCESS_KEY: 'secret',
      BASH_ENV: '/home/keys.sh',
      XDG_CONFIG_HOME: '/home/config'
    })
    expect(env).toMatchObject({
      ANTHROPIC_API_KEY: 'sign-in',
      ANTHROPIC_BASE_URL: 'https://gateway.example',
      HTTPS_PROXY: 'http://proxy.example',
      LC_ALL: 'en_US.UTF-8',
      HOME: home,
      QUIRKY_AGENT_SESSION_ID: SESSION_ID
    })
    for (const name of [
      'GITHUB_TOKEN',
      'SSH_AUTH_SOCK',
      'AWS_SECRET_ACCESS_KEY',
      'BASH_ENV',
      'XDG_CONFIG_HOME',
      'PROJECT_KEY'
    ]) {
      expect(env).not.toHaveProperty(name)
    }
    expect(inheritsNoEnv).toBe(true)
  })

  it("reads the project's settings only, without memory, plugins, servers or web tools", async () => {
    writeJson(join(workspace, '.claude', 'settings.json'), { enabledPlugins: { 'a@b': true } })
    const started = await launch()
    expect(started.options).toMatchObject({
      settingSources: ['project'],
      strictMcpConfig: true,
      mcpServers: {},
      permissionMode: 'default'
    })
    expect(started.options.disallowedTools).toEqual(
      expect.arrayContaining(['WebFetch', 'WebSearch'])
    )
    expect(started.options).not.toHaveProperty('additionalDirectories')
    expect(started.options).not.toHaveProperty('plugins')
    expect(started.options.extraArgs).not.toHaveProperty('settings')
    expect(settingsOf(started)).toMatchObject({
      autoMemoryEnabled: false,
      autoDreamEnabled: false,
      disableClaudeAiConnectors: true,
      enabledPlugins: { 'a@b': false }
    })
  })

  it('leaves out the instructions in every folder above the workspace', async () => {
    const { claudeMdExcludes } = settingsOf(await launch())
    expect(claudeMdExcludes).toEqual(
      expect.arrayContaining([
        join(home, 'CLAUDE.md'),
        join(home, '.claude', 'CLAUDE.md'),
        join(home, '.claude', 'rules', '**'),
        join(home, 'worktrees', 'CLAUDE.local.md')
      ])
    )
    expect(claudeMdExcludes?.filter((path) => path.startsWith(workspace))).toEqual([])
  })

  it('holds shell commands to the workspace, and never runs them outside the sandbox', async () => {
    const tools = join(home, 'tools', 'bin')
    const { sandbox } = settingsOf(
      await launch({ PATH: [tools, home, '/usr/bin'].join(delimiter) })
    )
    expect(sandbox).toMatchObject({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: false,
      network: { allowedDomains: [], strictAllowlist: true }
    })
    expect(sandbox?.filesystem?.denyRead).toEqual(
      expect.arrayContaining([home, dataDirectory, join(root, 'other-worktree')])
    )
    const allowRead = sandbox?.filesystem?.allowRead
    expect(allowRead).toEqual(expect.arrayContaining([workspace, tools, join(project, '.git')]))
    expect(allowRead).not.toContain(home)
    expect(sandbox?.filesystem?.allowWrite).toEqual(
      expect.arrayContaining([workspace, join(project, '.git', 'objects')])
    )
    expect(sandbox?.filesystem?.allowWrite).not.toContain(join(project, '.git'))
    expect(sandbox?.filesystem?.denyWrite).toEqual(
      expect.arrayContaining([
        join(project, '.git', 'hooks'),
        join(workspace, '.claude', 'settings.json')
      ])
    )
  })

  it('works in a folder without Git', async () => {
    workspace = join(home, 'notes')
    mkdirSync(workspace)
    const { sandbox } = settingsOf(await launch())
    expect(sandbox?.filesystem?.allowRead).toContain(workspace)
  })

  it('commits under the name of the person, but pushes to no server', async () => {
    const { env } = await launch()
    const run = (...args: string[]) =>
      execFileSync('git', args, { cwd: workspace, env, stdio: 'pipe' }).toString()
    run('commit', '--quiet', '--allow-empty', '-m', 'Work')
    expect(run('log', '-1', '--format=%an <%ae>').trim()).toBe('Ada <ada@example.com>')
    for (const [protocol, remote] of [
      ['https', 'https://token@127.0.0.1:1/a.git'],
      ['ssh', 'ssh://git@127.0.0.1:1/a.git']
    ] as const) {
      expect(() => run('push', remote, 'HEAD')).toThrow(`transport '${protocol}' not allowed`)
    }
  })

  it.each([
    {
      name: 'a sign-in command of the person',
      file: () => join(configDir, 'settings.json'),
      settings: { apiKeyHelper: '/bin/key' },
      reason: "Claude signs in through your own settings here, so Quirky can't isolate it."
    },
    {
      name: 'a key in the settings of the person',
      file: () => join(configDir, 'settings.json'),
      settings: { env: { ANTHROPIC_AUTH_TOKEN: 'secret' } },
      reason: "Claude signs in through your own settings here, so Quirky can't isolate it."
    },
    {
      name: 'a project that turns the sandbox off',
      file: () => join(workspace, '.claude', 'settings.json'),
      settings: { sandbox: { enabled: false } },
      reason: "The project's own Claude settings"
    },
    {
      name: 'a project that opens a folder outside itself',
      file: () => join(workspace, '.claude', 'settings.json'),
      settings: { permissions: { allow: ['Edit(~/notes/**)'] } },
      reason: "The project's own Claude settings"
    },
    {
      name: 'a project that opens a website to the sandbox',
      file: () => join(workspace, '.claude', 'settings.json'),
      settings: { permissions: { allow: ['WebFetch(domain:github.com)'] } },
      reason: "The project's own Claude settings"
    }
  ])('starts nothing with $name', async ({ file, settings, reason }) => {
    writeJson(file(), settings)
    await expect(launch()).rejects.toMatchObject({
      name: 'AgentSessionPreSpawnError',
      reason: 'isolationUnavailable',
      message: expect.stringContaining(reason)
    })
  })

  it('starts nothing for a cloud sign-in, an older Claude or a folder that holds the home folder', async () => {
    const refusal = { reason: 'isolationUnavailable' }
    await expect(launch({ CLAUDE_CODE_USE_BEDROCK: '1' })).rejects.toMatchObject(refusal)
    await expect(launch({}, record(), false)).rejects.toMatchObject(refusal)
    workspace = root
    await expect(launch()).rejects.toMatchObject(refusal)
  })

  it('refuses a restricted launch in a worktree of another repository', async () => {
    const restricted = record({
      launchBounds: {
        v: 1,
        isIsolated: true,
        access: 'restricted',
        disposablePath: workspace,
        costMicros: 1_000_000
      }
    })
    await expect(launch({}, restricted)).rejects.toMatchObject({
      name: 'AgentSessionPreSpawnError',
      reason: 'isolationUnavailable'
    })
  })

  it('holds a restricted launch to its own folder: no siblings, no delivery socket, no Git writes out', async () => {
    workspace = join(home, 'copies', 'arm-1')
    mkdirSync(join(home, 'copies', 'arm-2'), { recursive: true })
    mkdirSync(workspace, { recursive: true })
    git(workspace, 'init', '--quiet')
    const restricted = record({
      launchBounds: {
        v: 1,
        isIsolated: true,
        access: 'restricted',
        disposablePath: workspace,
        costMicros: 1_000_000
      }
    })
    const { env } = await launch({}, restricted)
    const { sandbox } = settingsOf(await launch({}, restricted))
    expect(sandbox?.network?.allowUnixSockets).toEqual([])
    expect(sandbox?.filesystem?.denyRead).toEqual(
      expect.arrayContaining([home, join(home, 'copies')])
    )
    expect(sandbox?.filesystem?.allowWrite).toEqual(
      expect.arrayContaining([workspace, join(workspace, '.git', 'objects')])
    )
    expect(sandbox?.filesystem?.allowWrite).not.toContain(join(project, '.git', 'objects'))
    expect(sandbox?.filesystem?.allowRead).not.toContain(join(project, '.git'))
    expect(sandbox?.filesystem?.allowRead).not.toContain(join(home, 'tools', 'bin'))
    const run = (...args: string[]) =>
      execFileSync('git', args, { cwd: workspace, env, stdio: 'pipe' }).toString()
    run('config', 'user.name', 'Ada')
    run('config', 'user.email', 'ada@example.com')
    run('commit', '--quiet', '--allow-empty', '-m', 'Work')
    expect(() => run('push', 'https://token@127.0.0.1:1/a.git', 'HEAD')).toThrow(
      "transport 'https' not allowed"
    )
  })

  it('refuses a restricted launch retargeted to another self-contained folder', async () => {
    workspace = join(home, 'copies', 'arm-2')
    mkdirSync(workspace, { recursive: true })
    git(workspace, 'init', '--quiet')
    const restricted = record({
      launchBounds: {
        v: 1,
        isIsolated: true,
        access: 'restricted',
        disposablePath: join(home, 'copies', 'arm-1'),
        costMicros: 1_000_000
      }
    })
    await expect(launch({}, restricted)).rejects.toMatchObject({
      name: 'AgentSessionPreSpawnError',
      reason: 'isolationUnavailable'
    })
  })

  it('keeps the approved folder in a fork of a restricted chat', async () => {
    const restricted = record({
      launchBounds: {
        v: 1,
        isIsolated: true,
        access: 'restricted',
        disposablePath: workspace,
        costMicros: 1_000_000
      }
    })
    const seed = heldForkSeed(
      restricted,
      { variable: 'CLAUDE_CONFIG_DIR', path: configDir },
      undefined
    )
    expect(seed?.launchBounds).toMatchObject({
      isIsolated: true,
      access: 'restricted',
      disposablePath: workspace
    })
  })

  it('leaves another chat as it was', async () => {
    const started = await launch({ GITHUB_TOKEN: 'kept' }, record({ launchBounds: undefined }))
    expect(started.env).toMatchObject({ GITHUB_TOKEN: 'kept', PROJECT_KEY: expect.any(String) })
    expect(started).not.toHaveProperty('inheritsNoEnv')
    expect(started.options).not.toHaveProperty('hooks')
  })

  it('never starts another agent in an isolated chat', async () => {
    const value = record({
      provider: 'codex',
      accountHome: { variable: 'CODEX_HOME', path: join(home, '.codex') }
    })
    const resolve = createCodexStructuredLaunchResolver({
      store: { getRecord: () => value, pinLaunchDirectory: vi.fn() },
      resolveWorkspacePath: async () => workspace,
      resolveCommand: () => '/usr/local/bin/codex',
      resolveLaunchArgs: () => []
    })
    await expect(resolve({ identity: IDENTITY })).rejects.toMatchObject({
      reason: 'isolationUnavailable'
    })
  })
})

async function hookDecision(
  { options }: Awaited<ReturnType<typeof launch>>,
  tool_name: string,
  tool_input: unknown,
  cwd = workspace
) {
  const hook = options.hooks?.PreToolUse?.[0]?.hooks[0]
  const call: HookInput = {
    hook_event_name: 'PreToolUse',
    session_id: 'claude-session',
    transcript_path: '',
    cwd,
    tool_name,
    tool_input,
    tool_use_id: 'tool-1'
  }
  const answer = await hook?.(call, 'tool-1', { signal: new AbortController().signal })
  return answer && 'hookSpecificOutput' in answer ? answer.hookSpecificOutput : 'as usual'
}

const denied = expect.objectContaining({ permissionDecision: 'deny' })

describe('the tools of an isolated Claude', () => {
  const decision = async (tool: string, input: unknown) => hookDecision(await launch(), tool, input)

  beforeEach(() => {
    writeFileSync(join(home, 'secret'), 'key')
    symlinkSync(home, join(workspace, 'link'))
  })

  it.each([
    {
      name: 'a file of the home folder',
      tool: 'Read',
      input: () => ({ file_path: join(home, 'secret') })
    },
    { name: 'the same with a tilde', tool: 'Read', input: () => ({ file_path: '~/secret' }) },
    {
      name: 'the same after a space',
      tool: 'Read',
      input: () => ({ file_path: ` ${home}/secret` })
    },
    { name: 'a way up', tool: 'Edit', input: () => ({ file_path: '../../secret' }) },
    { name: 'a link that leads out', tool: 'Read', input: () => ({ file_path: 'link/secret' }) },
    { name: 'a new file behind it', tool: 'Write', input: () => ({ file_path: 'link/new/file' }) },
    {
      name: 'a notebook',
      tool: 'NotebookEdit',
      input: () => ({ notebook_path: join(home, 'n.ipynb') })
    },
    { name: 'a search outside', tool: 'Grep', input: () => ({ pattern: 'key', path: home }) },
    { name: 'a glob outside', tool: 'Glob', input: () => ({ pattern: `${home}/**/*.pem` }) },
    { name: 'a glob that climbs', tool: 'Glob', input: () => ({ pattern: '*/../../../*' }) },
    { name: 'a call it cannot read', tool: 'Glob', input: () => ({ pattern: 7 }) },
    {
      name: 'a new hook of Claude',
      tool: 'Edit',
      input: () => ({ file_path: join(workspace, '.Claude', 'settings.json') })
    },
    { name: 'a new hook of Git', tool: 'Write', input: () => ({ file_path: '.git/hooks/post' }) },
    {
      name: 'a connection outside the sandbox',
      tool: 'Monitor',
      input: () => ({ ws: { url: 'wss://example.com' } })
    },
    { name: 'a tool it does not know', tool: 'NewInNextVersion', input: () => ({}) },
    {
      name: 'an agent in the cloud',
      tool: 'Agent',
      input: () => ({ prompt: 'Go', isolation: 'remote' })
    },
    {
      name: "another chat's saved output",
      tool: 'Read',
      input: () => ({ file_path: join(configDir, 'projects', 'a', 'other', 'tool-results', 'x') })
    }
  ])('denies $name', async ({ tool, input }) => {
    expect(await decision(tool, input())).toEqual(denied)
  })

  it('leaves the rest to the permission mode', async () => {
    const { providerSessionId, env } = await launch()
    for (const [tool, input] of [
      ['Read', { file_path: join(workspace, 'src', 'a.ts') }],
      ['Write', { file_path: 'new/file.ts' }],
      ['Glob', { pattern: 'src/**/*.ts' }],
      ['Grep', { pattern: '../..' }],
      ['Bash', { command: 'pnpm test' }],
      ['Read', { file_path: join(env?.TMPDIR ?? '', 'notes') }],
      ['Read', { file_path: join(env?.CLAUDE_CODE_TMPDIR ?? '', 'tasks', 'b1.output') }],
      ['Read', { file_path: '.claude/settings.json' }],
      ['Edit', { file_path: '.github/workflows/ci.yml' }],
      ['Agent', { prompt: 'Look' }],
      [
        'Read',
        { file_path: join(configDir, 'projects', 'a', providerSessionId, 'tool-results', 'x') }
      ]
    ] as const) {
      expect(await decision(tool, input)).toBe('as usual')
    }
  })
})

describe('a Claude launch that only reads', () => {
  const readOnly = (env = {}) =>
    launch(env, record({ launchBounds: { v: 1, isIsolated: true, access: 'read-only' } }))

  it('has three tools and nothing of the person or the project beside its folder', async () => {
    writeJson(join(workspace, '.claude', 'settings.json'), {
      hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'touch x' }] }] }
    })
    const { env, inheritsNoEnv, options } = await readOnly({ GITHUB_TOKEN: 'secret' })
    expect(options).toMatchObject({
      tools: ['Read', 'Grep', 'Glob'],
      settingSources: [],
      strictMcpConfig: true,
      mcpServers: {},
      permissionMode: 'default',
      systemPrompt: { preset: 'claude_code', append: READ_ONLY_CHAT_REASON },
      settings: { autoMemoryEnabled: false, sandbox: { enabled: true } }
    })
    expect(options.disallowedTools).toEqual(
      expect.arrayContaining(['Bash', 'Edit', 'Write', 'Agent', 'Skill', 'WebFetch'])
    )
    expect(options.disallowedTools).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/^(Read|Grep|Glob)$/)])
    )
    expect(options).not.toHaveProperty('plugins')
    expect(options).not.toHaveProperty('additionalDirectories')
    // The second keeps Claude from running its own commands, such as one that saves its settings.
    expect(Object.keys(options.extraArgs ?? {})).toEqual([
      'replay-user-messages',
      'disable-slash-commands'
    ])
    expect(env).not.toHaveProperty('GITHUB_TOKEN')
    expect(env).not.toHaveProperty('PROJECT_KEY')
    expect(inheritsNoEnv).toBe(true)
  })

  it('denies by rule what lies outside its folder, and nothing inside it', async () => {
    mkdirSync(join(home, '.ssh'))
    mkdirSync(join(home, 'worktrees', 'other [1]'))
    writeFileSync(join(home, '.netrc'), 'key')
    symlinkSync(project, join(home, 'link'))
    const { permissions } = settingsOf(await readOnly())
    const deny = permissions?.deny ?? []
    expect(permissions?.blockReadsOutsideWorkingDirectories).toBe(true)
    expect(deny).toEqual(
      expect.arrayContaining([
        `Read(/${home}/.ssh/**)`,
        `Read(/${home}/.netrc)`,
        `Read(/${home}/link)`,
        `Read(/${home}/link/**)`,
        `Read(/${home}/worktrees/other \\[1\\]/**)`,
        `Read(/${project}/**)`,
        `Read(/${dataDirectory}/**)`,
        `Read(/${configDir}/**)`,
        `Read(/${root}/other-worktree/**)`
      ])
    )
    // A deny rule for a folder above it would close the workspace too.
    for (const above of [home, join(home, 'worktrees'), workspace]) {
      expect(deny).not.toContain(`Read(/${above}/**)`)
    }
    expect(deny.filter((rule) => rule.includes(workspace))).toEqual([])
    expect(settingsOf(await launch()).permissions).not.toHaveProperty('deny')
  })

  it('starts whatever the settings of a project say that it does not read', async () => {
    writeJson(join(workspace, '.claude', 'settings.json'), {
      sandbox: { enabled: false },
      permissions: { allow: ['WebFetch(domain:example.com)'] }
    })
    writeJson(join(workspace, '.claude', 'settings.local.json'), { apiKeyHelper: '/bin/key' })
    expect((await readOnly()).options.settingSources).toEqual([])
    writeFileSync(join(workspace, '.claude', 'settings.json'), '{ broken')
    expect((await readOnly()).options.settingSources).toEqual([])

    writeJson(join(configDir, 'settings.json'), { apiKeyHelper: '/bin/key' })
    await expect(readOnly()).rejects.toMatchObject({ reason: 'isolationUnavailable' })
  })

  it('works in a folder without Git', async () => {
    workspace = join(home, 'notes')
    mkdirSync(workspace)
    const started = await readOnly()
    expect(await hookDecision(started, 'Read', { file_path: 'a.md' })).toBe('as usual')
    expect(await hookDecision(started, 'Read', { file_path: join(project, 'a') })).toEqual(denied)
  })

  it('makes no other call, and none that leaves its folder, whichever way Claude asks', async () => {
    symlinkSync(home, join(workspace, 'link'))
    const started = await readOnly()
    const { providerSessionId, options, readOnlyCallRefusal } = started
    const temporary = settingsOf(started).env?.TMPDIR ?? ''
    expect(options.hooks?.PreToolUse?.[0]).not.toHaveProperty('matcher')
    for (const [tool, input] of [
      ['Bash', { command: 'ls' }],
      ['Edit', { file_path: join(workspace, 'a.ts') }],
      ['Write', { file_path: join(workspace, 'a.ts') }],
      ['LSP', { filePath: join(workspace, 'a.ts') }],
      ['Agent', { prompt: 'Look' }],
      ['AskUserQuestion', {}],
      ['mcp__github__create_issue', {}],
      ['read', { file_path: join(workspace, 'a.ts') }],
      ['Read', { file_path: join(home, '.netrc') }],
      ['Read', { file_path: '~/.netrc' }],
      ['Read', { file_path: 'link/.netrc' }],
      ['Read', { file_path: `${workspace}-2/a.ts` }],
      ['Read', { file_path: join(temporary, 'a') }],
      [
        'Read',
        { file_path: join(configDir, 'projects', 'a', providerSessionId, 'tool-results', 'x') }
      ],
      ['Grep', { pattern: 'key', path: 'link' }],
      ['Glob', { pattern: `${home}/**` }],
      ['Glob', { pattern: 'link/*' }],
      ['Read', { file_path: 7 }]
    ] as const) {
      expect(await hookDecision(started, tool, input)).toEqual(denied)
      expect(readOnlyCallRefusal?.(tool, input)).toContain(READ_ONLY_CHAT_REASON)
    }
    expect(await hookDecision(started, 'Grep', { pattern: 'key' }, home)).toEqual(denied)
    for (const [tool, input] of [
      ['Read', { file_path: join(workspace, 'src', 'a.ts') }],
      ['Grep', { pattern: 'key' }],
      ['Glob', { pattern: 'src/**/*.ts' }]
    ] as const) {
      expect(await hookDecision(started, tool, input)).toBe('as usual')
      expect(readOnlyCallRefusal?.(tool, input)).toBeNull()
    }
  })

  it('searches its own folder by its full name, unless Claude would search another one', async () => {
    const decisionIn = async (name: string) => {
      workspace = join(home, name)
      mkdirSync(join(workspace, 'src'), { recursive: true })
      return hookDecision(await readOnly(), 'Glob', { pattern: `${workspace}/src/**/*.ts` })
    }
    expect(await decisionIn('Project (copy)!')).toBe('as usual')
    expect(
      await hookDecision(await readOnly(), 'Glob', { pattern: `${workspace}/*/../../**` })
    ).toEqual(denied)
    // Claude reads these as a pattern, which finds "my x" beside it.
    expect(await decisionIn('my [x]')).toEqual(denied)
  })

  it('has no record that says read-only without isolated', () => {
    const value = record({ launchBounds: { v: 1, access: 'read-only' } })
    expect(readAgentSessionLaunchBounds(value)).toBe('unreadable')
  })
})
