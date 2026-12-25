import { z } from 'zod'
import type { JsonValue } from '../evidence/canonical-digest'
import {
  configurationDigest,
  decisionReason,
  type DecisionReason
} from '../evidence/evidence-records'
import type { CallFault } from '../experiments/scripted-trials.fixture'
import type { LaunchReply } from '../experiments/trial-ports'
import type { DeliveredDraft } from './attempt-events'
import type { DevelopmentScore } from './search-score'
import type {
  DraftRequest,
  ScoreRequest,
  SearchPorts,
  SearchProgress,
  SearchRequest,
  SearchService
} from './search-ports'
import {
  artifact,
  candidateFor,
  inputsFor,
  objectiveWith,
  PROTECTED,
  scoreFor,
  type Artifact,
  type Result
} from './search-scenario.fixture'

type Script<Output> = {
  durationMs?: number
  /** Null is unknown. */
  costMicros?: number | null
  /** True when no better reading of the cost will come. */
  isUsageFinal?: boolean
  output?: Output | null
}

type Work<Request, Output> = {
  reference: string
  request: Request
  given: JsonValue
  startedAt: number
  endsAt: number
  isStopped: boolean
  script: Script<Output>
}

const hangs = <T>(): Promise<T> => new Promise(() => {})

/** Shared by both services, so a test can count every call and move one clock. */
class ScriptedWorld {
  now = 1_000_000
  calls = 0
  /** Asked before every call, with its name and place in line. */
  faultOf: (call: string, index: number) => CallFault | null = () => null

  async call<T>(name: string, work: () => T): Promise<T> {
    this.calls += 1
    const fault = this.faultOf(name, this.calls)
    if (fault === 'hang-before') {
      return hangs()
    }
    if (fault === 'lose-request') {
      throw new Error('request_lost')
    }
    const answer = work()
    if (fault === 'hang-after') {
      return hangs()
    }
    if (fault === 'lose-answer') {
      throw new Error('answer_lost')
    }
    return answer
  }
}

/** Keeps its receipts, as a real service has to. */
export class ScriptedService<Request extends SearchRequest, Output> implements SearchService<
  Request,
  Output
> {
  nature: DevelopmentScore['nature'] = 'simulated'
  enforcesLimits = true
  /** Stops are accepted, but the work goes on. */
  ignoresStops = false
  isUnavailable = false
  refusalOf: (request: Request) => DecisionReason | null = () => null
  /** Every start request that arrived, repeats included. */
  readonly starts: string[] = []
  readonly stops: string[] = []
  readonly runs = new Map<string, Work<Request, Output>>()
  private readonly receipts = new Map<string, LaunchReply>()

  constructor(
    private readonly world: ScriptedWorld,
    private readonly name: Request['kind'],
    public scriptOf: (request: Request, given: JsonValue, index: number) => Script<Output>
  ) {}

  private workOf(reference: string): Work<Request, Output> {
    const work = [...this.runs.values()].find((entry) => entry.reference === reference)
    if (!work) {
      throw new Error('work_unknown')
    }
    return work
  }

  private progressOf(work: Work<Request, Output>): SearchProgress<Output> {
    const { startedAt, endsAt, isStopped, script } = work
    const { costMicros = this.name === 'draft' ? 80 : 40, output = null } = script
    const cost = costMicros === null ? null : { currency: 'USD', micros: costMicros }
    if (!isStopped && this.world.now < endsAt) {
      return { status: 'running', startedAt, cost }
    }
    return {
      status: 'ended',
      cost,
      quality: costMicros === null ? 'unavailable' : 'reported',
      activeMs: Math.min(this.world.now, endsAt) - startedAt,
      isFinal: script.isUsageFinal ?? false,
      output: isStopped ? null : output
    }
  }

  working(): number {
    return [...this.runs.values()].filter((work) => this.progressOf(work).status === 'running')
      .length
  }

  /** What a request does whenever it arrives, however late. */
  deliver(request: Request, given: JsonValue): LaunchReply {
    this.starts.push(request.operationId)
    const saved = this.receipts.get(request.operationId)
    if (saved) {
      return saved
    }
    if (this.isUnavailable) {
      return {
        status: 'not-started',
        reason: decisionReason('service_unavailable'),
        isUnavailable: true
      }
    }
    const refusal =
      this.world.now > request.expiresAt
        ? decisionReason('approval_expired')
        : this.refusalOf(request)
    const reply: LaunchReply = refusal
      ? { status: 'not-started', reason: refusal, isUnavailable: false }
      : { status: 'started', reference: `${this.name}-session-${this.runs.size + 1}` }
    this.receipts.set(request.operationId, reply)
    if (reply.status === 'started') {
      const script = this.scriptOf(request, given, this.runs.size)
      this.runs.set(request.operationId, {
        reference: reply.reference,
        request,
        given,
        startedAt: this.world.now,
        endsAt: this.world.now + (script.durationMs ?? 50),
        isStopped: false,
        script
      })
    }
    return reply
  }

  isAvailable(): Promise<boolean> {
    return this.world.call(`${this.name}:available`, () => !this.isUnavailable)
  }

  start(request: Request, given: JsonValue): Promise<LaunchReply> {
    return this.world.call(`${this.name}:start`, () => this.deliver(request, given))
  }

  find(operationId: string): Promise<LaunchReply | { status: 'missing' }> {
    return this.world.call(
      `${this.name}:find`,
      () => this.receipts.get(operationId) ?? { status: 'missing' }
    )
  }

  observe(reference: string): Promise<SearchProgress<Output>> {
    return this.world.call(`${this.name}:observe`, () => this.progressOf(this.workOf(reference)))
  }

  stop(operationId: string, reference: string): Promise<{ ended: boolean }> {
    return this.world.call(`${this.name}:stop`, () => {
      this.stops.push(operationId)
      const work = this.workOf(reference)
      if (!this.ignoresStops && !work.isStopped && this.world.now < work.endsAt) {
        work.isStopped = true
        work.endsAt = this.world.now
      }
      return { ended: !this.ignoresStops }
    })
  }
}

const promptOf = (content: JsonValue): string =>
  z.object({ stages: z.tuple([z.object({ prompt: z.string() })]) }).parse(content).stages[0].prompt

export const deliver = (attemptId: string, content: Artifact): DeliveredDraft => ({
  draft: candidateFor(content, `draft-${attemptId}`),
  artifact: content,
  protectedInputs: PROTECTED
})

/** Nothing a script reports was measured. */
export function simulated(score: DevelopmentScore): DevelopmentScore {
  const evidence = score.evidence.map((entry) => ({ ...entry, nature: 'simulated' as const }))
  return { ...score, nature: 'simulated', evidence }
}

export const scoreOf = ({ attemptId, candidate }: ScoreRequest, result: Result): DevelopmentScore =>
  simulated(scoreFor(attemptId, configurationDigest(candidate.configuration), result))

/** Draft 1 has the prompt "draft 1", and is as good as the first of `results` says. */
export class ScriptedSearch extends ScriptedWorld implements SearchPorts {
  digestArtifact = inputsFor(objectiveWith()).digestArtifact
  readonly worker: ScriptedService<DraftRequest, DeliveredDraft>
  readonly scorer: ScriptedService<ScoreRequest, { score: JsonValue }>

  constructor(results: readonly Result[]) {
    super()
    this.worker = new ScriptedService<DraftRequest, DeliveredDraft>(
      this,
      'draft',
      ({ brief }, _given, index) => ({
        output: deliver(brief.attemptId, artifact(`draft ${index + 1}`))
      })
    )
    this.scorer = new ScriptedService<ScoreRequest, { score: JsonValue }>(
      this,
      'score',
      (request, given) => ({
        output: {
          score: scoreOf(request, results[Number(promptOf(given).split(' ')[1]) - 1])
        }
      })
    )
  }

  working(): number {
    return this.worker.working() + this.scorer.working()
  }
}
