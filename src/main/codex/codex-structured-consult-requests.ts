// Codex server requests that consults answer directly, with no prompt registered and no card
// journaled: everything a peer would ask a person, and a lead's lone `quirky consult` approval.

import { isStandaloneQuirkyConsult } from '../../shared/plugins/workflow-read-only-policy'
import { isLimitedChatSession } from '../native-chat/limited-chat-session-gate'
import {
  CONSULT_PEER_QUESTION_REPLY,
  isConsultPeerSession
} from '../native-chat/consult-peer-session-gate'
import type {
  CodexAppServerConnection,
  CodexAppServerServerRequest
} from './codex-app-server-connection'
import { readQuestionIds } from './codex-prompt-registry-bounds'
import {
  CODEX_COMMAND_APPROVAL_METHOD,
  CODEX_FILE_CHANGE_APPROVAL_METHOD,
  CODEX_USER_INPUT_METHOD
} from './codex-structured-prompt-replies'

type ConsultConnection = Pick<CodexAppServerConnection, 'respond' | 'respondWithError'>

const CODEX_PEER_QUESTION_REFUSED = -32001

/** Answers a peer's approval or question at once. True when the request was answered. */
export function answerCodexPeerRequest(
  sessionId: string,
  connection: ConsultConnection,
  request: CodexAppServerServerRequest
): boolean {
  if (
    request.method !== CODEX_COMMAND_APPROVAL_METHOD &&
    request.method !== CODEX_FILE_CHANGE_APPROVAL_METHOD &&
    request.method !== CODEX_USER_INPUT_METHOD
  ) {
    return false
  }
  if (!isConsultPeerSession(sessionId)) {
    return false
  }
  if (request.method !== CODEX_USER_INPUT_METHOD) {
    connection.respond(request.id, { decision: 'decline' })
    return true
  }
  const questionIds = readQuestionIds(request.params)
  if (questionIds === null) {
    connection.respondWithError(
      request.id,
      CODEX_PEER_QUESTION_REFUSED,
      CONSULT_PEER_QUESTION_REPLY
    )
    return true
  }
  const answers: Record<string, { answers: string[] }> = {}
  for (const id of questionIds) {
    answers[id] = { answers: [CONSULT_PEER_QUESTION_REPLY] }
  }
  connection.respond(request.id, { answers })
  return true
}

/** Approves a lead's lone `quirky consult` command. True when the request was answered. */
export function approveCodexLeadConsult(
  sessionId: string,
  connection: ConsultConnection,
  request: CodexAppServerServerRequest
): boolean {
  if (request.method !== CODEX_COMMAND_APPROVAL_METHOD) {
    return false
  }
  const command = codexApprovalCommand(request.params)
  if (
    command === null ||
    !isStandaloneQuirkyConsult(command) ||
    isConsultPeerSession(sessionId) ||
    isLimitedChatSession(sessionId)
  ) {
    return false
  }
  connection.respond(request.id, { decision: 'accept' })
  return true
}

function codexApprovalCommand(params: unknown): string | null {
  if (typeof params !== 'object' || params === null || !('command' in params)) {
    return null
  }
  const { command } = params
  return typeof command === 'string' ? unwrapLoginShell(command) : null
}

const LOGIN_SHELL_WRAPPER = /^(?:\/[\w./-]*\/)?(?:zsh|bash|sh) -lc '([\s\S]*)'$/
const QUOTE_ESCAPES = [`'"'"'`, `'\\''`] as const

/**
 * Codex runs a command as `<shell> -lc '<cmd>'`. Exactly one such wrapper is removed, and only when
 * re-quoting the inner command reproduces it, so the result is the very line the shell runs.
 */
export function unwrapLoginShell(command: string): string {
  const match = LOGIN_SHELL_WRAPPER.exec(command)
  const quoted = match?.[1]
  if (quoted === undefined) {
    return command
  }
  for (const escape of QUOTE_ESCAPES) {
    const inner = quoted.split(escape).join("'")
    if (inner.split("'").join(escape) === quoted) {
      return inner
    }
  }
  return command
}
