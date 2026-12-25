import type { PresetOutcome, PresetReason } from './preset-outcome'

/** A required step that isn't there stops everything. One that may have started still is there. */
export const blocksPreset = ({
  step,
  outcome,
  reason
}: {
  step: { required: boolean }
  outcome: PresetOutcome
  reason: PresetReason | null
}): boolean =>
  step.required &&
  (outcome === 'missing' || (outcome === 'skipped' && reason !== 'start_unresolved'))
