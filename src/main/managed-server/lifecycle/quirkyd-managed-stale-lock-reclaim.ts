/**
 * Runs `quirkyd --reclaim-stale-lock` from a managed host's active slot, for a start refused because
 * its instance lock may belong to another machine sharing the home (#32177). The slot's own build
 * gathers the evidence and clears the lock; this client only relays the user's confirmation.
 */
import { z } from 'zod'
import { quotePosixShell } from '../../../shared/shell-argument-quoting'
import {
  QUIRKYD_RECLAIM_STALE_LOCK_FLAG,
  QUIRKYD_STALE_LOCK_DATA_ROOT_FLAG,
  QUIRKYD_STALE_LOCK_EXPECT_NONCE_FLAG
} from '../../../shared/quirkyd-stale-lock-reclaim'
import type {
  QuirkydManagedStaleLockReclaimRequest,
  QuirkydManagedStaleLockReclaimResult
} from '../../../shared/quirkyd-managed-runtime'
import {
  QUIRKYD_LAUNCHER_FILENAME,
  QUIRKYD_SERVER_ENTRY_FILENAME
} from '../../../shared/quirkyd-artifacts'
import { withQuirkydActivationLock } from '../activation/quirkyd-activation-lock'
import { readQuirkydActivationRecord } from '../activation/quirkyd-activation-record-store'
import {
  followLaunchedServerPort,
  withManagedQuirkydLifecycle
} from '../../ssh/quirkyd-runtime-maintenance'
import { managedQuirkydSlot, resolveLinkedQuirkydContext } from './quirkyd-managed-runtime-context'
import { selectQuirkydSlotRuntimeCommand } from '../install/quirkyd-remote-runtime'
import { execQuirkydRemote } from '../install/quirkyd-remote-runtime-control'
import { quirkydSlotDir, type QuirkydSlotOptions } from '../../ssh/quirkyd-recovery-slot'
import { joinRemotePath } from '../../ssh/ssh-remote-platform'
import { isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import { wakeStoppedManagedQuirkyd } from './quirkyd-managed-wake'
import { QUIRKYD_LOCK_FILE_NAME } from '../../quirkyd/quirkyd-instance-lock'
import { errorMessage } from '../../../shared/error-message'

const ReclaimStatusSchema = z.enum(['none', 'eligible', 'refused', 'reclaimed'])

// Why a string: a newer quirkyd's status must read as no answer, not as an unparseable reply.
const ReclaimAnswerSchema = z.object({
  status: z.string(),
  lockPath: z.string(),
  message: z.string(),
  evidence: z
    .object({
      pid: z.number(),
      host: z.string(),
      bootId: z.string(),
      currentBootId: z.string(),
      ageMinutes: z.number(),
      nonce: z.string().optional()
    })
    .optional()
})

const RECLAIM_UNSUPPORTED_SENTINEL = 'QUIRKY_STALE_LOCK_RECLAIM_UNSUPPORTED'
const RECLAIM_UNPINNED_SENTINEL = 'QUIRKY_STALE_LOCK_RECLAIM_UNPINNED'

type ReclaimAnswer = Omit<z.infer<typeof ReclaimAnswerSchema>, 'status'> & {
  status: z.infer<typeof ReclaimStatusSchema>
}

type SlotReclaim =
  | { status: 'answered'; answer: ReclaimAnswer }
  /** `unpinned`: the slot has the reclaim but not `--expect-nonce`, so only a person may run it. */
  | { status: 'unsupported' | 'unpinned' | 'no-answer' | 'busy'; message: string }

export function runManagedQuirkydStaleLockReclaim(
  userDataPath: string,
  selector: string,
  request: QuirkydManagedStaleLockReclaimRequest
): Promise<QuirkydManagedStaleLockReclaimResult> {
  return withManagedQuirkydLifecycle(
    userDataPath,
    selector,
    async ({ environment, deployment }) => {
      const context = await resolveLinkedQuirkydContext(environment, deployment)
      // Only Linux starts refuse a lock another machine may hold; elsewhere the slot has no such lock.
      if (context.host.os !== 'linux') {
        return unsupported('This host’s Quirky server has no stale-lock recovery.')
      }
      const slot = managedQuirkydSlot(context, deployment.remotePort)
      // Serialized with launches, so a wake never reads the lock while it is being cleared.
      const ran = await withQuirkydActivationLock(
        slot,
        () => runOnActiveSlot(slot, request),
        (): SlotReclaim => ({
          status: 'busy',
          message: 'An update, rollback or recovery holds this host; try again when it finishes.'
        })
      )
      if (ran.status === 'unsupported') {
        const lockPath = joinRemotePath(slot.host, slot.userDataDir, QUIRKYD_LOCK_FILE_NAME)
        return { status: 'unsupported', message: ran.message, lockPath }
      }
      if (ran.status === 'unpinned') {
        return { status: 'unsupported', message: ran.message, reclaimWithoutPin: true }
      }
      if (ran.status !== 'answered') {
        return { status: ran.status, message: ran.message }
      }
      const { answer } = ran
      if (answer.status !== 'reclaimed') {
        return { ...answer, status: answer.status }
      }
      const reclaimed = {
        status: 'reclaimed',
        environmentId: environment.id,
        message: answer.message,
        lockPath: answer.lockPath,
        ...(answer.evidence ? { evidence: answer.evidence } : {})
      } as const
      const notRestarted = await restartAfterReclaim(userDataPath, environment.id, slot)
      return notRestarted ? { ...reclaimed, notRestarted } : reclaimed
    }
  )
}

/** Why the server did not start again, or null; never throws, since the lock is already gone. */
async function restartAfterReclaim(
  userDataPath: string,
  environmentId: string,
  slot: QuirkydSlotOptions
): Promise<string | null> {
  try {
    const wake = await wakeStoppedManagedQuirkyd(slot)
    if (wake.outcome !== 'started' && wake.outcome !== 'serving') {
      return wake.outcome === 'recovery-refused'
        ? wake.reason
        : `The lock was cleared, but this host’s Quirky server did not start (${wake.outcome}); reconnect to start it.`
    }
    // The server runs now; a forward that fails to follow it is the next connect's to rebuild.
    await followLaunchedServerPort(userDataPath, environmentId)
    return null
  } catch (error) {
    // A lost result would leave the caller's reconnect and note clearing undone.
    return `The lock was cleared, but this host’s Quirky server did not start: ${errorMessage(error)}`
  }
}

async function runOnActiveSlot(
  slot: QuirkydSlotOptions,
  request: QuirkydManagedStaleLockReclaimRequest
): Promise<SlotReclaim> {
  // Re-read under the fence: another client may have changed the active slot.
  const active = (await readQuirkydActivationRecord(slot)).active
  if (!active) {
    return { status: 'unsupported', message: 'This host has no activated Quirky server.' }
  }
  const slotDir = quirkydSlotDir(slot, active)
  const entry = joinRemotePath(slot.host, slotDir, QUIRKYD_LAUNCHER_FILENAME)
  const bundle = joinRemotePath(slot.host, slotDir, QUIRKYD_SERVER_ENTRY_FILENAME)
  // The confirmation clears only the record the user approved, never one written since.
  const confirm = request.yes
    ? ` ${QUIRKYD_STALE_LOCK_EXPECT_NONCE_FLAG} ${quotePosixShell(request.expectNonce)} --yes`
    : ''
  // Why first: an quirkyd without the flag would ignore it and start serving in the foreground, and
  // one without the nonce pin could clear a lock written after the check.
  const command =
    `if grep -qF -- ${quotePosixShell(QUIRKYD_STALE_LOCK_EXPECT_NONCE_FLAG)} ${quotePosixShell(bundle)} 2>/dev/null; then ` +
    `${selectQuirkydSlotRuntimeCommand(slot.host, slotDir, '')} && ` +
    `"$quirkyd_runtime" ${quotePosixShell(entry)} ${QUIRKYD_RECLAIM_STALE_LOCK_FLAG} ` +
    `${QUIRKYD_STALE_LOCK_DATA_ROOT_FLAG} ${quotePosixShell(slot.userDataDir)} --json${confirm}; ` +
    `elif grep -qF -- ${quotePosixShell(QUIRKYD_RECLAIM_STALE_LOCK_FLAG)} ${quotePosixShell(bundle)} 2>/dev/null; then ` +
    `echo ${RECLAIM_UNPINNED_SENTINEL}; else echo ${RECLAIM_UNSUPPORTED_SENTINEL}; fi`
  let output: string
  try {
    output = await execQuirkydRemote(slot, command)
  } catch (error) {
    // Every status but `reclaimed` exits non-zero and still prints its answer.
    if (!isSshCommandExitError(error)) {
      throw error
    }
    output = error.stdout
  }
  const lines = output.split('\n').map((line) => line.trim())
  if (lines.includes(RECLAIM_UNSUPPORTED_SENTINEL)) {
    return unsupported('This host’s Quirky server predates the stale-lock recovery.')
  }
  if (lines.includes(RECLAIM_UNPINNED_SENTINEL)) {
    return {
      status: 'unpinned',
      message: 'This host’s Quirky server is too old for Quirky to clear the lock from here.'
    }
  }
  const answer = parseReclaimAnswer(output)
  // The slot supports the command, so this is no reason to delete the lock by hand.
  return answer
    ? { status: 'answered', answer }
    : {
        status: 'no-answer',
        message:
          'This host’s Quirky server gave no answer Quirky understands to the stale-lock check.'
      }
}

function parseReclaimAnswer(output: string): ReclaimAnswer | null {
  const line = output
    .trim()
    .split('\n')
    .findLast((candidate) => candidate.trim().startsWith('{'))
  if (!line) {
    return null
  }
  try {
    const parsed = ReclaimAnswerSchema.safeParse(JSON.parse(line))
    const status = ReclaimStatusSchema.safeParse(parsed.data?.status)
    return parsed.success && status.success ? { ...parsed.data, status: status.data } : null
  } catch {
    return null
  }
}

function unsupported(message: string): { status: 'unsupported'; message: string } {
  return { status: 'unsupported', message }
}
