import { z } from 'zod'

export const ProjectGroupScanNestedArgs = z.object({
  path: z.string().min(1),
  connectionId: z.string().min(1).optional(),
  scanId: z.string().min(1).optional(),
  options: z.unknown().optional()
})

export const ProjectGroupCancelNestedScanArgs = z.object({
  scanId: z.string().min(1)
})

export function parseProjectGroupIpcArgs<T>(
  schema: z.ZodType<T>,
  value: unknown,
  errorCode: string
): T {
  const result = schema.safeParse(value)
  if (result.success) {
    return result.data
  }
  throw new Error(errorCode)
}
