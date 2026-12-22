import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runProcess } from '@quirky/process-host'
import { createManagedCommandMatcher } from '../agent-hooks/installer-utils'
import {
  buildCodexHookCommand,
  CODEX_HOOK_COMMAND_FORM,
  readCodexHookCommandForm
} from './codex-hook-command-form'

// Why goldens: these bytes are shared by every Quirky on a HOME. Changing them
// without a form bump makes builds rewrite each other's entry again.
const POSIX_GOLDEN =
  ': quirky-agent-hook-form=1; if [ -n "${QUIRKY_PANE_KEY-}" ] && [ -n "${QUIRKY_AGENT_HOOK_ROOT-}" ] && [ -f "${QUIRKY_AGENT_HOOK_ROOT-}/agent-hooks/codex-hook.sh" ]; then /bin/sh "${QUIRKY_AGENT_HOOK_ROOT-}/agent-hooks/codex-hook.sh" || :; elif [ -z "${QUIRKY_AGENT_HOOK_ROOT-}" ] && [ -n "${QUIRKY_PANE_KEY-}" ] && [ -n "${QUIRKY_AGENT_HOOK_PORT-}" ] && [ -f "${HOME-}/.quirky/agent-hooks/codex-hook.sh" ]; then /bin/sh "${HOME-}/.quirky/agent-hooks/codex-hook.sh" || :; else { command -p cat 2>/dev/null || cat; } >/dev/null 2>&1 || :; fi'
describe('frozen Codex hook command', () => {
  it('matches the form 1 goldens', () => {
    expect(CODEX_HOOK_COMMAND_FORM).toBe(1)
    expect(buildCodexHookCommand()).toBe(POSIX_GOLDEN)
  })

  it('writes identical POSIX bytes whatever the home or build', () => {
    expect(buildCodexHookCommand()).toBe(buildCodexHookCommand())
  })

  it('keeps the script name in plain text so every older build still recognizes it', () => {
    expect(createManagedCommandMatcher('codex-hook.sh')(POSIX_GOLDEN)).toBe(true)
  })

  it('reads the form: current, higher, and unmarked older forms', () => {
    expect(readCodexHookCommandForm(POSIX_GOLDEN, POSIX_GOLDEN)).toBe(1)
    expect(readCodexHookCommandForm(POSIX_GOLDEN.replace('form=1', 'form=2'), POSIX_GOLDEN)).toBe(2)
    expect(
      readCodexHookCommandForm(
        "if [ -f '/h/.quirky/agent-hooks/codex-hook.sh' ]; then /bin/sh '/h/.quirky/agent-hooks/codex-hook.sh'; fi",
        POSIX_GOLDEN
      )
    ).toBe(0)
  })
})

describe('frozen Codex hook command under /bin/sh', () => {
  const roots: string[] = []
  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true })
    }
  })

  function makeScripts(): { home: string; root: string; marker: string } {
    const dir = mkdtempSync(join(tmpdir(), 'quirky-codex-hook-form-'))
    roots.push(dir)
    const home = join(dir, 'home')
    const root = join(dir, 'root')
    const marker = join(dir, 'ran')
    for (const [base, label] of [
      [join(home, '.quirky'), 'shared'],
      [root, 'root']
    ]) {
      mkdirSync(join(base, 'agent-hooks'), { recursive: true })
      writeFileSync(
        join(base, 'agent-hooks', 'codex-hook.sh'),
        `cat >/dev/null; printf ${label} >> '${marker}'; exit 2\n`
      )
    }
    return { home, root, marker }
  }

  async function run(env: Record<string, string>): Promise<{ code: number | null; ran: string }> {
    const result = await runProcess({
      program: '/bin/sh',
      args: ['-c', POSIX_GOLDEN],
      input: '{"hook_event_name":"Stop"}',
      env: { PATH: process.env.PATH ?? '', ...env },
      timeoutMs: 10_000
    })
    const ran = existsSync(env.MARKER) ? readFileSync(env.MARKER, 'utf-8') : ''
    return { code: result.code, ran }
  }

  it.each([
    ['outside Quirky', {}, ''],
    ['a pane with hooks off', { QUIRKY_PANE_KEY: 'tab:leaf' }, ''],
    [
      'a pane with hooks on',
      { QUIRKY_PANE_KEY: 'tab:leaf', QUIRKY_AGENT_HOOK_PORT: '1' },
      'shared'
    ],
    [
      'a structured child with a root',
      { QUIRKY_AGENT_HOOK_PORT: '1', QUIRKY_AGENT_HOOK_ROOT: 'R' },
      ''
    ],
    [
      'a pane with a hook root',
      { QUIRKY_PANE_KEY: 'tab:leaf', QUIRKY_AGENT_HOOK_PORT: '1', QUIRKY_AGENT_HOOK_ROOT: 'R' },
      'root'
    ]
  ])('runs the right script for %s and always exits 0', async (_case, env, expected) => {
    const scripts = makeScripts()
    const resolved: Record<string, string> = Object.fromEntries(
      Object.entries(env).map(([key, value]) => [key, value === 'R' ? scripts.root : value])
    )
    expect(await run({ ...resolved, HOME: scripts.home, MARKER: scripts.marker })).toEqual({
      code: 0,
      ran: expected
    })
  })
})
