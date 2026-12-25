import { answerInTime } from './answer-in-time'
import type { ResourceContext } from './approved-projects'
import {
  lookAtRun,
  passGate,
  requireCurrentRun,
  requirePassed,
  requireSameBindings,
  type RunLook
} from './preset-gate'
import type { RunReason, RunStatus } from './preset-outcome'
import { RESOLVE_MS, savedSteps, tabOf, type ResolvedStep } from './preset-resolution'
import { describeRun, isBeingSent, isTooOld, sending } from './preset-results'
import { isScopeDenied } from './record-provider'
import { ReferenceRefusal } from './reference-refusal'
import type { InStore } from './scoped-command'
import type { PresetRun } from './store/preset-run-store'
import type { PresetSlot } from './store/preset-slot-store'
import type { PresetStep } from './workspace-preset'

/** A command has 30 seconds. After that this worker can't save what it learns. */
const COMMAND_MS = 27_000
/** The host gives one window 10 seconds to answer. */
const STEP_MS = 12_000

/** One command that works on a preset. */
export type PresetWork = {
  context: ResourceContext
  projectKey: string
  inStore: InStore<unknown>
  /** When everything has to be saved. */
  end: number
}
type Result = { status: RunStatus; reason: RunReason | null }
type Sent = Result & {
  /** `back` when the host said that it opened nothing. */
  slot: 'held' | 'unknown' | 'back'
}

export const workOn = (
  context: ResourceContext,
  projectKey: string,
  inStore: InStore<unknown>
): PresetWork => ({ context, projectKey, inStore, end: Date.now() + COMMAND_MS })

const hasTimeForStep = ({ end }: PresetWork): boolean => end - Date.now() >= STEP_MS
/** False after a long wait for another command. Then nothing is begun that couldn't be saved. */
export const hasTimeToOpen = ({ end }: PresetWork): boolean =>
  end - Date.now() >= RESOLVE_MS + STEP_MS

type Unavailable = Extract<
  Awaited<ReturnType<ResourceContext['workspaceTabs']['open']>>,
  { status: 'unavailable' }
>
const skipped = (reason: RunReason): Result => ({ status: 'skipped', reason })
const missing = (reason: RunReason): Result => ({ status: 'missing', reason })
const failed = (reason: RunReason): Result => ({ status: 'failed', reason })
const LOST: Sent = { status: 'unknown', reason: null, slot: 'unknown' }

const NOT_OPENED: Record<Exclude<Unavailable['reason'], 'no_answer'>, Result> = {
  remote: skipped('remote'),
  offline: skipped('offline'),
  no_window: skipped('no_window'),
  missing: missing('source_missing'),
  outside: missing('source_missing'),
  ambiguous: missing('ambiguous'),
  replaced: missing('replaced'),
  never_opened: failed('never_opened'),
  not_owned: failed('not_owned')
}
/** A window that didn't answer may still open the page. */
const notOpened = ({ reason }: Unavailable): Sent =>
  reason === 'no_answer' ? LOST : { ...NOT_OPENED[reason], slot: 'back' }

/** What a step becomes when it was looked at and nothing was sent yet. */
export function statusOf({ step, outcome, reason }: ResolvedStep): Result {
  switch (outcome) {
    case 'skipped':
    case 'missing':
      return { status: outcome, reason }
    case 'permission':
      return { status: 'review', reason: null }
    default:
      return { status: step.kind === 'resource' ? 'pending' : 'reused', reason: null }
  }
}

type Claimed = { slot: PresetSlot; before: PresetSlot | null; run: PresetRun }

/**
 * Asks once for what the claim named, and saves the answer with it. A lost answer stays unknown,
 * because the tab or the shell may be there.
 */
async function sendClaimed(
  { inStore, end }: PresetWork,
  { slot, before, run }: Claimed,
  ask: () => Promise<Sent>
): Promise<void> {
  const { operationId, stepId } = slot
  if (!operationId) {
    return
  }
  sending.add(operationId)
  let sent: Sent
  try {
    sent = await answerInTime(ask(), end - Date.now(), LOST)
  } catch (error) {
    if (isScopeDenied(error)) {
      // Nothing can be saved without the grant. What is saved as sent then reads as unknown.
      throw error
    }
    sent = LOST
  } finally {
    sending.delete(operationId)
  }
  await inStore(({ presetSlots, presetRuns }) => {
    if (sent.slot === 'back') {
      presetSlots.putBack(run, slot, before)
    } else {
      presetSlots.settle(run, slot, sent.slot)
    }
    presetRuns.changeStep(run.id, { stepId, status: 'sending' }, sent)
  })
}

/**
 * The step as the store has it now, or null when its status is no longer the one that was read.
 * Refuses it once anything else that the preset requires was deleted or points elsewhere.
 */
function stepNow(
  call: Parameters<Parameters<InStore<unknown>>[0]>[0],
  { projectKey }: PresetWork,
  runId: string,
  { stepId, from }: { stepId: string; from: RunStatus }
) {
  const run = requireCurrentRun(call, projectKey, runId)
  const results = call.presetRuns.stepsOf(runId)
  const result = results.find((step) => step.stepId === stepId)
  const [saved] = savedSteps(
    call,
    run,
    run.definition.steps.filter(({ id }) => id === stepId)
  )
  if (!saved || result?.status !== from) {
    return null
  }
  requireSameBindings(call, run.definition, results, stepId)
  return { run, result, saved }
}

type OpenedStep = {
  stepId: string
  from: RunStatus
  /** Null for a step whose answer was lost, which is only asked for again. */
  look: ResolvedStep | null
  /** Leaves the step's own tab alone, which shows something else now. */
  inNewTab?: boolean
}

/** Opens one tab, or marks what this panel shows by itself. */
export async function openStep(
  work: PresetWork,
  runId: string,
  { look, inNewTab = false, ...at }: OpenedStep
): Promise<void> {
  const claimed = await work.inStore((call) => {
    const now = stepNow(call, work, runId, at)
    if (!now) {
      return null
    }
    const { run, result, saved } = now
    const { entry, sighting, slot: before } = saved
    const become = (next: Result) => {
      call.presetRuns.changeStep(runId, result, next)
      return null
    }
    if (!entry) {
      return become(missing('deleted'))
    }
    if (entry.binding.revision !== result.bindingRevision) {
      if (result.status !== 'pending') {
        throw new ReferenceRefusal('preset_changed')
      }
      return become(failed('preset_changed'))
    }
    if (look?.outcome === 'show') {
      return become({ status: 'shown', reason: null })
    }
    const item = tabOf(entry, sighting, run.workspaceKey)
    if (!item) {
      return become(skipped('unsupported'))
    }
    const isGone = before?.state === 'held' && look?.tab?.state === 'absent'
    const slot = call.presetSlots.claim(run, at.stepId, before, {
      bindingRevision: entry.binding.revision,
      repeat: !inNewTab && !isGone
    })
    if (!slot?.operationId) {
      return null
    }
    become({ status: 'sending', reason: null })
    return { run, slot, before, item, operationId: slot.operationId }
  })
  if (!claimed) {
    return
  }
  const { item, operationId, run } = claimed
  await sendClaimed(work, claimed, async () => {
    const answer = await work.context.workspaceTabs.open({
      projectKey: work.projectKey,
      workspaceId: run.workspaceKey,
      operationId,
      item
    })
    return answer.status === 'unavailable'
      ? notOpened(answer)
      : { status: answer.status, reason: answer.elsewhere ? 'elsewhere' : null, slot: 'held' }
  })
}

/** Opens what is still waiting, in order, for as long as each step can get its answer. */
export async function openPending(
  work: PresetWork,
  runId: string,
  steps: ResolvedStep[]
): Promise<void> {
  for (const look of steps) {
    if (!hasTimeForStep(work)) {
      return
    }
    await openStep(work, runId, { stepId: look.step.id, from: 'pending', look })
  }
}

/** One blank shell, which the person just agreed to. */
async function sendTerminal(
  work: PresetWork,
  run: PresetRun,
  { stepId, from }: { stepId: string; from: RunStatus },
  look: ResolvedStep
): Promise<void> {
  const claimed = await work.inStore((call) => {
    const now = stepNow(call, work, run.id, { stepId, from })
    const step = now?.saved.step
    if (!now || step?.kind !== 'terminal') {
      return null
    }
    const { result, saved } = now
    const before = look.slot
    // A shell that was closed, or that nobody can check any more, is never asked for again.
    const repeat = !!before && before.state !== 'held' && !isGoneForGood(look, before)
    const slot = isBeingSent(saved.slot)
      ? null
      : call.presetSlots.claim(run, stepId, before, { bindingRevision: null, repeat })
    if (!slot?.operationId) {
      throw new ReferenceRefusal('start_unresolved')
    }
    call.presetRuns.changeStep(run.id, result, { status: 'sending', reason: null })
    return { run, slot, before, operationId: slot.operationId, title: step.title }
  })
  if (!claimed) {
    return
  }
  const { operationId, title } = claimed
  await sendClaimed(work, claimed, async () => {
    const answer = await work.context.workspaceTabs.startTerminal({
      projectKey: work.projectKey,
      workspaceId: run.workspaceKey,
      operationId,
      title
    })
    return answer.status === 'unavailable'
      ? notOpened(answer)
      : { status: answer.status === 'closed' ? 'closed' : 'started', reason: null, slot: 'held' }
  })
}

const isGoneForGood = ({ tab }: ResolvedStep, slot: PresetSlot): boolean =>
  tab?.state === 'closed' || isTooOld(slot)

/** Keeps what the workspace already shows of a step. Nothing is sent. */
function settleFound(
  work: PresetWork,
  run: PresetRun,
  looks: { from: RunStatus; look: ResolvedStep }[]
): Promise<void> {
  return work.inStore(({ presetRuns, presetSlots }) => {
    for (const { from, look } of looks) {
      const { step, slot, tab } = look
      const isTerminal = step.kind === 'terminal'
      if (
        isBeingSent(slot) ||
        !(tab?.state === 'open' || (isTerminal && tab?.state === 'closed'))
      ) {
        continue
      }
      const isStarted = isTerminal && from !== 'review'
      presetRuns.changeStep(
        run.id,
        { stepId: step.id, status: from },
        tab.state === 'closed'
          ? { status: 'closed', reason: null }
          : {
              status: isStarted ? 'started' : 'reused',
              reason: tab.elsewhere ? 'elsewhere' : null
            }
      )
      if (slot && slot.state !== 'held') {
        presetSlots.settle(run, slot, 'held')
      }
    }
  })
}

type Asked = { projectKey: string; runId: string; stepId: string }

const readRun = (work: PresetWork, runId: string) =>
  work.inStore((call) => {
    const run = requireCurrentRun(call, work.projectKey, runId)
    const slots = call.presetSlots.of(run)
    const steps = call.presetRuns.stepsOf(runId).flatMap((result) => {
      const step = run.definition.steps.find(({ id }) => id === result.stepId)
      return step ? [{ ...result, step, slot: slots.get(step.id) ?? null }] : []
    })
    return { run, steps }
  })
type ReadStep = Awaited<ReturnType<typeof readRun>>['steps'][number]

const isLost = ({ status, slot }: ReadStep): boolean =>
  status === 'unknown' || (status === 'sending' && !isBeingSent(slot))

function looksOf(look: RunLook, steps: ReadStep[]): { from: RunStatus; look: ResolvedStep }[] {
  return steps.flatMap(({ stepId, status }) => {
    const found = look.steps.get(stepId)
    return found ? [{ from: status, look: found }] : []
  })
}

function requireOpen({ neverOpened }: RunLook): void {
  if (neverOpened) {
    throw new ReferenceRefusal('workspace_not_opened')
  }
}

/** Opens what was never tried, and only looks for what lost its answer. */
export async function continueRun(work: PresetWork, runId: string): Promise<void> {
  const { run, steps } = await readRun(work, runId)
  const pending = steps.filter(({ status }) => status === 'pending')
  const lost = steps.filter((step) => step.step.kind !== 'agent' && isLost(step))
  if (pending.length + lost.length === 0) {
    return
  }
  const also = [...pending, ...lost].map(({ stepId }) => stepId)
  const look = await lookAtRun(
    work.context,
    { projectKey: work.projectKey, runId, also },
    work.inStore
  )
  await settleFound(work, run, looksOf(look, lost))
  if (pending.length > 0) {
    requireOpen(look)
    requirePassed(look, false)
    await applyLooks(work, runId, looksOf(look, pending))
  }
}

/** Saves what each step became, then opens those that can be. */
async function applyLooks(
  work: PresetWork,
  runId: string,
  looks: { from: RunStatus; look: ResolvedStep }[]
): Promise<void> {
  const pending = await work.inStore((call) => {
    requireCurrentRun(call, work.projectKey, runId)
    return looks.flatMap(({ from, look }) => {
      const next = statusOf(look)
      const at = { stepId: look.step.id, status: from }
      const isSaved = call.presetRuns.changeStep(runId, at, next)
      return isSaved && next.status === 'pending' ? [look] : []
    })
  })
  await openPending(work, runId, pending)
}

/** Asks for the same shell again, which the host starts once. It never asks for another one. */
async function retryTerminal(work: PresetWork, run: PresetRun, step: ReadStep): Promise<void> {
  const { stepId, status } = step
  if (!step.slot || isTooOld(step.slot)) {
    return
  }
  const asked = { projectKey: work.projectKey, runId: run.id, forStart: true, also: [stepId] }
  const look = await passGate(work.context, asked, work.inStore)
  requireOpen(look)
  const terminal = look.steps.get(stepId)
  if (terminal?.tab?.state === 'open' || terminal?.tab?.state === 'closed') {
    await settleFound(work, run, [{ from: status, look: terminal }])
  } else if (terminal?.slot && terminal.slot.state !== 'held') {
    await sendTerminal(work, run, { stepId, from: status }, terminal)
  }
}

/** What a person asked for about one step. A terminal or an agent never starts from here. */
export async function retryStep(work: PresetWork, { projectKey, runId, stepId }: Asked) {
  const { run, steps } = await readRun(work, runId)
  const step = steps.find((one) => one.stepId === stepId)
  if (!step) {
    throw new ReferenceRefusal('invalid_argument')
  }
  const { status } = step
  const isTerminal = step.step.kind === 'terminal'
  if (step.step.kind !== 'agent' && isLost(step)) {
    if (isTerminal) {
      await retryTerminal(work, run, step)
      return
    }
    requireOpen(await passGate(work.context, { projectKey, runId, forStart: false }, work.inStore))
    await openStep(work, runId, { stepId, from: status, look: null })
    return
  }
  if (!['pending', 'skipped', 'missing', 'failed'].includes(status)) {
    return
  }
  const asked = { projectKey, runId, forStart: false, also: [stepId] }
  const look = await passGate(work.context, asked, work.inStore)
  requireOpen(look)
  await applyLooks(work, runId, looksOf(look, [step]))
}

/** The answer for a tab that shows another page now. */
export async function chooseTab(
  work: PresetWork,
  { projectKey, runId, stepId }: Asked,
  choice: 'use' | 'open'
): Promise<void> {
  const { steps } = await readRun(work, runId)
  const step = steps.find((one) => one.stepId === stepId)
  if (step?.status !== 'reused' || step.reason !== 'elsewhere') {
    throw new ReferenceRefusal('invalid_argument')
  }
  if (choice === 'use') {
    await work.inStore((call) => {
      requireCurrentRun(call, projectKey, runId)
      call.presetRuns.changeStep(runId, step, { status: 'reused', reason: null })
    })
    return
  }
  requireOpen(await passGate(work.context, { projectKey, runId, forStart: false }, work.inStore))
  await openStep(work, runId, { stepId, from: 'reused', look: null, inNewTab: true })
}

/** Starts the shell of one step after its own confirmation, unless there is one already. */
export async function startTerminal(
  work: PresetWork,
  { projectKey, runId, stepId }: Asked,
  reviewed: { workspaceId: string; title: string }
): Promise<void> {
  const { run, steps } = await readRun(work, runId)
  const found = steps.find((one) => one.stepId === stepId)
  if (found?.step.kind !== 'terminal') {
    throw new ReferenceRefusal('invalid_argument')
  }
  if (!isAsReviewed(run, found.step, reviewed)) {
    throw new ReferenceRefusal('preset_changed')
  }
  if (found.status !== 'review') {
    return
  }
  const asked = { projectKey, runId, forStart: true, also: [stepId] }
  const look = await passGate(work.context, asked, work.inStore)
  const terminal = look.steps.get(stepId)
  if (!terminal || terminal.reason === 'start_unresolved') {
    throw new ReferenceRefusal('start_unresolved')
  }
  requireOpen(look)
  if (terminal.outcome === 'permission') {
    await sendTerminal(work, run, { stepId, from: 'review' }, terminal)
  } else if (terminal.outcome === 'reuse') {
    await settleFound(work, run, [{ from: 'review', look: terminal }])
  } else {
    await applyLooks(work, runId, [{ from: 'review', look: terminal }])
  }
}

const isAsReviewed = (
  run: PresetRun,
  step: Extract<PresetStep, { kind: 'terminal' }>,
  reviewed: { workspaceId: string; title: string }
): boolean => reviewed.workspaceId === run.workspaceKey && reviewed.title === step.title

export const describeNow = (work: PresetWork, runId: string) =>
  work.inStore((call) => describeRun(call, work.projectKey, runId))
