import type { ComparisonCandidate } from '../../packages/plugin-sdk/objective-comparison'
import { raceMetrics } from '../../shared/fork-loops/adaptive-objective'
import { unmetConstraints } from '../../shared/fork-loops/adaptive-assessment'
import { checkpointMeasures } from '../../shared/fork-loops/loop-checkpoint-measures'
import { lacksCopies } from '../../shared/fork-loops/loop-race-eligibility'
import type { RaceMeasurement, RaceState, RaceWorkerState } from '../../shared/fork-loops/loop-race'
import { RACE_REASONS, RACE_WORKER_REASONS } from '../../shared/fork-loops/loop-race-reasons'
import {
  compareRaceModes,
  raceDelta,
  raceGain,
  type MatchedRace,
  type RaceGain,
  type RaceModeVerdict
} from '../../shared/fork-loops/loop-race-comparison'
import { resultReasonText } from '../../shared/fork-loops/loop-result-text'
import {
  checkpointCandidate,
  compareResults,
  resultRules,
  type ResultCheckpoint,
  type ResultRules
} from '../../shared/fork-loops/loop-result-comparison'
import type { RaceReport, RaceStart, StoredRace, StoredRaceWorker } from './loop-race-records'
import type { RacePatch } from './loop-race-store'
import { contentsKey } from './loop-race-tree'

type Measured = { seq: number; parentSeq: number | null; files: ResultCheckpoint['files'] }

function measuresOf(start: RaceStart, contents: string, measured: RaceMeasurement) {
  const { observations, doubts } = measured
  const taken = checkpointMeasures(
    start.adaptive,
    observations,
    { input: contents, protectedPathHits: [], uncheckedAttempt: false },
    raceMetrics(start.adaptive.objective)
  )
  return taken && { ...taken, doubts, sameFilesAs: null, spendingIsKnown: false }
}

function candidateOf(
  rules: ResultRules,
  start: RaceStart,
  contents: string,
  measured: RaceMeasurement,
  row: Measured
): ComparisonCandidate {
  const { observations } = measured
  return checkpointCandidate(
    rules,
    {
      ...row,
      objectiveRevision: start.objective.revision,
      contents,
      measures: measuresOf(start, contents, measured),
      unmet: unmetConstraints(
        { iteration: null, input: contents, observations },
        start.adaptive.constraints ?? []
      ),
      withdrawnReason: null
    },
    start.objective
  )
}

function rulesOf({ adaptive, objective, environment }: RaceStart): ResultRules {
  const rules = resultRules(adaptive, objective, environment, raceMetrics(adaptive.objective))
  if (!rules) {
    throw new Error('the goal of this race has nothing to compare results by')
  }
  return rules
}

/** What a measurement of the start leaves unknown; empty when results can be compared with it. */
export function unknownsOf(start: RaceStart, measured: RaceMeasurement): string[] {
  const rules = rulesOf(start)
  const candidate = candidateOf(rules, start, contentsKey(start.contents), measured, {
    seq: start.checkpoint,
    parentSeq: null,
    files: 'kept'
  })
  const reasons = measured.observations.flatMap(({ signalId, value }) =>
    value.kind === 'unknown' ? [`${signalId}: ${value.reason}`] : []
  )
  const unread = Object.entries(candidate.metrics).flatMap(([subject, { value }]) =>
    value === null ? [{ code: 'metric_unknown' as const, subject }] : []
  )
  const unknown = candidate.constraints.flatMap(({ id, status }) =>
    status === 'unknown' ? [{ code: 'constraint_unknown' as const, subject: id }] : []
  )
  return reasons.length > 0
    ? [...new Set(reasons)]
    : [...unread, ...unknown].map((reason) => resultReasonText(reason, start.adaptive))
}

type RaceResults = {
  rules: ResultRules
  start: ComparisonCandidate
  results: { lane: number; seq: number; candidate: ComparisonCandidate }[]
}

function resultsOf(
  start: RaceStart,
  startMeasured: RaceMeasurement,
  workers: readonly StoredRaceWorker[],
  filesOf: (seq: number) => ResultCheckpoint['files']
): RaceResults {
  const rules = rulesOf(start)
  return {
    rules,
    start: candidateOf(rules, start, contentsKey(start.contents), startMeasured, {
      seq: start.checkpoint,
      parentSeq: null,
      files: 'kept'
    }),
    results: workers.flatMap(({ lane, state, candidateSeq, contents, measured, parentSeq }) =>
      state === 'checked' && candidateSeq !== null && contents && measured
        ? [
            {
              lane,
              seq: candidateSeq,
              candidate: candidateOf(rules, start, contentsKey(contents), measured, {
                seq: candidateSeq,
                parentSeq,
                files: filesOf(candidateSeq)
              })
            }
          ]
        : []
    )
  }
}

/** Why some worker couldn't have the copies the others had, so no result can be called the best. */
export function missingCopies(workers: readonly Pick<StoredRaceWorker, 'reason'>[]): string | null {
  return workers.map(({ reason }) => reason).find(lacksCopies) ?? null
}

/**
 * Picks at most one result to apply. A result that is worse than the start anywhere, or one of
 * several nothing decides between, is a person's choice, and so is any of an incomplete race.
 */
export function judgeRace(
  start: RaceStart,
  startMeasured: RaceMeasurement,
  workers: readonly StoredRaceWorker[],
  filesOf: (seq: number) => ResultCheckpoint['files']
): RaceReport {
  const { rules, start: from, results } = resultsOf(start, startMeasured, workers, filesOf)
  const { report, selection } = compareResults(
    rules,
    [from, ...results.map(({ candidate }) => candidate)],
    { chosenId: null, incumbentId: from.id }
  )
  if (report.status !== 'compared') {
    throw new Error(`the results of a race could not be compared: ${report.reason}`)
  }
  const rows = new Map(report.rows.map((row) => [row.id, row]))
  const usable = results.filter(({ candidate }) => rows.get(candidate.id)?.selectable)
  const isStartUsable = rows.get(from.id)?.selectable ?? false
  const relationsOf = ({ candidate }: (typeof results)[number]) =>
    new Set(raceDelta(rules.comparison, from, candidate).map(({ relation }) => relation))
  const isBetter = (result: (typeof results)[number]): boolean =>
    // anything that meets what the start fails is better than it
    !isStartUsable || relationsOf(result).has('better')

  const picked =
    selection.kind === 'selected'
      ? (results.find(({ candidate }) => candidate.id === selection.id) ?? null)
      : null
  const isIncomplete = missingCopies(workers) !== null
  const isOrdered = rules.order.length > 0
  const kind = ((): RaceReport['kind'] => {
    if (!usable.some(isBetter) || selection.kind === 'none') {
      return 'kept'
    }
    if (selection.kind === 'ask') {
      return 'choose'
    }
    if (!picked) {
      return 'kept'
    }
    if (isIncomplete) {
      return 'choose'
    }
    const isClear = isOrdered || (isBetter(picked) && !relationsOf(picked).has('worse'))
    return isClear ? 'selected' : 'choose'
  })()
  const offered = usable.filter(({ candidate, seq }) => {
    const standing = rows.get(candidate.id)?.standing
    return seq === picked?.seq || standing === 'frontier' || standing === 'inconclusive'
  })
  return {
    kind,
    reason: selection.reason,
    picked: kind === 'kept' || isIncomplete ? null : (picked?.seq ?? null),
    offered: offered.map(({ seq }) => seq),
    standings: Object.fromEntries(
      [{ seq: start.checkpoint, candidate: from }, ...results].flatMap(({ seq, candidate }) => {
        const row = rows.get(candidate.id)
        return row ? [[seq, { standing: row.standing, selectable: row.selectable }]] : []
      })
    )
  }
}

const COMPARED: ReadonlySet<RaceWorkerState> = new Set(['checked', 'unchanged'])

/** Why no result was taken. A better one that can't be written is not the same as none. */
function keptReason(
  start: RaceStart,
  measured: RaceMeasurement,
  workers: readonly StoredRaceWorker[]
): string {
  if (judgeRace(start, measured, workers, () => 'kept').kind !== 'kept') {
    return RACE_REASONS['better-not-writable']
  }
  if (!workers.some(({ state }) => COMPARED.has(state))) {
    return RACE_REASONS['nothing-checked']
  }
  return workers.some(({ state }) => state === 'unverified')
    ? RACE_REASONS['some-unchecked']
    : RACE_REASONS['nothing-better']
}

/** Nothing beat the start yet, and a result that ran out of time still could. */
export function mayBeCheckedLater(
  { kind }: Pick<RaceReport, 'kind'>,
  workers: readonly Pick<StoredRaceWorker, 'state'>[]
): boolean {
  return kind === 'kept' && workers.some(({ state }) => state === 'submitted')
}

/** What a race comes to once it starts and checks nothing more. */
export function raceEnd(
  { purpose }: Pick<StoredRace, 'purpose'>,
  start: RaceStart,
  startMeasured: RaceMeasurement,
  workers: readonly StoredRaceWorker[],
  report: RaceReport
): { state: RaceState; patch: RacePatch } {
  const { picked: selected } = report
  const missing = missingCopies(workers)
  if (missing !== null && workers.every(({ ran, reason }) => ran === null || lacksCopies(reason))) {
    return { state: 'failed', patch: { reason: missing, report } }
  }
  if (workers.every(({ ran }) => ran === null)) {
    const isPaused = workers.some(({ reason }) => reason === RACE_WORKER_REASONS['loop-paused'])
    return {
      state: isPaused ? 'cancelled' : 'failed',
      patch: { reason: RACE_REASONS[isPaused ? 'loop-paused' : 'none-started'], report }
    }
  }
  if (mayBeCheckedLater(report, workers)) {
    return { state: 'interrupted', patch: { reason: RACE_REASONS['out-of-time'] } }
  }
  if (purpose === 'compare') {
    return { state: 'compared', patch: { reason: missing, report, selected } }
  }
  switch (report.kind) {
    case 'kept':
      return {
        state: 'kept',
        patch: { reason: missing ?? keptReason(start, startMeasured, workers), report }
      }
    case 'choose':
      return {
        state: 'needs-choice',
        patch: { reason: missing ?? RACE_REASONS['needs-person'], report, selected }
      }
    case 'selected':
      return { state: 'selected', patch: { report, selected } }
  }
}

/** What an ended race bought, worked out from what it stored. */
export function gainOf(
  race: StoredRace,
  workers: readonly StoredRaceWorker[],
  /** The applied result; null for the one that came out best. */
  applied: number | null,
  spent: { usd: number | null; elapsedMs: number }
): RaceGain | null {
  if (!race.start || !race.startMeasured || !race.report) {
    return null
  }
  const { standings, picked } = race.report
  const best = applied ?? picked
  const { rules, start, results } = resultsOf(race.start, race.startMeasured, workers, () => 'kept')
  return raceGain({
    comparison: rules.comparison,
    start,
    results: results.map(({ lane, seq, candidate }) => ({
      lane,
      candidate,
      selectable: standings[seq]?.selectable ?? false
    })),
    unchangedLanes: workers.flatMap(({ state, lane }) => (state === 'unchanged' ? [lane] : [])),
    best: results.find(({ seq }) => seq === best)?.candidate ?? null,
    spentUsd: spent.usd,
    elapsedMs: spent.elapsedMs
  })
}

type EndedRace = { race: StoredRace; workers: readonly StoredRaceWorker[]; spentUsd: number | null }

function matchedRace({ race, workers, spentUsd }: EndedRace): {
  rules: ResultRules
  matched: MatchedRace
} | null {
  const { start, startMeasured, report, config } = race
  if (!start || !startMeasured || !report) {
    return null
  }
  const { rules, start: from, results } = resultsOf(start, startMeasured, workers, () => 'kept')
  const chosen = {
    kept: from,
    choose: null,
    selected: results.find(({ seq }) => seq === report.picked)?.candidate ?? null
  }[report.kind]
  return {
    rules,
    matched: {
      startContents: contentsKey(start.contents),
      objectiveRevision: start.objective.revision,
      environment: start.environment,
      config,
      spentUsd,
      best: missingCopies(workers) === null ? chosen : null
    }
  }
}

/** Whether more or fewer waves did better, for two ended races from one start; null for any others. */
export function raceModesOf(first: EndedRace, second: EndedRace): RaceModeVerdict | null {
  const [a, b] = [matchedRace(first), matchedRace(second)]
  if (!a || !b) {
    return null
  }
  return first.race.config.waves < second.race.config.waves
    ? compareRaceModes(a.rules.comparison, a.matched, b.matched)
    : compareRaceModes(a.rules.comparison, b.matched, a.matched)
}
