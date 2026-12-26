import { hasUnknownGoal } from '../../shared/fork-loops/adaptive-loop-view'
import { LOOPS_CHANNELS } from '../../shared/fork-loops/api'
import {
  LOOP_CHECKPOINT_CHANNELS,
  type LoopCheckpointResults
} from '../../shared/fork-loops/loop-checkpoint-api'
import {
  LOOP_RACE_REPORT_LIMIT,
  type LoopAnswerRaceParams
} from '../../shared/fork-loops/loop-race-api'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { CommandHandler, HandlerContext } from '../dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime/types'
import { loopAgentRaceRequests } from './loop-agent-race-requests'
import { formatLoopRaces, formatRaceChange, formatRaceStart } from './race-format'
import { pathsOnlyTheLoopChanged } from './restore-paths'

type RaceAnswer = LoopAnswerRaceParams['answer']

const SIMPLE_ANSWERS = [
  { flag: 'keep', kind: 'keep-current' },
  { flag: 'stop', kind: 'cancel' },
  { flag: 'check-saved', kind: 'check-saved' }
] as const

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

/** Reads the answer before the host is asked anything, so a wrong one costs nothing. */
function readAnswer({ client, flags }: HandlerContext): (loopId: string) => Promise<RaceAnswer> {
  const checkpoint = getOptionalPositiveIntegerFlag(flags, 'apply')
  const token = getOptionalStringFlag(flags, 'token')
  const named = getRepeatedStringFlag(flags, 'path')
  const owned = flags.get('owned') === true
  const [simple, another] = SIMPLE_ANSWERS.filter(({ flag }) => flags.get(flag) === true)
  if (another || (simple !== undefined) === (checkpoint !== undefined)) {
    throw invalid('Pass one of --apply <checkpoint>, --keep, --stop or --check-saved')
  }
  if (checkpoint === undefined) {
    if (token !== undefined || named.length > 0 || owned) {
      throw invalid('--token, --path and --owned need --apply <checkpoint>')
    }
    return async () => ({ kind: simple.kind })
  }
  if (token === undefined) {
    throw invalid(
      '--apply needs --token <token>; `quirky loop restore <loopId> <checkpoint>` shows the changes and prints it'
    )
  }
  if (owned === named.length > 0) {
    throw invalid('--apply needs either --path <file> or --owned')
  }
  return async (loopId) => {
    if (!owned) {
      return { kind: 'apply', checkpoint, token, paths: named }
    }
    const preview = await client.call<LoopCheckpointResults['preview']>(
      LOOP_CHECKPOINT_CHANNELS.preview,
      { loopId, checkpoint }
    )
    return { kind: 'apply', checkpoint, token, paths: pathsOnlyTheLoopChanged(preview.result) }
  }
}

export const LOOP_RACE_HANDLERS: Record<string, CommandHandler> = {
  'loop race': async (context) => {
    const { client, flags, json } = context
    const loopId = getRequiredStringFlag(flags, 'loop-id')
    const compareWith = getOptionalStringFlag(flags, 'compare')
    const waves = getOptionalPositiveIntegerFlag(flags, 'waves')
    if ((compareWith === undefined) !== (waves === undefined)) {
      throw invalid('--compare <raceId> and --waves <n> go together')
    }
    const loop = (await client.call<LoopSnapshot>(LOOPS_CHANNELS.get, { loopId })).result
    const { revisions } = loop
    if (!revisions) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        "The running Quirky runtime can't race approaches. Update Quirky on the host."
      )
    }
    const response = await loopAgentRaceRequests(context).startRace({
      loopId,
      expectedRevision: revisions,
      ...(compareWith === undefined
        ? { purpose: 'apply' as const }
        : { purpose: 'compare' as const, compareWith, waves })
    })
    printResult(response, json, (race) => formatRaceStart(race, loop))
  },
  'loop races': async (context) => {
    const { client, flags, json } = context
    const loopId = getRequiredStringFlag(flags, 'loop-id')
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    if (limit !== undefined && limit > LOOP_RACE_REPORT_LIMIT) {
      throw invalid(`--limit must be at most ${LOOP_RACE_REPORT_LIMIT}`)
    }
    const response = await loopAgentRaceRequests(context).races(
      loopId,
      limit === undefined ? undefined : { limit }
    )
    const loop =
      json || response.result.length === 0
        ? undefined
        : (await client.call<LoopSnapshot>(LOOPS_CHANNELS.get, { loopId })).result
    const goal = loop && !hasUnknownGoal(loop) ? loop.config.adaptive : undefined
    printResult(response, json, (races) => formatLoopRaces(races, goal))
  },
  'loop race-answer': async (context) => {
    const { flags, json } = context
    const loopId = getRequiredStringFlag(flags, 'loop-id')
    const raceId = getRequiredStringFlag(flags, 'race-id')
    const answerFor = readAnswer(context)
    const requests = loopAgentRaceRequests(context)
    const races = await requests.races(loopId, { limit: LOOP_RACE_REPORT_LIMIT })
    const race = races.result.find(({ id }) => id === raceId)
    if (!race) {
      throw invalid(
        `This loop has no recent race ${raceId}. See them with: quirky loop races ${loopId}`
      )
    }
    const answer = await answerFor(loopId)
    const response = await requests.answerRace({ loopId, raceId, revision: race.revision, answer })
    printResult(response, json, formatRaceChange)
    // a refused application answers normally, so a script needs the exit code to tell it apart
    if (answer.kind === 'apply' && response.result.state !== 'applied') {
      process.exitCode = 1
    }
  }
}
