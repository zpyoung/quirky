import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ProfileStateBackupRotation } from './profile-state-backup-rotation'
import { openProfileStateDatabaseReadOnly } from './profile-state-database'
import { ProfileStateWriteWorkerClient } from './profile-state-writer-worker-client'
import {
  createWorkerMaintenanceFixture,
  maintenanceBarrier
} from '../loading-store/profile-state-maintenance-fixture'

vi.mock('../../ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: () => ({ hosts: [] }),
  sshConfigHostsToTargets: () => []
}))

describe('worker authority close admission', () => {
  it('refreshes the downgrade copy on writer restart and graceful close, not maintenance pause', async () => {
    const { authority, databaseFile, profileId } = await createWorkerMaintenanceFixture()
    const domain = 'workspaceSessionsByHostId'
    const first = '{"ssh:host":{"activeTabId":"first"}}'
    const second = '{"ssh:host":{"activeTabId":"second"}}'
    const third = '{"ssh:host":{"activeTabId":"third"}}'
    function olderBuildPayload() {
      const { db } = openProfileStateDatabaseReadOnly(databaseFile, profileId)
      try {
        return db
          .prepare('SELECT payload FROM profile_state_documents WHERE domain = ?')
          .get(domain)?.payload
      } finally {
        db.close()
      }
    }
    await authority.writeSerializedDomains([{ domain, payload: first }])
    await (await authority.pauseForMaintenance()).resume()
    expect(olderBuildPayload()).toBe(first)
    await authority.writeSerializedDomains([{ domain, payload: second }])

    const maintenance = await authority.pauseForMaintenance()
    expect(olderBuildPayload()).toBe(first)
    await maintenance.resume()
    expect(olderBuildPayload()).toBe(second)

    await authority.writeSerializedDomains([{ domain, payload: third }])
    expect(olderBuildPayload()).toBe(second)
    await authority.close()
    expect(olderBuildPayload()).toBe(third)
  })

  it('reports a failed maintenance resume without accepting a changed database', async () => {
    const notify = vi.fn()
    const { authority, peer } = await createWorkerMaintenanceFixture(undefined, notify)
    const maintenance = await authority.pauseForMaintenance()
    const other = peer()
    other.writeSerializedDomains([{ domain: 'ui', payload: '{"external":true}' }])
    other.close()

    await expect(maintenance.resume()).rejects.toMatchObject({
      code: 'profile-state-revision-conflict'
    })
    expect(notify).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: 'profile-state-revision-conflict' })
    )
    expect(() => authority.assertWritable()).toThrow()
  })

  it('refuses new commands while its existing backup drains', async () => {
    const { authority, directory, readState } = await createWorkerMaintenanceFixture()
    const before = readState()
    const release = maintenanceBarrier()
    vi.spyOn(ProfileStateBackupRotation.prototype, 'drain').mockReturnValueOnce(release.promise)
    const closeWriter = vi.spyOn(ProfileStateWriteWorkerClient.prototype, 'close')

    const closing = authority.close()
    expect(authority.close()).toBe(closing)
    expect(closeWriter).toHaveBeenCalledOnce()
    expect(() => authority.assertWritable()).toThrow('closing')
    await expect(
      authority.writeSerializedDomains([{ domain: 'settings', payload: '{}' }])
    ).rejects.toMatchObject({ code: 'profile-state-writer-closed', outcome: 'known-failure' })
    await expect(
      authority.writeJsonExport(join(directory, 'late-export.json'))
    ).rejects.toMatchObject({
      code: 'profile-state-writer-closed'
    })

    release.resolve()
    await closing
    expect(closeWriter).toHaveBeenCalledOnce()
    expect(readState()).toEqual(before)
  })

  it('finishes an accepted write before releasing its database', async () => {
    const { authority, readState } = await createWorkerMaintenanceFixture()
    const accepted = authority.writeSerializedDomains([
      { domain: 'ui', payload: '{"accepted":true}' }
    ])
    const closing = authority.close()
    await expect(accepted).resolves.toBeUndefined()
    await closing
    expect(readState().ui).toEqual({ accepted: true })
    await expect(authority.assertCurrentRevision()).rejects.toMatchObject({
      code: 'profile-state-writer-closed'
    })
  })
})
