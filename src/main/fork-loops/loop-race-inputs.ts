import {
  createHandoff,
  frozenInputNumber,
  resolveHandoffPolicy,
  type Handoff,
  type HandoffItem
} from '../../packages/plugin-sdk/handoff'
import type { LoopHandoffConfig } from '../../shared/fork-loops/loop-handoff'
import { loopHandoffRule } from '../../shared/fork-loops/loop-handoff-rule'
import {
  raceCopyRefusal,
  raceRefusalText,
  type RaceRefusal
} from '../../shared/fork-loops/loop-race-eligibility'
import { composeRacePrompt, RACE_RULES, raceTask } from '../../shared/fork-loops/loop-race-prompt'
import type { StoredLoop } from './loop-database'
import type { LoopHandoffSources } from './loop-driver-types'
import { handoffItem, namedInputItems } from './loop-handoff-items'
import type { LoopWorkspaceTarget } from './loop-notes-file'
import type { RaceInputs, RaceStart, StoredRaceWorker } from './loop-race-records'
import type { LoopRaceStore } from './loop-race-store'

type InputSource = Pick<LoopHandoffSources, 'readResource'>
type NamedInputs = Pick<RaceStart, 'inputs' | 'copies'>

const NO_LIMIT = { limit: null, spent: null }

/** What a race takes from the loop's handoff. Attempts, notes and progress stay with the loop. */
export function raceInputsOf(handoff: LoopHandoffConfig | undefined): RaceInputs | null {
  const { policy, artifacts = [], resources = [] } = handoff ?? {}
  return policy && artifacts.length + resources.length > 0 ? { policy, artifacts, resources } : null
}

/** Each worker is given what the loop's first attempt would be. */
function handoffOf(id: string, policy: RaceInputs['policy'], items: HandoffItem[]): Handoff {
  return createHandoff({
    id,
    start: 'new-attempt',
    resolution: resolveHandoffPolicy({
      requested: policy,
      session: 'none',
      host: {
        freshSession: true,
        continueSession: false,
        workspace: 'disposable',
        memory: 'unverified'
      },
      rule: loopHandoffRule({
        attempts: [],
        queueClaim: null,
        progress: null,
        asksBeforeReset: false
      })
    }),
    input: null,
    checkpoint: null,
    parentAttempt: null,
    previousAttempts: [],
    items,
    authority: { permissions: [], approvals: [], authors: [] },
    allowance: { attempts: NO_LIMIT, activeMs: NO_LIMIT, costUsd: NO_LIMIT },
    effects: []
  })
}

/** Once one worker was given its copies, the others get exactly those or can't be compared. */
function sameCopies(items: readonly HandoffItem[], copies: RaceStart['copies']): HandoffItem[] {
  return items.flatMap((item) =>
    item.kind !== 'resource' || copies === null
      ? [item]
      : copies.includes(item.id)
        ? [{ ...item, required: true }]
        : []
  )
}

function refusalOf({ reason, subject }: { reason: string; subject: string | null }): RaceRefusal {
  const copy = frozenInputNumber(subject)
  if (copy === null) {
    throw new Error(`the workers can't be given their task: ${reason.replaceAll('_', ' ')}`)
  }
  return raceCopyRefusal(reason, copy)
}

/** Why no worker could be given its exact copies now, or null. Files are told in its own folder. */
export async function raceInputsRefusal(
  { readResource }: InputSource,
  { id: loopId, worktreeId, agent }: StoredLoop,
  { inputs, copies }: NamedInputs
): Promise<RaceRefusal | null> {
  if (!inputs) {
    return null
  }
  const items = await namedInputItems({ resources: inputs.resources }, null, async (ref) =>
    readResource ? readResource(ref, { loopId, worktreeId, agent }) : null
  )
  const handoff = handoffOf(loopId, inputs.policy, [
    // the real task may still be in the queue
    handoffItem('task', 'goal', 'Task', RACE_RULES),
    ...sameCopies(items, copies)
  ])
  return handoff.status === 'paused' ? refusalOf(handoff) : null
}

/**
 * The prompt of one worker, with its copies as their owner allows them now; call it for every try to
 * send it. It throws the refusal's text when this worker can't have what the others were given.
 */
export async function composeWorkerPrompt(
  {
    readResource,
    store
  }: InputSource & { store: Pick<LoopRaceStore, 'atomically' | 'require' | 'move'> },
  { id: loopId, worktreeId }: StoredLoop,
  { raceId, opId, asked }: Pick<StoredRaceWorker, 'raceId' | 'opId' | 'asked'>,
  { inputs, prompt: body }: Pick<RaceStart, 'inputs' | 'prompt'>,
  workspace: LoopWorkspaceTarget
): Promise<string> {
  const task = { body, hint: asked.hint }
  if (!inputs) {
    return composeRacePrompt(task)
  }
  const items = await namedInputItems(inputs, workspace, async (ref) =>
    readResource ? readResource(ref, { loopId, worktreeId, agent: asked.agent }) : null
  )
  // the workers of a wave read at the same time, so the first one here decides for all
  return store.atomically(() => {
    const race = store.require(raceId)
    const { start } = race
    const copies = start?.copies ?? null
    const handoff = handoffOf(opId, inputs.policy, [
      handoffItem('race', 'instruction', 'Race', RACE_RULES),
      handoffItem('task', 'goal', 'Task', raceTask(task)),
      ...sameCopies(items, copies)
    ])
    if (handoff.status === 'paused') {
      throw new Error(raceRefusalText(refusalOf(handoff)))
    }
    if (start && copies === null) {
      const given = handoff.manifest.inputs.flatMap(({ id, kind }) =>
        kind === 'resource' ? [id] : []
      )
      store.move(race, race.state, { start: { ...start, copies: given } })
    }
    return handoff.text
  })
}
