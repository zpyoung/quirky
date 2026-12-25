import type { ObjectiveEnrollmentPayload } from '../../shared/fork-heimdall-objective/contract-types'
import { activeObjectiveRevision } from '../../shared/fork-heimdall-objective/decision-context'
import type { RequirementRevision } from '../../shared/fork-heimdall-objective/requirement-contract'
import {
  evaluateRequirementCoverage,
  type RequirementCoverage
} from '../../shared/fork-heimdall-objective/requirement-coverage'
import {
  REQUIREMENT_VERIFICATION_VERSION,
  type RequirementVerificationState
} from '../../shared/fork-heimdall-objective/requirement-verification'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import type { ObjectiveWorkspaceTarget } from './content-identity'
import type { ObjectiveStore } from './objective-store'
import type { RequirementVerdictRecord } from './objective-store-requirement-verification'
import { observeRequirementTree } from './requirement-check-inputs'
import type { RequirementFiles } from './requirement-files'
import { trackedRequirements } from './requirement-mapping-report'
import { assessRequirements } from './requirement-verification-assessment'

type ResolveTarget = () => Promise<ObjectiveWorkspaceTarget>

async function readRequirementFiles(resolveTarget: ResolveTarget): Promise<RequirementFiles> {
  const asOfMs = Date.now()
  try {
    return { tree: await observeRequirementTree(await resolveTarget()), read: 'yes', asOfMs }
  } catch {
    return { tree: null, read: 'failed', asOfMs }
  }
}

/** Hashes a workspace once for everyone who asks at about the same time. */
export class ObjectiveTreeReads {
  private readonly active = new Map<
    string,
    { reading: Promise<RequirementFiles>; waiting: Promise<RequirementFiles> | null }
  >()

  /**
   * One read runs per objective and one waits. It never answers with a read that began before this
   * call, so the time limit counts once for the wait and once for the read itself.
   */
  async read(
    watcherId: string,
    resolveTarget: ResolveTarget,
    deadlineMs?: number
  ): Promise<RequirementFiles> {
    const { files, begun } = this.join(watcherId, resolveTarget)
    if (deadlineMs === undefined) {
      return await files
    }
    const timedOut = Promise.withResolvers<RequirementFiles>()
    const missed: RequirementFiles = { tree: null, read: 'timed_out', asOfMs: Date.now() }
    const giveUpLater = () => setTimeout(() => timedOut.resolve(missed), deadlineMs)
    let timer: ReturnType<typeof setTimeout> | null = giveUpLater()
    void begun?.then(() => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = giveUpLater()
      }
    })
    try {
      return await Promise.race([files, timedOut.promise])
    } finally {
      clearTimeout(timer)
      timer = null
    }
  }

  /** The read that answers this call. `begun` settles once it is its turn, and is null when it is now. */
  private join(
    watcherId: string,
    resolveTarget: ResolveTarget
  ): { files: Promise<RequirementFiles>; begun: Promise<unknown> | null } {
    const active = this.active.get(watcherId)
    if (!active) {
      return { files: this.start(watcherId, resolveTarget), begun: null }
    }
    active.waiting ??= active.reading.then(() => this.start(watcherId, resolveTarget))
    return { files: active.waiting, begun: active.reading }
  }

  private start(watcherId: string, resolveTarget: ResolveTarget): Promise<RequirementFiles> {
    const reading = readRequirementFiles(resolveTarget).finally(() => {
      if (this.active.get(watcherId)?.waiting === null) {
        this.active.delete(watcherId)
      }
    })
    this.active.set(watcherId, { reading, waiting: null })
    return reading
  }
}

const readsByStore = new WeakMap<ObjectiveStore, ObjectiveTreeReads>()

/** Heimdall's own screen and the plugins share these reads. */
export function objectiveTreeReads(objectiveStore: ObjectiveStore): ObjectiveTreeReads {
  const reads = readsByStore.get(objectiveStore) ?? new ObjectiveTreeReads()
  readsByStore.set(objectiveStore, reads)
  return reads
}

export type LiveRequirementVerification = {
  approved: RequirementRevision
  state: RequirementVerificationState
  /** Every recorded review the state was judged from, newest first. */
  records: readonly RequirementVerdictRecord[]
  /** Null while no plan is active. */
  coverage: RequirementCoverage | null
}

/**
 * Judges by what is stored now. It never waits, so whatever was approved, planned, corrected or
 * reviewed while the files were read is part of the answer. Null when nothing is approved.
 */
export function judgeLiveRequirements(args: {
  objectiveStore: ObjectiveStore
  enrollment: WatcherEnrollment
  contract: ObjectiveEnrollmentPayload
  /** Null when nobody had to read them, because there is no review yet. */
  files: RequirementFiles | null
}): LiveRequirementVerification | null {
  const { objectiveStore, enrollment, contract, files } = args
  const { watcherId } = enrollment
  const approved = trackedRequirements(objectiveStore, watcherId, contract)
  if (!approved) {
    return null
  }
  const planRevisionId =
    activeObjectiveRevision({ plan: objectiveStore.project(watcherId) })?.id ?? null
  const records = objectiveStore.requirementVerification.verdicts(watcherId)
  return {
    approved,
    state: {
      version: REQUIREMENT_VERIFICATION_VERSION,
      approvedRevision: approved.revision,
      asOfMs: files?.asOfMs ?? Date.now(),
      requirements: assessRequirements(approved, records, files?.tree ?? null, {
        objectiveStore,
        enrollment,
        contract,
        planRevisionId
      })
    },
    records,
    coverage:
      planRevisionId === null
        ? null
        : evaluateRequirementCoverage(
            approved.requirements,
            objectiveStore.requirements.mappings(planRevisionId)
          )
  }
}
