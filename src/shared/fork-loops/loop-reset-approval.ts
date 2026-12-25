import { z } from 'zod'

/** Whether a person must agree before the host ends the session of work that is stuck. */
export const LoopResetApprovalSchema = z.literal('ask')

export const RESET_APPROVAL_NEEDS_OBJECTIVE =
  'Asking before a fresh session needs an adaptive objective, which tells the host when work is stuck'
