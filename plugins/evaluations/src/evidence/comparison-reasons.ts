import { decisionReason, type DecisionReason } from './evidence-records'

/** The SDK writes `code:subject`. */
export function comparisonReason(
  text: string,
  evidenceIds: readonly string[] = []
): DecisionReason {
  const cut = text.indexOf(':')
  return cut === -1
    ? decisionReason(text, null, evidenceIds)
    : decisionReason(text.slice(0, cut), text.slice(cut + 1), evidenceIds)
}
