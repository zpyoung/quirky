import { z } from 'zod'
import { REMOVAL_CONDITIONS } from '../../shared/avatar/avatar-floor-lifting'
import { avatarWorktreeReviewNotesDisplay } from '../../shared/avatar/avatar-worktree-removal'
import { readAvatarWorktreeReviewNotes } from './avatar-worktree-local-files'
import type {
  AvatarTargetState,
  PreparedAvatarCall
} from '../../shared/avatar/avatar-verb-definition'
import type { AvatarRpcPort } from './avatar-rpc-port'
import type { ResolvedAvatarTarget } from './avatar-target-resolution'
import { approvalDisplayLines } from './avatar-approval-judgment'
import type { ReadApproval } from './avatar-gate-rpc-plan'
import type { AvatarGateServices, CallFrame } from './avatar-gate-services'

const MAX_VALUE_CHARS = 200

function shown(value: unknown): string {
  const text = value === undefined ? 'unset' : (JSON.stringify(value) ?? 'unset')
  return text.length > MAX_VALUE_CHARS ? `${text.slice(0, MAX_VALUE_CHARS)}…` : text
}

/** True for the verbs and calls whose hold card must show the host's own read of what would happen. */
export function needsVerifiedHold(verbName: string, call: PreparedAvatarCall): boolean {
  if (verbName === 'approval.respond' || verbName === 'settings.set') {
    return true
  }
  if (verbName === 'heimdall:command') {
    return call.destructive
  }
  return Object.hasOwn(REMOVAL_CONDITIONS, verbName)
}

const SETTINGS = z.looseObject({})
const SETTINGS_ENVELOPE = z.looseObject({ settings: SETTINGS })

/**
 * The lines of a removal or settings hold, built from fresh host state. Throws when the state
 * can't be read, and the gate then refuses instead of holding a card it can't verify.
 */
export async function removalOrSettingsDisplay(
  rpc: AvatarRpcPort,
  hostId: string,
  verbName: string,
  params: unknown,
  resolved: ResolvedAvatarTarget | null,
  state: AvatarTargetState
): Promise<string[]> {
  if (verbName === 'settings.set') {
    const { settings: current } = SETTINGS_ENVELOPE.parse(
      await rpc.call(hostId, 'settings.get', {})
    )
    const wanted = SETTINGS.parse(params)
    return Object.entries(wanted).map(
      ([key, value]) => `Setting ${key}: ${shown(current[key])} to ${shown(value)}`
    )
  }
  const lines: string[] = []
  if (resolved !== null) {
    lines.push(`Target: ${resolved.target.kind} ${resolved.target.id}`)
  } else {
    lines.push(`Target: ${shown(params)}`)
  }
  if (verbName === 'worktree.rm') {
    lines.push(
      `Unmerged commits: ${state.unmergedCommitCount === undefined || state.unmergedCommitCount === null ? 'unknown' : state.unmergedCommitCount}`,
      avatarWorktreeReviewNotesDisplay(
        resolved?.worktreeId
          ? await readAvatarWorktreeReviewNotes(rpc, hostId, resolved.worktreeId)
          : null
      )
    )
  }
  return lines
}

/** Refuses a hold when its action's current effects cannot be shown. */
export async function verifiedDisplay(
  svc: AvatarGateServices,
  frame: CallFrame,
  verbName: string,
  call: PreparedAvatarCall,
  resolved: ResolvedAvatarTarget | null,
  state: { unmergedCommitCount?: number | null },
  approval: ReadApproval | null
): Promise<string[]> {
  if (approval?.kind === 'chat') {
    const decision = z.looseObject({ decision: z.string() }).parse(call.params).decision
    return approvalDisplayLines(approval.request, decision)
  }
  if (approval?.kind === 'heimdall') {
    return [`Plan approval for watcher ${approval.watcherId}`, approval.inputDigest]
  }
  try {
    return await removalOrSettingsDisplay(
      svc.deps.rpc,
      frame.hostId,
      verbName,
      call.params,
      resolved,
      state
    )
  } catch {
    throw svc.refuse(frame, 'avatar_state_changed', "Couldn't read what this would change.")
  }
}
