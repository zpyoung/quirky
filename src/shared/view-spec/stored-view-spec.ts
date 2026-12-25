import { readStoredViewInteraction } from './view-interaction-record'
import type { ViewInteraction } from './view-interaction-types'
import { isPlainObject } from './view-spec-check-state'
import type { ViewSpec } from './view-spec-types'
import { checkViewSpec, type ViewSpecCheckResult } from './view-spec-validation'

/** A checked spec as the journal keeps it: `content` alone is a spec every released reader accepts. */
export function splitViewSpec(spec: ViewSpec): {
  content: ViewSpec
  interaction?: ViewInteraction
} {
  const { interaction, ...content } = spec
  return interaction ? { content, interaction } : { content }
}

/**
 * The checked spec of a stored `visual` item, from its parsed `spec` payload and its `interaction`.
 * Only `interaction` can make the view answerable, never something inside the payload.
 */
export function checkStoredViewSpec(content: unknown, interaction: unknown): ViewSpecCheckResult {
  const stored = readStoredViewInteraction(interaction)
  if (!stored || !isPlainObject(content)) {
    return checkViewSpec(content)
  }
  const { version, mode, text } = stored
  return checkViewSpec({ ...content, interaction: { version, mode, text } }, { interaction: true })
}
