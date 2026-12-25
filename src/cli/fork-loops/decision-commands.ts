import {
  ADAPTIVE_LOOP_CHANNELS,
  LOOP_DRAFT_PROMPT_LIMIT,
  type LoopObjectiveDraft
} from '../../shared/fork-loops/adaptive-loop-api'
import { hasUnknownGoal } from '../../shared/fork-loops/adaptive-loop-view'
import { LOOPS_CHANNELS, type IterationDetail } from '../../shared/fork-loops/api'
import {
  LOOPS_DECISIONS_RUNTIME_CAPABILITY,
  LOOPS_OBJECTIVE_DRAFT_RUNTIME_CAPABILITY,
  LOOPS_RUNTIME_CAPABILITY
} from '../../shared/fork-loops/capability'
import {
  LOOP_UNAVAILABLE_ACTION_TEXT,
  loopActionAvailability
} from '../../shared/fork-loops/loop-action-availability'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { RuntimeStatus } from '../../shared/runtime-types'
import { isTuiAgent } from '../../shared/tui-agent-config'
import { GLOBAL_FLAGS, type CommandSpec } from '../args'
import type { CommandHandler, HandlerContext } from '../dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime/types'
import { terminalConfirmFor, type TerminalConfirm } from '../terminal-confirmation'
import {
  formatDecisionPreview,
  formatLoopIterations,
  formatObjectiveDraft
} from './adaptive-format'
import { formatLoopChange } from './format'
import { resolveLoopWorktreeId } from './loop-worktree-argument'

const DEFAULT_ITERATIONS = 20
const MAX_ITERATIONS = 200
// a little longer than the host gives its model call
const DRAFT_TIMEOUT_MS = 130_000

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

const unsupported = (feature: string): string =>
  `The running Quirky runtime doesn't support ${feature}. Update Quirky on the host.`

async function requireCapability(
  context: HandlerContext,
  capability: string,
  reason: string
): Promise<readonly string[]> {
  const status = await context.client.call<RuntimeStatus>('status.get')
  const capabilities = status.result.capabilities ?? []
  if (!capabilities.includes(capability)) {
    throw new RuntimeClientError('incompatible_runtime', reason)
  }
  return capabilities
}

/** Guards against an accident, not an attacker: the host decides who may answer. */
async function confirmApproval(
  loop: LoopSnapshot,
  decisionId: string,
  capabilities: readonly string[],
  confirm: TerminalConfirm | undefined
): Promise<void> {
  if (loop.tab && process.env.QUIRKY_PANE_KEY === loop.tab.paneKey) {
    throw invalid("A loop's own terminal can't approve its decision. Approve it in Quirky.")
  }
  const pending = loop.ownerDecisions?.pending
  if (pending?.id !== decisionId) {
    throw new RuntimeClientError(
      'loop_decision_stale',
      'This decision was already answered or replaced. See it with `quirky loop show`.'
    )
  }
  const approve = loopActionAvailability('approve-decision', {
    loop,
    capabilities,
    contact: 'live'
  })
  if (!approve.available) {
    throw new RuntimeClientError(
      'loop_config_unsupported',
      LOOP_UNAVAILABLE_ACTION_TEXT[approve.reason]
    )
  }
  if (!confirm) {
    throw invalid('Only a person at a terminal can approve a decision. Approve it in Quirky.')
  }
  const question = [pending.title, ...formatDecisionPreview(pending), 'Approve this? [y/N] ']
  if (!(await confirm(question.join('\n')))) {
    throw invalid('Not approved. The decision is still pending.')
  }
}

export const LOOP_DECISION_HANDLERS: Record<string, CommandHandler> = {
  'loop decide': async (context) => {
    const { flags, client, json } = context
    const loopId = getRequiredStringFlag(flags, 'loop-id')
    const decisionId = getRequiredStringFlag(flags, 'decision')
    const approves = flags.get('approve') === true
    if (approves === (flags.get('decline') === true)) {
      throw invalid('Pass either --approve or --decline')
    }
    const capabilities = await requireCapability(
      context,
      LOOPS_DECISIONS_RUNTIME_CAPABILITY,
      LOOP_UNAVAILABLE_ACTION_TEXT['host-too-old']
    )
    if (approves) {
      const { result } = await client.call<LoopSnapshot>(LOOPS_CHANNELS.get, { loopId })
      await confirmApproval(result, decisionId, capabilities, terminalConfirmFor(json))
    }
    const response = await client.call<LoopSnapshot>(ADAPTIVE_LOOP_CHANNELS.decide, {
      loopId,
      decisionId,
      answer: approves ? 'approve' : 'decline'
    })
    printResult(response, json, (loop) =>
      approves
        ? formatLoopChange('Approved the decision for', loop)
        : `${formatLoopChange('Declined the decision for', loop)}\nThe loop stays paused. Continue it with: quirky loop resume ${loop.id}`
    )
  },
  'loop iterations': async (context) => {
    const { flags, client, json } = context
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit') ?? DEFAULT_ITERATIONS
    if (limit > MAX_ITERATIONS) {
      throw invalid(`--limit must be at most ${MAX_ITERATIONS}`)
    }
    await requireCapability(context, LOOPS_RUNTIME_CAPABILITY, unsupported('loops'))
    const loopId = getRequiredStringFlag(flags, 'loop-id')
    const response = await client.call<IterationDetail[]>(LOOPS_CHANNELS.iterations, {
      loopId,
      limit
    })
    const needsNames = !json && response.result.some(({ adaptive }) => adaptive !== undefined)
    const loop = needsNames
      ? (await client.call<LoopSnapshot>(LOOPS_CHANNELS.get, { loopId })).result
      : undefined
    const goal = loop && !hasUnknownGoal(loop) ? loop.config.adaptive : undefined
    printResult(response, json, (iterations) =>
      formatLoopIterations(iterations, goal, loop?.objective?.revision)
    )
  },
  'loop draft': async (context) => {
    const { flags, client, json } = context
    const agent = getRequiredStringFlag(flags, 'agent')
    if (!isTuiAgent(agent)) {
      throw invalid(`--agent "${agent}" is not a supported agent`)
    }
    const prompt = getRequiredStringFlag(flags, 'prompt')
    if (prompt.length > LOOP_DRAFT_PROMPT_LIMIT) {
      throw invalid(`--prompt must be at most ${LOOP_DRAFT_PROMPT_LIMIT} characters`)
    }
    await requireCapability(
      context,
      LOOPS_OBJECTIVE_DRAFT_RUNTIME_CAPABILITY,
      unsupported('suggesting a loop goal')
    )
    const worktreeId = await resolveLoopWorktreeId(
      context,
      getOptionalStringFlag(flags, 'worktree') ?? 'current'
    )
    const response = await client.call<LoopObjectiveDraft>(
      ADAPTIVE_LOOP_CHANNELS.draftObjective,
      { worktreeId, agent, prompt },
      { timeoutMs: DRAFT_TIMEOUT_MS }
    )
    printResult(response, json, (draft) => formatObjectiveDraft(draft, agent))
  }
}

const EXAMPLE_LOOP = 'loop_01J000000000000000000000'

export const LOOP_DECISION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['loop', 'decide'],
    summary: 'Answer a change an adaptive loop is asking about',
    usage: 'quirky loop decide <loopId> --decision <decisionId> (--approve | --decline) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id', 'decision', 'approve', 'decline'],
    booleanFlags: ['approve', 'decline'],
    positionalArgs: ['loop-id'],
    notes: [
      '`quirky loop show` prints the pending decision, its id and the answers this host accepts.',
      'Declining changes nothing, and the loop stays paused until you resume it.',
      "Approving asks for confirmation at a terminal, and the loop's own terminal can't do it."
    ],
    examples: [`quirky loop decide ${EXAMPLE_LOOP} --decision 1f0c --decline`]
  },
  {
    path: ['loop', 'iterations'],
    summary: 'Show what was measured after each iteration and what the loop did next',
    usage: 'quirky loop iterations <loopId> [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id', 'limit'],
    positionalArgs: ['loop-id'],
    notes: [`Shows the last ${DEFAULT_ITERATIONS} iterations unless you pass --limit.`],
    examples: [`quirky loop iterations ${EXAMPLE_LOOP} --limit 5`]
  },
  {
    path: ['loop', 'draft'],
    summary: 'Suggest a goal for a prompt without starting anything',
    usage: 'quirky loop draft --agent <agent> --prompt <text> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'agent', 'prompt', 'worktree'],
    notes: [
      'Uses one short model call. No suggested command is run and no loop is created.',
      'Pass the goal to `quirky loop create --objective-file` after you have read its commands.'
    ],
    examples: ['quirky loop draft --agent claude --prompt "Make the parser tests pass"']
  }
]
