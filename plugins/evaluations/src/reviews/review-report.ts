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

/** What a reviewer says that the change does. It isn't an objection. */
export const claimSchema = z.strictObject({
  ...place,
  /** `conditional` when it depends on something that the code doesn't show. */
  basis: z.enum(['observed', 'conditional']),
  statement
})

const reportSchema = z.strictObject({
  version: z.literal(1),
  findings: z.array(findingSchema).max(100)
})
const claimingReportSchema = reportSchema.extend({
  claims: z.array(claimSchema).max(50).optional()
})

export type Finding = z.infer<typeof findingSchema>
export type Claim = z.infer<typeof claimSchema>
export type Report = Omit<z.infer<typeof claimingReportSchema>, 'version'>

/**
 * One bad finding or claim makes the report unusable: dropping it would hide what was said. So do
 * claims that nobody asked for.
 */
export function parseReport(text: string, asksForClaims: boolean): Report | { problem: string } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { problem: 'not JSON' }
  }
  const parsed = (asksForClaims ? claimingReportSchema : reportSchema).safeParse(raw)
  if (!parsed.success) {
    return { problem: z.prettifyError(parsed.error).slice(0, 2000) }
  }
  const { version: _version, ...report }: z.infer<typeof claimingReportSchema> = parsed.data
  return report
}
