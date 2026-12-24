import { z } from 'zod'

const checkSchema = z.object({
  __typename: z.literal('CheckRun'),
  status: z.literal('COMPLETED'),
  conclusion: z.enum(['FAILURE', 'STARTUP_FAILURE']),
  checkSuite: z.object({ app: z.object({ slug: z.literal('github-actions') }) }),
  annotations: z.object({
    nodes: z.array(z.object({ message: z.string(), annotationLevel: z.string() }).nullable())
  })
})

/** Returns GitHub's account-level refusal, never a test failure mentioning billing. */
export function checkAccountBlocker(rollup: readonly unknown[]): string | undefined {
  for (const raw of rollup) {
    const check = checkSchema.safeParse(raw)
    if (!check.success) {
      continue
    }
    for (const annotation of check.data.annotations.nodes) {
      if (!annotation || annotation.annotationLevel !== 'FAILURE') {
        continue
      }
      const { message } = annotation
      if (
        /\bjob was not started\b/i.test(message) &&
        (/\baccount payments? (?:have )?failed\b/i.test(message) ||
          /\bspending limit needs to be increased\b/i.test(message))
      ) {
        return message.trim()
      }
    }
  }
  return undefined
}
