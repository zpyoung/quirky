import type { AutomationRun } from '../../../shared/automations-types'
import { storageCapacityErrorCode } from '../../../shared/storage-capacity-error'
import type {
  AsyncProfileStateAuthority,
  ProfileStateDomainReplacement,
  ProfileStateMaintenance
} from '../loading-store/profile-state-authority'
import { ProfileStateBackupRotation } from './profile-state-backup-rotation'
import { runProfileStateBackupWorker } from './profile-state-backup-worker'
import { quarantineProfileStateDatabase } from './profile-state-database-quarantine'
import { withProfileStateRevisionForCleanup } from './profile-state-revision-readmission'
import {
  ProfileStateWriterError,
  profileStateWriterFailureOutcome
} from './profile-state-writer-errors'
import {
  ProfileStateWriteWorkerClient,
  type ProfileStateWriterInitialization
} from './profile-state-writer-worker-client'

/** The persistent worker owns primary writes; main schedules backups and fences snapshot cleanup. */
export class ProfileStateWorkerAuthority implements AsyncProfileStateAuthority {
  readonly asynchronous = true
  private writer: ProfileStateWriteWorkerClient
  private backups: ProfileStateBackupRotation
  private closing: Promise<void> | undefined
  private interruptedWrite: Error | undefined
  private reopening: Promise<void> | undefined
  private stopped: Error | undefined

  constructor(
    private readonly initialization: ProfileStateWriterInitialization,
    private readonly options: {
      workerPath?: string
      backupWorkerPath?: string
      onFailure?: (error: Error) => void
      onSaveDelayChanged?: (delayed: boolean) => void
    } = {}
  ) {
    this.writer = this.createWriter(initialization.revision)
    this.backups = this.createBackups()
  }

  get ready(): Promise<void> {
    return this.writer.ready
  }

  readSerializedState(): never {
    throw new Error('Live profile state requires its admitted startup snapshot')
  }

  assertWritable(): void | Promise<void> {
    this.assertOpen()
    if (this.interruptedWrite) {
      return this.recover(this.interruptedWrite).then(() => this.assertOpen())
    }
    this.writer.assertWritable()
  }

  async abort(): Promise<void> {
    const interrupted = this.interruptedWrite
    this.stopped ??=
      interrupted ??
      new ProfileStateWriterError(
        'profile-state-writer-aborted',
        'Profile state writer was aborted',
        'known-failure'
      )
    if (interrupted) {
      this.reportUnrecoveredWrite(interrupted)
    }
    await this.writer.abort()
    await this.reopening?.catch(() => {})
  }

  assertCurrentRevision(): Promise<void> {
    return this.run((writer) => writer.assertCurrentRevision()).then(() => {})
  }

  withCurrentRevisionForCleanup(collect: () => void): void {
    if (!this.closing && !this.stopped && !this.interruptedWrite) {
      withProfileStateRevisionForCleanup(
        this.initialization.databasePath,
        this.writer.lastAcknowledgedRevision,
        collect
      )
    }
  }

  writeSerializedDomains(replacements: readonly ProfileStateDomainReplacement[]): Promise<void> {
    return this.run((writer) => writer.writeSerializedDomains(replacements)).then(() => {})
  }

  writeSerializedAutomationRuns(
    replacements: readonly ProfileStateDomainReplacement[],
    runs: readonly AutomationRun[]
  ): Promise<void> {
    return this.run((writer) => writer.writeSerializedAutomationRuns(replacements, runs)).then(
      () => {}
    )
  }

  writeCompleteSerializedDomains(
    replacements: readonly ProfileStateDomainReplacement[]
  ): Promise<void> {
    return this.run((writer) => writer.writeCompleteSerializedDomains(replacements)).then(() => {})
  }

  writeSerializedState(payload: Buffer): Promise<void> {
    return this.run((writer) => writer.writeSerializedState(payload)).then(() => {})
  }

  writeJsonExport(targetPath: string): Promise<number> {
    return this.run((writer) => writer.writeJsonExport(targetPath))
  }

  writeLatestJsonExport(dataFile: string): Promise<number | undefined> {
    return this.run((writer) => writer.writeLatestJsonExport(dataFile))
  }

  scheduleBackup(): void {
    if (!this.closing) {
      this.backups.schedule()
    }
  }

  drainBackups(cancel = false): Promise<void> {
    if (cancel) {
      this.backups.stop()
    }
    return this.backups.drain()
  }

  close(): Promise<void> {
    this.writer.stopAdmission()
    this.closing ??= this.finishClose()
    return this.closing
  }

  async pauseForMaintenance(): Promise<ProfileStateMaintenance> {
    const admission = this.assertWritable()
    if (admission) {
      await admission
    }
    const writer = this.writer
    await this.close()
    const revision = writer.acknowledgedRevision
    let consumed = false
    return {
      resume: async () => {
        if (consumed || this.writer !== writer) {
          throw new Error('Profile maintenance resume has already been consumed')
        }
        if (this.stopped) {
          throw this.stopped
        }
        consumed = true
        this.writer = this.createWriter(revision, true)
        this.backups = this.createBackups()
        this.closing = undefined
        try {
          await this.writer.ready
          await this.assertWritable()
        } catch (error) {
          await this.close()
          throw error
        }
      }
    }
  }

  async quarantineDatabase(quarantineRoot?: string, reason?: string) {
    await this.close()
    return quarantineProfileStateDatabase(
      this.initialization.databasePath,
      this.initialization.profileId,
      quarantineRoot,
      reason
    )
  }

  private assertOpen(): void {
    if (this.stopped) {
      throw this.stopped
    }
    if (this.closing) {
      throw new ProfileStateWriterError(
        'profile-state-writer-closed',
        'Profile state writer is closing',
        'known-failure'
      )
    }
  }

  private createWriter(revision: number, reportInitializationFailure = false) {
    return new ProfileStateWriteWorkerClient(
      { ...this.initialization, revision },
      {
        ...this.options,
        reportInitializationFailure,
        onFailure: (error) => {
          if (
            !this.closing &&
            !this.stopped &&
            profileStateWriterFailureOutcome(error) === 'indeterminate'
          ) {
            this.interruptedWrite = error
          } else {
            this.options.onFailure?.(error)
          }
        }
      }
    )
  }

  private async run<T>(command: (writer: ProfileStateWriteWorkerClient) => Promise<T>): Promise<T> {
    this.assertOpen()
    if (this.interruptedWrite) {
      await this.recover(this.interruptedWrite)
      this.assertOpen()
    }
    return command(this.writer)
  }

  private recover(interrupted: Error): Promise<void> {
    this.reopening ??= this.reopen(interrupted).finally(() => {
      this.reopening = undefined
    })
    return this.reopening
  }

  private async reopen(interrupted: Error): Promise<void> {
    const revision = this.writer.lastAcknowledgedRevision
    await this.writer.close()
    this.assertOpen()
    // An unacknowledged commit or peer write changes the revision and blocks recovery.
    const writer = this.createWriter(revision)
    this.writer = writer
    try {
      await writer.ready
    } catch (error) {
      if (!this.stopped && !this.closing && !storageCapacityErrorCode(error)) {
        this.stopped = interrupted
        this.reportUnrecoveredWrite(interrupted)
      }
      throw error
    }
    this.interruptedWrite = undefined
  }

  private reportUnrecoveredWrite(error: Error): void {
    if (this.interruptedWrite !== error) {
      return
    }
    this.interruptedWrite = undefined
    try {
      this.options.onFailure?.(error)
    } catch (notificationError) {
      console.error('[persistence] Could not report stopped saving:', notificationError)
    }
  }

  private async finishClose(): Promise<void> {
    this.backups.stop()
    const interrupted = this.interruptedWrite
    if (interrupted) {
      this.reportUnrecoveredWrite(interrupted)
    }
    const settled = await Promise.allSettled([this.backups.drain(), this.writer.close()])
    for (const result of settled) {
      if (result.status === 'rejected') {
        throw result.reason
      }
    }
  }

  private createBackups(): ProfileStateBackupRotation {
    return new ProfileStateBackupRotation(
      this.initialization.databasePath,
      this.initialization.profileId,
      Date.now,
      (job, signal) =>
        runProfileStateBackupWorker(job, { workerPath: this.options.backupWorkerPath, signal })
    )
  }
}
