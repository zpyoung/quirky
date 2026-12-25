import { createHash } from 'node:crypto'
import { isPlainObject } from '../../../shared/view-spec/view-spec-check-state'

/** The same parts always name the same view, so what a chat already shows is never opened twice. */
export function reportViewId(parts: readonly unknown[]): string {
  const digest = createHash('sha256').update(JSON.stringify(parts)).digest('hex')
  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    digest.slice(12, 16),
    digest.slice(16, 20),
    digest.slice(20, 32)
  ].join('-')
}

/** `report` without what Pi changes to fit the tool's schema: it runs a call with the changed report
 *  but saves the model's own, and both have to name the same view. */
export function reportAsWritten(report: unknown): unknown {
  if (Array.isArray(report)) {
    return report.length === 1 ? reportAsWritten(report[0]) : report.map(reportAsWritten)
  }
  if (isPlainObject(report)) {
    return Object.fromEntries(
      Object.entries(report)
        .map(([key, value]) => [key, reportAsWritten(value)])
        .filter(([, value]) => value !== '')
    )
  }
  return report === null || report === 'null' ? '' : String(report)
}
