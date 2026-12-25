import { decideAdaptive } from '../../shared/fork-loops/adaptive-decision'
import type { LoopAgentMemberView } from '../../shared/fork-loops/loop-agent-report'
import type { LoopAgentPlan } from '../../shared/fork-loops/loop-agent-plan'
import { createLoopAttempt, type LoopAttempt } from '../../shared/fork-loops/loop-attempt'
import type { LoopBudgetGate } from '../../shared/fork-loops/loop-budget-gate'
import type { IterationEvidence, LoopConfig } from '../../shared/fork-loops/loop-types'
import { createChangeWorld } from './loop-agent-change.test-support'
import { LoopAgentDirector, type LoopAgentDirection } from './loop-agent-director'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { LoopAgentStandings } from './loop-agent-standing'
import { LoopAttemptStore } from './loop-attempt-store'
import { LoopCriticStore } from './loop-critic-store'
import { readHistory } from './loop-decision-input'
import { buildRuntimeState } from './loop-iteration-evidence'

export const TWO_MEMBERS: LoopAgentMemberView[] = [
  {
    id: 'main',
    agent: 'claude',
    model: null,
    effort: null,
    permission: 'ask',
    eligibility: { eligible: true, notes: [] }
  },
  {
    id: 'second',
    agent: 'codex',
    model: 'gpt-5.5-codex',
    effort: null,
    permission: 'ask',
    eligibility: { eligible: true, notes: [] }
  }
]

type Turn = {
  disposition?: LoopAttempt['disposition']
  approach?: string
  queueClaim?: string | null
}

/** A loop with an agent plan whose turns are filed by hand, and whose decisions are the real ones. */
export function createPlanWorld({
  plan = {},
  config = {},
  queue = []
}: { plan?: Partial<LoopAgentPlan>; config?: Partial<LoopConfig>; queue?: string[] } = {}) {
  const world = createChangeWorld({
    config: { agents: { ...TWO_AGENTS, ...plan }, ...config }
  })
  const { database, loops, agents, ledger } = world.host
  const attempts = new LoopAttemptStore(database)
  const reviews = new LoopCriticStore(database, loops, () => 5000)
  const standings = new LoopAgentStandings({ loops, agents, reviews, attempts, ledger })
  const state = {
    members: TWO_MEMBERS,
    /** Runs while the host is asked who may work. */
    whileAsking: (): void => undefined,
    asked: 0,
    budget: undefined as LoopBudgetGate | undefined
  }
  const director = new LoopAgentDirector({
    agents,
    standings,
    members: async () => {
      state.asked += 1
      state.whileAsking()
      return state.members
    },
    signals: () => ['stagnation']
  })
  for (const body of queue) {
    loops.applyQueueOp('loop-1', { op: 'add', body })
  }
  let latest: IterationEvidence | null = null

  const measure = (scope: string, iteration: { n: number; attempt: number } | null): void => {
    const at = iteration?.n ?? 0
    loops.recordObservations('loop-1', [
      {
        at,
        iteration,
        scope,
        objectiveRevision: world.row().objective?.revision ?? 1,
        signalId: 'tests',
        source: { kind: 'command', subject: 'pnpm test' },
        input: `tree:${at}`,
        value: { kind: 'fail' },
        reliability: 'deterministic',
        evidence: [],
        outputTail: null
      }
    ])
  }
  // the first result of all counts as a gain, whatever it is
  measure('loop', null)

  /** One settled iteration that the host measured. */
  const work = ({ disposition = 'unchanged', approach, queueClaim = null }: Turn = {}): void => {
    const loop = world.row()
    const n = loop.iterationsCompleted + 1
    const revision = loop.objective?.revision ?? 1
    loops.insertIteration('loop-1', {
      n,
      attempt: 0,
      promptSent: 'go',
      startedAt: n,
      endedAt: n,
      endReason: 'settled',
      treeAfter: `tree-${n}`,
      queueClaim
    })
    loops.updateLoop('loop-1', { iterationsCompleted: n })
    attempts.save(
      createLoopAttempt({
        loopId: 'loop-1',
        n,
        attempt: 0,
        scope: {
          objectiveRevision: String(revision),
          queueItemId: queueClaim,
          measureDefinition: null
        },
        input: { identity: null, parentCheckpoint: null, restored: false, steered: false },
        claimed: { hypothesis: null, approach: approach ?? null },
        verified: {
          observations: [],
          measurement: null,
          delta: null,
          failureSignature: null,
          treeAfter: null,
          changedPaths: null,
          inScope: null
        },
        activity: 'work',
        time: { startedAt: n, endedAt: n, activeMs: 0, externalWaitMs: 0 },
        cost: { micros: null, quality: 'unavailable', operationIds: [] },
        disposition,
        actionTaken: null,
        evidence: []
      }),
      n
    )
    measure(queueClaim ?? 'loop', { n, attempt: 0 })
    const record = readHistory({ store: loops }, 'loop-1').at(-1)
    latest = record ? { ...record, settlement: 'settled', usageLimit: null } : null
  }

  /** What the driver asks after a turn: the decision, then what the plan makes of it. */
  const decide = async () => {
    const loop = world.row()
    const { adaptive } = loop.config
    const gate = standings.gate(loop, `tree:${loop.iterationsCompleted}`)
    const history = readHistory({ store: loops }, 'loop-1')
    if (!adaptive || !loop.objective) {
      throw new Error('the loop has no goal')
    }
    const decision = decideAdaptive(
      {
        loop: loop.config,
        state: buildRuntimeState(loop, history.at(-1) ?? null, history),
        history,
        latest,
        now: 10_000,
        hold: {
          userPaused: false,
          stopRequested: null,
          awaitingApproval: false,
          connection: 'live',
          userTyping: false
        },
        queue: loops.listQueue('loop-1'),
        ...(state.budget ? { budget: state.budget } : {}),
        adaptive: {
          objective: loop.objective,
          observations: loops.listObservations('loop-1'),
          currentInput: `tree:${loop.iterationsCompleted}`,
          attemptsSince: 0,
          reviewedHitsThrough: 0,
          ...(gate ? { agents: gate } : {})
        }
      },
      adaptive
    )
    const direction: LoopAgentDirection = await director.afterDecision({
      loop,
      ...decision,
      stands: () => world.row().updatedAt === loop.updatedAt
    })
    return { ...decision, direction }
  }
  /** Decides and carries out what the plan asks for until the loop would work, wait or pause. */
  const settleOn = async () => {
    const steps: string[] = []
    for (;;) {
      const { action, direction } = await decide()
      if (direction.kind === 'proceed' || direction.kind === 'pause') {
        const end = direction.kind === 'pause' ? direction : action
        return { steps, end: 'detail' in end ? `${end.kind} ${end.detail}` : end.kind }
      }
      if (direction.kind === 'change-worker') {
        const { step, to } = direction.request
        const result = await world.change(direction.request)
        steps.push(`${step} ${to.member}${result.kind === 'changed' ? '' : ' failed'}`)
      } else {
        const last = agents.changes('loop-1').at(-1)
        steps.push(`${last?.step} ${last?.toMember}`)
      }
    }
  }
  return {
    ...world,
    host: world.host,
    attempts,
    reviews,
    standings,
    director,
    state,
    work,
    decide,
    settleOn
  }
}
export type PlanWorld = ReturnType<typeof createPlanWorld>
