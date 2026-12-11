import type { PiAgentKind } from '../../shared/pi-agent-kind'

/** Pi compacts between a finished reply's agent_end and its settle; stamping that compaction
 *  with the reply's finish lets the host announce it before the compaction ends. */
export function getPiAgentStatusCompactionHandlerSourceLines(kind: PiAgentKind): string[] {
  if (kind !== 'pi') {
    return []
  }

  return [
    '  let pendingPiTurnId: string | undefined',
    '',
    '  function piTurnFields(id = lifecycleState.piTurnId): Record<string, unknown> {',
    '    return id ? { pi_turn_id: id } : {}',
    '  }',
    '',
    '  function preparePiReply(event): Record<string, unknown> {',
    "    pendingPiTurnId = event?.type === 'before_agent_start' && !isOmpRuntime() ? crypto.randomUUID() : undefined",
    "    return { prompt: event?.prompt ?? '', ...(pendingPiTurnId ? piTurnFields(pendingPiTurnId) : {}) }",
    '  }',
    '',
    '  function startPiReply(event): void {',
    "    lifecycleState.piTurnId = event?.type === 'agent_start' && !isOmpRuntime()",
    '      ? pendingPiTurnId ?? crypto.randomUUID()',
    '      : undefined',
    '    pendingPiTurnId = undefined',
    '    lifecycleState.piAssistantMessage = undefined',
    '    lifecycleState.piReplyFinish = undefined',
    '  }',
    '',
    '  function takeCompletedReplyFields(final: boolean): Record<string, unknown> {',
    '    const finish = lifecycleState.piReplyFinish',
    '    lifecycleState.piAssistantMessage = undefined',
    '    lifecycleState.piReplyFinish = undefined',
    '    return {',
    '      ...piTurnFields(),',
    '      ...(final ? { session_boundary: true } : finish),',
    '    }',
    '  }',
    '',
    '  function recordReplyFinish(event): boolean {',
    '    let reply: { stopReason?: unknown } | undefined',
    '    const typed = lifecycleState.piTurnId !== undefined',
    "    if (typed && (event?.type !== 'agent_end' || !Array.isArray(event.messages) || pendingPiTurnId)) return false",
    '    for (const message of Array.isArray(event?.messages) ? event.messages : []) {',
    "      if (message?.role === 'assistant') reply = message",
    '    }',
    // Pi emits the finalized message object in both hooks, even when the assistant has no text.
    '    if (typed && (reply !== lifecycleState.piAssistantMessage || !isTurnInFlight())) return false',
    "    const finished = reply?.stopReason === 'stop' || reply?.stopReason === 'length'",
    "    lifecycleState.piReplyFinish = typed && reply?.stopReason === 'aborted'",
    "      ? { pi_stop_reason: 'aborted' }",
    '      : finished && !isOmpRuntime() ? { turn_completed_at: Date.now() } : undefined',
    '    return true',
    '  }',
    '',
    "  onStatus('session_before_compact', (event, ctx) => {",
    '    const replyFinishedAt = lifecycleState.piReplyFinish?.turn_completed_at',
    '    if (replyFinishedAt === undefined || isHeldByChildren() || pendingPiTurnId) return',
    // Why: overflow recovery retries the turn and queued messages continue it after the compaction.
    "    if (event?.willRetry === true || event?.reason === 'overflow') return",
    "    if (typeof ctx?.hasPendingMessages === 'function' && ctx.hasPendingMessages()) return",
    "    post('compaction_start', { turn_completed_at: replyFinishedAt })",
    '  })',
    ''
  ]
}
