import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const { homedirMock } = vi.hoisted(() => ({
  homedirMock: vi.fn<() => string>()
}))

vi.mock('os', async () => {
  const actual = (await vi.importActual('os')) as Record<string, unknown>
  return {
    ...actual,
    homedir: homedirMock
  }
})

import { tokenizeCommandLine } from '../../shared/agent-command-line-entrypoint'
import { AntigravityHookService } from './hook-service'
import { POSIX_HOOK_JSON_STDIN_READER } from '../agent-hooks/hook-stdin-contract'

const ANTIGRAVITY_SCRIPT_FILE_NAME = 'antigravity-hook.sh'
const ANTIGRAVITY_PRE_INVOCATION_COMMAND = 'antigravity-hook.sh'
const ANTIGRAVITY_POST_TOOL_USE_COMMAND = 'antigravity-hook.sh'
const ANTIGRAVITY_PRE_TOOL_USE_COMMAND = 'antigravity-hook.sh'
// Why: the gate decision Quirky is allowed to emit — "allow" would auto-approve every observed tool call.
const PRE_TOOL_USE_DECISION = '{"decision":"ask"}'
const POLICY_OVERRIDING_DECISIONS = ['allow', 'deny', 'force_ask', 'deny_unless_prior_grant']

describe('AntigravityHookService', () => {
  let homeDir: string

  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), 'quirky-antigravity-home-'))
    homedirMock.mockReturnValue(homeDir)
  })

  afterEach(() => {
    vi.clearAllMocks()
    rmSync(homeDir, { recursive: true, force: true })
  })

  it('installs Antigravity global hooks.json bundle and managed script', () => {
    const status = new AntigravityHookService().install()

    expect(status.state).toBe('installed')
    expect(status.configPath).toBe(join(homeDir, '.gemini', 'config', 'hooks.json'))
    expect(status.managedHooksPresent).toBe(true)

    const config = JSON.parse(
      readFileSync(join(homeDir, '.gemini', 'config', 'hooks.json'), 'utf8')
    ) as {
      'quirky-status': Record<
        string,
        { matcher?: string; command?: string; hooks?: { command: string }[] }[]
      >
    }
    expect(Object.keys(config['quirky-status']).sort()).toEqual(
      ['PostInvocation', 'PostToolUse', 'PreInvocation', 'PreToolUse', 'Stop'].sort()
    )
    expect(config['quirky-status'].PreToolUse[0].matcher).toBe('*')
    expect(config['quirky-status'].PreToolUse[0].hooks?.[0]?.command).toContain(
      ANTIGRAVITY_PRE_TOOL_USE_COMMAND
    )
    expect(config['quirky-status'].PostToolUse[0].matcher).toBe('*')
    expect(config['quirky-status'].PreInvocation[0].command).toContain(
      ANTIGRAVITY_PRE_INVOCATION_COMMAND
    )
    expect(
      tokenizeCommandLine(config['quirky-status'].PreInvocation[0].command ?? '')[2]
    ).toContain("QUIRKY_ANTIGRAVITY_EVENT='PreInvocation'")
    expect(tokenizeCommandLine(config['quirky-status'].Stop[0].command ?? '')[2]).toContain(
      "QUIRKY_ANTIGRAVITY_EVENT='Stop'"
    )

    const script = readFileSync(
      join(homeDir, '.quirky', 'agent-hooks', ANTIGRAVITY_SCRIPT_FILE_NAME),
      'utf8'
    )
    expect(script).toContain('/hook/antigravity')
    expect(script).toContain('hook_event_name=${QUIRKY_ANTIGRAVITY_EVENT}')
    expect(script).toContain(`payload=$(${POSIX_HOOK_JSON_STDIN_READER})`)
    expect(script).toContain("payload='{}'")
    expect(script).not.toContain('if [ -z "$payload" ]; then\n  exit 0\nfi')
    // Why: payload is piped to curl via stdin (`payload@-`) so it never lands
    // on the curl command line (EDR oversized-command-line false positive).
    expect(script).toContain('printf \'%s\' "$payload" | curl')
    expect(script).toContain('--data-urlencode "payload@-"')
    expect(script).not.toContain('--data-urlencode "payload=${payload}"')
    expect(script).toContain('{"decision":""}')
    expect(script).toContain(PRE_TOOL_USE_DECISION)
    for (const decision of POLICY_OVERRIDING_DECISIONS) {
      expect(script).not.toContain(`{"decision":"${decision}"}`)
    }
  })

  it.skipIf(false)(
    'answers the PreToolUse gate with ask so the hook never decides tool permissions',
    () => {
      new AntigravityHookService().install()

      const result = spawnSync(
        '/bin/sh',
        [join(homeDir, '.quirky', 'agent-hooks', 'antigravity-hook.sh')],
        {
          env: {
            ...process.env,
            QUIRKY_ANTIGRAVITY_EVENT: 'PreToolUse',
            QUIRKY_AGENT_HOOK_ENDPOINT: '',
            QUIRKY_AGENT_HOOK_PORT: '',
            QUIRKY_AGENT_HOOK_TOKEN: '',
            QUIRKY_PANE_KEY: ''
          },
          input: '{"toolCall":{"name":"run_command","args":{"CommandLine":"ls"}}}',
          encoding: 'utf8'
        }
      )

      expect(result.status).toBe(0)
      // Why: Antigravity reads silence/`{}` on PreToolUse as a deny (#2426), so the exact payload is the contract.
      expect(result.stdout).toBe(`${PRE_TOOL_USE_DECISION}\n`)
    }
  )

  it.skipIf(false)('keeps answering the PreToolUse gate when the managed script is missing', () => {
    new AntigravityHookService().install()
    rmSync(join(homeDir, '.quirky', 'agent-hooks'), { recursive: true, force: true })

    const config = JSON.parse(
      readFileSync(join(homeDir, '.gemini', 'config', 'hooks.json'), 'utf8')
    ) as { 'quirky-status': Record<string, { hooks?: { command: string }[] }[]> }
    const command = config['quirky-status'].PreToolUse[0].hooks?.[0]?.command

    const result = spawnSync('/bin/sh', ['-c', command!], {
      input: '{"toolCall":{"name":"run_command"}}',
      encoding: 'utf8'
    })

    // Why: hooks.json lives in ~/.gemini and outlives ~/.quirky, so a swept script must not deny every tool call.
    expect(result.status).toBe(0)
    expect(result.stdout).toBe(`${PRE_TOOL_USE_DECISION}\n`)
  })

  it.skipIf(false)(
    'leaves non-gate Antigravity events silent when the managed script is missing',
    () => {
      new AntigravityHookService().install()
      rmSync(join(homeDir, '.quirky', 'agent-hooks'), { recursive: true, force: true })

      const config = JSON.parse(
        readFileSync(join(homeDir, '.gemini', 'config', 'hooks.json'), 'utf8')
      ) as {
        'quirky-status': Record<string, { command?: string; hooks?: { command: string }[] }[]>
      }
      const postToolUse = config['quirky-status'].PostToolUse[0].hooks?.[0]?.command
      const preInvocation = config['quirky-status'].PreInvocation[0].command

      for (const command of [postToolUse, preInvocation]) {
        const result = spawnSync('/bin/sh', ['-c', command!], { input: '{}', encoding: 'utf8' })
        expect(result.status).toBe(0)
        expect(result.stdout).toBe('')
      }
    }
  )

  it('preserves user-authored hook bundles and entries in Quirky bundle', () => {
    const configPath = join(homeDir, '.gemini', 'config', 'hooks.json')
    mkdirSync(dirname(configPath), { recursive: true })
    writeFileSync(
      configPath,
      `${JSON.stringify(
        {
          'user-hook': {
            PreInvocation: [{ type: 'command', command: '/usr/local/bin/user-hook' }]
          },
          'quirky-status': {
            PreInvocation: [{ type: 'command', command: '/usr/local/bin/quirky-extra' }]
          }
        },
        null,
        2
      )}\n`
    )

    new AntigravityHookService().install()

    const config = JSON.parse(readFileSync(configPath, 'utf8')) as {
      'user-hook': { PreInvocation: { command: string }[] }
      'quirky-status': { PreInvocation: { command: string }[] }
    }
    expect(config['user-hook'].PreInvocation[0].command).toBe('/usr/local/bin/user-hook')
    const commands = config['quirky-status'].PreInvocation.map((entry) => entry.command)
    expect(commands).toContain('/usr/local/bin/quirky-extra')
    expect(commands.some((command) => command.includes(ANTIGRAVITY_PRE_INVOCATION_COMMAND))).toBe(
      true
    )
  })

  it('removes stale managed Antigravity hook entries from retired events', () => {
    const configPath = join(homeDir, '.gemini', 'config', 'hooks.json')
    mkdirSync(dirname(configPath), { recursive: true })
    writeFileSync(
      configPath,
      `${JSON.stringify(
        {
          'quirky-status': {
            OldEvent: [
              {
                type: 'command',
                command: '/tmp/old/agent-hooks/antigravity-hook.sh'
              }
            ],
            PreToolUse: [
              {
                matcher: '*',
                hooks: [{ type: 'command', command: '/tmp/old/agent-hooks/antigravity-hook.sh' }]
              }
            ]
          }
        },
        null,
        2
      )}\n`
    )

    new AntigravityHookService().install()

    const config = JSON.parse(readFileSync(configPath, 'utf8')) as {
      'quirky-status': Record<string, { command?: string; hooks?: { command: string }[] }[]>
    }
    expect(config['quirky-status'].OldEvent).toBeUndefined()
    // Why: the pre-a480e6b7 PreToolUse entry pointed at a script with no gate branch; it must be replaced, not kept.
    const preToolCommands = config['quirky-status'].PreToolUse.flatMap((definition) =>
      (definition.hooks ?? []).map((hook) => hook.command)
    )
    expect(preToolCommands).toHaveLength(1)
    expect(preToolCommands[0]).toContain(
      join(homeDir, '.quirky', 'agent-hooks', ANTIGRAVITY_PRE_TOOL_USE_COMMAND).replaceAll(
        '\\',
        '/'
      )
    )
    expect(preToolCommands[0]).not.toContain('/tmp/old/agent-hooks/antigravity-hook.sh')
    const commands = config['quirky-status'].PostToolUse.flatMap((definition) =>
      (definition.hooks ?? []).map((hook) => hook.command)
    )
    expect(commands).toHaveLength(1)
    expect(commands[0]).toContain(
      join(homeDir, '.quirky', 'agent-hooks', ANTIGRAVITY_POST_TOOL_USE_COMMAND).replaceAll(
        '\\',
        '/'
      )
    )
  })
})
