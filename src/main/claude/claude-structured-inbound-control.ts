import type { CanUseTool, OnUserDialog, PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import { bridgeClaudeAsk } from '../fork-ask-question-tool/native-bridge/claude-native-ask-bridge'
import { isLimitedChatSession } from '../native-chat/limited-chat-session-gate'
import {
  WORKFLOW_READ_ONLY_DENY_REASON,
  workflowToolDecision,
  isStandaloneQuirkyConsult,
  peerToolDecision
} from '../../shared/plugins/workflow-read-only-policy'
import { workflowReadOnlyGateNow } from '../native-chat/workflows/workflow-read-only-gate'
import {
  workflowInputFromClaudeTool,
  peerInputFromClaudeTool
} from '../native-chat/workflows/workflow-tool-mapping'
import {
  CONSULT_PEER_QUESTION_REPLY,
  CONSULT_PEER_READ_ONLY_REASON,
  isReadOnlySession,
  READ_ONLY_CHAT_REASON,
  readOnlySessionHold
} from '../native-chat/read-only-session-gate'
import { createStructuredAgentSessionLogger } from '../native-chat/agent-session-wire/structured-agent-session-logger'
import {
  AVATAR_TOOL_DENY_REASON,
  AVATAR_TOOL_FULL_NAME,
  isAvatarSession
} from '../avatar/avatar-launch-binding'
import type { ClaudeReadOnlyCallRefusal } from './claude-isolated-tool-access'
import type { ClaudePromptRegistry } from './claude-structured-prompt-replies'
import type { ClaudeStructuredSessionEvent } from './claude-structured-session-state'
import {
  claudePermissionPresentation,
  claudePermissionSubject
} from './claude-permission-presentation'

export type ClaudePermissionCallbackDeps = {
  sessionId: string
  prompts: ClaudePromptRegistry
  emit: (event: ClaudeStructuredSessionEvent) => void
  /** The launch's own judge of a read-only chat's calls. Absent, such a chat may make none. */
  readOnlyCallRefusal?: ClaudeReadOnlyCallRefusal
}

function denySafeResult(toolUseId: string | undefined): PermissionResult {
  return {
    behavior: 'deny',
    message: 'Quirky could not decode this permission request.',
    ...(toolUseId ? { toolUseID: toolUseId } : {})
  }
}

/**
 * While the chat's workflow is read-only the gate decides first: it refuses an edit outside the
 * scratch folder, lets `quirky plugin chat` and plain reads through, and leaves the rest to `inner`.
 * A chat with no read-only workflow reaches `inner` in the same tick, as if ungated.
 */
function gateWorkflowReadOnly(sessionId: string, inner: CanUseTool): CanUseTool {
  // read at acquisition so the first permission request finds the answer cached
  void Promise.resolve(workflowReadOnlyGateNow(sessionId)).catch(() => {
    // A request retries a failed prefetch before it can reach the permission handler.
  })
  return (toolName, input, options) => {
    const pending = workflowReadOnlyGateNow(sessionId)
    if (pending === null) {
      return inner(toolName, input, options)
    }
    return Promise.resolve(pending).then((gate) => {
      if (!gate) {
        return inner(toolName, input, options)
      }
      const verdict = workflowToolDecision(workflowInputFromClaudeTool(gate, toolName, input))
      if (verdict === 'deny') {
        createStructuredAgentSessionLogger().warn('a read-only workflow refused a tool call', {
          scope: 'workflow-gate',
          sessionId,
          toolName
        })
        return {
          behavior: 'deny',
          message: WORKFLOW_READ_ONLY_DENY_REASON,
          toolUseID: options.toolUseID
        } satisfies PermissionResult
      }
      if (verdict === 'allow') {
        return {
          behavior: 'allow',
          updatedInput: input,
          toolUseID: options.toolUseID
        } satisfies PermissionResult
      }
      return inner(toolName, input, options)
    })
  }
}

const CLAUDE_QUESTION_TOOL = 'AskUserQuestion'

/**
 * A consult peer or a read-only chat runs unattended: it may read and search, the chat only in its
 * own folder, and everything else is refused at once without a prompt. Backs up the launch-time
 * tool allowlist, which managed settings can widen.
 */
function gateReadOnly(
  { sessionId, readOnlyCallRefusal = () => READ_ONLY_CHAT_REASON }: ClaudePermissionCallbackDeps,
  inner: CanUseTool
): CanUseTool {
  return (toolName, input, options) => {
    const hold = readOnlySessionHold(sessionId)
    if (!hold) {
      return inner(toolName, input, options)
    }
    const peerReason =
      toolName === CLAUDE_QUESTION_TOOL
        ? CONSULT_PEER_QUESTION_REPLY
        : CONSULT_PEER_READ_ONLY_REASON
    const isReading = peerToolDecision(peerInputFromClaudeTool(toolName)) === 'allow'
    const refusal =
      hold === 'read-only-chat'
        ? readOnlyCallRefusal(toolName, input)
        : isReading
          ? null
          : peerReason
    if (refusal === null) {
      return Promise.resolve({
        behavior: 'allow',
        updatedInput: input,
        toolUseID: options.toolUseID
      } satisfies PermissionResult)
    }
    return Promise.resolve({
      behavior: 'deny',
      message: refusal,
      toolUseID: options.toolUseID
    } satisfies PermissionResult)
  }
}

/** A lead's lone `quirky consult` runs without a prompt: the consult budget is its only gate. Not in
 *  a chat with a limit, which can't count what a consult spends. */
function approveLeadConsult(sessionId: string, inner: CanUseTool): CanUseTool {
  return (toolName, input, options) => {
    const command = toolName === 'Bash' ? commandInput(input) : undefined
    if (
      command !== undefined &&
      isStandaloneQuirkyConsult(command) &&
      !isReadOnlySession(sessionId) &&
      !isLimitedChatSession(sessionId)
    ) {
      return Promise.resolve({
        behavior: 'allow',
        updatedInput: input,
        toolUseID: options.toolUseID
      } satisfies PermissionResult)
    }
    return inner(toolName, input, options)
  }
}

function commandInput(input: Record<string, unknown>): string | undefined {
  const { command } = input
  return typeof command === 'string' ? command : undefined
}

/**
 * The avatar's session may call only its `quirky` tool, which the gate inside it checks, so that
 * call is allowed without a prompt; every other tool is denied. Any other chat reaches `inner`.
 */
function gateAvatarTools(sessionId: string, inner: CanUseTool): CanUseTool {
  return (toolName, input, options) => {
    if (!isAvatarSession(sessionId)) {
      return inner(toolName, input, options)
    }
    if (toolName === AVATAR_TOOL_FULL_NAME) {
      return Promise.resolve({
        behavior: 'allow',
        updatedInput: input,
        toolUseID: options.toolUseID
      } satisfies PermissionResult)
    }
    createStructuredAgentSessionLogger().warn('the avatar was refused a tool', {
      scope: 'avatar-gate',
      sessionId,
      toolName
    })
    return Promise.resolve({
      behavior: 'deny',
      message: AVATAR_TOOL_DENY_REASON,
      toolUseID: options.toolUseID
    } satisfies PermissionResult)
  }
}

/**
 * Build the SDK permission callbacks from the session-local prompt registry.
 *
 * A decodable `can_use_tool` becomes a durable prompt whose `settle` resolves this callback;
 * a malformed one is denied without registering. The SDK's abort signal fires on
 * `control_cancel_request` (a cancelled turn), which forgets the prompt and settles it with
 * `null` — never authorizing a tool. A late answer after abort finds no prompt and is refused
 * by `answerClaudePrompt`. `onUserDialog` is deny-safe; the CLI only emits dialog kinds Quirky
 * declares in `supportedDialogKinds`, which is empty.
 */
export function buildClaudePermissionCallbacks(deps: ClaudePermissionCallbackDeps): {
  canUseTool: CanUseTool
  onUserDialog: OnUserDialog
} {
  const canUseTool: CanUseTool = (toolName, input, options) =>
    new Promise<PermissionResult | null>((resolve) => {
      let cancel = (): void => {}
      const settle = (response: PermissionResult | null): void => {
        options.signal.removeEventListener('abort', cancel)
        resolve(response)
      }
      // Classify first so later permission-mode policy cannot swallow a plan proposal.
      const subject = claudePermissionSubject(toolName, input)
      const prompt = deps.prompts.register({
        ...claudePermissionPresentation(options),
        ...(subject ? { subject } : {}),
        requestId: options.requestId,
        toolName,
        toolUseId: options.toolUseID,
        input,
        suggestions: options.suggestions ?? [],
        settle,
        ...(options.agentID ? { agentId: options.agentID } : {})
      })
      if (!prompt) {
        settle(denySafeResult(options.toolUseID))
        return
      }
      cancel = (): void => {
        if (deps.prompts.forgetIfPending(prompt)) {
          deps.emit({
            type: 'prompt-cancelled',
            sessionId: deps.sessionId,
            promptKey: prompt.promptKey
          })
          // Null is the SDK's "no response written" sentinel: a cancelled request must not
          // be answered, only forgotten.
          settle(null)
        }
      }
      if (options.signal.aborted) {
        // No abort event can still fire, so registering a listener would park the callback
        // forever behind a prompt nothing will answer.
        cancel()
        return
      }
      options.signal.addEventListener('abort', cancel, { once: true })
      deps.emit({ type: 'prompt', sessionId: deps.sessionId, prompt })
    })

  const onUserDialog: OnUserDialog = () => Promise.resolve({ behavior: 'cancelled' })

  return {
    canUseTool: gateAvatarTools(
      deps.sessionId,
      gateReadOnly(
        deps,
        gateWorkflowReadOnly(
          deps.sessionId,
          approveLeadConsult(deps.sessionId, bridgeClaudeAsk(deps.sessionId, canUseTool))
        )
      )
    ),
    onUserDialog
  }
}
