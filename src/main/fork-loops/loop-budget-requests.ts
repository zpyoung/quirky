import {
  summarizeBudget,
  type BudgetAmount,
  type BudgetOperation,
  type BudgetRecord,
  type BudgetState
} from '../../packages/plugin-sdk/budget-reservations'
import type { LoopBudgetRefusal } from '../../shared/fork-loops/loop-budget-allocation'
import {
  LOOP_INTERRUPT_GRACE_MS,
  LOOP_MODEL_CALL_MAX_MICROS
} from '../../shared/fork-loops/loop-budget-terms'
import type { LoopCallRound, LoopMeteredCall } from './loop-call-meter'
import type { StoredLoop } from './loop-database'
import { LOOP_ALLOWANCE_ID, type LoopBudgetRead } from './loop-budget-state'
import { isUnmeasured } from './loop-budget-records'
import { evaluatorCliForAgent } from './loop-evaluator'
import { raceIdOf } from './loop-race-requests'

export type AttemptSlot = { n: number; attempt: number }

type BudgetRequestPlan =
  | { ok: true; operation: BudgetOperation }
  | { ok: false; refusal: LoopBudgetRefusal; dimension: BudgetAmount }

export function wasSent({ state }: Pick<BudgetRecord, 'state'>): boolean {
  return state !== 'reserved' && state !== 'released'
}

function isWorker({ request }: BudgetRecord): boolean {
  return request.kind === 'worker' || request.kind === 'retry'
}

function raceOf({ request }: BudgetRecord): string | null {
  return raceIdOf(request.opId)
}

/** The newest agent turn that was sent, with every other worker of its race. */
export function lastSentWorkers(state: BudgetState): BudgetRecord[] {
  const sent = Object.values(state.operations)
    .filter((record) => isWorker(record) && wasSent(record))
    .sort((a, b) => b.order - a.order)
  const [newest] = sent
  const race = newest ? raceOf(newest) : null
  return race === null ? sent.slice(0, 1) : sent.filter((record) => raceOf(record) === race)
}

/** The newest turn in the loop's own workspace, which holds nothing of what a race worker did. */
function lastOwnWorker(state: BudgetState): BudgetRecord | null {
  return Object.values(state.operations)
    .filter((record) => isWorker(record) && wasSent(record) && raceOf(record) === null)
    .reduce<BudgetRecord | null>(
      (latest, record) => (latest && latest.order > record.order ? latest : record),
      null
    )
}

/** Active time no single operation owns: a watching loop's samples, or a launch that sent nothing. */
export function sharedTimeOperationId(loopId: string): string {
  return `loop:${loopId}:shared-time`
}

function nextOperationId(state: BudgetState, prefix: string): string {
  const taken = Object.keys(state.operations).filter((id) => id.startsWith(`${prefix}:r`)).length
  return `${prefix}:r${taken}`
}

/**
 * What one dimension has free for `pool`. Null when nothing limits it; 0 when work of unknown size
 * is still open, because then nothing is known to be free.
 */
function roomFor(
  state: BudgetState,
  dimension: BudgetAmount,
  pool: BudgetOperation['pool'],
  round: string | null
): number | null {
  const totals = summarizeBudget(state, LOOP_ALLOWANCE_ID)
  const allowance = state.allowances[LOOP_ALLOWANCE_ID]
  if (!totals || allowance?.limits[dimension] === undefined) {
    return null
  }
  const remaining =
    (dimension === 'costMicros' ? totals.remainingMicros : totals.activeMs.remaining) ?? 0
  const reserve = allowance.finalReserve[dimension] ?? 0
  if (pool === 'work') {
    return Math.max(0, remaining - reserve)
  }
  const drawn = summarizeBudget(
    {
      ...state,
      operations: Object.fromEntries(
        Object.entries(state.operations).filter(([, { request }]) => request.round === round)
      )
    },
    LOOP_ALLOWANCE_ID
  )
  const used =
    dimension === 'costMicros'
      ? (drawn?.spentMicros ?? 0) + (drawn?.heldMicros ?? 0)
      : (drawn?.activeMs.spent ?? 0) + (drawn?.activeMs.held ?? 0)
  return Math.max(remaining, reserve - used, 0)
}

function isTimeRequired(state: BudgetState): boolean {
  return state.allowances[LOOP_ALLOWANCE_ID]?.strict.includes('activeMs') ?? false
}

/**
 * Work that still holds the time it was allowed because nobody saw how long it took, while a
 * required limit has too little left for another turn.
 */
export function holdsRequiredTime(state: BudgetState): (record: BudgetRecord) => boolean {
  const room = isTimeRequired(state) ? roomFor(state, 'activeMs', 'work', null) : null
  return room === null || room > LOOP_INTERRUPT_GRACE_MS
    ? () => false
    : (record) =>
        record.state === 'uncertain' &&
        (record.request.bound.activeMs ?? 0) > 0 &&
        isUnmeasured(record, 'activeMs')
}

/** The agent turn for `slot`. An iteration is counted once, however often it is tried. */
export function planWorker(
  { state, operations }: Pick<LoopBudgetRead, 'state' | 'operations'>,
  loop: Pick<StoredLoop, 'id'>,
  { n, attempt }: AttemptSlot,
  isRetry: boolean
): BudgetRequestPlan {
  const counted = operations.some(({ opId, n: of }) => {
    const record = state.operations[opId]
    return of === n && record?.state !== 'released' && (record?.request.uses.iterations ?? 0) > 0
  })
  const kind = isRetry ? 'retry' : 'worker'
  const opId = nextOperationId(state, `loop:${loop.id}:i${n}:a${attempt}:${kind}`)
  const room = isTimeRequired(state) ? roomFor(state, 'activeMs', 'work', null) : null
  if (room !== null && room <= LOOP_INTERRUPT_GRACE_MS) {
    const totals = summarizeBudget(state, LOOP_ALLOWANCE_ID)
    return {
      ok: false,
      refusal:
        totals?.activeMs.held === null ||
        Object.values(state.operations).some(holdsRequiredTime(state))
          ? 'usage-unmeasured'
          : 'final-check-reserve',
      dimension: 'activeMs'
    }
  }
  return {
    ok: true,
    operation: {
      opId,
      digest: opId,
      allowanceId: LOOP_ALLOWANCE_ID,
      kind,
      pool: 'work',
      round: null,
      slots: 1,
      uses: counted ? {} : { iterations: 1 },
      metered: true,
      bound: { costMicros: null, activeMs: room },
      boundKind: { costMicros: 'none', activeMs: room === null ? 'none' : 'enforced' }
    }
  }
}

/** A call the host makes itself. Only checks of sent work may use what was kept back for them. */
export function planCall(
  state: BudgetState,
  loop: Pick<StoredLoop, 'id' | 'agent'>,
  { reason, verifies }: Omit<LoopCallRound, 'loopId'>,
  { kind, signalId, timeoutMs }: LoopMeteredCall
): BudgetOperation {
  const verified =
    reason === 'verify' || reason === 'confirm'
      ? (verifies ?? lastOwnWorker(state)?.request.opId ?? null)
      : null
  const pool = verified === null ? 'work' : 'final'
  const isMetered = kind === 'evaluator'
  const canBoundCost = evaluatorCliForAgent(loop.agent) === 'claude'
  const costRoom = roomFor(state, 'costMicros', pool, verified) ?? LOOP_MODEL_CALL_MAX_MICROS
  const costMicros =
    isMetered && canBoundCost ? Math.min(LOOP_MODEL_CALL_MAX_MICROS, Math.max(1, costRoom)) : null
  const activeMs = Math.min(
    timeoutMs,
    Math.max(1, roomFor(state, 'activeMs', pool, verified) ?? timeoutMs)
  )
  const subject = verified?.replace(/:(worker|retry):r\d+$/, '') ?? `loop:${loop.id}:${reason}`
  const opId = nextOperationId(state, `${subject}:${kind}.${signalId}`)
  return {
    opId,
    digest: opId,
    allowanceId: LOOP_ALLOWANCE_ID,
    kind,
    pool,
    round: verified,
    slots: 1,
    uses: {},
    metered: isMetered,
    bound: { costMicros, activeMs },
    boundKind: {
      costMicros: costMicros === null ? 'none' : 'enforced',
      // the runner stops a call at its timeout, not at what the budget has left
      activeMs: activeMs === timeoutMs ? 'enforced' : 'estimate'
    }
  }
}

export function sharedTimeOperation(loopId: string): BudgetOperation {
  const opId = sharedTimeOperationId(loopId)
  return {
    opId,
    digest: opId,
    allowanceId: LOOP_ALLOWANCE_ID,
    kind: 'tool',
    pool: 'work',
    round: null,
    slots: 1,
    uses: {},
    metered: false,
    bound: { costMicros: null, activeMs: null },
    boundKind: { costMicros: 'none', activeMs: 'none' }
  }
}
