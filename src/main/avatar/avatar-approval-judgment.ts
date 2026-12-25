import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  AVATAR_READ_ONLY_TOOLS,
  isReadOnlyCommand,
  type ApprovalRequestFacts
} from './avatar-command-pattern'
import { commandReadsCredentials, fileToolReadsCredentials } from './avatar-credential-read'
import type { PendingRequest } from './avatar-chat-requests'
import type { AvatarFloorReason } from './avatar-floor-hold'
import type { ReadApproval } from './avatar-gate-rpc-plan'
import type { PreparedAvatarCall } from '../../shared/avatar/avatar-verb-definition'

const ALLOW_TITLE = /^Allow (\S+)\?$/
const CODEX_COMMAND_TITLE = 'Run a command?'

const ToolInput = z.looseObject({
  command: z.string().optional(),
  cmd: z.string().optional(),
  file_path: z.string().optional(),
  path: z.string().optional(),
  notebook_path: z.string().optional(),
  glob: z.string().optional()
})

function parsedInput(detail: string): z.infer<typeof ToolInput> | null {
  try {
    const parsed = ToolInput.safeParse(JSON.parse(detail))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/**
 * What a pending approval asks to run, read from the request itself. The journal row doesn't
 * carry the structured tool name, so it is the one the default title states; anything else reads
 * as unknown, and unknown never counts as read-only.
 */
export function approvalFacts(request: PendingRequest): ApprovalRequestFacts {
  const { body } = request
  const toolName = ALLOW_TITLE.exec(body.title ?? '')?.[1] ?? null
  const detail = body.detail ?? null
  const input = detail === null ? null : parsedInput(detail)
  const plainCommand =
    detail !== null && input === null && (toolName === 'Bash' || body.title === CODEX_COMMAND_TITLE)
  return {
    toolName,
    command: input?.command ?? input?.cmd ?? (plainCommand ? detail : null),
    filePath: input?.file_path ?? input?.path ?? input?.notebook_path ?? body.blockedPath ?? null
  }
}

/**
 * True when approving this request would itself hold if the avatar had made the call: a plan, a
 * command that isn't read-only, or a tool that isn't a read tool. Unknown holds.
 */
function approvedActionHolds(request: PendingRequest, facts: ApprovalRequestFacts): boolean {
  if (request.body.subject?.kind === 'plan') {
    return true
  }
  if (facts.command !== null) {
    return !isReadOnlyCommand(facts.command)
  }
  if (facts.toolName === null || !AVATAR_READ_ONLY_TOOLS.includes(facts.toolName)) {
    return true
  }
  // a cut-off input doesn't say what would be read
  return facts.toolName === 'Read'
    ? facts.filePath === null
    : parsedInput(request.body.detail ?? '') === null
}

function readsCredentials(request: PendingRequest, facts: ApprovalRequestFacts): boolean {
  if (facts.command !== null) {
    return commandReadsCredentials(facts.command)
  }
  const input = parsedInput(request.body.detail ?? '')
  return fileToolReadsCredentials({
    toolName: facts.toolName,
    paths: [input?.file_path, input?.path, request.body.blockedPath].filter(
      (value) => value !== undefined
    ),
    glob: input?.glob
  })
}

/** A digest of everything the user would see of the request, so a changed request is a new one. */
export function requestInputDigest(request: PendingRequest): string {
  const { body } = request
  return createHash('sha256')
    .update(
      JSON.stringify([
        request.itemId,
        body.title ?? null,
        body.displayName ?? null,
        body.detail ?? null,
        body.blockedPath ?? null,
        body.subject ?? null
      ])
    )
    .digest('hex')
}

/**
 * The lines of a verified hold card for a chat's approval, built from the host's read of it. The
 * request is shown whole: you approve only text you were shown.
 */
export function approvalDisplayLines(request: PendingRequest, decision: string): string[] {
  const { body } = request
  const lines = [`Request: ${body.displayName ?? body.title ?? request.itemId}`]
  if (body.detail) {
    lines.push(`Input: ${body.detail}`)
  }
  lines.push(`Decision: ${decision}`)
  return lines
}

/** Why approving what an `approval.respond` call names would itself need your approval. */
export function approvalHoldReasons(
  call: PreparedAvatarCall,
  approval: ReadApproval
): AvatarFloorReason[] {
  const decision = z.looseObject({ decision: z.string() }).safeParse(call.params)
  if (!decision.success || decision.data.decision !== 'approve') {
    return []
  }
  if (approval.kind === 'heimdall') {
    return ['approved-action']
  }
  const facts = approvalFacts(approval.request)
  const reasons: AvatarFloorReason[] = []
  if (approvedActionHolds(approval.request, facts)) {
    reasons.push('approved-action')
  }
  if (readsCredentials(approval.request, facts)) {
    reasons.push('reads-credentials')
  }
  return reasons
}
