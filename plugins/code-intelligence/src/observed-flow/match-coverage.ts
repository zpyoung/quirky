import type { Known } from '@quirky/plugin-sdk/trajectory'
import type { FlowStep } from '../flow/flow-contract'
import type { ObservedRun } from '../observation/observations'
import type { MatchAnswer, MatchedSpan, ObservedStep } from './match-contract'
import type { RunEvidenceFiles } from './run-evidence-files'
import { placeKey } from './span-places'
import { placeOfStep } from './step-matching'

const SPANS_SHOWN = 10

type Coverage = MatchAnswer['coverage']
type Instrumented = { places: ReadonlySet<string>; whole: Known<true> }

/** The functions the programs of a run say they record, and whether that is all of them. */
function instrumentedPlaces(
  files: RunEvidenceFiles,
  recorded: ObservedRun['manifests']
): Instrumented {
  const places = new Set<string>()
  for (const steps of files.manifests.values()) {
    for (const one of [...steps.values()].flat()) {
      places.add(placeKey(one))
    }
  }
  const named = [...recorded].flatMap((manifest) => manifest ?? [])
  const whole =
    // One program without a manifest could record any function.
    recorded.size === 0 || recorded.has(null)
      ? { unknown: 'no_step_manifest' }
      : named.some((manifest) => !files.manifests.has(manifest))
        ? { unknown: 'step_manifest_not_given' }
        : true
  return { places, whole }
}

/** What the spans show of each step. A step without one is unknown, whatever its reason. */
export function observedSteps(
  steps: readonly FlowStep[],
  spans: readonly MatchedSpan[],
  files: RunEvidenceFiles,
  recorded: ObservedRun['manifests']
): { steps: ObservedStep[]; coverage: Coverage['steps'] } {
  const { places, whole } = instrumentedPlaces(files, recorded)
  const byStep = new Map<string, { sure: string[]; unsure: string[] }>()
  for (const { id, match } of spans) {
    for (const step of match.steps) {
      const found = byStep.get(step) ?? { sure: [], unsure: [] }
      found[match.status === 'ambiguous' ? 'unsure' : 'sure'].push(id)
      byStep.set(step, found)
    }
  }
  const counts = { observed: 0, ambiguous: 0, unknown: 0 }
  let instrumented = 0
  const observed = steps.map((step): ObservedStep => {
    const { sure = [], unsure = [] } = byStep.get(step.id) ?? {}
    const place = placeOfStep(step)
    const declared = place !== null && places.has(place)
    instrumented += declared ? 1 : 0
    const status = sure.length > 0 ? 'observed' : unsure.length > 0 ? 'ambiguous' : 'unknown'
    counts[status] += 1
    const found = sure.length > 0 ? sure : unsure
    const omitted = found.length - SPANS_SHOWN
    return {
      ...step,
      observation: {
        status,
        ...(status === 'unknown'
          ? {
              reason: declared
                ? 'no_span'
                : whole === true
                  ? 'not_instrumented'
                  : 'instrumentation_unknown'
            }
          : {}),
        spans: found.slice(0, SPANS_SHOWN),
        ...(omitted > 0 ? { omitted } : {})
      }
    }
  })
  return {
    steps: observed,
    coverage: { ...counts, instrumented: whole === true ? instrumented : whole }
  }
}

function matchCounts(spans: readonly MatchedSpan[]): Coverage['matches'] {
  const counts = { explicit: 0, inferred: 0, ambiguous: 0, unmatched: 0 }
  for (const { match } of spans) {
    counts[match.status] += 1
  }
  return counts
}

/** How much of a run is here, whatever its spans are matched with. */
export function runCoverage({ summary }: Pick<ObservedRun, 'summary'>): Pick<
  Coverage,
  'spans' | 'refused' | 'missingParents'
> & {
  whole: boolean
} {
  const { held, refused, missingParents, streams, omittedStreams } = summary
  const declared = streams.flatMap(({ expected }) => (typeof expected === 'number' ? expected : []))
  const expected =
    omittedStreams > 0
      ? { unknown: 'omitted_streams' }
      : declared.length < streams.length || streams.length === 0
        ? { unknown: 'not_declared' }
        : declared.reduce((total, one) => total + one, 0)
  return {
    spans: { held, expected },
    refused,
    missingParents,
    whole:
      expected === held &&
      missingParents === 0 &&
      Object.values(refused).every((count) => count === 0) &&
      streams.every(({ missing }) => missing.length === 0)
  }
}

export const spanCoverage = (run: ObservedRun, spans: readonly MatchedSpan[]) => ({
  matches: matchCounts(spans),
  ...runCoverage(run)
})
