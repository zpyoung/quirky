import { vi } from 'vitest'
import type { HostServerOnConnectDeps } from './ssh-host-server-on-connect'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the orchestrator reads only the environment id.
const environment = { id: 'env-1' } as never

/** Every connect collaborator as a stub; tests override only what they exercise. */
export function hostServerDepsStub(
  overrides: Partial<HostServerOnConnectDeps> = {}
): HostServerOnConnectDeps {
  return {
    managedEnvironmentId: () => null,
    ensureTunnel: vi.fn(async () => undefined),
    ensureServing: vi.fn(async () => ({ state: 'serving' as const })),
    abandonDeploy: vi.fn(async () => undefined),
    hasTemplate: () => true,
    recordedUnavailable: () => null,
    recordUnavailable: vi.fn(),
    setupRefusal: () => null,
    hasUnfinishedMove: () => false,
    releaseUnsavedMove: vi.fn(async () => undefined),
    deploy: vi.fn(async () => ({ outcome: 'created' as const, environment, activeVersion: '1' })),
    progress: vi.fn(),
    autoUpdate: vi.fn(async () => ({ outcome: 'skipped' as const, reason: 'current' as const })),
    recordedUpdateFailure: () => null,
    failedThisLaunch: () => true,
    recordUpdateFailure: vi.fn(),
    clearUpdateFailure: vi.fn(),
    ...overrides
  }
}
