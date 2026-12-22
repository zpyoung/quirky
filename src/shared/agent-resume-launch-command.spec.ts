import { describe, expect, it } from 'vitest'
import { buildClaudeResumeLaunchCommand } from './agent-resume-launch-command'
import { buildAgentResumeStartupPlan, buildAgentStartupPlan } from './tui-agent-startup'
import { tokenizeStartupCommand } from './tui-agent-startup-shell'

const SESSION_ID = 'claude-session-1'
const RESUME = ['--resume', SESSION_ID] as const
const providerSession = { key: 'session_id', id: SESSION_ID } as const

const PLATFORMS: NodeJS.Platform[] = ['linux', 'darwin']

/** Independent selector oracle — deliberately NOT the implementation's own
 * predicate, so a regression that shrinks the stripped set cannot also blind
 * this assertion. */
function isResumeSelectorToken(token: string): boolean {
  return (
    ['--resume', '--continue', '-r', '-c'].includes(token) ||
    ['--resume=', '--continue=', '-r=', '-c='].some((prefix) => token.startsWith(prefix))
  )
}

/** Tokenizes a launch command and asserts exactly one identity-bearing resume. */
function expectSingleAuthoritativeResume(command: string): void {
  const tokenized = tokenizeStartupCommand(command)
  expect(tokenized.ok).toBe(true)
  if (!tokenized.ok) {
    return
  }
  const selectors = tokenized.tokens.filter(isResumeSelectorToken)
  expect(selectors).toEqual(['--resume'])
  const index = tokenized.tokens.indexOf('--resume')
  expect(tokenized.tokens[index + 1]).toBe(SESSION_ID)
}

describe('buildClaudeResumeLaunchCommand', () => {
  it('appends the authoritative selector to a plain base', () => {
    const command = buildClaudeResumeLaunchCommand('claude', RESUME)
    expectSingleAuthoritativeResume(command)
    expect(command.startsWith('claude ')).toBe(true)
  })

  it('strips a bare persisted --resume picker default', () => {
    const command = buildClaudeResumeLaunchCommand("claude '--resume'", RESUME)
    expectSingleAuthoritativeResume(command)
  })

  it.each([
    'claude --resume stale-session',
    'claude --resume=stale-session',
    'claude -r stale-session',
    'claude -r=stale-session',
    'claude --resume= --model sonnet',
    'claude --continue',
    'claude -c',
    'claude --continue=1',
    'claude -c=1',
    'claude --resume stale -r older --continue -c'
  ])('replaces stale selectors in %s', (base) => {
    const command = buildClaudeResumeLaunchCommand(base, RESUME)
    expectSingleAuthoritativeResume(command)
  })

  it('keeps surviving options when stripping selectors', () => {
    expect(buildClaudeResumeLaunchCommand('claude --resume stale --model sonnet', RESUME)).toBe(
      `claude --model sonnet '--resume' '${SESSION_ID}'`
    )
  })

  it('never mistakes a dash-leading option value for a selector', () => {
    expect(buildClaudeResumeLaunchCommand('claude --model -recent', RESUME)).toBe(
      `claude --model -recent '--resume' '${SESSION_ID}'`
    )
    expect(
      buildClaudeResumeLaunchCommand('claude --append-system-prompt -rules-here', RESUME)
    ).toBe(`claude --append-system-prompt -rules-here '--resume' '${SESSION_ID}'`)
    expect(buildClaudeResumeLaunchCommand('claude --agent -reviewer', RESUME)).toBe(
      `claude --agent -reviewer '--resume' '${SESSION_ID}'`
    )
    expect(buildClaudeResumeLaunchCommand('claude --plugin-url -remote.zip', RESUME)).toBe(
      `claude --plugin-url -remote.zip '--resume' '${SESSION_ID}'`
    )
  })

  it('leaves the ambiguous joined -r<id> form alone (degrades to pre-guard behavior)', () => {
    expect(buildClaudeResumeLaunchCommand('claude -rstale-session', RESUME)).toBe(
      `claude -rstale-session '--resume' '${SESSION_ID}'`
    )
  })

  it('leaves wrapper commands untouched and appends at the end', () => {
    expect(buildClaudeResumeLaunchCommand('bash -c claude', RESUME)).toBe(
      `bash -c claude '--resume' '${SESSION_ID}'`
    )
    expect(buildClaudeResumeLaunchCommand('mise exec -- claude', RESUME)).toBe(
      `mise exec -- claude '--resume' '${SESSION_ID}'`
    )
    expect(buildClaudeResumeLaunchCommand('sudo -u dev -- claude', RESUME)).toBe(
      `sudo -u dev -- claude '--resume' '${SESSION_ID}'`
    )
  })

  it('strips selectors that follow claude after a wrapper terminator', () => {
    expect(buildClaudeResumeLaunchCommand("mise exec -- claude '--resume' stale", RESUME)).toBe(
      `mise exec -- claude '--resume' '${SESSION_ID}'`
    )
  })

  it('fails open for claude outside command position (wrapper without --)', () => {
    // Why: npx/bunx-style passthrough cannot be told apart from an argument
    // that merely names claude, so the guard defers to append-only behavior.
    expect(buildClaudeResumeLaunchCommand("npx claude '--resume'", RESUME)).toBe(
      `npx claude '--resume' '--resume' '${SESSION_ID}'`
    )
  })

  it('never mistakes a claude-suffixed argument for the executable', () => {
    expect(
      buildClaudeResumeLaunchCommand('ssh -i ~/.ssh/claude devbox -- claude --resume OLD', RESUME)
    ).toBe(`ssh -i ~/.ssh/claude devbox -- claude '--resume' '${SESSION_ID}'`)
    expect(
      buildClaudeResumeLaunchCommand(
        'mise exec --cd /Users/me/src/claude -- claude --resume OLD',
        RESUME
      )
    ).toBe(`mise exec --cd /Users/me/src/claude -- claude '--resume' '${SESSION_ID}'`)
    // No claude in command position at all: wrapper flags stay untouched.
    expect(
      buildClaudeResumeLaunchCommand(
        'nix develop /Users/me/src/claude -c claude --resume OLD',
        RESUME
      )
    ).toBe(`nix develop /Users/me/src/claude -c claude --resume OLD '--resume' '${SESSION_ID}'`)
  })

  it.each(['claude "\\--resume" old', 'claude "\\-r" old', 'claude --model "\\--resume"'])(
    'fails open on a double-quoted backslash the shell keeps literal: %s',
    (base) => {
      expect(buildClaudeResumeLaunchCommand(base, RESUME)).toBe(
        `${base} '--resume' '${SESSION_ID}'`
      )
    }
  )

  it('still strips when a double-quoted backslash is shell-consumed', () => {
    expect(buildClaudeResumeLaunchCommand('claude --model "a\\"b" --resume old', RESUME)).toBe(
      `claude --model "a\\"b" '--resume' '${SESSION_ID}'`
    )
  })

  it.each([
    'claude "--resu\\\nme" --resume stale',
    "claude $'-c' --resume stale",
    "claude $'--resu\\x6de' --resume stale"
  ])('fails open when an escape hides a selector from the tokenizer: %s', (base) => {
    expect(buildClaudeResumeLaunchCommand(base, RESUME)).toBe(`${base} '--resume' '${SESSION_ID}'`)
  })

  it.each([
    'claude --resume old --append-system-prompt "spend under 5$"',
    'claude --resume old --note x$',
    'claude --resume old --note "a$"'
  ])('still strips when a $ is not an expansion opener: %s', (base) => {
    const command = buildClaudeResumeLaunchCommand(base, RESUME)
    expect(command).not.toContain('--resume old')
    expectSingleAuthoritativeResume(command)
  })

  it('fails open on a trailing unpaired escape', () => {
    // A dangling escape would swallow the separator before the appended
    // selector, so claude would receive no exact --resume at all.
    const base = 'claude --resume old \\'
    expect(buildClaudeResumeLaunchCommand(base, RESUME)).toBe(`${base} '--resume' '${SESSION_ID}'`)
  })

  it('fails open on a posix line continuation hiding a selector', () => {
    const base = 'claude --model x \\\n--resume old'
    expect(buildClaudeResumeLaunchCommand(base, RESUME)).toBe(`${base} '--resume' '${SESSION_ID}'`)
  })

  it('fails open on an unclosed expansion opened before claude', () => {
    const base = '$(x; npx -- claude --resume stale)'
    expect(buildClaudeResumeLaunchCommand(base, RESUME)).toBe(`${base} '--resume' '${SESSION_ID}'`)
  })

  it('preserves an env-assignment or path prefix byte for byte', () => {
    expect(buildClaudeResumeLaunchCommand('FOO="$HOME/x" ~/bin/claude \'--resume\'', RESUME)).toBe(
      `FOO="$HOME/x" ~/bin/claude '--resume' '${SESSION_ID}'`
    )
  })

  it("inserts the selector before claude's own -- terminator", () => {
    expect(buildClaudeResumeLaunchCommand('claude --resume stale -- positional', RESUME)).toBe(
      `claude '--resume' '${SESSION_ID}' -- positional`
    )
  })

  it('fails open when the base cannot be tokenized', () => {
    expect(buildClaudeResumeLaunchCommand('claude "unterminated', RESUME)).toBe(
      `claude "unterminated '--resume' '${SESSION_ID}'`
    )
  })

  it('fails open when no claude executable token exists', () => {
    expect(buildClaudeResumeLaunchCommand('my-agent-wrapper --resume', RESUME)).toBe(
      `my-agent-wrapper --resume '--resume' '${SESSION_ID}'`
    )
  })

  it.each([
    'claude -c && echo done',
    'claude --resume stale; echo hi',
    'claude --resume stale;echo hi',
    'claude -c | tee /tmp/log',
    'claude --resume stale 2>/tmp/x.log',
    'claude --resume stale\n--verbose',
    'claude --resume stale # note'
  ])('fails open when the base chains shell syntax after claude: %s', (base) => {
    expect(buildClaudeResumeLaunchCommand(base, RESUME)).toBe(`${base} '--resume' '${SESSION_ID}'`)
  })

  it.each([
    'claude --resume old "y"; echo hi',
    "claude --resume old 'y'; echo hi",
    'claude --resume old --model "sonnet"&&echo hi',
    'claude --resume old "y"| tee /tmp/x',
    'claude --resume old \\"; echo hi'
  ])('fails open when shell syntax hides behind partial quoting: %s', (base) => {
    expect(buildClaudeResumeLaunchCommand(base, RESUME)).toBe(`${base} '--resume' '${SESSION_ID}'`)
  })

  it.each([
    'claude --resume $(cat sid.txt)',
    'claude --resume=$(cat sid.txt)',
    'claude --resume `cat sid.txt`',
    'claude --resume ${SID:-a b}'
  ])('fails open on unquoted multi-token shell expansions: %s', (base) => {
    expect(buildClaudeResumeLaunchCommand(base, RESUME)).toBe(`${base} '--resume' '${SESSION_ID}'`)
  })

  it.each([
    'claude --resume "`cat "a b"`"',
    'claude --model "$(pick "x -c y")"',
    'claude --model "$(f "x --resume y")"',
    'claude --resume "$(cat "$HOME/My Sessions/id")"'
  ])('fails open on expansions nested inside double quotes: %s', (base) => {
    expect(buildClaudeResumeLaunchCommand(base, RESUME)).toBe(`${base} '--resume' '${SESSION_ID}'`)
  })

  it('never walks the separator backoff into an escaped-space token', () => {
    expect(
      buildClaudeResumeLaunchCommand(
        'claude --append-system-prompt Be\\ nice\\  --resume OLD',
        RESUME
      )
    ).toBe(`claude --append-system-prompt Be\\ nice\\  '--resume' '${SESSION_ID}'`)
  })

  it('still strips when operators are safely quoted', () => {
    expect(
      buildClaudeResumeLaunchCommand(
        "claude --append-system-prompt 'use && wisely' --resume stale",
        RESUME
      )
    ).toBe(`claude --append-system-prompt 'use && wisely' '--resume' '${SESSION_ID}'`)
  })
})

describe('buildAgentResumeStartupPlan claude selector guard', () => {
  it.each(PLATFORMS)(
    'emits one identity-bearing resume for a persisted bare selector (%s)',
    (platform) => {
      const initial = buildAgentStartupPlan({
        agent: 'claude',
        prompt: '',
        cmdOverrides: {},
        agentArgs: '--resume',
        platform,
        allowEmptyPromptLaunch: true
      })
      expect(initial).not.toBeNull()
      const restored = buildAgentResumeStartupPlan({
        agent: 'claude',
        providerSession,
        cmdOverrides: {},
        agentArgs: initial?.launchConfig.agentArgs,
        agentCommand: initial?.launchConfig.agentCommand,
        platform
      })
      expect(restored).not.toBeNull()
      expectSingleAuthoritativeResume(restored?.launchCommand ?? '')
    }
  )

  it('emits one identity-bearing resume when only default args carry a stale id', () => {
    const restored = buildAgentResumeStartupPlan({
      agent: 'claude',
      providerSession,
      cmdOverrides: {},
      agentArgs: '--resume stale-session --model sonnet',
      platform: 'linux'
    })
    expect(restored?.launchCommand).toBe(`claude '--model' 'sonnet' '--resume' '${SESSION_ID}'`)
  })

  it('still launches exotic custom commands that the tokenizer rejects', () => {
    const restored = buildAgentResumeStartupPlan({
      agent: 'claude',
      providerSession,
      cmdOverrides: {},
      agentCommand: 'claude --model $(cat ~/.claude-model) "unterminated',
      platform: 'darwin'
    })
    expect(restored).not.toBeNull()
    expect(restored?.launchCommand.endsWith(`'--resume' '${SESSION_ID}'`)).toBe(true)
  })

  it('does not change other agents', () => {
    const restored = buildAgentResumeStartupPlan({
      agent: 'gemini',
      providerSession,
      cmdOverrides: {},
      agentArgs: '--resume',
      platform: 'linux'
    })
    expect(restored?.launchCommand).toBe(`gemini '--resume' '--resume' '${SESSION_ID}'`)
  })

  it('persists the original base command unchanged', () => {
    const restored = buildAgentResumeStartupPlan({
      agent: 'claude',
      providerSession,
      cmdOverrides: {},
      agentCommand: "claude '--resume'",
      platform: 'linux'
    })
    expect(restored?.launchConfig.agentCommand).toBe("claude '--resume'")
  })
})
