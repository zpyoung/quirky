import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    getPath: () => '/tmp/userData'
  }
}))

import { scheduleClaudeHookReconcile, startClaudeHookReconcile } from './claude-hook-reconcile'
import { ClaudeHookService } from './hook-service'
import { getManagedEventHook, getManagedScriptPath } from './hook-settings'

// The test copy's ~/.claude/settings.json between 10:26 and 11:05, when Orca had installed its hooks:
// Orca's entry alone under the events both apps manage, Quirky's alone under the rest.
const ORCA_COMMAND =
  "if [ -f '/Users/zpyoung/.workday-copy/home/.orca/agent-hooks/claude-hook.sh' ] && [ -r '/Users/zpyoung/.workday-copy/home/.orca/agent-hooks/claude-hook.sh' ] && [ -x '/Users/zpyoung/.workday-copy/home/.orca/agent-hooks/claude-hook.sh' ]; then /bin/sh '/Users/zpyoung/.workday-copy/home/.orca/agent-hooks/claude-hook.sh'; else cat >/dev/null 2>&1 || :; fi"
const ORCA_ONLY_EVENTS = [
  'UserPromptSubmit',
  'Stop',
  'StopFailure',
  'SubagentStart',
  'SubagentStop',
  'TeammateIdle',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure'
]
const QUIRKY_ONLY_EVENTS = [
  'SessionStart',
  'PostCompact',
  'Elicitation',
  'ElicitationResult',
  'SessionEnd',
  'PostToolBatch'
]
const TOOL_EVENTS = new Set([
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest'
])

const orcaEntry = (eventName: string) => ({
  ...(TOOL_EVENTS.has(eventName) ? { matcher: '*' } : {}),
  hooks: [{ type: 'command', command: ORCA_COMMAND, timeout: 10 }]
})
const quirkyEntry = (eventName: string) => ({
  ...(TOOL_EVENTS.has(eventName) ? { matcher: '*' } : {}),
  hooks: [getManagedEventHook(eventName, getManagedScriptPath())]
})

function settingsAfterOrcaInstall(): Record<string, unknown[]> {
  const hooks: Record<string, unknown[]> = {}
  for (const eventName of ORCA_ONLY_EVENTS) {
    hooks[eventName] = [orcaEntry(eventName)]
  }
  for (const eventName of QUIRKY_ONLY_EVENTS) {
    hooks[eventName] = [quirkyEntry(eventName)]
  }
  hooks.PermissionRequest = [quirkyEntry('PermissionRequest'), orcaEntry('PermissionRequest')]
  return hooks
}

const dirs: string[] = []
afterEach(() => {
  startClaudeHookReconcile(null)
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function claudeHome(hooks: Record<string, unknown[]>): string {
  const dir = mkdtempSync(join(tmpdir(), 'claude-hook-reconcile-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ hooks }))
  return dir
}

function reconcileFor(dir: string, settings: { agentStatusHooksEnabled?: boolean } = {}) {
  const install = vi.fn(async () => [])
  startClaudeHookReconcile({
    getSettings: () => settings,
    isQuitting: () => false,
    readStatus: () => new ClaudeHookService().getStatus({ configDir: dir }),
    install
  })
  return install
}

describe('repairing Claude hooks on a pane spawn', () => {
  it('reinstalls when another app has replaced Quirky’s prompt, tool and stop hooks', async () => {
    const install = reconcileFor(claudeHome(settingsAfterOrcaInstall()))

    await scheduleClaudeHookReconcile()

    expect(install).toHaveBeenCalledTimes(1)
    expect(install).toHaveBeenCalledWith({}, expect.objectContaining({ agents: ['claude'] }))
  })

  it('leaves the file alone once both apps’ hooks are present', async () => {
    const hooks = settingsAfterOrcaInstall()
    for (const eventName of ORCA_ONLY_EVENTS) {
      hooks[eventName] = [orcaEntry(eventName), quirkyEntry(eventName)]
    }
    const install = reconcileFor(claudeHome(hooks))

    await scheduleClaudeHookReconcile()

    expect(install).not.toHaveBeenCalled()
  })

  it('does not reinstall while status hooks are switched off', async () => {
    const install = reconcileFor(claudeHome(settingsAfterOrcaInstall()), {
      agentStatusHooksEnabled: false
    })

    await scheduleClaudeHookReconcile()

    expect(install).not.toHaveBeenCalled()
  })
})
