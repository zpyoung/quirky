import { z } from 'zod'
import type { PatternGroup } from './pattern-cohorts'
import { dimensionValue, GROUP_DIMENSIONS, type GroupDimension } from './run-observation'
import type { TaskUnit } from './task-units'

export const confounderSchema = z.strictObject({
  dimension: z.enum(GROUP_DIMENSIONS),
  kind: z.enum(['imbalanced', 'unmeasured']),
  value: z.string().nullable(),
  presentShare: z.number().min(0).max(1),
  absentShare: z.number().min(0).max(1),
  /** The two sides differ so completely here that this alone could account for the effect. */
  explainsSplit: z.boolean()
})

export type Confounder = z.infer<typeof confounderSchema>

const MOSTLY_UNRECORDED = 0.5

/** The first attempt's value: a later one may already be a response to the pattern. */
function valuesOf(units: readonly TaskUnit[], dimension: GroupDimension): (string | null)[] {
  return units.flatMap(({ readings: [first] }) =>
    first === undefined ? [] : [dimensionValue(first.observation, dimension)]
  )
}

function sharesOf(values: readonly (string | null)[]): Map<string | null, number> {
  const shares = new Map<string | null, number>()
  for (const [value, entries] of Map.groupBy(values, (entry) => entry)) {
    shares.set(value, entries.length / values.length)
  }
  return shares
}

/** What else differs between the two sides, over tasks and not attempts. */
export function findConfounders(group: PatternGroup, shareGap: number): Confounder[] {
  const present = group.units.filter(({ state }) => state === 'present')
  const absent = group.units.filter(({ state }) => state === 'absent')
  if (present.length === 0 || absent.length === 0) {
    return []
  }
  return GROUP_DIMENSIONS.filter((dimension) => !group.basis.groupBy.includes(dimension)).flatMap(
    (dimension) => {
      const [left, right] = [
        sharesOf(valuesOf(present, dimension)),
        sharesOf(valuesOf(absent, dimension))
      ]
      const rows = [...new Set([...left.keys(), ...right.keys()])]
        .sort((a, b) => ((a ?? '') < (b ?? '') ? -1 : 1))
        .map((value) => ({
          value,
          presentShare: left.get(value) ?? 0,
          absentShare: right.get(value) ?? 0
        }))
      const differs = (row: (typeof rows)[number]): boolean =>
        row.presentShare !== row.absentShare &&
        Math.abs(row.presentShare - row.absentShare) >= shareGap
      const known = rows.filter(({ value }) => value !== null)
      const explainsSplit =
        known.some((row) => row.presentShare === 1 && differs(row)) ||
        (known.length > 0 &&
          // An unrecorded value on one side only may be yet another value, so it doesn't clear this.
          rows.every(({ presentShare, absentShare }) => presentShare === 0 || absentShare === 0))
      return rows.flatMap((row): Confounder[] => {
        const isUnmeasured =
          row.value === null && Math.max(row.presentShare, row.absentShare) > MOSTLY_UNRECORDED
        return isUnmeasured || differs(row)
          ? [
              {
                dimension,
                kind: row.value === null ? 'unmeasured' : 'imbalanced',
                ...row,
                explainsSplit: explainsSplit && row.value !== null
              }
            ]
          : []
      })
    }
  )
}
