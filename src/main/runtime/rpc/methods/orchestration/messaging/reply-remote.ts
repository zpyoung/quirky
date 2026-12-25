import type { MessageRow, OrchestrationDb } from '../../../../orchestration/db'
import type { OrchestrationSessionCaller } from '../../../../orchestration/orchestration-caller-identity'
import type {
  OrchestrationCompatibilityCallerAuthority,
  QuirkyRuntimeService
} from '../../../../quirky-runtime'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { orchestrationCallerIdentity } from '../runs/run-scope'
import { sendRemoteMessage } from './send-remote'

/** Relays a reply to control mail this server holds for a Run home elsewhere; undefined for local mail. */
export function replyToRunHome(args: {
  original: MessageRow
  reply: { subject: string; body: string; threadId: string }
  runtime: QuirkyRuntimeService
  db: OrchestrationDb
  from: string
  callerSession: OrchestrationSessionCaller | undefined
  callerAuthority: OrchestrationCompatibilityCallerAuthority | undefined
  signal: AbortSignal | undefined
}): ReturnType<typeof sendRemoteMessage> | undefined {
  const { original, runtime, db, from } = args
  const dispatchId = original.to_handle.startsWith('dispatch:')
    ? original.to_handle.slice('dispatch:'.length)
    : undefined
  // A Dispatch recorded here has its Run home here too, so its mailbox also takes local mail.
  if (
    !dispatchId ||
    !db.getRemoteDispatchAttachment(dispatchId) ||
    db.getDispatchContextById(dispatchId)
  ) {
    return undefined
  }
  const attestedCaller =
    args.callerAuthority?.terminalHandle === from ? args.callerAuthority : undefined
  const { paneKey } = orchestrationCallerIdentity(runtime, {
    handle: from,
    session: args.callerSession,
    paneKey: attestedCaller?.paneKey ?? runtime.getTerminalPaneKey(from)
  })
  const remoteAttachment = paneKey ? db.findActiveRemoteAttachmentForPane(paneKey) : undefined
  if (!paneKey || remoteAttachment?.dispatch_id !== dispatchId) {
    throw new OrchestrationError(
      'dispatch_inactive',
      `Dispatch ${dispatchId} is not active in this terminal, so its Run home cannot receive this reply. No reply was sent.`,
      { effectsApplied: false }
    )
  }
  return sendRemoteMessage({
    params: args.reply,
    runtime,
    db,
    from,
    senderPaneKey: paneKey,
    remoteAttachment,
    processIncarnation:
      attestedCaller?.processIncarnation ?? runtime.getTerminalProcessIncarnation(from),
    signal: args.signal
  })
}
