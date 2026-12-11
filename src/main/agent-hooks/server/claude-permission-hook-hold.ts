import type { IncomingMessage, ServerResponse } from 'node:http'
import { env } from 'node:process'
import { isSameAgentProcess } from '../../../shared/agent-process-presence'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'

export const CLAUDE_PERMISSION_HOOK_HEADER = 'x-quirky-claude-permission'
export const CLAUDE_PERMISSION_HOOK_VERSION = 'v1'
export const CLAUDE_PERMISSION_PREFLIGHT_PATH = '/hook/claude-permission-ready'
export const CLAUDE_PERMISSION_HOOK_TIMEOUT_SECONDS = 130
export const CLAUDE_PERMISSION_CURL_TIMEOUT_SECONDS = 126
// Leave Claude's own two-minute limit in place and return before curl's deadline.
const HOLD_BUDGET_MS = 122_000

export type ClaudePermissionDecision = 'allow' | 'deny'
export type ClaudePermissionHookChannel = {
  isOpen: () => boolean
  answer: (decision: ClaudePermissionDecision) => Promise<boolean>
  release: () => void
}
export type ClaudePermissionHolds = {
  canHold: () => boolean
  admit: (
    event: AgentHookEventPayload,
    open: () => ClaudePermissionHookChannel,
    toolInput: unknown
  ) => boolean
  observe: (event: AgentHookEventPayload, decisionHook?: boolean) => boolean
  retire: (paneKey: string) => void
}

export function claudePermissionReply(decision?: ClaudePermissionDecision): string {
  return decision
    ? JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PermissionRequest',
          decision:
            decision === 'allow'
              ? { behavior: 'allow' }
              : { behavior: 'deny', message: 'The coordinator denied this tool request.' }
        }
      })
    : '{}'
}

export class ClaudePermissionHookTransport {
  private holds: ClaudePermissionHolds | null = null
  private readonly releases = new Set<() => void>()

  set(holds: ClaudePermissionHolds | null): void {
    this.drain()
    this.holds = holds
  }

  canHold(): boolean {
    return this.holds?.canHold() === true
  }

  observe(event: AgentHookEventPayload, decisionHook: boolean): boolean {
    return this.holds?.observe(event, decisionHook) ?? false
  }

  accept(
    req: IncomingMessage,
    res: ServerResponse,
    event: AgentHookEventPayload,
    accepted: AgentHookEventPayload,
    raw: unknown
  ): boolean {
    const holds = this.holds
    const probe =
      env.QUIRKY_DARWIN_ADMISSION_PROBE === '1' &&
      req.headers[CLAUDE_PERMISSION_HOOK_HEADER] === CLAUDE_PERMISSION_HOOK_VERSION
    if (probe) {
      const sender = event.agentPresence?.process
      const owner = accepted.agentPresence
      const request = raw && typeof raw === 'object' && 'hook_event_name' in raw ? raw : undefined
      console.log(
        `[darwin-admission] transport holds=${!!holds} process-match=${!!sender && !!owner?.process && isSameAgentProcess(sender, owner.process)} owner-live=${!!owner && !owner.ended && !owner.suspended} local=${event.connectionId === null && !event.isReplay && !event.structuredHost && event.source === 'claude'} permission=${event.hookEventName === 'PermissionRequest' && request?.hook_event_name === 'PermissionRequest' && accepted.hookEventName === 'PermissionRequest'} tool-match=${!!request && 'tool_name' in request && request.tool_name === event.payload.toolName} plan=${!!request && 'permission_mode' in request && request.permission_mode === 'plan'} waiting=${accepted.payload.state === 'waiting'} tool-id-match=${accepted.toolUseId === event.toolUseId} prompt-match=${accepted.providerPromptId === event.providerPromptId} session-match=${accepted.providerSession?.id === event.providerSession?.id} launch-match=${accepted.launchToken === event.launchToken} response-live=${!res.destroyed}`
      )
    }
    if (!holds) {
      return false
    }
    const process = event.agentPresence?.process
    const owner = accepted.agentPresence
    if (
      !process ||
      !owner?.process ||
      !isSameAgentProcess(process, owner.process) ||
      event.connectionId !== null ||
      event.isReplay ||
      event.structuredHost ||
      event.source !== 'claude'
    ) {
      return false
    }
    if (
      owner.ended ||
      owner.suspended ||
      req.headers[CLAUDE_PERMISSION_HOOK_HEADER] !== CLAUDE_PERMISSION_HOOK_VERSION ||
      event.hookEventName !== 'PermissionRequest' ||
      !raw ||
      typeof raw !== 'object' ||
      !('hook_event_name' in raw) ||
      raw.hook_event_name !== 'PermissionRequest' ||
      !('tool_name' in raw) ||
      raw.tool_name !== event.payload.toolName ||
      ('permission_mode' in raw && raw.permission_mode === 'plan') ||
      accepted.hookEventName !== 'PermissionRequest' ||
      accepted.toolUseId !== event.toolUseId ||
      accepted.payload.state !== 'waiting' ||
      accepted.providerPromptId !== event.providerPromptId ||
      accepted.providerSession?.id !== event.providerSession?.id ||
      accepted.launchToken !== event.launchToken ||
      res.destroyed
    ) {
      return false
    }
    return holds.admit(
      event,
      () => this.open(req, res, holds, event.paneKey),
      'tool_input' in raw ? raw.tool_input : undefined
    )
  }

  drain(): void {
    for (const release of this.releases) {
      release()
    }
  }

  private open(
    req: IncomingMessage,
    res: ServerResponse,
    holds: ClaudePermissionHolds,
    paneKey: string
  ): ClaudePermissionHookChannel {
    let settled = false
    const expiresAt = Date.now() + HOLD_BUDGET_MS
    const isOpen = () => !settled && !res.destroyed && !res.writableEnded && Date.now() < expiresAt
    const finish = (decision?: ClaudePermissionDecision): Promise<boolean> => {
      if (settled) {
        return Promise.resolve(false)
      }
      if (decision && !isOpen()) {
        void finish()
        return Promise.resolve(false)
      }
      settled = true
      cleanup()
      if (res.destroyed || res.writableEnded) {
        return Promise.resolve(false)
      }
      const reply = claudePermissionReply(decision)
      const { promise, resolve } = Promise.withResolvers<boolean>()
      res.once('finish', () => resolve(true))
      res.once('close', () => resolve(res.writableFinished))
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(reply)
      return promise
    }
    const release = () => {
      void finish()
    }
    const cleanup = () => {
      clearTimeout(timer)
      this.releases.delete(release)
      holds.retire(paneKey)
    }
    // The request body is complete; replace the body slowloris timer with the hold deadline.
    req.setTimeout(0)
    const timer = setTimeout(release, HOLD_BUDGET_MS)
    timer.unref()
    this.releases.add(release)
    res.once('close', () => {
      if (!settled) {
        settled = true
        cleanup()
      }
    })
    return { isOpen, answer: finish, release }
  }
}
