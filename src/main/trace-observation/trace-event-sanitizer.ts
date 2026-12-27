import { createHmac } from 'node:crypto'
import type {
  Known,
  TrajectoryAttemptReference,
  TrajectoryBody,
  TrajectoryContext,
  TrajectoryEvent,
  TrajectoryModel,
  TrajectoryOrigin,
  TrajectoryRecovery,
  TrajectoryReference,
  TrajectoryUnknown
} from '../../packages/plugin-sdk/trajectory'
import { isTrajectoryUnknown } from '../../packages/plugin-sdk/trajectory'
import {
  isPublicAgent,
  isPublicCheckName,
  isPublicCurrency,
  isPublicModelId,
  isPublicProvider,
  isPublicReason,
  isPublicToolName,
  isPublicVersion
} from './trace-public-vocabulary'

// Larger than any real count, and too short to carry an identifier such as a card number.
const MAX_COUNT = 1e12
const MAX_COST_DIGITS = 13

/** The only names a producer gets for its scope. They end with the collection. */
export type TraceScopeHandles = { project: string; host: string; session: string }

export function traceScopeHandles(
  key: Buffer,
  hostId: string,
  place: { project: string; sessionId: string }
): TraceScopeHandles {
  return {
    project: traceFingerprint(key, place.project),
    host: traceFingerprint(key, hostId),
    session: traceFingerprint(key, place.sessionId)
  }
}

export async function traceHandles(
  key: Buffer,
  hostId: () => Promise<string>,
  place: { project: string; sessionId: string }
): Promise<TraceScopeHandles> {
  return traceScopeHandles(key, await hostId(), place)
}

export function traceFingerprint(key: Buffer, value: string): string {
  return `fp:${createHmac('sha256', key).update(value).digest('hex').slice(0, 32)}`
}

/**
 * Rebuilds a valid event from allowed facts. Numbers, times and closed vocabularies pass. Every other
 * string becomes a fingerprint keyed to one collection, so equal inputs still compare as equal there
 * and nowhere else. A field added to the contract is absent here until someone allows it.
 */
export function createTraceSanitizer(key: Buffer, handles: TraceScopeHandles) {
  const fingerprint = (value: string): string => traceFingerprint(key, value)
  const own = (value: string, handle: string): string =>
    value === handle ? handle : fingerprint(value)
  const reason = (value: string): string =>
    isPublicReason(value) ? value : `other_${fingerprint(value).slice(3, 19)}`
  const unknown = (value: TrajectoryUnknown): TrajectoryUnknown => ({
    unknown: reason(value.unknown)
  })
  const known = <T, U>(value: Known<T>, map: (known: T) => U): Known<U> =>
    isTrajectoryUnknown(value) ? unknown(value) : map(value)
  const id = (value: Known<string>): Known<string> => known(value, fingerprint)
  const nullableId = (value: Known<string | null>): Known<string | null> =>
    known(value, (text) => (text === null ? null : fingerprint(text)))
  const named = (value: Known<string>, isPublic: (name: string) => boolean): Known<string> =>
    known(value, (text) => (isPublic(text) ? text : fingerprint(text)))
  const count = (value: Known<number>): Known<number> =>
    typeof value === 'number' && value > MAX_COUNT
      ? { unknown: 'redacted' }
      : known(value, (number) => number)
  const same = <T>(value: Known<T>): Known<T> => known(value, (item) => item)

  const reference = (value: TrajectoryReference): TrajectoryReference => ({
    id: fingerprint(value.id),
    // An unkeyed digest of a short secret can be guessed.
    digest: value.digest && createHmac('sha256', key).update(value.digest).digest('hex')
  })
  const nullableReference = (
    value: Known<TrajectoryReference | null>
  ): Known<TrajectoryReference | null> => known(value, (item) => item && reference(item))
  const attempt = (value: TrajectoryAttemptReference): TrajectoryAttemptReference => ({
    host: own(value.host, handles.host),
    session: own(value.session, handles.session),
    run: fingerprint(value.run),
    attempt: fingerprint(value.attempt)
  })
  const model = (value: Known<TrajectoryModel>): Known<TrajectoryModel> =>
    known(value, (item) => ({
      provider: named(item.provider, isPublicProvider),
      id: isPublicModelId(item.id) ? item.id : fingerprint(item.id)
    }))
  const origin = (value: TrajectoryOrigin): TrajectoryOrigin =>
    'parent' in value
      ? { kind: value.kind, parent: attempt(value.parent), at: id(value.at) }
      : { kind: value.kind }

  const recovery = (value: TrajectoryRecovery): TrajectoryRecovery => ({
    version: value.version,
    ...(value.operation === undefined ? {} : { operation: fingerprint(value.operation) }),
    ...(value.owner && {
      owner: {
        task: fingerprint(value.owner.task),
        holder: nullableId(value.owner.holder),
        generation: count(value.owner.generation)
      }
    }),
    ...(value.checkpoint && { checkpoint: reference(value.checkpoint) }),
    ...(value.signal && {
      signal: { id: fingerprint(value.signal.id), kind: fingerprint(value.signal.kind) }
    }),
    ...(value.interruption && {
      interruption: {
        cause: reason(value.interruption.cause),
        effect: same(value.interruption.effect)
      }
    }),
    ...(value.reconciliation && {
      reconciliation: {
        supersedes: value.reconciliation.supersedes.map(fingerprint),
        receipt: nullableReference(value.reconciliation.receipt)
      }
    }),
    ...(value.replay && { replay: { of: id(value.replay.of) } })
  })

  const context = ({ version, request, result }: TrajectoryContext): TrajectoryContext => ({
    version,
    ...(request && {
      request: {
        segments: request.segments.map(({ part, loose, characters, ...segment }) => ({
          part,
          fingerprint: fingerprint(segment.fingerprint),
          ...(loose === undefined ? {} : { loose: fingerprint(loose) }),
          characters: count(characters)
        })),
        messages: count(request.messages),
        shared: known(request.shared, (shared) => ({
          with: fingerprint(shared.with),
          messages: count(shared.messages),
          characters: count(shared.characters)
        })),
        evicted: request.evicted.map(fingerprint)
      }
    }),
    ...(result && {
      result: {
        kind: result.kind,
        output: id(result.output),
        source: id(result.source),
        revision: id(result.revision),
        characters: count(result.characters)
      }
    })
  })

  function body(event: TrajectoryEvent): TrajectoryBody {
    switch (event.type) {
      case 'launch':
        return {
          type: event.type,
          agent: isPublicAgent(event.agent) ? event.agent : fingerprint(event.agent),
          model: model(event.model),
          origin: origin(event.origin)
        }
      case 'usage':
        return {
          type: event.type,
          inference: fingerprint(event.inference),
          model: model(event.model),
          retryOf: nullableId(event.retryOf),
          charge: same(event.charge),
          tokens: {
            input: count(event.tokens.input),
            output: count(event.tokens.output),
            cacheRead: count(event.tokens.cacheRead),
            cacheWrite: count(event.tokens.cacheWrite),
            reasoning: count(event.tokens.reasoning)
          },
          cost: isTrajectoryUnknown(event.cost)
            ? unknown(event.cost)
            : isPublicCurrency(event.cost.currency) && event.cost.micros.length <= MAX_COST_DIGITS
              ? {
                  currency: event.cost.currency,
                  micros: event.cost.micros,
                  quality: event.cost.quality
                }
              : { unknown: 'redacted' }
        }
      case 'tool': {
        const tool = {
          type: event.type,
          call: fingerprint(event.call),
          name: named(event.name, isPublicToolName)
        }
        return event.phase === 'started'
          ? { ...tool, phase: event.phase, retryOf: nullableId(event.retryOf) }
          : {
              ...tool,
              phase: event.phase,
              outcome: same(event.outcome),
              durationMs: count(event.durationMs)
            }
      }
      case 'child': {
        const child = { type: event.type, child: known(event.child, attempt) }
        return event.phase === 'started'
          ? { ...child, phase: event.phase }
          : { ...child, phase: event.phase, outcome: same(event.outcome) }
      }
      case 'task':
        return { type: event.type, phase: event.phase, task: fingerprint(event.task) }
      case 'edit':
        return {
          type: event.type,
          file: id(event.file),
          change: same(event.change),
          addedLines: count(event.addedLines),
          removedLines: count(event.removedLines)
        }
      case 'check':
        return {
          type: event.type,
          check: isPublicCheckName(event.check) ? event.check : fingerprint(event.check),
          status: event.status,
          evidence: event.evidence.map(reference)
        }
      case 'compaction':
        return {
          type: event.type,
          trigger: same(event.trigger),
          tokensBefore: count(event.tokensBefore),
          tokensAfter: count(event.tokensAfter),
          outcome: same(event.outcome)
        }
      case 'intervention':
        return { type: event.type, action: event.action }
      case 'settlement':
        return { type: event.type, target: event.target, outcome: same(event.outcome) }
    }
  }

  return (event: TrajectoryEvent): TrajectoryEvent => ({
    version: event.version,
    id: fingerprint(event.id),
    revision: event.revision,
    source: {
      id: fingerprint(event.source.id),
      epoch: fingerprint(event.source.epoch),
      sequence: count(event.source.sequence)
    },
    // Rewritten, because the contract allows nine digits after the second.
    observedAt: known(event.observedAt, (time) => new Date(time).toISOString()),
    scope: {
      ...handles,
      objectiveRevision: nullableId(event.scope.objectiveRevision),
      run: fingerprint(event.scope.run),
      attempt: fingerprint(event.scope.attempt),
      branch: nullableId(event.scope.branch),
      turn: nullableId(event.scope.turn)
    },
    actor: { kind: event.actor.kind, id: nullableId(event.actor.id) },
    span: fingerprint(event.span),
    parentSpan: nullableId(event.parentSpan),
    provenance: {
      producer: isPublicAgent(event.provenance.producer)
        ? event.provenance.producer
        : fingerprint(event.provenance.producer),
      producerVersion: named(event.provenance.producerVersion, isPublicVersion),
      basis: event.provenance.basis
    },
    snapshot: nullableReference(event.snapshot),
    coverage: {
      status: event.coverage.status,
      missing: event.coverage.missing.map(reason)
    },
    ...(event.recovery && { recovery: known(event.recovery, recovery) }),
    ...(event.context && { context: known(event.context, context) }),
    ...body(event)
  })
}
