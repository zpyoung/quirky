import { afterEach, beforeEach, vi, type Mock } from 'vitest'
import {
  createAgentCompletionCoordinator,
  resetAgentCompletionCoordinatorIdentitiesForTest
} from './agent-completion-coordinator'
import type {
  AgentCompletionCoordinator,
  AgentCompletionCoordinatorOptions,
  AgentCompletionStatusSnapshot
} from './agent-completion-coordinator-types'
import { resetAgentProcessInspectionQueueForTests } from './agent-process-inspection-queue'
import type { RuntimeTerminalProcessInspection } from '@/runtime/runtime-terminal-inspection'

export const HOOK_DONE_QUIET_MS = 1_500

export async function flushAsyncTicks(count = 4): Promise<void> {
  for (let i = 0; i < count; i++) {
    await Promise.resolve()
  }
}

export function processResult(
  foregroundProcess: string | null,
  hasChildProcesses = foregroundProcess !== null
): RuntimeTerminalProcessInspection {
  return { foregroundProcess, hasChildProcesses }
}

export function createDeferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
} {
  let resolveDeferred!: (value: T) => void
  let rejectDeferred!: (reason?: unknown) => void
  const promise = new Promise<T>((resolve, reject) => {
    resolveDeferred = resolve
    rejectDeferred = reject
  })
  return { promise, resolve: resolveDeferred, reject: rejectDeferred }
}

/** A live single-pane coordinator; a spy passed in `overrides` replaces the returned one in use. */
export function createCoordinatorRig(overrides: Partial<AgentCompletionCoordinatorOptions> = {}): {
  coordinator: AgentCompletionCoordinator
  dispatchCompletion: Mock
  dispatchAttention: Mock
  dispatchHookLifecycle: Mock
} {
  const spies = {
    dispatchCompletion: vi.fn(),
    dispatchAttention: vi.fn(),
    dispatchHookLifecycle: vi.fn()
  }
  const coordinator = createAgentCompletionCoordinator({
    paneKey: 'tab-1:leaf-1',
    getPtyId: () => 'pty-1',
    inspectProcess: vi.fn(),
    isLive: () => true,
    ...spies,
    ...overrides
  })
  return { coordinator, ...spies }
}

/** A host whose answer to process inspection the test changes between polls. */
export function createInspectedHost(initial: string | null) {
  let result: RuntimeTerminalProcessInspection = processResult(initial)
  return {
    inspect: vi.fn(async () => result),
    show(foregroundProcess: string | null, hasChildProcesses?: boolean): void {
      result = processResult(foregroundProcess, hasChildProcesses)
    },
    answer(next: RuntimeTerminalProcessInspection): void {
      result = next
    }
  }
}

export function hookStatus(
  state: AgentCompletionStatusSnapshot['state'],
  agentType: AgentCompletionStatusSnapshot['agentType'] = 'codex',
  extra: Partial<AgentCompletionStatusSnapshot> = {}
): AgentCompletionStatusSnapshot {
  return { state, prompt: '', agentType, ...extra }
}

export function feedHookStatuses(
  coordinator: AgentCompletionCoordinator,
  ...statuses: AgentCompletionStatusSnapshot[]
): void {
  for (const status of statuses) {
    coordinator.observeHookStatus(status)
  }
}

// Fake timers + pinned jitter, plus the cross-coordinator identity/queue reset.
export function useAgentCompletionCoordinatorLifecycle(): void {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
  })

  afterEach(() => {
    resetAgentProcessInspectionQueueForTests()
    resetAgentCompletionCoordinatorIdentitiesForTest()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
}
