import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { join, posix } from 'node:path'
import { expect, it, vi } from 'vitest'
import { materializeQuirkydArtifact } from '../../quirkyd/quirkyd-artifact-materializer'
import { withRolledBackVersion } from '../../managed-server/activation/quirkyd-activation-record'
import {
  quirkydActivationPath,
  readQuirkydActivationRecord
} from '../../managed-server/activation/quirkyd-activation-record-store'
import { recoverInterruptedQuirkydActivation } from '../../managed-server/activation/quirkyd-activation-recovery'
import { quirkydActivationTransactionPath } from '../../managed-server/activation/quirkyd-activation-transaction'
import {
  createQuirkydRollbackTransaction,
  withQuirkydRollbackPhase,
  withQuirkydRollbackRescue
} from '../../managed-server/activation/quirkyd-activation-transaction-transitions'
import { resolveQuirkydRemoteContext } from '../../managed-server/install/quirkyd-remote-context'
import { decommissionRemoteQuirkyd } from '../../managed-server/install/quirkyd-remote-decommission'
import { preflightInstalledQuirkyd } from '../../managed-server/install/quirkyd-remote-preflight'
import {
  readBoundedQuirkydRemoteRecord,
  writeAtomicQuirkydRemoteRecord
} from '../../managed-server/install/quirkyd-remote-record-file'
import { rollbackQuirkyd } from '../../managed-server/install/quirkyd-remote-rollback'
import { wakeStoppedManagedQuirkyd } from '../../managed-server/lifecycle/quirkyd-managed-wake'
import { readLocalFullVersion } from '../../managed-server/install/remote-versioned-install'
import { managedQuirkydSlot } from '../../managed-server/lifecycle/quirkyd-managed-runtime-context'
import {
  QUIRKYD_INSTALL_COMPLETE_FILENAME,
  QUIRKYD_STANDALONE_FILENAME
} from '../../../shared/quirkyd-artifacts'
import { QUIRKYD_MANAGED_REMOTE_PORT } from '../../../shared/quirkyd-managed-runtime'
import { quotePosixShell } from '../../../shared/shell-argument-quoting'
import { probeActiveQuirkydReadiness } from '../quirkyd-active-readiness'
import { CURRENT_QUIRKYD_DAEMON_PROTOCOL } from '../quirkyd-daemon-protocol-crossing'
import { readQuirkydGcTransactionPins } from '../quirkyd-gc-transaction-pins'
import { computeLocalQuirkydBuildHash } from '../quirkyd-local-build-hash'
import { quirkydSlotDir } from '../quirkyd-recovery-slot'
import { deployQuirkyd } from '../quirkyd-remote-deploy'
import { isLocalSshdCell, selectHostileHostCells } from './ssh-hostile-host-cells'
import {
  hostileHostSshTarget,
  hostExec,
  hostExecStatus,
  startHostileHostTarget,
  stopHostileHostTarget
} from './ssh-hostile-host-test-fixture'
import {
  connectHostileHost,
  installHostileHostAppEnvironment
} from './ssh-hostile-host-test-harness'

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd() } }))

const EMPTY_CENSUS = { liveSessions: 0, startedSinceActivation: 0, daemonProtocolVersion: null }

function requiredInput(name: string): string {
  const value = process.env[name]
  if (!value) {
    throw new Error(`Missing qualification input ${name}`)
  }
  return value
}

it.runIf(process.env.QUIRKY_MANAGED_BUN_QUALIFICATION === '1')(
  'refuses standalone Bun and unsupported lifecycle schemas, then rolls back pinned Node',
  async () => {
    const [cell, ...extra] = selectHostileHostCells(requiredInput('QUIRKY_SSH_HOSTILE_HOST_CELLS'))
    if (!cell || extra.length || !isLocalSshdCell(cell) || process.platform !== 'darwin') {
      throw new Error('Managed Bun qualification requires one macOS loopback SSH cell')
    }
    const cleanup = installHostileHostAppEnvironment()
    try {
      const target = await startHostileHostTarget(cell)
      try {
        const sshTarget = hostileHostSshTarget(target)
        const connection = await connectHostileHost(sshTarget)
        try {
          const context = await resolveQuirkydRemoteContext(sshTarget, connection)
          expect(context.serverTarget).toBe(cell.managed.runtime)
          const slot = managedQuirkydSlot(context, QUIRKYD_MANAGED_REMOTE_PORT)
          const baseline = await materializeQuirkydArtifact(context.serverTarget)
          const replacement = await materializeQuirkydArtifact(context.serverTarget, {
            templateDir: requiredInput('QUIRKY_QUALIFICATION_NODE_TEMPLATE')
          })
          const standalone = requiredInput('QUIRKY_QUALIFICATION_STANDALONE')
          const deploy = (localQuirkydDir: string) =>
            deployQuirkyd({
              ...slot,
              localQuirkydDir,
              target: context.serverTarget,
              census: EMPTY_CENSUS,
              recountCensus: async () => EMPTY_CENSUS,
              releaseIncumbentAdmission: async () => {}
            })
          const probe = (localDir: string, fullVersion: string) =>
            probeActiveQuirkydReadiness(
              { ...slot, remoteInstallDir: quirkydSlotDir(slot, fullVersion) },
              {
                buildHash: computeLocalQuirkydBuildHash(localDir),
                fullVersion
              }
            )

          const incumbentVersion = readLocalFullVersion(baseline)
          const replacementVersion = readLocalFullVersion(replacement)
          const standaloneVersion = readLocalFullVersion(standalone)
          expect(new Set([incumbentVersion, replacementVersion, standaloneVersion]).size).toBe(3)
          expect(await deploy(baseline)).toMatchObject({
            outcome: 'installed-and-activated',
            fullVersion: incumbentVersion
          })
          const incumbent = await probe(baseline, incumbentVersion)
          const before = await readQuirkydActivationRecord(slot)
          expect(before.active).toBe(incumbentVersion)

          await expect(deploy(standalone)).rejects.toThrow(
            /chmod: .*spawn-helper: No such file or directory/
          )
          const rejectedDir = quirkydSlotDir(slot, standaloneVersion)
          const binary = QUIRKYD_STANDALONE_FILENAME
          const digest = createHash('sha256')
          for await (const chunk of createReadStream(join(standalone, binary))) {
            digest.update(chunk)
          }
          const hash = digest.digest('hex')
          const received = await hostExec(
            target,
            `shasum -a 256 ${quotePosixShell(posix.join(rejectedDir, binary))}`
          )
          expect(received).toMatch(new RegExp(`^${hash} `))
          expect(
            await hostExecStatus(
              target,
              `test ! -e ${quotePosixShell(posix.join(rejectedDir, QUIRKYD_INSTALL_COMPLETE_FILENAME))}`
            )
          ).toBe(0)
          await expect(
            preflightInstalledQuirkyd({
              ...slot,
              remoteInstallDir: rejectedDir,
              fullVersion: standaloneVersion
            })
          ).rejects.toMatchObject({ exitCode: 78 })
          expect(await readQuirkydActivationRecord(slot)).toEqual(before)
          expect((await probe(baseline, incumbentVersion)).runtimeId).toBe(incumbent.runtimeId)

          expect(await deploy(replacement)).toMatchObject({
            outcome: 'installed-and-activated',
            fullVersion: replacementVersion
          })
          const switched = await readQuirkydActivationRecord(slot)
          expect(switched).toMatchObject({ active: replacementVersion, previous: incumbentVersion })
          const replacementReadiness = await probe(replacement, replacementVersion)
          const rollbackOptions = {
            ...slot,
            record: switched,
            census: EMPTY_CENSUS,
            targetBuildHash: computeLocalQuirkydBuildHash(baseline),
            targetDaemonProtocol: CURRENT_QUIRKYD_DAEMON_PROTOCOL
          }

          const activationPath = quirkydActivationPath(slot.host, slot.remoteHome)
          const journalPath = quirkydActivationTransactionPath(slot.host, slot.remoteHome)
          const originalRecord = await readBoundedQuirkydRemoteRecord(
            slot,
            activationPath,
            64 * 1024
          )
          if (originalRecord.state !== 'present') {
            throw new Error('Node replacement left no activation record')
          }
          const gatedRecord = JSON.stringify({ ...switched, schemaVersion: 2 })
          const recordRefusal = /activation record schemaVersion 2 is not 1/
          // Fixture only: test already-shipped readers without ever launching the standalone slot.
          await writeAtomicQuirkydRemoteRecord(slot, activationPath, gatedRecord)
          await expect(resolveQuirkydRemoteContext(sshTarget, connection)).rejects.toThrow(
            recordRefusal
          )
          await expect(wakeStoppedManagedQuirkyd(slot)).rejects.toThrow(recordRefusal)
          await expect(deploy(baseline)).rejects.toThrow(recordRefusal)
          await expect(decommissionRemoteQuirkyd(rollbackOptions)).rejects.toThrow(recordRefusal)
          await expect(rollbackQuirkyd(rollbackOptions)).rejects.toThrow(recordRefusal)

          const now = new Date()
          const transaction = createQuirkydRollbackTransaction({
            transactionId: randomUUID(),
            incumbentVersion: replacementVersion,
            targetVersion: incumbentVersion,
            recordBefore: switched,
            recordAfter: withRolledBackVersion(switched, now),
            rescueDirName: 'fixture-rescue',
            now
          })
          const restored = withQuirkydRollbackPhase(
            withQuirkydRollbackRescue(transaction, 'captured', now),
            'rollback-state-restored',
            now
          )
          const gatedJournal = JSON.stringify({ ...restored, schemaVersion: 2 })
          await hostExec(target, `mkdir -p ${quotePosixShell(posix.dirname(journalPath))}`)
          await writeAtomicQuirkydRemoteRecord(slot, journalPath, gatedJournal)
          await expect(recoverInterruptedQuirkydActivation(slot)).resolves.toMatchObject({
            outcome: 'refused',
            verdict: 'unverifiable',
            reason: expect.stringMatching(/activation transaction: schemaVersion is invalid/)
          })
          await expect(readQuirkydGcTransactionPins(slot)).resolves.toEqual({ state: 'keep-all' })
          await expect(
            readBoundedQuirkydRemoteRecord(slot, journalPath, 64 * 1024)
          ).resolves.toEqual({
            state: 'present',
            raw: gatedJournal
          })
          await expect(
            readBoundedQuirkydRemoteRecord(slot, activationPath, 64 * 1024)
          ).resolves.toEqual({ state: 'present', raw: gatedRecord })
          expect((await probe(replacement, replacementVersion)).runtimeId).toBe(
            replacementReadiness.runtimeId
          )

          await hostExec(target, `rm -f ${quotePosixShell(journalPath)}`)
          await writeAtomicQuirkydRemoteRecord(slot, activationPath, originalRecord.raw)

          expect(await rollbackQuirkyd(rollbackOptions)).toMatchObject({
            outcome: 'rolled-back',
            target: incumbentVersion
          })
          expect(await readQuirkydActivationRecord(slot)).toMatchObject({
            active: incumbentVersion
          })
          await probe(baseline, incumbentVersion)
        } finally {
          await connection.disconnect()
        }
      } finally {
        await stopHostileHostTarget(target)
      }
    } finally {
      cleanup()
    }
  },
  8 * 60_000
)
