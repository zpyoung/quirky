import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as SharedLaunchRoute from '../../src/shared/structured-native-chat-launch-route'
import { AgentLaunchSurfaceUnavailableError } from '../../src/main/agent-launch/agent-launch-surface-refusal'
import { decideWorkerStartMode } from '../../src/main/runtime/rpc/methods/orchestration-worker-start-mode'
import {
  resolveAgentLaunchRoute,
  structuredAgentLaunchSupported,
  type AgentLaunchRoutingInput
} from '../../src/renderer/src/lib/agent-launch-routing'
import { RUNTIME_CAPABILITIES } from '../../src/shared/protocol-version'
import {
  resolveStructuredNativeChatSupport,
  type StructuredNativeChatBlocker
} from '../../src/shared/structured-native-chat-launch-route'

vi.mock('../../src/shared/structured-native-chat-launch-route', async (importOriginal) => {
  const actual = await importOriginal<typeof SharedLaunchRoute>()
  return {
    ...actual,
    resolveStructuredNativeChatSupport: vi.fn(actual.resolveStructuredNativeChatSupport)
  }
})

const predicate = vi.mocked(resolveStructuredNativeChatSupport)
afterEach(() => predicate.mockReset())

const placements = [
  {},
  { on: 'server-1' },
  { on: 'local' },
  { terminal: 'term_1' },
  { worktree: 'current' },
  { worktree: 'new-child' },
  { worktree: 'new-top-level' },
  { model: 'opus', effort: 'high' },
  { worktree: 'new-child', model: 'opus', effort: 'high' }
]
const blockers: StructuredNativeChatBlocker[] = [
  'reused-terminal',
  'agent-without-structured-session',
  'custom-start-directory',
  'remote-execution-host',
  'project-runtime',
  'runtime-capability',
  'runtime-capability-unknown'
]

describe('an explicit chat request is the only way a launch becomes a chat', () => {
  it.each(placements.filter((placement) => !('on' in placement)))(
    'orchestration asks the shared verdict only for an explicit chat, for %j',
    (placement) => {
      for (const agent of ['claude', 'codex', 'grok', 'openclaude'] as const) {
        const params = { agent, ...placement }
        predicate.mockReturnValue({ supported: false, blocker: 'runtime-capability' })
        expect(decideWorkerStartMode({ params })).toMatchObject({
          mode: 'terminal',
          reason: 'user_default'
        })
        expect(predicate).not.toHaveBeenCalled()

        predicate.mockReturnValue({ supported: true })
        expect(decideWorkerStartMode({ params: { ...params, surface: 'chat' } }).mode).toBe(
          'structured'
        )
        expect(predicate).toHaveBeenLastCalledWith(
          expect.objectContaining({
            agent,
            executionHostId: 'local',
            reusesTerminal: Boolean(placement.terminal),
            startsOutsideWorkspaceRoot: false
          })
        )
        for (const blocker of blockers) {
          predicate.mockReturnValue({ supported: false, blocker })
          expect(() => decideWorkerStartMode({ params: { ...params, surface: 'chat' } })).toThrow(
            AgentLaunchSurfaceUnavailableError
          )
        }
        predicate.mockReset()
      }
    }
  )

  // A worker placed on another runtime starts through federation, which creates terminal agents
  // only, so that runtime is never asked; an explicit chat there is refused.
  it.each(placements.filter((placement) => 'on' in placement))(
    'places a worker on another runtime as a terminal agent, and refuses a chat there, for %j',
    (placement) => {
      predicate.mockReturnValue({ supported: true })
      const params = { agent: 'claude', ...placement }
      expect(decideWorkerStartMode({ params })).toMatchObject({
        mode: 'terminal',
        reason: 'user_default'
      })
      expect(() => decideWorkerStartMode({ params: { ...params, surface: 'chat' } })).toThrow(
        AgentLaunchSurfaceUnavailableError
      )
      expect(predicate).not.toHaveBeenCalled()
    }
  )

  it('renderer routes by the requested surface and keeps feasibility in the shared verdict', () => {
    for (const agent of ['claude', 'codex', 'grok', 'openclaude'] as const) {
      for (const executionHostId of ['local', 'ssh:host-1']) {
        for (const promptDelivery of ['auto-submit', 'draft'] as const) {
          const input: AgentLaunchRoutingInput = {
            agent,
            executionHostId,
            promptDelivery,
            hostCapabilities: RUNTIME_CAPABILITIES,
            startsOutsideWorkspaceRoot: true,
            workspaceKind: 'folder'
          }
          expect(resolveAgentLaunchRoute(input)).toBe('terminal-tui')
          expect(resolveAgentLaunchRoute({ ...input, requestedSurface: 'terminal' })).toBe(
            'terminal-tui'
          )
          expect(resolveAgentLaunchRoute({ ...input, requestedSurface: 'chat' })).toBe(
            'structured-native-chat'
          )
          predicate.mockReturnValue({ supported: true })
          expect(structuredAgentLaunchSupported(input)).toBe(true)
          expect(predicate).toHaveBeenLastCalledWith(
            expect.objectContaining({
              agent,
              executionHostId,
              startsOutsideWorkspaceRoot: true,
              workspaceKind: 'folder'
            })
          )
          // Why: delivery mode is prompt metadata, never a feasibility input.
          expect(predicate).toHaveBeenLastCalledWith(
            expect.not.objectContaining({ isDraftPrompt: expect.anything() })
          )
          for (const blocker of blockers) {
            predicate.mockReturnValue({ supported: false, blocker })
            expect(structuredAgentLaunchSupported(input)).toBe(false)
          }
        }
      }
    }
  })
})
