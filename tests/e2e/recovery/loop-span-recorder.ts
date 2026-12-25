import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** The sanitized exports, with the step manifest that says which functions the step names stand for. */
export const INTERRUPTED_LOOP = join(
  import.meta.dirname,
  '../../../plugins/code-intelligence/src/fixtures/interrupted-loop'
)

/** Runs the work of one step. A test that records nothing passes it straight through. */
export type RecordSpan = <T>(step: string, work: () => Promise<T>) => Promise<T>

export const recordNothing: RecordSpan = (_step, work) => work()

type Span = {
  sequence: number
  step: string
  spanId: string
  parentSpanId?: string
  repeats?: string
  startedAt: number
  endedAt?: number
  failed: boolean
}

const hex = (text: string, length: number): string =>
  createHash('sha256').update(text).digest('hex').slice(0, length)

const attributes = (values: Record<string, string | number>) =>
  Object.entries(values).map(([key, value]) => ({
    key,
    value:
      typeof value === 'string'
        ? { stringValue: value }
        : Number.isInteger(value)
          ? { intValue: String(value) }
          : { doubleValue: value }
  }))

/** Records the steps of one Loop iteration. Nothing it writes names a prompt, a path or a person. */
export class LoopSpanRecorder {
  private readonly spans: Span[] = []
  private readonly enclosing = new AsyncLocalStorage<string>()
  private readonly latest = new Map<string, string>()
  /** Counts starts and ends instead of time, so that two runs write the same export. */
  private ticks = 0

  constructor(
    private readonly run: string,
    private readonly operation: string
  ) {}

  readonly record: RecordSpan = async (step, work) => {
    const sequence = this.spans.length + 1
    const spanId = hex(`${this.run} ${sequence}`, 16)
    const span: Span = {
      sequence,
      step,
      spanId,
      parentSpanId: this.enclosing.getStore(),
      repeats: this.latest.get(step),
      startedAt: ++this.ticks,
      failed: false
    }
    this.spans.push(span)
    this.latest.set(step, spanId)
    try {
      return await this.enclosing.run(spanId, work)
    } catch (error) {
      span.failed = true
      throw error
    } finally {
      span.endedAt = ++this.ticks
    }
  }

  /** The run as OTLP/JSON. Spans of a withheld step are left out, as if sampling had dropped them. */
  export(build: string, withheld: readonly string[] = []) {
    const traceId = hex(this.run, 32)
    const kept = this.spans.filter(({ step }) => !withheld.includes(step))
    const manifest = readFileSync(join(INTERRUPTED_LOOP, 'steps.json'))
    return {
      resourceSpans: [
        {
          resource: {
            attributes: attributes({
              'service.name': 'loop-recovery',
              'deployment.environment.name': 'ci',
              'quirky.run.id': this.run,
              'quirky.build.digest': build,
              'quirky.observation.version': 1,
              'quirky.steps.digest': createHash('sha256').update(manifest).digest('hex'),
              'quirky.sampling.ratio': kept.length / this.spans.length,
              'quirky.coverage.expected': this.spans.length
            })
          },
          scopeSpans: [
            {
              spans: kept.map((span) => ({
                traceId,
                spanId: span.spanId,
                ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
                ...(span.repeats ? { links: [{ traceId, spanId: span.repeats }] } : {}),
                startTimeUnixNano: `${span.startedAt}000000`,
                ...(span.endedAt ? { endTimeUnixNano: `${span.endedAt}000000` } : {}),
                attributes: attributes({
                  'quirky.sequence': span.sequence,
                  'quirky.operation.id': this.operation,
                  'quirky.step.id': span.step
                }),
                status: { code: span.failed ? 2 : 1 }
              }))
            }
          ]
        }
      ]
    }
  }
}
