import { describe, expect, it, vi } from 'vitest'
import type { QuirkyRuntimeService } from '../../../../quirky-runtime'
import { assertExplicitWorkerTerminalUsable } from './explicit-worker-terminal-validation'

function runtimeWith(presence: { titleProbe: boolean; confirmedProcess: boolean }) {
  const double = {
    showTerminal: vi.fn(async (handle: string) => ({ handle, worktreeId: 'wt-1' })),
    getTerminalPaneKey: vi.fn((handle: string) => `pane:${handle}`),
    isTerminalRunningAgent: vi.fn(async () => presence.titleProbe),
    isTerminalRunningSettledPromptAgent: vi.fn(async () => presence.confirmedProcess)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the validation reads only these runtime members.
  return double as unknown as QuirkyRuntimeService
}

function validate(runtime: QuirkyRuntimeService) {
  return assertExplicitWorkerTerminalUsable({
    runtime,
    terminal: 'term_worker',
    from: 'term_coord',
    coordinator: null,
    resolvedWorktreeId: 'wt-1'
  })
}

describe('assertExplicitWorkerTerminalUsable', () => {
  // a released-to-idle Claude worker read as absent, so follow-up briefs needed a fresh worker
  it('accepts an idle agent the title probe misses but its confirmed process proves', async () => {
    await expect(
      validate(runtimeWith({ titleProbe: false, confirmedProcess: true }))
    ).resolves.toBeUndefined()
  })

  it('still refuses a terminal with no agent', async () => {
    await expect(
      validate(runtimeWith({ titleProbe: false, confirmedProcess: false }))
    ).rejects.toThrow(/not running a recognized agent/)
  })
})
