import type { AgentJournalStatusItem } from '../../shared/agent-session-journal-types'
import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../native-chat/agent-session-journal/journal-payload-bounds'
import type {
  CodexAppServerConnection,
  CodexAppServerServerRequest
} from './codex-app-server-connection'
import { readRecord } from './codex-item-field-readers'
import { CODEX_USER_INPUT_METHOD } from './codex-prompt-registry'
import { readQuestionIds } from './codex-prompt-registry-bounds'

/** What Codex reads as the answer, since it isn't certain to show its model an error's message. */
export const CODEX_SECRET_QUESTION_REPLY =
  "The user wasn't asked: Quirky can't take secret input yet. Don't ask for the secret as an ordinary question or in chat. Continue without it, or say what is needed so the user can supply it another way, such as an environment variable or signing in from a terminal. Ask any other questions again without the secret one."

const CODEX_SECRET_QUESTION_NOTICE =
  "Codex asked for a secret, such as a password or token. Quirky can't take secrets safely yet, so it told Codex to continue without it."

/** Whether a `requestUserInput` request marks any of its questions as secret. */
export function asksForCodexSecret(params: unknown): boolean {
  const questions = readRecord(params).questions
  return (
    Array.isArray(questions) && questions.some((question) => readRecord(question).isSecret === true)
  )
}

/** Refuses a request with a secret question, so its answer is never shown or saved. True when refused. */
export function refuseCodexSecretQuestion(
  connection: Pick<CodexAppServerConnection, 'respond' | 'respondWithError'>,
  request: CodexAppServerServerRequest
): boolean {
  if (request.method !== CODEX_USER_INPUT_METHOD || !asksForCodexSecret(request.params)) {
    return false
  }
  const questionIds = readQuestionIds(request.params)
  if (questionIds === null) {
    connection.respondWithError(request.id, -32001, CODEX_SECRET_QUESTION_REPLY)
    return true
  }
  const answers = Object.fromEntries(
    questionIds.map((id) => [id, { answers: [CODEX_SECRET_QUESTION_REPLY] }])
  )
  connection.respond(request.id, { answers })
  return true
}

/** The chat row that tells you Codex asked for a secret and was refused. */
export function codexSecretRefusalRowBody(params: unknown): AgentJournalStatusItem {
  return {
    kind: 'status',
    tone: 'notice',
    text: CODEX_SECRET_QUESTION_NOTICE,
    providerFrame: {
      provider: 'codex',
      kind: `request:${CODEX_USER_INPUT_METHOD}`,
      payload: boundPayload(JSON.stringify(params), PROVIDER_FRAME_PAYLOAD_LIMITS)
    }
  }
}
