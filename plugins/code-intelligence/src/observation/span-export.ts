import { isTrajectoryIdentifier } from '@quirky/plugin-sdk/trajectory'
import { digestOf } from '../content-digest'
import { allowedAttributes, isRecord, type AllowedAttributes } from './export-attributes'
import {
  OBSERVATION_LIMITS,
  OBSERVATION_VERSION,
  type ObservationLimits,
  type ObservedSpan,
  type RefusedReason
} from './observation-contract'
import { identityOf, readSpan, type SpanOrigin } from './recorded-span'
import { bindingDigest, observedName, type RunBinding } from './run-binding'

export type RefusedSpan = { id: string; reason: RefusedReason }

/** What one program instance says about itself. Null is what it didn't say. */
export type DeclaredStream = { id: string; expected: number | null; sampling: number | null }

export type ReadExport = {
  observed: ObservedSpan[]
  refused: RefusedSpan[]
  streams: DeclaredStream[]
  foreign: number
  dropped: number
  omitted: number
}

export type ExportRefusal = 'oversized_export' | 'nested_export' | 'malformed_export'

const RESOURCE_ATTRIBUTES = new Set([
  'service.name',
  'service.instance.id',
  'deployment.environment.name',
  'quirky.observation.version',
  'quirky.run.id',
  'quirky.build.digest',
  'quirky.member.key',
  'quirky.sampling.ratio',
  'quirky.coverage.expected',
  'quirky.steps.digest'
])

const OPENING = new Set(['[', '{'])
const CLOSING = new Set([']', '}'])

/** Read from the text, so a hostile export is refused before anything is built from it. */
function isTooDeep(text: string): boolean {
  let depth = 0
  let quoted = false
  for (let at = 0; at < text.length; at += 1) {
    const character = text[at]!
    if (quoted) {
      at += character === '\\' ? 1 : 0
      quoted = character !== '"'
    } else if (character === '"') {
      quoted = true
    } else if (OPENING.has(character)) {
      depth += 1
      if (depth > OBSERVATION_LIMITS.exportDepth) {
        return true
      }
    } else if (CLOSING.has(character)) {
      depth -= 1
    }
  }
  return false
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    // The message of this error quotes the export.
    return null
  }
}

const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [])

function spansOf(resource: Record<string, unknown>): unknown[] {
  return listOf(resource.scopeSpans).flatMap((scope) =>
    isRecord(scope) ? listOf(scope.spans) : []
  )
}

/** These attributes keep their names in every version, so another run is refused in all of them. */
function isApprovedRun({ values }: AllowedAttributes, binding: RunBinding): boolean {
  return (
    values.get('service.name') === binding.source &&
    values.get('deployment.environment.name') === binding.environment &&
    values.get('quirky.run.id') === binding.run &&
    values.get('quirky.build.digest') === binding.build.digest &&
    (values.get('quirky.member.key') ?? null) === binding.member
  )
}

type ReadStream = DeclaredStream & Pick<SpanOrigin, 'manifest'>

function streamOf({ values }: AllowedAttributes, projectKey: string): ReadStream | null {
  const instance = values.get('service.instance.id') ?? 'only'
  const expected = values.get('quirky.coverage.expected') ?? null
  const sampling = values.get('quirky.sampling.ratio') ?? null
  const manifest = values.get('quirky.steps.digest') ?? null
  if (
    !isTrajectoryIdentifier(instance) ||
    (expected !== null &&
      (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 0)) ||
    (sampling !== null && (typeof sampling !== 'number' || sampling <= 0 || sampling > 1)) ||
    (manifest !== null && !/^[0-9a-f]{64}$/.test(String(manifest)))
  ) {
    return null
  }
  return {
    id: observedName(projectKey, 'stream', instance),
    expected,
    sampling,
    manifest: manifest === null ? null : observedName(projectKey, 'step_manifest', String(manifest))
  }
}

/** Takes what the format allows out of one export. Nothing in it is run, unpacked or fetched. */
export function readSpanExport(
  text: string,
  projectKey: string,
  binding: RunBinding,
  limits: ObservationLimits = OBSERVATION_LIMITS
): ReadExport | ExportRefusal {
  if (Buffer.byteLength(text) > limits.exportBytes) {
    return 'oversized_export'
  }
  if (isTooDeep(text)) {
    return 'nested_export'
  }
  const root = parsed(text)
  if (!isRecord(root) || !Array.isArray(root.resourceSpans)) {
    return 'malformed_export'
  }
  const read: ReadExport = {
    observed: [],
    refused: [],
    streams: [],
    foreign: 0,
    dropped: 0,
    omitted: 0
  }
  const run = bindingDigest(projectKey, binding)
  let room = limits.exportSpans
  for (const resourceSpans of root.resourceSpans) {
    if (!isRecord(resourceSpans)) {
      return 'malformed_export'
    }
    const { resource } = resourceSpans
    const found = spansOf(resourceSpans)
    const attributes = allowedAttributes(
      isRecord(resource) ? resource.attributes : undefined,
      RESOURCE_ATTRIBUTES
    )
    if (!attributes || !isApprovedRun(attributes, binding)) {
      read.foreign += found.length
      continue
    }
    const spans = found.slice(0, room)
    room -= spans.length
    read.dropped += found.length - spans.length
    read.omitted += attributes.omitted
    const supported = attributes.values.get('quirky.observation.version') === OBSERVATION_VERSION
    const stream = supported ? streamOf(attributes, projectKey) : null
    if (stream) {
      const { id, expected, sampling } = stream
      read.streams.push({ id, expected, sampling })
    }
    const origin: SpanOrigin = {
      projectKey,
      binding: run,
      stream: stream?.id ?? '',
      manifest: stream?.manifest ?? null
    }
    for (const span of spans) {
      const one = stream ? readSpan(span, origin) : null
      if (one) {
        read.observed.push(one.observed)
        read.omitted += one.omitted
      } else {
        read.refused.push({
          // Without an identity, equal contents still count once however often they arrive.
          id: identityOf(span, origin) ?? digestOf(['unidentified', run, span]),
          reason: supported ? 'malformed_event' : 'unsupported_version'
        })
      }
    }
  }
  return read
}
