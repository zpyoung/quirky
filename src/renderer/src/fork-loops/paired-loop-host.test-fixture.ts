import { useAppStore } from '@/store'
import type { LoopSnapshot } from '../../../shared/fork-loops/loop-types'
import {
  runtimeEnvironmentStatusFromSnapshot,
  type RuntimeEnvironmentStatus,
  type RuntimeHostStatusSnapshot
} from '../../../shared/runtime-host-status'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/protocol-version'
import type { RuntimeStatus } from '../../../shared/runtime-types'

export const LEAF_ID = '11111111-1111-4111-8111-111111111111'
/** The tab id the paired host uses; this window shows it as `web-terminal-host-tab`. */
export const HOST_TAB_ID = 'host-tab'
export const MIRRORED_TAB_ID = `web-terminal-${HOST_TAB_ID}`

export function makePairedLoop(overrides: Partial<LoopSnapshot> = {}): LoopSnapshot {
  return {
    id: 'loop-1',
    worktreeId: 'folder:f1',
    name: 'Fix the flaky tests',
    agent: 'claude',
    preset: 'until-done',
    config: {
      promptSource: { kind: 'repeat', body: 'keep going' },
      pacing: { kind: 'on-idle' },
      sessionPolicy: 'fresh',
      done: {},
      caps: { maxIterations: 10 },
      noProgress: true,
      checkpointCommits: false,
      askBeforeNext: false,
      resumeAtLimitReset: false
    },
    state: 'running',
    tab: { tabId: HOST_TAB_ID, paneKey: `${HOST_TAB_ID}:${LEAF_ID}` },
    iterationsCompleted: 4,
    detached: false,
    skippedTicks: 0,
    activeMs: 120_000,
    recentIterations: [],
    ...overrides
  }
}

function makeStatus(capabilities: string[]): RuntimeStatus {
  return {
    runtimeId: 'runtime-1',
    rendererGraphEpoch: 0,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
    minCompatibleRuntimeClientVersion: 1,
    capabilities
  }
}

export type PairedContact = 'live' | 'lost' | 'older-host' | 'refused'

function contactEntry(
  environmentId: string,
  contact: PairedContact,
  settings: string[]
): RuntimeEnvironmentStatus {
  const snapshot: RuntimeHostStatusSnapshot = {
    environmentId,
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 0,
    status: makeStatus(contact === 'older-host' ? [] : ['loops.v1', ...settings]),
    verification: contact === 'refused' ? 'blocked' : 'verified',
    transport: contact === 'lost' ? 'disconnected' : 'ready'
  }
  return runtimeEnvironmentStatusFromSnapshot(snapshot)
}

/** `settings` are the capabilities the host has for single loop settings. */
export function setPairedContact(
  environmentId: string,
  contact: PairedContact,
  settings: string[] = []
): void {
  useAppStore.setState((state) => ({
    runtimeStatusByEnvironmentId: new Map(state.runtimeStatusByEnvironmentId).set(
      environmentId,
      contactEntry(environmentId, contact, settings)
    )
  }))
}

/** Names the hosts that publish the folder workspace `folder:f1`; two make its owner ambiguous. */
export function setFolderOwners(...executionHostIds: ('local' | `runtime:${string}`)[]): void {
  useAppStore.setState({
    folderWorkspaces: executionHostIds.map((executionHostId) => ({
      id: 'f1',
      projectGroupId: 'g1',
      name: 'Notes',
      folderPath: '/srv/notes',
      connectionId: null,
      executionHostId,
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
      lastActivityAt: 0
    }))
  })
}
