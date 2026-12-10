import { z } from 'zod'

const optionValue = z.union([z.string().min(1).max(128), z.boolean()])
const optionValues = z
  .record(z.string().min(1).max(64), optionValue)
  .refine((values) => Object.keys(values).length <= 16, 'Too many launch option values')

export const AgentLaunchOptionSelectionParam = z.object({
  model: z.string().min(1).max(128).optional(),
  optionValues: optionValues.optional()
})
