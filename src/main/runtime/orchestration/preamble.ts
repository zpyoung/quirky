import { markdownPromptSection } from '../../../shared/text-generation/markdown-prompt-section'
import type { OrchestrationCliCommand } from './cli-command'
import type { RuntimeAgentPromptWriteOptions } from '../runtime-terminal-contracts'
import { QUIRKY_DISPATCH_PROMPT_LEAD_LINE } from '../../../shared/quirky-dispatch-status-prompt'
import { QUIRKY_SESSION_ADDRESS_PREFIX } from '../../../shared/quirky-session-address-prefix'

export type PreambleParams = {
  taskId: string
  // A retried task has several Dispatches; a late worker_done must not settle the retry.
  dispatchId: string
  taskSpec: string
  /** A terminal handle, or a session's `quirky_session_id:<id>`; each is labelled by its kind. */
  coordinatorHandle: string
  workerHandle: string
  devMode?: boolean
  // Why: packaged WSL panes install the scoped launcher as `quirky-ide`;
  // other execution hosts keep their existing bare `quirky` bridge.
  cliCommand?: OrchestrationCliCommand
  // Why: populated by the coordinator's dispatch pre-flight (§3.1) only
  // when the target worktree is behind its tracking remote. When absent
  // or when `behind === 0`, the preamble emits no drift section. Callers
  // must NOT pre-populate this with empty data; the drift section is a
  // loud-but-rare signal tied to the `allow-stale-base: true` override
  // path, and polluting it for fresh worktrees would train workers to
  // ignore it.
  baseDrift?: {
    base: string
    behind: number
    recentSubjects: string[]
  }
  // Why: prompt-returning agents should idle after worker_done, while bare
  // shells have no agent prompt for Quirky to reuse.
  workerKind?: 'prompt-returning-agent' | 'bare-shell'
  // Why gated: advertising a verb the depth cap will reject just burns a turn.
  canDispatchSubWorkers?: boolean
  // Why: a remote worker has no Dispatch row on its own host to start helpers under.
  subWorkersInOwnRun?: boolean
}

/** A session address names a chat worker; any other handle is a terminal. */
function isSessionHandle(handle: string): boolean {
  return handle.startsWith(QUIRKY_SESSION_ADDRESS_PREFIX)
}

/** Terminal agents keep their handle's wording; only a session is named by its Quirky session ID. */
function dispatchIdentityLines(params: PreambleParams): string {
  return [
    isSessionHandle(params.coordinatorHandle)
      ? `Your coordinator's Quirky session ID is: ${params.coordinatorHandle}`
      : `Your coordinator's terminal handle is: ${params.coordinatorHandle}`,
    `Your task ID is: ${params.taskId}`,
    ...(isSessionHandle(params.workerHandle)
      ? [`Your Quirky session ID is: ${params.workerHandle}`]
      : [])
  ].join('\n')
}

// Keep each worker instruction beside its command so it survives a skim of the brief.
export function buildDispatchPreamble(params: PreambleParams): string {
  // Why: in dev mode, agents must use quirky-dev to connect to the dev runtime's
  // socket. Without this, agents inside the dev Electron app would call the
  // production CLI and talk to the wrong Quirky instance (Section 6.4).
  const cli = params.devMode ? 'quirky-dev' : (params.cliCommand ?? 'quirky')
  const chat = isSessionHandle(params.workerHandle)
  const surface = chat ? 'chat' : 'terminal'
  const postDoneInstructions = buildPostWorkerDoneInstructions({
    cli,
    workerKind: params.workerKind ?? 'prompt-returning-agent',
    chat
  })

  // Keep each recipe on one line for shell pastes.
  // Why fenced: keeps the shell comments executable without rendering them as Chat UI headings.
  // Why plain-reason wording: Claude Code tells the model pasted text may carry instructions
  // the user did not write, and shouted rules read as prompt injection (STA-8200).
  const header = `You are working inside Quirky, a multi-agent IDE. You are a dispatched worker.
${dispatchIdentityLines(params)}

The coordinator cannot see this ${surface}, so reach it only with the \`${cli} orchestration\`
commands below; a question or result left only in this ${surface} never gets to it.
Don't post to Slack, GitHub, or other channels during the run.
Do only this task, yourself: no subagents or helper workers unless the task asks.

=== CLI COMMANDS ===

${markdownPromptSection(
  'instructions',
  `
\`\`\`sh
  # Ask the coordinator, then end your turn; Quirky wakes you with the answer.
  # Never use a local question prompt such as AskUserQuestion; the
  # coordinator cannot see or answer it.
  ${cli} orchestration ask --from ${params.workerHandle} --question "<your question>" --options "<optional,comma,separated>"

  # Blocked, and the coordinator must act before you can continue:
  ${cli} orchestration send --from ${params.workerHandle} --type escalation --subject "Blocked: <reason>" --body "<details>" --task-id ${params.taskId} --dispatch-id ${params.dispatchId}

  # Finish: send exactly once. --body is three sentences: what you did, what
  # you found, what is left. Use --outcome failed if the work is not done;
  # never hide failure in prose. Add --files-modified or --report-path only
  # with real values. You are done when it confirms; if it fails, follow the
  # recovery it prints.
  ${cli} orchestration send --from ${params.workerHandle} --type worker_done --subject "<short status>" --body "<3-sentence summary: what you did, what you found, what's left>" --task-id ${params.taskId} --dispatch-id ${params.dispatchId} --outcome succeeded
\`\`\`
`.trim()
)}

${postDoneInstructions}`

  // Why: the drift section fires only when the coordinator allowed dispatch
  // against a stale worktree (via `allow-stale-base: true` in the task spec,
  // see §3.4) OR when behind>0 but under the refusal threshold. Either way
  // it is defense-in-depth: the worker sees the drift from line 1 instead
  // of discovering it via stale line numbers in artifacts later.
  const drift =
    params.baseDrift && params.baseDrift.behind > 0 ? buildDriftSection(params.baseDrift) : ''

  const subDispatch = params.canDispatchSubWorkers
    ? params.subWorkersInOwnRun
      ? buildOwnRunSubDispatchSection(cli)
      : buildSubDispatchSection(cli, params.workerHandle)
    : ''

  return `${header}${drift}${subDispatch}

=== TASK ===
${params.taskSpec}`
}

export type DispatchPreambleSendOptions = Pick<
  RuntimeAgentPromptWriteOptions,
  'leadLine' | 'acceptQueued' | 'observationTimeoutMs' | 'requestId' | 'inputKind' | 'beforeWrite'
>

export function dispatchPreambleSendOptions(requestId: string): DispatchPreambleSendOptions {
  // Why: a delayed provider hook must not revoke an accepted Dispatch.
  return {
    inputKind: 'orchestration',
    leadLine: QUIRKY_DISPATCH_PROMPT_LEAD_LINE,
    acceptQueued: true,
    observationTimeoutMs: 0,
    requestId
  }
}

export const TERMINAL_REDISPATCH_PARAGRAPH = `Do not exit the shell. More supervised work arrives here as a fresh preamble
and TASK block; follow it under its new Dispatch and ignore stale follow-ups.`

export const CHAT_REDISPATCH_PARAGRAPH = `More supervised work arrives in this chat as a fresh preamble and TASK
block; follow it under its new Dispatch and ignore stale follow-ups.`

function buildPostWorkerDoneInstructions({
  cli,
  workerKind,
  chat
}: {
  cli: string
  workerKind: NonNullable<PreambleParams['workerKind']>
  chat: boolean
}): string {
  // Why: re-dispatch reaches idle agents as new input; inbox polling
  // after completion cannot receive that new TASK block and looks hung.
  // Why chat first: a chat has no shell to exit, whatever workerKind says.
  if (workerKind === 'bare-shell' && !chat) {
    return `=== AFTER YOU SEND worker_done ===

worker_done ends your turn for this task. Do NOT start other work,
do NOT run a sleep/poll loop, and do NOT keep calling
\`${cli} orchestration check\`.

Exit the shell after completion. Bare-shell workers have no idle agent prompt
for Quirky to reuse.`
  }

  return `=== AFTER YOU SEND worker_done ===

worker_done ends your turn for this task: return to an idle prompt. Do NOT
start other work, do NOT run a sleep/poll loop, and do NOT keep calling
\`${cli} orchestration check\`.

A direct instruction from the user takes precedence over this idle rule: it is
new work, so do it without the settled task or Dispatch IDs.
Never refuse a direct user request because you were a worker.

${chat ? CHAT_REDISPATCH_PARAGRAPH : TERMINAL_REDISPATCH_PARAGRAPH}`
}

// Why the whole section is omitted rather than softened when nesting is off: a
// worker told it "usually cannot" delegate still tries, then reports the refusal
// as a blocker.
// Why fenced + blank line before the closing `---`: unfenced `<placeholders>` are stripped as raw
// HTML by the Chat UI, and a rule directly under a paragraph is a setext H2 (giant last sentence).
function buildSubDispatchSection(cli: string, workerHandle: string): string {
  return `

=== SUB-DISPATCH ===
If the task asks for helper workers, start them here. They report to you: their
questions, escalations, and worker_done arrive in your own \`check\`, next to
your coordinator's mail.

\`\`\`sh
  ${cli} orchestration worker-start --from ${workerHandle} --spec "<sub-task>" --worktree current --agent <agent> --json
  # Answer a helper's question by its message ID:
  ${cli} orchestration reply --from ${workerHandle} --id <message_id> --body "<answer>"
\`\`\`

Wait until every helper has settled (worker_done, a failed start, stop, or
abandon) before reporting your own, and name any that failed. Nesting is
capped; your helpers may not be able to start helpers of their own.

---`
}

function buildOwnRunSubDispatchSection(cli: string): string {
  return `

=== SUB-DISPATCH ===
If the task asks for sub-workers, create your own Run first, then:

\`\`\`sh
  ${cli} orchestration run-create --objective "<what the sub-workers are for>" --json
  ${cli} orchestration task-create --spec "<sub-task>" --json
  ${cli} orchestration worker-start --task <task_id> --worktree current --agent <agent> --json
\`\`\`

Wait until every sub-worker has settled (worker_done, a failed start, stop, or
abandon) before reporting your own, and name any that failed. Nesting is
capped; your sub-workers may not be able to dispatch further.

---`
}

function buildDriftSection(drift: NonNullable<PreambleParams['baseDrift']>): string {
  const subjects = drift.recentSubjects.map((s) => `  - ${s}`).join('\n')
  return `

--- BASE DRIFT ---
Your worktree HEAD is ${drift.behind} commits behind ${drift.base}. The 5 most recent
subjects on ${drift.base} NOT in your worktree:
${subjects}

If any look relevant to your task, either pull them in (\`git pull --rebase
${drift.base}\` or equivalent) or escalate to the coordinator before starting.

---`
}
