// Moves a host's Avatar and Bots between Claude and Mercury as one reviewed, journaled run. Every
// move to Mercury waits on the same gates: a signed release this build pins and runs, the owner's
// approval of that release, an installed runtime, and each profile's own key, consent and room to
// spend. A move back to Claude waits on none of them, so a broken upgrade can always be left.

import { createHash, randomUUID } from 'node:crypto'
import {
  mercuryMigrationBlockText,
  mercuryMigrationRecoveryStep,
  type MercuryMigrationBlock,
  type MercuryMigrationDiagnostics,
  type MercuryMigrationRun,
  type MercuryMigrationRunSlot,
  type MercuryMigrationSlotPlan,
  type MercuryMigrationStatus,
  type MercuryRolloutStage
} from '../../shared/mercury-migration'
import { mercuryBlockText, type MercuryEngine } from '../../shared/mercury-profiles'
import {
  MERCURY_EXECUTION_POLICY_CONTRACT,
  MERCURY_EXECUTION_POLICY_VERSION
} from '../../shared/mercury-runtime'
import type { MercuryMigrationJournal } from './mercury-migration-journal'
import type { MercuryProfileRegistry, MercuryProfileSlot } from './mercury-profile-registry'
import type { MercuryProfileService } from './mercury-profile-service'
import { MercuryStopIncompleteError } from './mercury-profile-stop'
import { mercuryRolloutStage, type MercuryRolloutApproval } from './mercury-rollout-approval'

export type MercurySupervisorSwitch = 'switched' | 'busy'

/** The Avatar and Bots runtimes as a migration sees them. */
export type MercuryMigrationSupervisors = {
  /** The Avatar and every Bot that isn't deleted, with the name you know each by. */
  slots(): { slot: MercuryProfileSlot; label: string }[]
  /**
   * Moves one supervisor to `engine` only while it has no live or queued turn, calling `write` to
   * record the engine once it is idle. `stopRunning` stops a running turn instead of waiting, and
   * is only ever asked for when leaving Mercury. `busy` changed nothing.
   */
  switchEngine(
    slot: MercuryProfileSlot,
    engine: MercuryEngine,
    write: () => void,
    options: { stopRunning: boolean }
  ): Promise<MercurySupervisorSwitch>
}

export type MercuryReleaseFacts = {
  /** The signed release this build pins, when it can run on this host. */
  pinnedTag: string | null
  installedVersion: string | null
}

export type MercuryMigrationCoordinatorDeps = {
  journal: MercuryMigrationJournal
  registry: Pick<MercuryProfileRegistry, 'readable' | 'setAside' | 'setDefaultEngine'>
  profiles: Pick<
    MercuryProfileService,
    | 'readiness'
    | 'engine'
    | 'setEngine'
    | 'status'
    | 'unsettled'
    | 'setPaused'
    | 'migrationPreview'
    | 'spending'
  >
  supervisors: MercuryMigrationSupervisors
  release: () => MercuryReleaseFacts
  approval: () => MercuryRolloutApproval | null
  capabilities: () => readonly string[]
  quirkyVersion: () => string
  /** Whether this Quirky profile was a new install, recorded once; null when it can't be read. */
  installCohort: () => 'fresh' | 'existing' | null
  now?: () => number
  newId?: () => string
}

export class MercuryMigrationRefusedError extends Error {
  constructor(readonly blockers: readonly MercuryMigrationBlock[]) {
    super(blockers.map(mercuryMigrationBlockText).join(' '))
  }
}

export class MercurySupervisorBusyError extends Error {
  constructor(label: string) {
    super(`${label} has a turn running or waiting. Try again once it finishes.`)
  }
}

/** Quitting drains every owner and closes every route, whatever the spending record says. */
const UNCONFIRMED_STOP_STEP =
  "Quit and reopen Quirky so every Mercury owner stops; Quirky couldn't confirm one stopped when it left Mercury."

/** Blockers a migration run itself clears, so they never refuse one. */
const CLEARED_BY_RUN: ReadonlySet<MercuryMigrationBlock> = new Set(['run-interrupted'])

export class MercuryMigrationCoordinator {
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly deps: MercuryMigrationCoordinatorDeps) {
    deps.registry.setDefaultEngine(() => this.defaultEngine())
    if (deps.journal.readable()) {
      deps.journal.markInterrupted()
    }
  }

  stage(): MercuryRolloutStage {
    return mercuryRolloutStage(this.deps.approval())
  }

  /**
   * New profiles start on Mercury after you migrated, or on a new install once Mercury is the
   * approved default and this host can run its release; in both cases with no consent to spend,
   * so nothing starts or charges until you allow it. Every other host keeps Claude until you move.
   */
  defaultEngine(): MercuryEngine {
    if (!this.deps.journal.readable()) {
      return 'claude'
    }
    const decision = this.deps.journal.read().decision
    const runnable = this.deps.approval() !== null && this.deps.release().pinnedTag !== null
    if (decision === 'migrated') {
      return runnable ? 'mercury' : 'claude'
    }
    // stable facts only, so a slot made later never lands on a different engine than the first
    return decision === 'undecided' &&
      runnable &&
      this.stage() === 'default' &&
      this.deps.installCohort() === 'fresh'
      ? 'mercury'
      : 'claude'
  }

  status(): MercuryMigrationStatus {
    const journal = this.deps.journal.readable() ? this.deps.journal.read() : null
    const stage = this.stage()
    const decision = journal?.decision ?? 'undecided'
    const previewEnrolled = journal?.previewEnrolled ?? false
    return {
      stage,
      previewEnrolled,
      decision,
      decidedAt: journal?.decidedAt ?? null,
      offer:
        journal !== null && decision === 'undecided' && (stage === 'default' || previewEnrolled),
      defaultEngine: this.defaultEngine(),
      blockers: this.blockers(),
      slots: this.deps.registry.readable() ? this.plan() : [],
      lastRun: journal?.runs[0] ?? null
    }
  }

  /** Joining the preview lets you choose Mercury; leaving it never moves a profile back by itself. */
  setPreview(enrolled: boolean): Promise<MercuryMigrationStatus> {
    return this.serialized(async () => {
      if (!enrolled && this.plan().some((slot) => slot.engine === 'mercury')) {
        throw new Error('Move Avatar and Bots back to Claude before leaving the Mercury preview.')
      }
      this.deps.journal.update(() => ({ previewEnrolled: enrolled }))
      return this.status()
    })
  }

  /** Keeps Claude. Quirky stops offering the migration until you start it yourself. */
  decline(): Promise<MercuryMigrationStatus> {
    return this.serialized(async () => {
      if (this.deps.journal.read().decision === 'migrated') {
        throw new Error(
          'Avatar and Bots already moved to Mercury. Move them back to Claude instead.'
        )
      }
      this.deps.journal.update(() => ({ decision: 'declined', decidedAt: this.now() }))
      return this.status()
    })
  }

  /** Whether you may put one profile on `engine` yourself: the same host gates as a migration, so
   *  no per-profile call, from any client, reaches Mercury around them. Leaving is always allowed. */
  assertMayChoose(engine: MercuryEngine): void {
    if (engine === 'claude') {
      return
    }
    const refusing = this.blockers().filter((block) => !CLEARED_BY_RUN.has(block))
    if (refusing.length > 0) {
      throw new MercuryMigrationRefusedError(refusing)
    }
  }

  /** One profile's engine, chosen in its own settings: drained like a migration and journaled. */
  switchOne(slot: MercuryProfileSlot, engine: MercuryEngine): Promise<MercuryMigrationRun> {
    return this.serialized(async () => {
      this.assertMayChoose(engine)
      const from = this.deps.profiles.engine(slot)
      const entry = this.runSlot(slot, from, engine)
      const run = this.openRun(engine === 'mercury' ? 'to-mercury' : 'to-claude', [entry])
      if (from === engine) {
        return this.closeRun(run, [{ ...entry, result: 'unchanged' }])
      }
      const moved = await this.move(slot, engine, { stopRunning: false })
      const done = this.closeRun(run, [moved])
      if (moved.result === 'busy') {
        throw new MercurySupervisorBusyError(this.labelOf(slot))
      }
      return done
    })
  }

  /**
   * Moves every reviewed profile that is ready, idle and free to spend to Mercury. A profile that is
   * blocked, busy or wasn't in the plan you reviewed stays where it is, with its engine recorded so a later default
   * never moves it. Running it again continues a migration that stopped partway. You count as
   * migrated once any profile runs on Mercury.
   */
  migrate(reviewed: readonly string[]): Promise<MercuryMigrationStatus> {
    return this.serialized(async () => {
      const refusing = this.blockers().filter((block) => !CLEARED_BY_RUN.has(block))
      if (refusing.length > 0) {
        throw new MercuryMigrationRefusedError(refusing)
      }
      const reviewedKeys = new Set(reviewed)
      const slots = this.deps.supervisors.slots()
      for (const { slot } of slots) {
        this.deps.profiles.setEngine(slot, this.deps.profiles.engine(slot))
      }
      this.interruptedRunsDone()
      const planned = slots.map(({ slot }) => ({
        slot,
        entry: this.runSlot(slot, this.deps.profiles.engine(slot), 'mercury')
      }))
      const run = this.openRun(
        'to-mercury',
        planned.map(({ entry }) => entry)
      )
      const results: MercuryMigrationRunSlot[] = []
      for (const [index, { slot, entry }] of planned.entries()) {
        results.push(await this.migrateSlot(slot, entry, reviewedKeys))
        this.deps.journal.putRun({ ...run, slots: [...results, ...run.slots.slice(index + 1)] })
      }
      this.closeRun(run, results)
      if (this.anyOnMercury()) {
        this.deps.journal.update(() => ({ decision: 'migrated', decidedAt: this.now() }))
      }
      return this.status()
    })
  }

  /**
   * Moves every profile back to Claude, whatever the gates say. A profile with a turn still running
   * stays on Mercury unless `stopRunning`; any turn that hadn't settled stays in its Mercury store
   * for the next owner to reconcile, so nothing is replayed into Claude, and the spend its calls
   * still hold is recorded as found and stays held against your limits. An unreadable record is
   * set aside, never deleted, so recovery doesn't depend on reading it.
   */
  rollback(stopRunning: boolean): Promise<MercuryMigrationStatus> {
    return this.serialized(async () => {
      if (!this.deps.journal.readable()) {
        this.deps.journal.setAside(this.now())
      }
      if (!this.deps.registry.readable()) {
        this.deps.registry.setAside()
      }
      this.interruptedRunsDone()
      const slots = this.deps.supervisors
        .slots()
        .filter(({ slot }) => this.deps.profiles.engine(slot) === 'mercury')
      const run = this.openRun(
        'to-claude',
        slots.map(({ slot }) => this.runSlot(slot, 'mercury', 'claude'))
      )
      const results: MercuryMigrationRunSlot[] = []
      for (const [index, { slot }] of slots.entries()) {
        results.push(await this.move(slot, 'claude', { stopRunning }))
        this.deps.journal.putRun({ ...run, slots: [...results, ...run.slots.slice(index + 1)] })
      }
      this.closeRun(run, results)
      if (results.every((slot) => slot.result !== 'busy')) {
        this.deps.journal.update(() => ({ decision: 'rolled-back', decidedAt: this.now() }))
      }
      return this.status()
    })
  }

  diagnostics(): MercuryMigrationDiagnostics {
    const status = this.status()
    const release = this.deps.release()
    const journal = this.deps.journal.readable() ? this.deps.journal.read() : null
    const steps = new Set(status.blockers.map(mercuryMigrationRecoveryStep))
    for (const slot of status.slots) {
      if (slot.block) {
        steps.add(mercuryBlockText(slot.block))
      }
      if (slot.spendBlock) {
        steps.add(mercuryBlockText(slot.spendBlock.reason))
      }
    }
    if (status.lastRun?.slots.some((slot) => slot.stopConfirmed === false)) {
      steps.add(UNCONFIRMED_STOP_STEP)
    }
    return {
      kind: 'quirky-mercury-migration-diagnostics',
      version: 1,
      generatedAt: this.now(),
      quirkyVersion: this.deps.quirkyVersion(),
      runtime: {
        pinnedTag: release.pinnedTag,
        installedVersion: release.installedVersion,
        available: release.pinnedTag !== null && release.installedVersion !== null,
        capabilityDigest: capabilityDigest(this.deps.capabilities())
      },
      rollout: {
        stage: status.stage,
        approvalTag: this.deps.approval()?.releaseTag ?? null,
        previewEnrolled: status.previewEnrolled,
        decision: status.decision,
        defaultEngine: status.defaultEngine
      },
      blockers: status.blockers,
      profiles: status.slots.map((slot) => ({
        profileKey: slot.profileKey,
        role: slot.role,
        engine: slot.engine,
        block: slot.block,
        spendBlock: slot.spendBlock?.reason ?? null,
        unattendedReady: slot.unattendedReady
      })),
      runs: journal?.runs ?? [],
      recoverySteps: [...steps]
    }
  }

  private blockers(): MercuryMigrationBlock[] {
    const blockers: MercuryMigrationBlock[] = []
    if (!this.deps.registry.readable()) {
      blockers.push('profiles-unreadable')
    }
    const journal = this.deps.journal.readable() ? this.deps.journal.read() : null
    if (journal === null) {
      blockers.push('journal-unreadable')
    }
    const release = this.deps.release()
    const approval = this.deps.approval()
    if (release.pinnedTag === null) {
      blockers.push('release-not-qualified')
    } else if (approval === null) {
      blockers.push('release-not-approved')
    }
    if (this.stage() === 'preview' && !(journal?.previewEnrolled ?? false)) {
      blockers.push('preview-not-enrolled')
    }
    if (release.pinnedTag !== null && release.installedVersion === null) {
      blockers.push('runtime-not-installed')
    }
    if (journal?.runs[0]?.phase === 'interrupted') {
      blockers.push('run-interrupted')
    }
    return blockers
  }

  private plan(): MercuryMigrationSlotPlan[] {
    return this.deps.supervisors.slots().map(({ slot, label }) => {
      const status = this.deps.profiles.status(slot)
      return {
        profileKey: status.profileKey,
        role: slot.role,
        botId: slot.role === 'bot' ? slot.botId : null,
        label,
        engine: status.engine,
        block: status.readiness.state === 'ready' ? null : status.readiness.reason,
        spendBlock: this.deps.profiles.spending.block(slot),
        unattendedReady: this.deps.profiles.spending.unattendedReady(slot),
        conversationsKept: this.deps.profiles.migrationPreview(slot).conversationsKept
      }
    })
  }

  private async migrateSlot(
    slot: MercuryProfileSlot,
    entry: MercuryMigrationRunSlot,
    reviewed: ReadonlySet<string>
  ): Promise<MercuryMigrationRunSlot> {
    if (entry.from === 'mercury' || !reviewed.has(entry.profileKey)) {
      return { ...entry, result: 'unchanged' }
    }
    const readiness = this.deps.profiles.readiness(slot)
    if (readiness.state !== 'ready') {
      return { ...entry, result: 'blocked', block: readiness.reason }
    }
    const spend = this.deps.profiles.spending.block(slot)
    if (spend) {
      return { ...entry, result: 'blocked', block: spend.reason }
    }
    return this.move(slot, 'mercury', { stopRunning: false })
  }

  private async move(
    slot: MercuryProfileSlot,
    engine: MercuryEngine,
    options: { stopRunning: boolean }
  ): Promise<MercuryMigrationRunSlot> {
    const from = this.deps.profiles.engine(slot)
    const entry = this.runSlot(slot, from, engine)
    const leaving = from === 'mercury' && engine !== 'mercury'
    const wasPaused = this.deps.profiles.status(slot).paused
    // stopping a running turn fences Mercury first, so the turn can't admit another call meanwhile
    const fencedEarly = leaving && options.stopRunning && (await this.fence(slot, true))
    const outcome = await this.deps.supervisors.switchEngine(
      slot,
      engine,
      () => this.deps.profiles.setEngine(slot, engine),
      options
    )
    if (outcome === 'busy') {
      if (fencedEarly && !wasPaused) {
        await this.fence(slot, false)
      }
      return { ...entry, result: 'busy' }
    }
    if (!leaving) {
      return { ...entry, result: 'moved' }
    }
    // pausing is the public fence: it stops the owner and closes grants without releasing a bound
    const fenced = await this.fence(slot, true)
    const ambiguous = await this.deps.profiles.unsettled(slot)
    // read while fenced, so no call reserves in between; what it holds stays held
    const unresolved = fenced ? this.deps.profiles.spending.unresolved(slot) : null
    if (fenced && !wasPaused) {
      await this.fence(slot, false)
    }
    return { ...entry, result: 'moved', ambiguous, unresolved, stopConfirmed: fenced }
  }

  /** Pauses or unpauses one profile; false when that wasn't confirmed. A pause whose only failed
   *  step was writing the spending record still counts: the owner stopped, its routes closed, and
   *  an unreadable record refuses every call anyway. An unpause the record refuses stays paused. */
  private async fence(slot: MercuryProfileSlot, paused: boolean): Promise<boolean> {
    try {
      await this.deps.profiles.setPaused(slot, paused)
      return true
    } catch (error) {
      return (
        paused &&
        error instanceof MercuryStopIncompleteError &&
        error.ownerStopped &&
        error.failed.every(({ step }) => step === 'spend-record')
      )
    }
  }

  private runSlot(
    slot: MercuryProfileSlot,
    from: MercuryEngine,
    to: MercuryEngine
  ): MercuryMigrationRunSlot {
    return {
      profileKey: this.deps.profiles.status(slot).profileKey,
      role: slot.role,
      botId: slot.role === 'bot' ? slot.botId : null,
      from,
      to,
      result: 'pending',
      block: null,
      ambiguous: null,
      unresolved: null,
      stopConfirmed: null
    }
  }

  private openRun(
    direction: MercuryMigrationRun['direction'],
    slots: MercuryMigrationRunSlot[]
  ): MercuryMigrationRun {
    const run: MercuryMigrationRun = {
      correlationId: this.deps.newId?.() ?? randomUUID(),
      direction,
      phase: 'running',
      startedAt: this.now(),
      finishedAt: null,
      slots
    }
    this.deps.journal.putRun(run)
    return run
  }

  private closeRun(
    run: MercuryMigrationRun,
    slots: MercuryMigrationRunSlot[]
  ): MercuryMigrationRun {
    const done: MercuryMigrationRun = { ...run, phase: 'done', finishedAt: this.now(), slots }
    this.deps.journal.putRun(done)
    return done
  }

  /** A new run settles an interrupted one: its moved profiles are where the registry says. */
  private interruptedRunsDone(): void {
    const [last] = this.deps.journal.read().runs
    if (last?.phase === 'interrupted') {
      this.deps.journal.putRun({ ...last, phase: 'done', finishedAt: this.now() })
    }
  }

  private anyOnMercury(): boolean {
    return this.deps.supervisors
      .slots()
      .some(({ slot }) => this.deps.profiles.engine(slot) === 'mercury')
  }

  private labelOf(slot: MercuryProfileSlot): string {
    const botId = slot.role === 'bot' ? slot.botId : null
    const found = this.deps.supervisors
      .slots()
      .find(
        ({ slot: entry }) =>
          entry.role === slot.role && (entry.role !== 'bot' || entry.botId === botId)
      )
    return found?.label ?? (slot.role === 'avatar' ? 'The avatar' : 'This bot')
  }

  private serialized<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task)
    this.queue = run.catch(() => undefined)
    return run
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}

/** Names what a host can do without naming the host: its capabilities and required policy. */
export function capabilityDigest(capabilities: readonly string[]): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        capabilities: [...new Set(capabilities)].sort(),
        policy: `${MERCURY_EXECUTION_POLICY_CONTRACT}@${MERCURY_EXECUTION_POLICY_VERSION}`
      })
    )
    .digest('hex')
}
