/**
 * Pairing again with a managed quirkyd that refused this desktop's token. SSH access is what paired
 * it in the first place, so the repair reads the offer the server publishes now over SSH, the same
 * way a deploy or update does, and keeps it only when it names the host key this desktop pinned.
 */
import { parsePairingCode } from '../../../shared/pairing'
import { errorMessage } from '../../../shared/error-message'
import { getManagedQuirkydFenceEnvironmentId } from '../../../shared/managed-quirkyd-ssh-owner'
import { refreshManagedQuirkydPairing } from '../../../shared/runtime-environment-managed-quirkyd-store'
import { assertRuntimeEnvironmentNotReconciling } from '../../../shared/runtime-environment-reconciliation-record'
import { resolveEnvironment } from '../../../shared/runtime-environment-store'
import {
  getQuirkydSshDeployment,
  getPreferredPairingOffer,
  type KnownRuntimeEnvironment
} from '../../../shared/runtime-environments'
import type { SshTarget } from '../../../shared/ssh-types'
import type { ServeReadiness } from '../../server/serve-readiness'
import type { QuirkydHostTransport } from '../../ssh/quirkyd-host-transport'
import { tunneledQuirkydPairingCode } from '../../ssh/quirkyd-tunneled-pairing'
import {
  getSshConnectionManager,
  getSshTargetRegistryStore
} from '../../ssh/targets/ssh-target-registry'
import { readActiveManagedQuirkydReadiness } from './quirkyd-managed-bound-port'
import { QuirkydManagedIdentityError } from './quirkyd-managed-tunnel-identity'
import { QuirkydManagedPairingRepairFailedError } from './quirkyd-managed-pairing-repair-failure'
import { notifyManagedQuirkydPairingRepaired } from './quirkyd-managed-pairing-repaired-listener'
import { ManagedQuirkydEventWindow } from './quirkyd-managed-event-window'

// Why a cap on attempts: a server that refuses every fresh offer would otherwise re-pair forever.
export const MAX_PAIRING_REPAIRS_PER_WINDOW = 3
export const PAIRING_REPAIR_WINDOW_MS = 10 * 60_000
// Why remembered briefly: every reconnecting pane would otherwise re-read the host over SSH.
export const PAIRING_REPAIR_FAILURE_HOLD_MS = 15_000

export type ManagedQuirkydPairingRepairDeps = {
  resolve: (environmentId: string) => KnownRuntimeEnvironment
  connect: (environment: KnownRuntimeEnvironment) => Promise<{
    target: SshTarget
    connection: QuirkydHostTransport
  }>
  readReadiness: (input: {
    target: SshTarget
    connection: QuirkydHostTransport
  }) => Promise<ServeReadiness | null>
  refresh: (environmentId: string, pairingCode: string) => KnownRuntimeEnvironment
  /** Retires every transport still authenticating with the refused token, once per repair. */
  repaired: (environmentId: string) => void | Promise<void>
  now: () => number
}

export function liveManagedQuirkydPairingRepairDeps(
  userDataPath: string
): ManagedQuirkydPairingRepairDeps {
  return {
    resolve: (environmentId) => resolveEnvironment(userDataPath, environmentId),
    connect: connectManagedQuirkydHost,
    readReadiness: readActiveManagedQuirkydReadiness,
    refresh: (environmentId, pairingCode) =>
      refreshManagedQuirkydPairing(userDataPath, environmentId, pairingCode),
    repaired: notifyManagedQuirkydPairingRepaired,
    now: Date.now
  }
}

async function connectManagedQuirkydHost(environment: KnownRuntimeEnvironment) {
  const deployment = getQuirkydSshDeployment(environment)
  const store = getSshTargetRegistryStore()
  const connections = getSshConnectionManager()
  if (!deployment || !store || !connections) {
    throw new Error('SSH is unavailable on this client')
  }
  const target = store.getTarget(deployment.sshTargetId)
  if (
    !target ||
    target.generation !== deployment.sshTargetGeneration ||
    getManagedQuirkydFenceEnvironmentId(target) !== environment.id
  ) {
    throw new Error('the SSH registration for this server was removed or re-created')
  }
  return { target, connection: await connections.connect(target) }
}

/** The pairing revision a refusal was seen under, so a repair that already landed is not redone. */
export function pairingRevisionOf(environment: KnownRuntimeEnvironment): number {
  return environment.pairingRevision ?? environment.createdAt
}

/** A failure that stands for one pairing until `until`; building under that pairing is refused again. */
type StandingFailure = { error: Error; revision: number; until: number }

/**
 * The gate for re-pairing a managed server: whether a build may run at all, one repair per
 * environment at a time, a capped number of attempts per window, and a failure that stands for the
 * refused pairing. Keyed by the refused revision: a refusal seen under an older pairing than the
 * stored one was already answered, so it gets the stored pairing without reaching the host.
 */
export class ManagedQuirkydPairingRepairs {
  private readonly inFlight = new Map<string, Promise<KnownRuntimeEnvironment>>()
  private readonly attempts: ManagedQuirkydEventWindow
  private readonly standing = new Map<string, StandingFailure>()
  // Why: a repair that was already running when the user asked again must not undo that reset.
  private readonly resets = new Map<string, number>()

  constructor(private readonly deps: ManagedQuirkydPairingRepairDeps) {
    this.attempts = new ManagedQuirkydEventWindow(PAIRING_REPAIR_WINDOW_MS, () => deps.now())
  }

  /**
   * The failure that stands for this pairing now, or null. A build under it would cost SSH execs,
   * a forward and a handshake only to be refused again, so callers check this before building.
   */
  standingFailure(environmentId: string, revision: number): Error | null {
    const failure = this.standing.get(environmentId)
    return failure && failure.revision === revision && this.deps.now() < failure.until
      ? failure.error
      : null
  }

  repair(environmentId: string, refusedRevision: number): Promise<KnownRuntimeEnvironment> {
    const pending = this.inFlight.get(environmentId)
    if (pending) {
      return pending
    }
    const operation = this.run(environmentId, refusedRevision).finally(() => {
      this.inFlight.delete(environmentId)
    })
    this.inFlight.set(environmentId, operation)
    return operation
  }

  /**
   * The new pairing was refused too, so it counts as a failed repair. Stands under that pairing's
   * revision: a newer one stored meanwhile was never tried, so it must not be blocked.
   */
  recordRefusedAfterRepair(environmentId: string, repairedRevision: number, epoch: number): Error {
    return this.stand(
      environmentId,
      repairedRevision,
      epoch,
      new QuirkydManagedPairingRepairFailedError('the server refused the new pairing too')
    )
  }

  /** Hold a refusal no repair can clear (another server key) so callers stop instead of rebuilding. */
  recordStandingRefusal(
    environmentId: string,
    revision: number,
    epoch: number,
    error: Error
  ): Error {
    return this.stand(environmentId, revision, epoch, error)
  }

  /** An explicit connect is the user asking again: neither a standing failure nor the cap answers it. */
  forgetFailures(environmentId: string): void {
    this.standing.delete(environmentId)
    this.attempts.forget(environmentId)
    this.resets.set(environmentId, this.resetsOf(environmentId) + 1)
  }

  private async run(
    environmentId: string,
    refusedRevision: number
  ): Promise<KnownRuntimeEnvironment> {
    const environment = this.deps.resolve(environmentId)
    if (pairingRevisionOf(environment) !== refusedRevision) {
      return environment
    }
    const epoch = this.resetsOf(environmentId)
    const fail = (error: Error): Error => this.stand(environmentId, refusedRevision, epoch, error)
    const standing = this.standingFailure(environmentId, refusedRevision)
    if (standing) {
      throw standing
    }
    const recent = this.attempts.recent(environmentId)
    if (recent.length >= MAX_PAIRING_REPAIRS_PER_WINDOW) {
      throw fail(capSpentError(recent.length))
    }
    assertRuntimeEnvironmentNotReconciling(environment)
    const deployment = getQuirkydSshDeployment(environment)
    if (!deployment) {
      throw new QuirkydManagedPairingRepairFailedError('this server is not managed over SSH')
    }
    // Why counted only once read: losing SSH proves nothing about the pairing.
    const readiness = await this.deps.readReadiness(await this.deps.connect(environment))
    // Why re-read before judging the answer: an update or recovery may have stored a newer pairing
    // while SSH answered; everything after this is synchronous, so the check holds through the write.
    const current = this.deps.resolve(environmentId)
    if (pairingRevisionOf(current) !== refusedRevision) {
      return current
    }
    if (this.resetsOf(environmentId) === epoch) {
      this.attempts.record(environmentId)
    }
    const pairingCode = publishedPairingCode(readiness, deployment.localPort, fail)
    const offer = parsePairingCode(pairingCode)
    const pinned = getPreferredPairingOffer(environment)
    // Why refuse: a server with another key is not the one this desktop paired, whatever SSH says.
    // Never "replaced": the refusal that led here was sealed by the pinned key, so that server answered.
    if (!offer || offer.publicKeyB64 !== pinned.publicKeyB64) {
      throw fail(
        QuirkydManagedIdentityError.foreignPort(
          deployment.remotePort,
          "the host's server now publishes a different host key than the one this desktop pinned"
        )
      )
    }
    if (offer.deviceToken === pinned.deviceToken) {
      throw fail(
        new QuirkydManagedPairingRepairFailedError(
          'the server still offers the pairing it refused; restarting it on the host issues a new one'
        )
      )
    }
    let repaired: KnownRuntimeEnvironment
    try {
      repaired = this.deps.refresh(environmentId, pairingCode)
    } catch (error) {
      throw fail(new QuirkydManagedPairingRepairFailedError(errorMessage(error)))
    }
    this.standing.delete(environmentId)
    await this.deps.repaired(environmentId)
    return repaired
  }

  /** Taken when a build starts; a failure from before the user's latest Connect must not stand. */
  resetEpoch(environmentId: string): number {
    return this.resetsOf(environmentId)
  }

  private resetsOf(environmentId: string): number {
    return this.resets.get(environmentId) ?? 0
  }

  /** Stands briefly, or through the window once the cap is spent, since no repair could run before. */
  private stand(environmentId: string, revision: number, epoch: number, error: Error): Error {
    if (this.resetsOf(environmentId) !== epoch) {
      return error
    }
    const recent = this.attempts.recent(environmentId)
    const capSpent = recent.length >= MAX_PAIRING_REPAIRS_PER_WINDOW
    this.standing.set(environmentId, {
      // Why the cap's reason for later callers: no repair can run again until the window ends.
      error:
        capSpent && error instanceof QuirkydManagedPairingRepairFailedError
          ? capSpentError(recent.length)
          : error,
      revision,
      until: capSpent
        ? recent[0] + PAIRING_REPAIR_WINDOW_MS
        : this.deps.now() + PAIRING_REPAIR_FAILURE_HOLD_MS
    })
    return error
  }
}

function capSpentError(attempts: number): Error {
  return new QuirkydManagedPairingRepairFailedError(
    `it tried ${attempts} times in ${PAIRING_REPAIR_WINDOW_MS / 60_000} minutes ` +
      'without the server accepting a pairing'
  )
}

function publishedPairingCode(
  readiness: ServeReadiness | null,
  localPort: number,
  fail: (error: Error) => Error
): string {
  if (!readiness) {
    throw fail(
      new QuirkydManagedPairingRepairFailedError(
        "the server hasn't published a pairing Quirky can read"
      )
    )
  }
  if (!readiness.pairing.available) {
    throw fail(
      new QuirkydManagedPairingRepairFailedError(
        `the server isn't offering a pairing (${readiness.pairing.guidance})`
      )
    )
  }
  try {
    return tunneledQuirkydPairingCode(readiness, localPort)
  } catch (error) {
    throw fail(new QuirkydManagedPairingRepairFailedError(errorMessage(error)))
  }
}
