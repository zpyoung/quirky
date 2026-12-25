import { z } from 'zod'

export const WORKFLOW_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/
export const workflowKey = z.string().regex(WORKFLOW_KEY_PATTERN)
