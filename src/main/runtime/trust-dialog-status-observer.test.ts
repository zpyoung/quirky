import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseAskFromStatus } from '../../shared/native-chat-ask'
import type { AgentStatusIpcPayload } from '../../shared/agent-status-types'
import type { TuiAgent } from '../../shared/tui-agent'
import { permissionWaitOfRow } from '../needs-you/sources/permission'
import { createTranscriptPane, TRANSCRIPT_PANE_PTY_ID } from './agent-transcript-pane-test-harness'

function fixture(name: string): { recording: string; cols: number; rows: number } {
  const url = (ext: string) => new URL(`./__fixtures__/${name}.${ext}`, import.meta.url)
  const meta: { cols: number; rows: number } = JSON.parse(readFileSync(url('meta.json'), 'utf8'))
  return { recording: readFileSync(url('txt'), 'utf8'), cols: meta.cols, rows: meta.rows }
}

const CODEX_COMPOSER = '\x1b[2J\x1b[H\u203a Ask Codex to do anything\r\n  gpt-5 \u00b7 ~/repo\r\n'
const SHELL_PROMPT = '\x1b[J\r\nuser@host repo $ '

function expectTerminalOnlyTrustPrompt(row: AgentStatusIpcPayload): void {
  expect(row.lastAssistantMessage).toBeUndefined()
  expect(parseAskFromStatus(row.interactivePrompt, row.toolName)).toBeNull()
}

function repositoryTrustScreen(selected: 'exit' | 'trust'): string {
  // transcribed from the fresh-profile repository prompt; cursor moves model Ink's word spacing
  const lines = [
    'Trust this repository?',
    '',
    '/work/projects/workday-digest-service',
    'Opened from',
    '/work/workspaces/workday-digest-service/feat-daily-digest',
    '',
    'Files here can run code without asking. Learn more',
    '',
    `${selected === 'exit' ? '\u276f' : ' '} No, exit`,
    `${selected === 'trust' ? '\u276f' : ' '} Yes, I trust this repository`,
    '',
    'enter to confirm \u00b7 esc to cancel'
  ]
  return `\x1b[2J\x1b[H${lines.join('\r\n').replaceAll(' ', '\x1b[1C')}\r\n`
}

async function createTrustDialogPane(name: string, launchAgent: TuiAgent = 'claude') {
  const { recording, cols, rows: gridRows } = fixture(name)
  const rows = new Map<string, AgentStatusIpcPayload>()
  const published: string[] = []
  let receivedAt = 0
  const { runtime } = await createTranscriptPane(
    {
      paneTitle: 'Terminal',
      foregroundProcess: '2.1.310',
      launchAgent,
      size: { cols, rows: gridRows },
      data: ''
    },
    {
      onTerminalAgentStatus: ({ paneKey, payload }) => {
        published.push(payload.state)
        receivedAt += 1
        rows.set(paneKey, {
          ...payload,
          paneKey,
          connectionId: null,
          receivedAt,
          stateStartedAt: 1
        })
      },
      getAgentStatusSnapshotForPane: (paneKey) => {
        const current = rows.get(paneKey)
        return current ? [current] : []
      }
    }
  )
  let seq = 0
  const write = async (data: string, chunkSize = data.length) => {
    for (let index = 0; index < data.length; index += chunkSize) {
      runtime.onPtyData(TRANSCRIPT_PANE_PTY_ID, data.slice(index, index + chunkSize), ++seq)
    }
    await vi.advanceTimersByTimeAsync(100)
  }
  return { runtime, rows, published, recording, cols, gridRows, write }
}

describe('TrustDialogStatusObserver', () => {
  const cleanups: (() => Promise<void>)[] = []
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) {
      await cleanup()
    }
    vi.useRealTimers()
  })

  async function pane(name: string, launchAgent?: TuiAgent) {
    vi.useFakeTimers()
    const created = await createTrustDialogPane(name, launchAgent)
    cleanups.push(async () => {
      await created.runtime.onPtyExit(TRANSCRIPT_PANE_PTY_ID, 0)
    })
    return created
  }

  // One byte at a time splits the keyword; Claude's Ink paints words apart with cursor moves.
  it.each([
    ['claude-dialog-trust-workspace', 'claude', 1, ['waiting']],
    ['claude-dialog-trust-workspace-narrow', 'claude', 1, ['waiting']],
    ['claude-dialog-trust-workspace-answered', 'claude', 64, ['waiting', 'done']],
    ['codex-0-158-0-trustprompt', 'codex', 1, ['waiting']]
  ] as const)('replays %s (%s) in %i-byte chunks', async (name, agent, size, expected) => {
    const { rows, published, recording, write } = await pane(name, agent)
    await write(recording, size)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(published).toEqual(expected)
    if (expected.at(-1) === 'waiting') {
      const waiting = [...rows.values()][0]
      expectTerminalOnlyTrustPrompt(waiting)
      expect(permissionWaitOfRow(waiting)).toMatchObject({
        title: 'Trust this folder?',
        context: expect.stringContaining('folder')
      })
    }
  })

  it.each(['exit', 'trust'] as const)(
    'surfaces the repository question and paths with %s selected, then withdraws it after answering',
    async (selected) => {
      const { rows, published, write } = await pane('claude-dialog-trust-workspace')
      await write(repositoryTrustScreen(selected), 1)
      await vi.advanceTimersByTimeAsync(2_000)

      expect(published).toEqual(['waiting'])
      const waiting = [...rows.values()][0]
      expect(permissionWaitOfRow(waiting)).toMatchObject({
        title: 'Trust this repository?',
        context: expect.stringContaining('/work/projects/workday-digest-service')
      })
      expect(permissionWaitOfRow(waiting)?.context).toContain(
        '/work/workspaces/workday-digest-service/feat-daily-digest'
      )
      expect(permissionWaitOfRow(waiting)?.context).toContain(
        'Files here can run code without asking.'
      )
      expect(permissionWaitOfRow(waiting)?.context).toContain('Yes, I trust this repository')
      expectTerminalOnlyTrustPrompt(waiting)

      await write('\x1b[2J\x1b[H\u276f Try "fix the tests"\r\n')
      await vi.advanceTimersByTimeAsync(1_000)

      expect(published).toEqual(['waiting', 'done'])
      const settled = [...rows.values()][0]
      expect(settled.sessionBoundary).toBe(true)
      expect(permissionWaitOfRow(settled)).toBeNull()
    }
  )

  // Codex 0.172's startup trust screen ends on `esc back` instead of `esc quit`.
  it('reads the Codex folder-trust screen whose footer ends on esc back', async () => {
    const { published, recording, write } = await pane('codex-0-158-0-trustprompt', 'codex')
    const escBack = recording.replace('\x1b[2m quit', '\x1b[2m back')
    expect(escBack).not.toBe(recording)
    await write(escBack, 1)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(published).toEqual(['waiting'])
  })

  it('keeps a numbered Claude folder-trust menu terminal-only', async () => {
    const { rows, published, write } = await pane('claude-dialog-trust-workspace')
    const screen = [
      'Do you trust the files in this folder?',
      '/work/projects/untrusted-folder',
      'Claude Code may read, write, or execute files contained in this directory.',
      '\u276f 1. Yes, I trust this folder',
      '  2. No, exit',
      'Enter to confirm \u00b7 Esc to cancel'
    ]
    await write(`\x1b[2J\x1b[H${screen.join('\r\n')}\r\n`, 1)
    await vi.advanceTimersByTimeAsync(2_000)

    expect(published).toEqual(['waiting'])
    const waiting = [...rows.values()][0]
    expect(permissionWaitOfRow(waiting)).toMatchObject({
      title: 'Trust this folder?',
      context: expect.stringContaining('/work/projects/untrusted-folder')
    })
    expectTerminalOnlyTrustPrompt(waiting)
  })

  it('surfaces Codex folder access with the repository root and Ctrl-C footer', async () => {
    const { rows, published, write } = await pane('codex-0-158-0-trustprompt', 'codex')
    // transcribed from the Codex folder-access screen in a subdirectory of a git project
    const screen = [
      'Folder access',
      '/work/workspaces/workday-shopscout/feat-question-history',
      '',
      'Note: You’re in a subdirectory of a Git project. Trusting will apply to the repository root:',
      '/work/projects/workday-shopscout',
      '',
      'Trust this folder? Codex can read, edit, and run files here, subject to your permission settings.',
      'Folder settings can run code automatically, even without a model request. Continue only if you',
      'trust these files. Your trust decision will be saved.',
      '',
      '\u203a 1. Trust and continue',
      '  2. Back to Agent Command Center',
      '',
      'enter continue \u00b7 esc back \u00b7 ^C quit'
    ]
    await write(`\x1b[2J\x1b[H${screen.join('\r\n')}\r\n`, 1)
    await vi.advanceTimersByTimeAsync(2_000)

    expect(published).toEqual(['waiting'])
    const waiting = [...rows.values()][0]
    expect(permissionWaitOfRow(waiting)).toMatchObject({
      title: 'Trust this folder?',
      context: expect.stringContaining('/work/projects/workday-shopscout')
    })
    expect(permissionWaitOfRow(waiting)?.context).toContain(
      '/work/workspaces/workday-shopscout/feat-question-history'
    )
    expectTerminalOnlyTrustPrompt(waiting)

    await write(CODEX_COMPOSER)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(published).toEqual(['waiting', 'done'])
    expect(permissionWaitOfRow([...rows.values()][0])).toBeNull()
  })

  it('ignores the dialog wording quoted in ordinary output', async () => {
    const { published, write } = await pane('codex-0-158-0-trustprompt', 'codex')
    const reply = [
      '\u2022 Codex shows "Do you trust this folder?" with 1. Trust and continue',
      '  and Claude shows "Yes, I trust this folder".',
      '',
      '\u203a Ask Codex to do anything',
      '  gpt-5 \u00b7 ~/repo'
    ]
    await write(`${reply.join('\r\n')}\r\n`)
    expect(published).toEqual([])
  })

  it('does not revive a repository dialog followed by ordinary agent output', async () => {
    const { published, write } = await pane('claude-dialog-trust-workspace')
    await write(`${repositoryTrustScreen('trust')}The repository is trusted. Continuing.\r\n`)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(published).toEqual([])
  })

  it('keeps one waiting row through a resize repaint, then clears once the dialog is gone', async () => {
    const { published, recording, write } = await pane('claude-dialog-trust-workspace')
    await write(recording)
    expect(published).toEqual(['waiting'])
    // A resize repaint split across reads: one debounced read lands on the cleared screen.
    await write('\x1b[2J\x1b[H')
    await vi.advanceTimersByTimeAsync(400)
    await write(recording)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(published).toEqual(['waiting'])
    await write(SHELL_PROMPT)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(published).toEqual(['waiting', 'done'])
  })

  it('clears after a renderer-snapshot recovery replaces the screen model', async () => {
    const { runtime, published, recording, cols, gridRows, write } = await pane(
      'codex-0-158-0-trustprompt',
      'codex'
    )
    await write(recording)
    expect(published).toEqual(['waiting'])
    runtime.replaceHeadlessTerminalFromRendererSnapshotForRecovery(TRANSCRIPT_PANE_PTY_ID, {
      data: recording,
      cols,
      rows: gridRows
    })
    await write(CODEX_COMPOSER)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(published).toEqual(['waiting', 'done'])
  })

  it('leaves a hook row that replaced its own untouched', async () => {
    const { rows, published, recording, write } = await pane('claude-dialog-trust-workspace')
    await write(recording)
    const [paneKey, waiting] = [...rows][0]
    const hookRow: AgentStatusIpcPayload = {
      ...waiting,
      state: 'working',
      receivedAt: 99,
      observation: {
        origin: 'hook',
        authorityId: 'hooks',
        incarnation: 0,
        revision: 1,
        observedAt: 1
      }
    }
    rows.set(paneKey, hookRow)
    await write(SHELL_PROMPT)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(published).toEqual(['waiting'])
    expect(rows.get(paneKey)).toBe(hookRow)
  })

  it("clears a killed agent's leftover frame only once the shell is proven foreground", async () => {
    const { runtime, published, recording, write } = await pane('claude-dialog-trust-workspace')
    const foreground = vi.spyOn(runtime, 'readLaunchedAgentForeground').mockResolvedValue('unknown')
    await write(recording)
    // The shell prompt lands inside the stale frame, so the screen still shows the dialog.
    await write('user@host repo $ ')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(published).toEqual(['waiting'])
    foreground.mockResolvedValue('shell')
    await write(' ')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(published).toEqual(['waiting', 'done'])
  })
})
