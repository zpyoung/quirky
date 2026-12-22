import type { BridgedParityClass } from './divergence-classes'

/** One reading of a page closure pin; the tables stay per series. */

/** Byte-identical, or the class that named the divergence. */
export type BridgedParityVerdict = BridgedParityClass | 'identical'

/** One golden's verdict in a run, and the family the corpus records it under. */
export type PageClosureObservation = {
  family: string
  verdict: BridgedParityVerdict
}

/** A domain's pinned goldens: family, then golden, then the verdict it gives. */
export type PageClosurePins = Readonly<
  Record<string, Readonly<Record<string, BridgedParityVerdict>>>
>

/** Every closure golden that did not replay byte-identically, which the suite prints beside why. */
export function pageClosureExclusions(
  pinned: PageClosurePins
): readonly (readonly [string, BridgedParityClass])[] {
  return Object.values(pinned).flatMap((family) =>
    Object.entries(family).flatMap(([id, verdict]) =>
      verdict === 'identical' ? [] : [[id, verdict] as const]
    )
  )
}

/** Class counts over a closure, which a per-id walk cannot see move. */
export function pageClosureTotals(pinned: PageClosurePins): Readonly<Record<string, number>> {
  const totals: Record<string, number> = {}
  for (const family of Object.values(pinned)) {
    for (const verdict of Object.values(family)) {
      totals[verdict] = (totals[verdict] ?? 0) + 1
    }
  }
  return totals
}

/** Per family, so a golden newly derived into an owned family is reported. */
export function pageClosureDrift(
  pinned: PageClosurePins,
  observed: ReadonlyMap<string, PageClosureObservation>
): readonly string[] {
  const byFamily = new Map<string, string[]>()
  for (const [id, { family }] of observed) {
    byFamily.set(family, [...(byFamily.get(family) ?? []), id])
  }
  const drift: string[] = []
  for (const [family, pins] of Object.entries(pinned)) {
    const seen = byFamily.get(family) ?? []
    const arrived = seen.filter((id) => !(id in pins))
    const left = Object.keys(pins).filter((id) => !seen.includes(id))
    if (arrived.length > 0 || left.length > 0) {
      drift.push(
        `${family}: arrived ${arrived.join(', ') || '(none)'}; left ${left.join(', ') || '(none)'}`
      )
    }
    for (const [id, verdict] of Object.entries(pins)) {
      const ran = observed.get(id)?.verdict
      if (ran !== undefined && ran !== verdict) {
        drift.push(`${id}: pinned ${verdict}, ran ${ran}`)
      }
    }
  }
  return drift
}

/** One domain's closure as the gate reports it: the line it prints and the goldens that diverged. */
export function readPageClosure(
  name: string,
  pinned: PageClosurePins,
  observed: ReadonlyMap<string, PageClosureObservation>
): string {
  const closure = [...observed].filter(([, seen]) => seen.family in pinned)
  const diverged = closure.filter(([, seen]) => seen.verdict !== 'identical')
  return [
    `\n${name} page closure: ${closure.length} goldens in ${Object.keys(pinned).length} families, ${
      closure.length - diverged.length
    } byte-identical\n`,
    ...diverged.map(([id, seen]) => `  ${id}: ${seen.verdict}\n`)
  ].join('')
}

/** The run's own tally, compared with the table's totals. */
export function pageClosureRunTotals(
  pinned: PageClosurePins,
  observed: ReadonlyMap<string, PageClosureObservation>
): Readonly<Record<string, number>> {
  const ran: Record<string, number> = {}
  for (const [, seen] of observed) {
    if (seen.family in pinned) {
      ran[seen.verdict] = (ran[seen.verdict] ?? 0) + 1
    }
  }
  return ran
}
