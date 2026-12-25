import { z } from 'zod'

export const REQUIREMENTS_MAX = 128
export const RequirementIdSchema = z.string().regex(/^R[1-9]\d{0,8}$/u)
