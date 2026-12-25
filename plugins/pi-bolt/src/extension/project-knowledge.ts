import {
  defineHarnessModule,
  HarnessBridgeError,
  type HarnessModuleBridge,
  type HarnessToolResult,
  type KnowledgeCheckBar,
  type KnowledgeProposal,
  type KnowledgeRefusal
} from '@quirky/plugin-sdk/harness-bridge'
import { list, member, text } from './pi-event-values'
import { WorkFocus } from './work-focus'

const TOOL = 'project_knowledge'
const ANSWER_MS = 4_000
/** Quirky first waits for the run's own checks to be judged. */
const REVIEW_MS = 25_000
/** This many characters in a row are no coincidence. */
const COPIED_LENGTH = 120
const THINKING_KEPT = 200_000

const KINDS: readonly KnowledgeProposal['kind'][] = [
  'decision',
  'invariant',
  'failure-mode',
  'guidance',
  'pattern',
  'preference'
]
const CONFIDENCES: readonly KnowledgeProposal['confidence'][] = ['low', 'medium', 'high']

const string = (description: string) => ({ type: 'string', description })
const strings = (maxItems: number, description: string) => ({
  type: 'array',
  items: { type: 'string' },
  maxItems,
  description
})

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: { type: 'string', enum: ['propose', 'report_conflict'] },
    kind: { type: 'string', enum: KINDS },
    text: string('propose: one fact in plain words, without secrets or your reasoning'),
    paths: strings(8, 'propose: files or globs in the workspace it is about'),
    symbols: strings(16, 'propose: names of functions, types or settings it is about'),
    confidence: { type: 'string', enum: CONFIDENCES },
    check_id: string(
      'propose: the repository check that fails before and passes after a change you make to paths with edit or write; for an invariant, a failure-mode or a pattern'
    ),
    stale_when_changed: strings(
      4,
      'propose: existing files, not folders or globs, whose next change makes this worth a new look'
    ),
    supersedes: string('propose: the id of the knowledge entry this one replaces'),
    source: {
      type: 'object',
      additionalProperties: false,
      required: ['locator', 'revision', 'label'],
      description: 'propose: the resource it was taken from, if any',
      properties: {
        locator: string('its stable id or address'),
        revision: string('the revision you read'),
        digest: string('SHA-256 of what you read, in hex'),
        label: string('what a person calls it')
      }
    },
    id: string('report_conflict: the id of the knowledge entry'),
    where: string('report_conflict: the instruction file it goes against, or "pinned"'),
    quote: string('report_conflict: the exact words there that it goes against')
  }
}

const REFUSED: Record<KnowledgeRefusal, string> = {
  changed: 'It changed meanwhile.',
  'cannot-watch':
    'stale_when_changed takes single files that are in the workspace now, not folders, globs or links. Name those, or leave it out.',
  'looks-like-credential': 'It looks like it holds a password or key. Leave that out.',
  'looks-like-reasoning': 'It holds private reasoning. State only the fact.',
  'too-long': 'It is too long. State one fact in at most 1,200 bytes.',
  full: 'Too many proposals already wait for the person. Don’t propose more now.',
  known: 'The project already knows this.',
  'rejected-before': 'The person rejected this before. Don’t propose it again.',
  'unknown-entry': 'There is no entry with the id in supersedes.',
  'no-project': 'This chat’s folder belongs to no project.',
  unavailable: 'Quirky can’t save it right now.'
}
/** Follows "No chat uses it until the person approves it", for a proposal that names a check. */
const CHECK_COUNTS =
  ' or that check fails before a change you make to those paths with edit or write, and passes after it.'
const CHECK_BARRED: Record<KnowledgeCheckBar, string> = {
  kind: '. A check can only show an invariant, a failure-mode or a pattern, so check_id changes nothing here.',
  'no-paths':
    '. Without paths Quirky can’t tell which change check_id is about, so it changes nothing here.',
  'from-source': '. What comes from a source needs the person, whatever check_id shows.',
  'replaces-approved':
    '. The person approved the entry it replaces, so they decide, whatever check_id shows.'
}
const CONFLICT = {
  held: 'Quirky found those words and now holds the entry back wherever they stand.',
  'not-found':
    'Quirky didn’t find those exact words there, so nothing changed. Quote them as they stand in AGENTS.md, CLAUDE.md or the pinned context.',
  'unknown-entry': 'No entry with that id is in force.',
  unavailable: 'Quirky can’t save that right now.'
}

type Bridge = HarnessModuleBridge<'project-knowledge'>

const answer = (said: string, isError = false): HarnessToolResult => ({
  text: said,
  details: {},
  isError
})
const texts = (value: unknown): string[] =>
  list(value).flatMap((each) => (text(each)?.trim() ? [text(each)?.trim() ?? ''] : []))
const collapsed = (value: string): string => value.replace(/\s+/g, ' ')

/** What the model thought to itself, newest last, without what is too long ago to keep. */
function thoughtsIn(messages: readonly unknown[]): string {
  const thoughts = messages.flatMap((message) =>
    list(member(message, 'content')).flatMap((part) => text(member(part, 'thinking')) || [])
  )
  return collapsed(thoughts.join('\n')).slice(-THINKING_KEPT)
}

/** Whether `said` repeats a long run of what the model thought to itself. */
function copiesThinking(said: string, thinking: string): boolean {
  const words = collapsed(said)
  for (let at = 0; at + COPIED_LENGTH <= words.length; at += 20) {
    if (thinking.includes(words.slice(at, at + COPIED_LENGTH))) {
      return true
    }
  }
  return false
}

function proposalFrom(params: unknown): KnowledgeProposal | string {
  const kind = KINDS.find((known) => known === member(params, 'kind'))
  const said = text(member(params, 'text'))?.trim()
  const confidence = CONFIDENCES.find((known) => known === member(params, 'confidence'))
  if (!kind || !said || !confidence) {
    return 'Nothing was proposed. To propose, give kind, text and confidence.'
  }
  const source = member(params, 'source')
  const locator = text(member(source, 'locator'))
  const revision = text(member(source, 'revision'))
  const label = text(member(source, 'label'))
  const supersedes = text(member(params, 'supersedes'))
  const checkId = text(member(params, 'check_id'))
  return {
    kind,
    text: said,
    confidence,
    scope: { paths: texts(member(params, 'paths')), symbols: texts(member(params, 'symbols')) },
    conditions: texts(member(params, 'stale_when_changed')).map((path) => ({
      kind: 'file-changed',
      path
    })),
    ...(supersedes ? { supersedes } : {}),
    ...(checkId ? { checkId } : {}),
    ...(locator && revision && label
      ? {
          resource: {
            locator,
            revision,
            digest: text(member(source, 'digest')) ?? null,
            provenance: { label }
          }
        }
      : {})
  }
}

async function propose(
  bridge: Bridge,
  params: unknown,
  callId: string,
  thinking: string
): Promise<HarnessToolResult> {
  const proposal = proposalFrom(params)
  if (typeof proposal === 'string') {
    return answer(proposal, true)
  }
  if (copiesThinking(proposal.text, thinking)) {
    return answer(`Not saved. ${REFUSED['looks-like-reasoning']}`, true)
  }
  const kept = await bridge.request('propose', { callId, proposal }, { timeoutMs: ANSWER_MS })
  if (kept.status === 'refused') {
    return answer(`Not saved. ${REFUSED[kept.reason]}`, true)
  }
  const check = kept.checkBar ? CHECK_BARRED[kept.checkBar] : proposal.checkId ? CHECK_COUNTS : '.'
  return answer(`Proposed as ${kept.id}. No chat uses it until the person approves it${check}`)
}

/** The text of a message a person sent; undefined for any other. */
function personSaid(message: unknown): string | undefined {
  const content = member(message, 'content')
  return member(message, 'role') === 'user'
    ? (text(content) ??
        list(content)
          .flatMap((part) => text(member(part, 'text')) ?? [])
          .join('\n'))
    : undefined
}

async function reportConflict(bridge: Bridge, params: unknown): Promise<HarnessToolResult> {
  const id = text(member(params, 'id'))
  const where = text(member(params, 'where'))
  const quote = text(member(params, 'quote'))
  if (!id || !where || !quote) {
    return answer('Nothing was reported. Give id, where and quote.', true)
  }
  const { status } = await bridge.request(
    'report-conflict',
    { id, where, quote },
    { timeoutMs: ANSWER_MS }
  )
  return answer(CONFLICT[status], status !== 'held')
}

function failed(error: unknown): HarnessToolResult {
  if (!(error instanceof HarnessBridgeError)) {
    throw error
  }
  return error.code === 'invalid'
    ? answer(
        'Not saved: Quirky can’t read it. Paths have to be inside the workspace, names have to be single words, and a quote needs at least 12 characters.',
        true
      )
    : answer('Quirky didn’t confirm it, so it may not be saved. Carry on without it.', true)
}

/** Lets the agent propose what later chats of the project should know. Quirky keeps the entries,
 *  decides which are in force, and sends the few that fit the work with the pinned context. */
export const projectKnowledge = defineHarnessModule({
  id: 'project-knowledge',
  start(bridge) {
    const focus = new WorkFocus()
    const calls = new Map<string, unknown>()
    let thinking: string | null = null
    let latest = 0
    let waiting = 0
    let nameTaken = false

    const showStanding = (): void =>
      bridge.showStatus(
        nameTaken
          ? `Project knowledge is off: another tool here is already named ${TOOL}`
          : waiting > 0
            ? `Knowledge: ${waiting} waiting for your review`
            : null
      )

    /** Tells Quirky what the person asks now, which it chooses the next request’s entries by. */
    const heard = (message: string | undefined): void => {
      if (message !== undefined && focus.asked(message)) {
        bridge.report('focus', focus.report())
      }
    }

    const review = async (): Promise<void> => {
      latest += 1
      const asked = latest
      const looked = await bridge
        .request('review', {}, { timeoutMs: REVIEW_MS })
        .catch(() => ({ waiting: 0 }))
      if (asked === latest) {
        waiting = looked.waiting
        showStanding()
      }
    }

    bridge.hook('before_agent_start', ({ prompt }) => {
      calls.clear()
      heard(prompt)
    })
    bridge.on('message_end', ({ message }, { sessionManager }) => {
      // A message sent while the agent works starts no run, so this is the only sign of it.
      heard(personSaid(message))
      // Pi's saved chat has what was thought before a restart, or while this module was off.
      thinking ??= thoughtsIn(sessionManager.getEntries().map((entry) => member(entry, 'message')))
      const thought = thoughtsIn([message])
      if (thought) {
        thinking = `${thinking} ${thought}`.slice(-THINKING_KEPT)
      }
    })
    bridge.on('tool_execution_start', ({ toolCallId, args }) => {
      calls.set(toolCallId, args)
    })
    bridge.on('tool_execution_end', ({ toolCallId, toolName, isError }) => {
      const args = calls.get(toolCallId)
      calls.delete(toolCallId)
      if (!isError && focus.changed(toolName, args)) {
        bridge.report('focus', focus.report())
      }
    })
    // Not returned: Quirky answers once this run has ended, so Pi must not wait for it.
    bridge.on('agent_settled', () => void review())
    bridge.onTurnedOff(() => {
      calls.clear()
      thinking = null
      waiting = 0
      nameTaken = false
    })
    bridge.onCommand('show-waiting', (now) => {
      const shown = waiting > 0
      if (shown) {
        waiting = now.waiting
        showStanding()
      }
      return { shown }
    })

    bridge.offerTool({
      name: TOOL,
      label: 'Project knowledge',
      description:
        'Propose one fact that later chats on this project should know, such as a decision, an invariant, a known failure, guidance, a pattern or a preference. Or report that an entry you were given goes against an instruction. A proposal waits for the person, or for a check that fails before your change and passes after it.',
      promptSnippet: 'Propose a lasting fact about this project, or report one that is wrong',
      promptGuidelines: [
        'Use project_knowledge only for what a later chat could not easily read from the code, and at most once or twice a run. Never put secrets, personal data or your own reasoning in it.',
        'After fixing a bug, use project_knowledge with the check that failed before your fix and passes after it.'
      ],
      parameters: PARAMETERS,
      onNameTaken: () => {
        nameTaken = true
        showStanding()
      },
      execute: (params, { toolCallId }) =>
        (member(params, 'action') === 'report_conflict'
          ? reportConflict(bridge, params)
          : propose(bridge, params, toolCallId, thinking ?? '')
        ).catch(failed)
    })
  }
})
