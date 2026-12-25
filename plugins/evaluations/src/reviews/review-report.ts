import { z } from 'zod'
import { severitySchema } from '../dataset/evaluation-case'

export const MAX_REPORT_BYTES = 256 * 1024

const place = { path: z.string().min(1).max(300), line: z.number().int().positive().nullable() }
const statement = z.string().trim().min(1).max(4000)

export const findingSchema = z
  .strictObject({
    ...place,
    severity: severitySchema,
    expected: statement,
    observed: statement,
    /** Commands or steps that show the failure, or null. */
    reproduction: statement.nullable(),
    /** Places in the reviewed code that show it. */
    evidence: z.array(z.strictObject(place)).max(10)
  })
  .refine(({ reproduction, evidence }) => reproduction !== null || evidence.length > 0, {
    path: ['evidence'],
    message: 'needs a reproduction or a place that shows the failure'
  })

const reportSchema = z.strictObject({
  version: z.literal(1),
  findings: z.array(findingSchema).max(100)
})

export type Finding = z.infer<typeof findingSchema>

/** One bad finding makes the report unusable: dropping it would hide an objection. */
export function parseReport(text: string): { findings: Finding[] } | { problem: string } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { problem: 'not JSON' }
  }
  const parsed = reportSchema.safeParse(raw)
  return parsed.success
    ? { findings: parsed.data.findings }
    : { problem: z.prettifyError(parsed.error).slice(0, 2000) }
}
