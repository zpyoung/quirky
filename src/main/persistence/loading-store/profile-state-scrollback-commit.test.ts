import { describe, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../shared/constants'
import { toSshExecutionHostId } from '../../../shared/execution-host'
import { makeSessionWithTerminalBuffers, TEST_LEAF_2 } from '../../persistence-session-fixtures'
import { makeRepo } from '../../persistence-test-harness'
import type { ProfileStateWorkerAuthority } from '../profile-state/profile-state-worker-authority'
import type { Store } from './store'
import { ProfileStateWriterError } from '../profile-state/profile-state-writer-errors'
import {
  createWorkerMaintenanceFixture,
  maintenanceBarrier
} from './profile-state-maintenance-fixture'

const HOST_ID = toSshExecutionHostId('ssh-target-1')
const TAB_ID = 'remote-tab'
const WORKTREE_ID = 'remote-repo::/remote'
const REMOTE_REF_PATH = [
  'workspaceSessionsByHostId',
  HOST_ID,
  'terminalLayoutsByTabId',
  TAB_ID,
  'scrollbackRefsByLeafId',
  TEST_LEAF_2
]

async function storedScrollback() {
  const result = await createWorkerMaintenanceFixture()
  const { store } = result
  store.addRepo(makeRepo({ id: 'remote-repo', connectionId: 'ssh-target-1' }))
  const session = makeSessionWithTerminalBuffers()
  store.setWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [WORKTREE_ID]: session.tabsByWorktree[WORKTREE_ID] },
    terminalLayoutsByTabId: { [TAB_ID]: session.terminalLayoutsByTabId[TAB_ID] }
  })
  await store.flushPendingOrThrowAsync()
  const saved = store.getWorkspaceSession()
  const ref = saved.terminalLayoutsByTabId[TAB_ID]?.scrollbackRefsByLeafId?.[TEST_LEAF_2]
  if (!ref) {
    throw new Error('expected a durable scrollback ref')
  }
  return { ...result, ref, saved }
}

async function startRemoval(store: Store, authority: ProfileStateWorkerAuthority) {
  const committed = maintenanceBarrier()
  const acknowledge = maintenanceBarrier()
  const write = authority.writeSerializedDomains.bind(authority)
  vi.spyOn(authority, 'writeSerializedDomains').mockImplementationOnce(async (domains) => {
    await write(domains)
    committed.resolve()
    await acknowledge.promise
  })
  store.setWorkspaceSession(getDefaultWorkspaceSession())
  const removal = store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
  expect(await Promise.race([committed.promise.then(() => 'committed'), removal])).toBe('committed')
  return { acknowledge, removal }
}

describe('scrollback cleanup after the worker commits', () => {
  it('keeps a newer session owner live and reclaims the ref after that owner drops it', async () => {
    const result = await storedScrollback()
    const { store, authority, ref, saved, readState } = result
    const { acknowledge, removal } = await startRemoval(store, authority)
    try {
      await expect(store.readTerminalScrollbackSnapshotAsync(ref)).resolves.toBe(
        'remote-scrollback'
      )
      store.setWorkspaceSession(saved, HOST_ID)
    } finally {
      acknowledge.resolve()
      await removal
    }
    await store.flushPendingOrThrowAsync()
    expect(readState()).toHaveProperty(REMOTE_REF_PATH, ref)
    await expect(store.readTerminalScrollbackSnapshotAsync(ref)).resolves.toBe('remote-scrollback')

    store.setWorkspaceSession(getDefaultWorkspaceSession(), HOST_ID)
    await store.flushPendingOrThrowAsync()
    await expect(store.readTerminalScrollbackSnapshotAsync(ref)).resolves.toBeNull()
  })

  it('keeps a snapshot when a peer SQLite owner supersedes the acknowledged revision', async () => {
    const result = await storedScrollback()
    const { store, authority, ref, saved, peer, readState } = result
    const { acknowledge, removal } = await startRemoval(store, authority)
    try {
      const owner = peer()
      try {
        owner.readSerializedState()
        owner.writeSerializedDomains([
          { domain: 'workspaceSessionsByHostId', payload: JSON.stringify({ [HOST_ID]: saved }) }
        ])
      } finally {
        owner.close()
      }
    } finally {
      acknowledge.resolve()
      await removal
    }
    expect(readState()).toHaveProperty(REMOTE_REF_PATH, ref)
    await expect(store.readTerminalScrollbackSnapshotAsync(ref)).resolves.toBe('remote-scrollback')
  })

  it('keeps the file if the committed replacement loses its acknowledgement', async () => {
    const { store, authority, ref, readState } = await storedScrollback()
    const write = authority.writeSerializedDomains.bind(authority)
    vi.spyOn(authority, 'writeSerializedDomains').mockImplementationOnce(async (domains) => {
      await write(domains)
      throw new ProfileStateWriterError(
        'profile-state-writer-aborted',
        'acknowledgement lost',
        'indeterminate'
      )
    })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      store.setWorkspaceSession(getDefaultWorkspaceSession())
      await expect(store.flushPendingOrThrowAsync()).rejects.toMatchObject({
        outcome: 'indeterminate'
      })
    } finally {
      errors.mockRestore()
    }
    expect(readState()).not.toHaveProperty(['workspaceSession', 'terminalLayoutsByTabId', TAB_ID])
    await expect(store.readTerminalScrollbackSnapshotAsync(ref)).resolves.toBe('remote-scrollback')
    await store.flushPendingOrThrowAsync()
    await expect(store.readTerminalScrollbackSnapshotAsync(ref)).resolves.toBeNull()
  })
})
