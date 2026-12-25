/**
 * How many terminals a host's daemon runs, as a client hands it to deploy, rollback and
 * decommission planning. `null` means the daemon could not answer, which is never zero:
 * loss of contact is not evidence of process death (docs/reference/ssh-execution-boundary.md).
 */
import { z } from 'zod'

const CountSchema = z.number().int().nonnegative().nullable()

export const QuirkydTerminalCensusSchema = z.object({
  /** Sessions the live daemon owns right now. */
  liveSessions: CountSchema,
  /** Of those, how many started at or after the active version's activation. */
  startedSinceActivation: CountSchema,
  /** Protocol of the daemon that owns those sessions. */
  daemonProtocolVersion: z.number().int().positive().nullable(),
  /**
   * Of `liveSessions`, how many run inside quirkyd itself (a degraded daemon's fallback). Unlike
   * daemon sessions these end with any quirkyd restart. Absent from hosts that predate it.
   */
  inProcessSessions: CountSchema.optional(),
  /**
   * Chats with work under way, whose agents run inside quirkyd and end with any restart. Never part
   * of `liveSessions`. Absent from hosts that predate it, which plan as before.
   */
  workingChats: CountSchema.optional(),
  /**
   * Epoch ms until which the server refuses new terminals, when the request asked it to close
   * admission; 0 once reopened. Absent from servers that cannot, so a client never assumes a fence.
   */
  admissionClosedUntil: z.number().finite().nonnegative().optional()
})

export type QuirkydTerminalCensus = z.infer<typeof QuirkydTerminalCensusSchema>

/** The longest a census may close terminal admission; the stop that follows takes seconds. */
export const QUIRKYD_TERMINAL_ADMISSION_MAX_FENCE_MS = 5 * 60_000

/** What an update's last census asks for; it lapses on its own if the desktop never returns. */
export const QUIRKYD_UPDATE_ADMISSION_FENCE_MS = 60_000

/** How long after its recount an update may still send the stop: the fence, less signal latency. */
export const QUIRKYD_UPDATE_ADMISSION_STOP_BY_MS = QUIRKYD_UPDATE_ADMISSION_FENCE_MS - 15_000

/** RPC a managed quirkyd answers with its census; clients call it only when advertised. */
export const QUIRKYD_TERMINAL_CENSUS_METHOD = 'quirkyd.terminalCensus'

export const QuirkydTerminalCensusParamsSchema = z.object({
  /** The active version's activation time, epoch ms; sessions created at or after it count. */
  activatedAt: z.number().finite().nonnegative(),
  /**
   * An update or rollback is about to restart the server: first close completed automation run
   * terminals no client used. Optional; an older server ignores it and counts them as before.
   */
  releaseFinishedAutomationTerminals: z.literal(true).optional(),
  /**
   * An update is about to stop the server: refuse new terminals for this long, then count, so none
   * starts between this census and the stop; 0 reopens. An older server ignores it.
   */
  closeAdmissionForMs: z
    .number()
    .int()
    .min(0)
    .max(QUIRKYD_TERMINAL_ADMISSION_MAX_FENCE_MS)
    .optional()
})
