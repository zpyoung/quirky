import type { TuiAgent } from '../../../../shared/tui-agent'
import {
  LoopRaceConfigSchema,
  RACE_WORKERS_MIN,
  type LoopRaceConfig
} from '../../../../shared/fork-loops/loop-race-config'
import { createBrowserUuid } from '@/lib/browser-uuid'

/** How the workers follow one another. `best-so-far` needs waves of more than one worker. */
export type RaceOrder = 'independent' | 'best-so-far' | 'one-at-a-time'

export type RaceApproachDraft = {
  key: string
  agent: TuiAgent
  model: string | null
  effort: string | null
  hint: string
}

export type RaceDraft = {
  enabled: boolean
  approaches: RaceApproachDraft[]
  order: RaceOrder
  workerMinutes: string
  workerCostUsd: string
  wallMinutes: string
  onStall: boolean
  maxRaces: string
  /** The person says that this work changes nothing outside the workspace. */
  filesOnly: boolean
  /** A newer Quirky wrote these settings, so they are kept as they are or removed. */
  isUnreadable: boolean
}

export const DEFAULT_MAX_RACES = '3'

export type RaceFieldError =
  | 'raceWorkers'
  | 'raceHint'
  | 'raceWorkerMinutes'
  | 'raceWorkerCost'
  | 'raceWallMinutes'
  | 'raceMaxRaces'
  | 'raceFilesOnly'

export function createRaceDraft(): RaceDraft {
  return {
    enabled: false,
    approaches: [],
    order: 'independent',
    workerMinutes: '30',
    workerCostUsd: '',
    wallMinutes: '90',
    onStall: false,
    maxRaces: DEFAULT_MAX_RACES,
    filesOnly: false,
    isUnreadable: false
  }
}

export function newRaceApproach(
  like: Pick<RaceApproachDraft, 'agent'> & Partial<Pick<RaceApproachDraft, 'model' | 'effort'>>
): RaceApproachDraft {
  const { agent, model = null, effort = null } = like
  return { key: createBrowserUuid(), agent, model, effort, hint: '' }
}

/** Turning races on starts with the loop's own agent twice, which a person can change. */
export function enableRaceDraft(
  draft: RaceDraft,
  main: Parameters<typeof newRaceApproach>[0]
): RaceDraft {
  return {
    ...draft,
    enabled: true,
    approaches:
      draft.approaches.length > 0
        ? draft.approaches
        : Array.from({ length: RACE_WORKERS_MIN }, () => newRaceApproach(main))
  }
}

export function raceOrders(workers: number): RaceOrder[] {
  return workers > RACE_WORKERS_MIN && workers % 2 === 0
    ? ['independent', 'best-so-far', 'one-at-a-time']
    : ['independent', 'one-at-a-time']
}

function orderOf({ waves, approaches }: LoopRaceConfig): RaceOrder {
  if (waves === 1) {
    return 'independent'
  }
  return waves === approaches.length ? 'one-at-a-time' : 'best-so-far'
}

function wavesOf({ order, approaches }: RaceDraft): number {
  switch (order) {
    case 'independent':
      return 1
    case 'best-so-far':
      return approaches.length / 2
    case 'one-at-a-time':
      return approaches.length
  }
}

/** Changes the workers, and the order when the new number of them has none like it. */
export function withApproaches(draft: RaceDraft, approaches: RaceApproachDraft[]): RaceDraft {
  return {
    ...draft,
    approaches,
    order: raceOrders(approaches.length).includes(draft.order) ? draft.order : 'independent'
  }
}

export function raceDraftFrom(race: LoopRaceConfig | undefined): RaceDraft {
  if (!race) {
    return createRaceDraft()
  }
  const parsed = LoopRaceConfigSchema.safeParse(race)
  if (!parsed.success) {
    return { ...createRaceDraft(), enabled: true, isUnreadable: true }
  }
  const { approaches, workerMinutes, workerCostUsd, wallMinutes, onStall, maxRaces } = parsed.data
  return {
    enabled: true,
    // the draft is rebuilt to see what changed, so a key says only where the worker stands
    approaches: approaches.map((approach, index) => ({
      ...approach,
      key: `worker-${index + 1}`,
      hint: approach.hint ?? ''
    })),
    order: orderOf(parsed.data),
    workerMinutes: String(workerMinutes),
    workerCostUsd: workerCostUsd === null ? '' : String(workerCostUsd),
    wallMinutes: String(wallMinutes),
    onStall,
    maxRaces: String(maxRaces),
    filesOnly: true,
    isUnreadable: false
  }
}

const FIELD_ERROR_BY_PATH: Record<string, RaceFieldError> = {
  workerMinutes: 'raceWorkerMinutes',
  workerCostUsd: 'raceWorkerCost',
  wallMinutes: 'raceWallMinutes',
  maxRaces: 'raceMaxRaces',
  filesOnly: 'raceFilesOnly'
}

function fieldOf(path: readonly PropertyKey[]): RaceFieldError {
  return path.at(-1) === 'hint'
    ? 'raceHint'
    : (FIELD_ERROR_BY_PATH[String(path[0])] ?? 'raceWorkers')
}

/** Undefined when the loop shall not race. */
export function raceConfigFrom(
  draft: RaceDraft,
  stored: LoopRaceConfig | undefined
): { race: LoopRaceConfig | undefined } | { errors: RaceFieldError[] } {
  if (!draft.enabled) {
    return { race: undefined }
  }
  if (draft.isUnreadable) {
    return { race: stored }
  }
  const { approaches, filesOnly, onStall } = draft
  const cost = draft.workerCostUsd.trim()
  const parsed = LoopRaceConfigSchema.safeParse({
    version: 1,
    approaches: approaches.map(({ agent, model, effort, hint }) => ({
      agent,
      model,
      effort,
      hint: hint.trim() === '' ? null : hint.trim()
    })),
    waves: wavesOf(draft),
    workerMinutes: Number(draft.workerMinutes),
    workerCostUsd: cost === '' ? null : Number(cost),
    wallMinutes: Number(draft.wallMinutes),
    onStall,
    maxRaces: Number(draft.maxRaces),
    filesOnly
  })
  return parsed.success
    ? { race: parsed.data }
    : { errors: [...new Set(parsed.error.issues.map(({ path }) => fieldOf(path)))] }
}
