import { describe, expect, it, vi } from 'vitest'
import {
  callMock,
  calledMethods,
  loggedJson,
  logged,
  reply,
  rpcFailure,
  run,
  runtimeClientConstructorMock,
  stderr,
  stdout,
  useCli,
  worktree
} from './cli-main-fixture'
import { COMMAND_SPECS } from './index'
import { GLOBAL_FLAGS, specPaths } from './args'
import { worktreeRemovalReplyTimeoutMs } from '../shared/worktree/archive-hook-removal-gate'

describe('COMMAND_SPECS collision check', () => {
  it('has no duplicate command or alias paths', () => {
    // Why: first-match resolution would silently shadow duplicate aliases.
    const seen = new Set<string>()
    for (const spec of COMMAND_SPECS) {
      for (const path of specPaths(spec)) {
        const key = path.join(' ')
        expect(seen.has(key), `Duplicate command/alias path: "${key}"`).toBe(false)
        seen.add(key)
      }
    }
  })

  it('allows every flag documented in command usage strings', () => {
    const flagPattern = /--([a-zA-Z0-9-]+)/g
    for (const spec of COMMAND_SPECS) {
      const allowed = new Set([...GLOBAL_FLAGS, ...spec.allowedFlags])
      for (const match of spec.usage.matchAll(flagPattern)) {
        const flag = match[1]
        expect(
          allowed.has(flag),
          `Documented flag --${flag} is not allowed for command: ${spec.path.join(' ')}`
        ).toBe(true)
      }
    }
  })
})

describe('command aliases dispatch to the canonical handler', () => {
  useCli()

  const RM = 'worktree rm --worktree id:wt-1'
  const shown = (hostId = 'local') => ({ worktree: { hostId } })
  const removal = (params: Record<string, unknown>, options: unknown = expect.anything()) =>
    expect(callMock).toHaveBeenNthCalledWith(
      2,
      'worktree.rm',
      expect.objectContaining(params),
      options
    )

  it.each([
    ['remove', ' --force', 'local', { force: true }],
    ['delete', '', 'runtime:env-1', {}]
  ])('runs `worktree %s` as the canonical `worktree rm`', async (alias, flags, hostId, extra) => {
    reply(shown(hostId), { removed: true })

    await run(`worktree ${alias} --worktree id:wt-1${flags} --json`)

    removal({ worktree: 'id:wt-1', hostId, ...extra })
  })

  it('asks the host to reply with the delete outcome and waits past Git deletion', async () => {
    reply(shown(), { removed: true })

    await run(`${RM} --run-hooks`)

    removal({ waitForBackgroundRemoval: true }, { timeoutMs: worktreeRemovalReplyTimeoutMs(true) })
    expect(console.log).toHaveBeenCalledWith('removed: true')
  })

  it('does not say removed when an older host only accepted a background removal', async () => {
    reply(shown(), { removed: true, removing: true })

    await run(RM)

    expect(console.log).toHaveBeenCalledWith(
      'removed: false\nQuirky is still deleting the checkout in the background.'
    )
  })

  it('fails closed when worktree removal cannot resolve a host', async () => {
    reply({ worktree: { id: 'wt-1' } })

    await run(`${RM} --json`)

    expect(process.exitCode).toBe(1)
    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith('worktree.show', { worktree: 'id:wt-1' })
  })

  // #19334: a failed archive hook blocks removal, so the CLI must exit non-zero rather than
  // report a delete that did not happen — and the waiver must ride its own flag, never --force.
  it('exits non-zero when worktree removal is refused by a failed archive hook', async () => {
    reply(shown())
    callMock.mockRejectedValueOnce(
      Object.assign(new Error('Archive hook failed for worktree: /tmp/wt — exited 23.'), {
        code: 'worktree_archive_hook_failed'
      })
    )

    await run(`${RM} --force --run-hooks --json`)

    expect(process.exitCode).toBe(1)
    removal({ runHooks: true, allowFailedArchiveHook: false })
  })

  // #19334 S4: the waiver only applies to a hook that ran, so alone it silently does nothing.
  it('rejects the archive-hook waiver without --run-hooks instead of ignoring it', async () => {
    reply(shown())

    await run(`${RM} --allow-failed-archive-hook --json`)

    expect(process.exitCode).toBe(2)
    // The removal must never have been attempted.
    expect(calledMethods()).not.toContain('worktree.rm')
  })

  it('forwards the explicit archive-hook waiver on worktree rm', async () => {
    reply(shown(), { removed: true })

    await run(`${RM} --run-hooks --allow-failed-archive-hook --json`)

    removal({ runHooks: true, allowFailedArchiveHook: true })
  })

  it('refuses to remove the workspace owning the calling terminal, even with force', async () => {
    process.env.QUIRKY_TERMINAL_HANDLE = 'calling-terminal'
    const target = { ...worktree(), hostId: 'local' }
    reply(
      { worktree: target },
      { terminal: { worktreeId: target.id, handle: 'calling-terminal', connected: true } }
    )

    await run(`worktree rm --worktree id:${target.id} --force --json`, target.path)

    expect(stdout()).toContain('caller_terminal_in_target_workspace')
    expect(calledMethods()).not.toContain('worktree.rm')
  })

  it('still runs `terminal focus` after the handler de-duplication', async () => {
    reply({ focus: { ok: true } })

    await run('terminal focus --terminal term_abc --json')

    expect(callMock).toHaveBeenCalledWith(
      'terminal.focus',
      expect.objectContaining({ navigation: 'host' })
    )
  })

  it('serves `agent-context --json` without contacting the runtime', async () => {
    await run('agent-context --json')

    // Why: pure local read — proves the SSH/offline property (no RPC).
    expect(runtimeClientConstructorMock).not.toHaveBeenCalled()
    expect(callMock).not.toHaveBeenCalled()
    const schema = loggedJson()
    expect(schema.schemaVersion).toBe(1)
    const rm = schema.commands.find(
      (command: { command: string }) => command.command === 'worktree rm'
    )
    expect(rm.aliases).toContainEqual(['worktree', 'remove'])
  })

  it('keeps `agent-context` local when remote environment variables are set', async () => {
    vi.stubEnv('QUIRKY_PAIRING_CODE', 'pairing-code')
    vi.stubEnv('QUIRKY_ENVIRONMENT', 'stale-environment')

    await run('agent-context --json')

    expect(process.exitCode).not.toBe(1)
    expect(callMock).not.toHaveBeenCalled()
  })
})

describe('unknown command surfaces a suggestion', () => {
  useCli()

  const expectNoRuntime = () => {
    expect(runtimeClientConstructorMock).not.toHaveBeenCalled()
    expect(callMock).not.toHaveBeenCalled()
  }

  it('prints did-you-mean for a near-miss command and exits non-zero', async () => {
    await run('worktree remov')

    expect(process.exitCode).toBe(2)
    expect(stderr()).toContain('Unknown command: worktree remov')
    expect(stderr()).toContain('quirky worktree')
  })

  it.each([
    ['orchestration resume', 'orchestration reset'],
    ['artifacts deset', 'artifacts delete'],
    ['emulator ball', 'emulator kill'],
    ['emulator showdown', 'emulator shutdown'],
    ['orchestration worker-showw', 'orchestration worker-stop'],
    ['orchestration worker-relay', 'orchestration worker-release'],
    ['tab clues', 'tab close'],
    ['environment rollbook', 'environment rollback'],
    ['linear relation move', 'linear relation remove']
  ])('keeps %s recovery away from %s before runtime lookup', async (input, forbidden) => {
    await run(`${input} --json`)

    expect(process.exitCode).toBe(2)
    expect(stdout()).toContain('invalid_argument')
    expect(stdout()).toContain('"runtimeId": null')
    expect(stdout()).not.toContain(`quirky ${forbidden}`)
    expect(stdout()).not.toContain(`"${forbidden}"`)
    expectNoRuntime()

    await run(input)

    expect(stderr()).not.toContain(`quirky ${forbidden}`)
    expectNoRuntime()
  })

  it('names the offending --worktree value and the valid forms on selector_not_found', async () => {
    callMock.mockRejectedValue(
      rpcFailure({ code: 'selector_not_found', message: 'selector_not_found' })
    )

    await run('orchestration worker-start --task t1 --worktree repo-1 --agent codex')

    expect(process.exitCode).toBe(3)
    expect(stderr()).toContain('No Quirky workspace matched the worktree selector "repo-1"')
    expect(stderr()).toContain('id:repo-1::<absolute-path>')
    expect(stderr()).toContain('Valid selector forms:')
  })

  it.each([
    [
      'reports a mistyped pre-command flag without swallowing the command',
      '--jso worktree list',
      ['Unknown flag --jso for command: worktree list', '--json']
    ],
    [
      'reports a pre-command flag that belongs to another command',
      '--workspace worktree list',
      ['Unknown flag --workspace for command: worktree list']
    ]
  ])('%s', async (_name, command, messages) => {
    await run(command)

    expect(process.exitCode).toBe(2)
    for (const message of messages) {
      expect(stderr()).toContain(message)
    }
  })

  it('reports a pre-command typo when a global flag splits the command path', async () => {
    await run('--jso worktree --json list')

    expect(process.exitCode).toBe(2)
    expect(stdout()).toContain('Unknown flag --jso for command: worktree list')
    expect(callMock).not.toHaveBeenCalled()
  })

  it.each(['environment', 'pairing-code'])(
    'rejects --%s without a selector before runtime construction',
    async (flag) => {
      await run(`--${flag} worktree list`)

      expect(process.exitCode).toBe(2)
      expect(stderr()).toContain(`Flag --${flag} requires a value.`)
      expectNoRuntime()
    }
  )
})

describe('quirky help', () => {
  useCli()

  const expectNoRuntime = () => {
    expect(runtimeClientConstructorMock).not.toHaveBeenCalled()
    expect(callMock).not.toHaveBeenCalled()
  }

  it.each([
    ['help prefix', 'help worktree remov'],
    ['help flag', 'worktree remov --help']
  ])('prints did-you-mean for the %s form', async (_label, command) => {
    await run(command)

    expect(process.exitCode).toBe(1)
    expect(stdout()).toContain('Did you mean: quirky worktree')
  })

  it.each([
    ['browser', 'browser --help', ['identity get', 'identity set']],
    ['browser identity', 'browser identity --help', ['get', 'set']],
    ['browser', 'browser', ['identity get', 'identity set']],
    ['skills', 'skills', ['install', 'update']],
    ['browser identity', 'browser identity', ['get', 'set']]
  ])(
    'prints successful help for %s without constructing a runtime client: %s',
    async (path, command, commands) => {
      process.exitCode = 0

      await run(command)

      expect(process.exitCode).toBe(0)
      expect(stdout()).toContain(`quirky ${path}`)
      for (const listed of commands) {
        expect(stdout()).toContain(listed)
      }
      expect(stdout()).not.toContain('Unknown command')
      expectNoRuntime()
    }
  )

  it('reports a flagged bare group as a missing subcommand, not a typo', async () => {
    await run('skills --worktree active')

    expect(process.exitCode).toBe(2)
    expect(stderr()).toContain('Missing subcommand for: quirky skills')
    expect(stderr()).toContain('quirky skills --help')
    expect(stderr()).not.toContain('Did you mean')
    expect(runtimeClientConstructorMock).not.toHaveBeenCalled()
  })

  it('prints root help without contacting the runtime', async () => {
    await run('--help')

    expect(logged()).toContain('Usage: quirky <command>')
    expect(callMock).not.toHaveBeenCalled()
  })

  it('progressively discloses Linear commands', async () => {
    await run('--help')
    await run('linear --help')
    await run('linear issue --help')

    const [rootHelp, groupHelp, issueHelp] = [logged(0), logged(1), logged(2)]
    expect(rootHelp).toContain('linear')
    expect(rootHelp).not.toContain('linear issue')
    expect(groupHelp).toContain('quirky linear')
    expect(groupHelp).toContain('issue')
    expect(groupHelp).not.toContain('--comments')
    expect(issueHelp).toContain('quirky linear issue')
    expect(issueHelp).toContain('--comments')
    expect(callMock).not.toHaveBeenCalled()
  })

  it('lists the agent hooks, claude-teams and jira groups in root --help', async () => {
    await run('--help')
    for (const entry of ['  agent hooks ', '  claude-teams ', '  jira ']) {
      expect(logged()).toContain(entry)
    }

    const groups = ['agent hooks', 'claude-teams', 'jira']
    for (const group of groups) {
      await run(`${group} --help`)
    }
    for (const [index, group] of groups.entries()) {
      expect(logged(index + 1)).toContain(`quirky ${group}`)
    }
    expect(callMock).not.toHaveBeenCalled()
  })
})
