import { createHash } from 'node:crypto'
import {
  isTrajectoryUnknown,
  type Known,
  type TrajectoryEvent,
  type TrajectoryOutcome
} from '../../packages/plugin-sdk/trajectory'

const KINDS: Partial<Record<TrajectoryEvent['type'], string>> = {
  launch: 'AGENT',
  child: 'AGENT',
  usage: 'LLM',
  tool: 'TOOL'
}

/** What TrajectDB's trajectory patterns match on. */
export const spanKind = (type: TrajectoryEvent['type']): string => KINDS[type] ?? 'CHAIN'

/** Unset is all OTLP offers for an outcome that nobody knows. Null is work that has none. */
export function statusCode(outcome: Known<TrajectoryOutcome> | null): number {
  if (outcome === null || isTrajectoryUnknown(outcome)) {
    return 0
  }
  return outcome === 'success' ? 1 : 2
}

/** Hex of the length an OTLP ID needs. The same parts always give the same ID. */
export const spanDigest = (parts: readonly string[], length: 16 | 32): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, length)

export type OtlpAttribute = {
  key: string
  value: { stringValue: string } | { intValue: string } | { doubleValue: number }
}

export const text = (key: string, value: string): OtlpAttribute => ({
  key,
  value: { stringValue: value }
})

export const integer = (key: string, value: number): OtlpAttribute => ({
  key,
  value: { intValue: String(value) }
})

export function resourceSpans(service: string, spans: readonly unknown[]): unknown {
  const resource = { attributes: [text('service.name', service)] }
  return { resourceSpans: [{ resource, scopeSpans: [{ spans }] }] }
}

/** For values from outside. The contract's identifiers can't hold a quote, and this proves it. */
export function literal(value: string): string {
  if (!/^[A-Za-z0-9:._-]{1,128}$/.test(value)) {
    throw new RangeError('Not a trajectory identifier')
  }
  return `'${value}'`
}

export function numberIn(row: Record<string, unknown> | undefined, name: string): number {
  const value = row?.[name]
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : 0
}
