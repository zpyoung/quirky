import { z } from 'zod'
import { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import type { PreparedAvatarCall } from '../../shared/avatar/avatar-verb-definition'
import type { AvatarTurnContext } from './avatar-gate-contract'
import type { CallFrame } from './avatar-gate-services'
import { mentionsWholeWord } from './avatar-turn-scope'

const CREATED = z.looseObject({
  ok: z.literal(true),
  value: z.looseObject({
    kind: z.literal('created'),
    issue: z.looseObject({ id: z.string() })
  })
})
const STATUS_EDIT = z.strictObject({
  id: z.string(),
  ifRevision: z.number().int(),
  status: z.enum(['done', 'canceled']),
  cancelReason: z.enum(['wont_do', 'duplicate', 'already_fixed', 'cannot_reproduce']).optional()
})
const UNSURE = /\b(?:if|unless|once|after|before|when|as soon as|not|never|don['’]t|do not)\b|\?/iu
const FILING_CONDITION = /^(?:only\s+)?(?:if|unless|once|before|after|when)\b/iu
const TRACKER_MENTION =
  /\b(?:issues?|tickets?|tracker|backlog|filing)\b|\b(?:fil(?:e[sd]?|ing)|log(?:s|ged|ging)?|rais(?:e[sd]?|ing)|record(?:s|ed|ing)?|track(?:s|ed|ing)?|open(?:s|ed|ing)?|creat(?:e[sd]?|ing))\b(?:[^\p{L}\p{N}"“”`]+[\p{L}\p{N}'’]+){0,3}[^\p{L}\p{N}"“”`]+(?:it|this|that|one|any|anything|nothing|something|issues?|tickets?|tasks?|cards?|bugs?)\b|\bwrite\s+it\s+up\b/iu
const TRACKER_REFUSAL =
  /\b(?:do\s+not|don['’]?t|not|never|no|without)\b(?:\W+[\p{L}\p{N}'’]+){0,3}\W+(?:fil(?:e[sd]?|ing)|log(?:s|ged|ging)?|record(?:s|ed|ing)?|track(?:s|ed|ing)?|tasks?|cards?)\b/iu
const EXISTING_ISSUE_CONDITION = /^if\s+(?:one|it)\s+already\s+exists\b/iu
const CLOSE_COMMAND = /^(?:please\s+)?(?:and\s+)?(?:close|complete|cancel|mark)\s/iu
const CLOSE_EXCLUSION =
  /\b(?:but|except|keep|leave|instead of|rather than|other than|apart from)\b/iu
const WORK_EXCLUSION =
  /^(?:(?:please|just|only)\s+)*(?:do not|don['’]t|never|not|except|rather than|instead of|other than|apart from)\b/iu

function words(text: string): string[] {
  return (
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  )
}

/** Matches dictated titles without allowing added words to expand the requested work. */
export function issueContentMatch(
  frame: CallFrame,
  input: Record<string, unknown>
): 'exact' | 'partial' | 'none' {
  if (frame.bot !== undefined || frame.turn?.origin !== 'user' || typeof input.title !== 'string') {
    return 'none'
  }
  const title = words(input.title)
  const request = ` ${words(frame.turn.userText ?? '').join(' ')} `
  if (title.length >= 3 && request.includes(` ${title.join(' ')} `)) {
    return 'exact'
  }
  const length = Math.min(4, title.length)
  return length >= 3 &&
    title.some(
      (_, index) =>
        index + length <= title.length &&
        request.includes(` ${title.slice(index, index + length).join(' ')} `)
    )
    ? 'partial'
    : 'none'
}

/** An explicit filing instruction can refer to dictated content without repeating its project. */
export function requestsIssueFiling(
  frame: CallFrame,
  params: z.infer<typeof PluginRunActionParams>
): boolean {
  if (params.name !== 'create' || frame.bot !== undefined || frame.turn?.origin !== 'user') {
    return false
  }
  const text = frame.turn.userText ?? ''
  if (
    /\b(?:do not|don['’]t|never|not(?:\s+to)?)\s+(?:file|create)\b|\bno\s+(?:filing|issues)\b/iu.test(
      text
    )
  ) {
    return false
  }
  return text.split(/[.!;\n]+/u).some((sentence) => {
    const parts = sentence
      .split(/,|\b(?:and|then)\b/iu)
      .map((part) => part.trim())
      .filter(Boolean)
    return parts.some((instruction, index) => {
      return (
        /^(?:please\s+)?file it\b/iu.test(instruction) &&
        unconditionalIssueRequest(instruction) &&
        !FILING_CONDITION.test(parts[index + 1] ?? '') &&
        !parts.slice(0, index).some((prefix) => FILING_CONDITION.test(prefix))
      )
    })
  })
}

function existingIssueCondition(sentence: string): boolean {
  const instruction = sentence.replace(/^[^:!?]+:\s*/u, '').trim()
  return EXISTING_ISSUE_CONDITION.test(instruction) && !/\b(?:otherwise|else)\b/iu.test(sentence)
}

function trackerSentences(frame: CallFrame): string[] {
  return (frame.turn?.userText ?? '')
    .split(/(?<=[.!?])\s+|\n\s*\n/u)
    .filter(
      (sentence) =>
        !existingIssueCondition(sentence) &&
        (TRACKER_MENTION.test(sentence) || TRACKER_REFUSAL.test(sentence))
    )
}

/** Tracker discussion never grants the broader typed-job filing authority. */
export function permitsIssueCreation(frame: CallFrame): boolean {
  return trackerSentences(frame).length === 0
}

/** Tracker mentions must each be a strict dictation, not a reservation about another request. */
export function permitsDictatedIssue(
  frame: CallFrame,
  params: z.infer<typeof PluginRunActionParams>
): boolean {
  return trackerSentences(frame).every((sentence) => {
    const sentenceFrame = {
      ...frame,
      turn: frame.turn === null ? null : { ...frame.turn, userText: sentence }
    }
    return (
      requestsIssueFiling(sentenceFrame, params) ||
      (/^(?:please\s+)?(?:and\s+)?(?:file|create)\b/iu.test(sentence.trim()) &&
        requestsScopedIssue(sentenceFrame, params.input.title))
    )
  })
}

/** A project mention needs an unnegated instruction containing the issue's own title. */
export function requestsScopedIssue(frame: CallFrame, title: unknown): boolean {
  const text = frame.turn?.userText ?? ''
  if (
    frame.bot !== undefined ||
    frame.turn?.origin !== 'user' ||
    typeof title !== 'string' ||
    /\b(?:do not|don['’]t|never|not(?:\s+to)?)\s+(?:file|create)\b|\bno\s+(?:filing|issues)\b/iu.test(
      text
    ) ||
    /\b(?:says?|said|wrote|writes?|suggests?|suggested|reports?|reported)\s*:|^\s*[“”"`>]/imu.test(
      text
    )
  ) {
    return false
  }
  const titleWords = words(title)
  if (titleWords.length < 3) {
    return false
  }
  const titlePattern = new RegExp(
    `(?<![\\p{L}\\p{N}])${titleWords.join('[^\\p{L}\\p{N}]+')}(?![\\p{L}\\p{N}])`,
    'iu'
  )
  return text.split(/[.!;\n]+/u).some((clause) => {
    if (!titlePattern.test(clause.normalize('NFKC'))) {
      return false
    }
    const instruction = clause.normalize('NFKC').replace(titlePattern, 'requested-title').trim()
    const filing = /^(?:please\s+)?(?:and\s+)?(?:file|create)\b/iu.test(clause.trim())
    if (filing) {
      return unconditionalIssueRequest(instruction)
    }
    return (
      /^(?:please\s+)?(?:and\s+)?(?:build|implement|fix|change|add|remove|show|make|update|remember)\b/iu.test(
        clause.trim()
      ) && unconditionalIssueRequest(instruction)
    )
  })
}

/** Separates typed work from questions and exclusions before resolving its project scope. */
export function scopedIssueWork(
  frame: CallFrame,
  dictatedFiling = false
): { text: string; excluded: string } | null {
  const text = frame.turn?.userText ?? ''
  if (
    frame.bot !== undefined ||
    frame.turn?.origin !== 'user' ||
    (!dictatedFiling && !permitsIssueCreation(frame)) ||
    /\b(?:says?|said|wrote|writes?|suggests?|suggested|reports?|reported)(?:\s*:|\s+that\b)|^\s*[“”"`>]/imu.test(
      text
    )
  ) {
    return null
  }
  const work: string[] = []
  const excluded: string[] = []
  let workLabel = ''
  for (const sentence of text.split(/(?<=[.!?])\s+|[;\n]+/u)) {
    const instruction = sentence.replace(/^[^:!?]+:\s*/u, '').trim()
    if (
      existingIssueCondition(sentence) ||
      (FILING_CONDITION.test(instruction) &&
        /\b(?:just|only)\s+(?:tell|explain|describe)\b/iu.test(instruction))
    ) {
      continue
    }
    if (
      WORK_EXCLUSION.test(instruction) ||
      /\bleave\s+(?:that|it|this)\s+alone\b/iu.test(sentence)
    ) {
      excluded.push(sentence)
      continue
    }
    const parts = sentence.split(
      /,?\s+(?=(?:but|except|not|rather than|instead of|other than|apart from)\b)/iu
    )
    for (const part of parts) {
      const clause = part.trim()
      const request = clause.replace(/^[^:!?]+:\s*/u, '').replace(/^(?:but|and|then)\s+/iu, '')
      if (
        WORK_EXCLUSION.test(request) ||
        /\b(?:leave\b[^.!?]*\balone|(?:do not|don['’]t|never)\s+(?:touch|change|build|implement))\b/iu.test(
          request
        )
      ) {
        excluded.push(clause)
        continue
      }
      const question = request.replace(/^(?:can|could|would|will)\s+you\s+/iu, '')
      if (
        /^(?:has|have|do|does|should|would|will|shall|could)\b/iu.test(request) ||
        /\b(?:status|gist)\b/iu.test(question) ||
        /^(?:(?:please|just|only)\s+)*(?:look\s+at|take\s+a\s+look\s+at|have\s+a\s+look|show\s+(?:me\s+)?[^.!?]*\bstatus\b|check\s+on|open|list)\b/iu.test(
          question
        ) ||
        /^I\s+(?:heard|read|saw)\b/iu.test(question) ||
        /^[^.!?]+\s+(?:is|are)\s+(?:fine|ok|okay|working)(?:\s+(?:now|already))?[.!]?$/iu.test(
          question
        ) ||
        /^(?:what(?:['’]s|\s+is)?|which|why|where|who|how|is|are|does|did|have\s+you|do\s+you\s+know|when\s+(?:is|does|will|did))\b/iu.test(
          question
        ) ||
        /^(?:(?:please|just|only)\s+)*(?:tell\s+(?:me|us)|explain|describe|summari[sz]e|talk\s+me\s+through|confirm|check\s+whether|find\s+out|let\s+me\s+know)\b/iu.test(
          question
        ) ||
        (/\?\s*$/u.test(request) && !/^(?:can|could|would|will)\s+you\b/iu.test(request))
      ) {
        if (text.trimStart().startsWith(clause)) {
          workLabel = clause.match(/^[^:!?]+:/u)?.[0] ?? ''
        }
        continue
      }
      if (clause) {
        work.push(clause)
      }
    }
  }
  return work.length > 0
    ? { text: [workLabel, ...work].filter(Boolean).join(' '), excluded: excluded.join(' ') }
    : null
}

function unconditionalIssueRequest(text: string): boolean {
  return !/\b(?:if|unless|once|before|after|when|as soon as)\b|\b(?:do not|don['’]t|never|not(?:\s+to)?)\s+(?:file|create|build|implement|fix|change|add|remove|show|make|update)\b|\bno\s+(?:filing|issues)\b|\?/iu.test(
    text
  )
}

/** A named workstream's explicit work request includes recording that work as an issue. */
export function requestsWorkstreamIssue(frame: CallFrame): boolean {
  const text = frame.turn?.userText ?? ''
  return (
    frame.bot === undefined &&
    frame.turn?.origin === 'user' &&
    unconditionalIssueRequest(text) &&
    /\bworkstream\b/iu.test(text) &&
    !/\b(?:says?|said|suggests?|suggested|reports?|reported)\s*:|\b(?:not|except|instead of|rather than|other than|apart from)\s+(?:the\s+)?[^:;.!?]*\bworkstream\b/iu.test(
      text
    ) &&
    /(?:^|[.!;:,]\s*|\b(?:and|then)\s+)(?:please\s+)?(?:it\s+)?(?:builds?|implement|fix|change|add|remove|show|make|update)\b/iu.test(
      text
    )
  )
}

const FOLLOW_UP_TRIED =
  /^(?:I|we)(?:\s+have|['’]ve)?(?:\s+just)?\s+(?:tried|used|tested)\s+([^,:]+?)(?:\s+in\s+(?!.*\b(?:and|or|but|then)\b)[\p{L}\p{N}-]+(?:\s+[\p{L}\p{N}-]+)?)?[.!]$/iu
const FOLLOW_UP_INSTRUCTION =
  /^(?:please\s+)?(?:fix|change|add|remove|show(?!\s+(?:me|us)\b)|make|update)(?:\s+[\p{L}\p{N}]+(?:[-'’][\p{L}\p{N}]+)*)+[.!]?$/iu
const FOLLOW_UP_HOLD =
  /\b(?:and|or|then|so|in|on|at|to|from|for|of|inside|within|across|with|if|unless|once|before|after|when|until|but|except|without|not|never|no|later|tomorrow)\b|n['’]t\b/iu

/**
 * Accepts only a two-sentence follow-up: "I tried <work> (in <place>)." then one plain instruction
 * that names no place, other work or condition. Anything else keeps the File issue card.
 */
export function plainFollowUp(frame: CallFrame): { tried: string; instruction: string } | null {
  if (frame.bot !== undefined || frame.turn?.origin !== 'user') {
    return null
  }
  const sentences = (frame.turn.userText ?? '').trim().split(/(?<=[.!?])\s+|[;\n]+/u)
  if (sentences.length !== 2) {
    return null
  }
  const tried = FOLLOW_UP_TRIED.exec(sentences[0])?.[1]
  const instruction = sentences[1]
  if (
    tried === undefined ||
    !FOLLOW_UP_INSTRUCTION.test(instruction) ||
    /\s\p{Lu}/u.test(instruction.replace(/^please\s+/iu, '')) ||
    FOLLOW_UP_HOLD.test(instruction)
  ) {
    return null
  }
  return { tried, instruction }
}

/** Copied subject and instruction chunks may form a title without adding work to the request. */
export function issueTitleCopiedFromRequest(
  frame: CallFrame,
  input: Record<string, unknown>
): boolean {
  if (typeof input.title !== 'string') {
    return false
  }
  const request = ` ${words(frame.turn?.userText ?? '').join(' ')} `
  return input.title.split(/[:–—]/u).every((part) => {
    const title = words(part)
    return title.length >= 2 && request.includes(` ${title.join(' ')} `)
  })
}

function clauses(turn: AvatarTurnContext | null): string[] {
  if (turn?.origin !== 'user') {
    return []
  }
  return (turn.userText ?? '')
    .split(/(?<=[.!?])\s+|[;\n]|,?\s+(?:then|and)\s+(?=(?:file|create|close|cancel|mark)\b)/iu)
    .map((clause) => clause.trim())
}

function requestedStatus(clause: string, status: z.infer<typeof STATUS_EDIT>): boolean {
  const reason = status.cancelReason
  if (/\b(?:reopen|backlog|in.progress|priority|labels?)\b/iu.test(clause)) {
    return false
  }
  if (
    /^(?:please\s+)?(?:and\s+)?mark\s/iu.test(clause) &&
    !/\b(?:done|complete|canceled|cancelled)\b/iu.test(clause)
  ) {
    return false
  }
  if (status.status === 'canceled') {
    const reasons = {
      wont_do: /\b(?:not wanted|no longer wanted|changed my mind|won['’]t do|wont_do)\b/iu,
      duplicate: /\bduplicate\b/iu,
      already_fixed: /\b(?:already fixed|already built|already_fixed)\b/iu,
      cannot_reproduce: /\b(?:cannot reproduce|can['’]t reproduce|cannot_reproduce)\b/iu
    }
    if (
      reason === undefined ||
      /\b(?:done|complete|finish)\b/iu.test(clause) ||
      !reasons[reason].test(clause)
    ) {
      return false
    }
    clause = clause.replace(reasons[reason], '')
  } else if (
    reason !== undefined ||
    /\b(?:cancel(?:ed|led)?|not wanted|no longer wanted|duplicate|changed my mind|won['’]t do|wont_do|already fixed|already built|already_fixed|cannot reproduce|can['’]t reproduce|cannot_reproduce)\b/iu.test(
      clause
    )
  ) {
    return false
  }
  return !UNSURE.test(clause)
}

function directStatusCommand(clause: string): boolean {
  const command = clause
    .split(/\b(?:but|except|keep|leave|instead of|rather than|other than|apart from)\b/iu)[0]
    .trim()
  return /^(?:please\s+)?(?:and\s+)?(?:close|complete|cancel|mark)\s+(?:the\s+)?(?:merged\s+)?(?:issues?\s+)?[\p{L}][\p{L}\p{N}]*-\d+(?:\s*(?:,|and)\s*[\p{L}][\p{L}\p{N}]*-\d+)*(?:\s+in\s+[\p{L}\p{N}_.:/-]+)?(?:\s+(?:as\s+)?(?:done|complete|canceled|cancelled))?(?:\s*,?\s+(?:both|they)\s+are\s+merged)?(?:\s+(?:as|because(?:\s+it(?:['’]s|\s+is))?)\s+(?:a\s+)?(?:duplicate|not wanted|no longer wanted|already fixed|already built|cannot reproduce|can['’]t reproduce|won['’]t do|wont_do|already_fixed|cannot_reproduce))?[.!]?$/iu.test(
    command
  )
}

type CreatedIssue = {
  pluginKey: string
  turnId: string
  hostId: string
  projectKey: string
  id: string
  title: string
}

/** Binds a user's issue-status request to named IDs or an issue actually created in that turn. */
export class AvatarIssueRequests {
  private readonly created: CreatedIssue[] = []

  /** Records only successful creations, never previews, duplicates or failed writes. */
  record(frame: CallFrame, call: PreparedAvatarCall, result: unknown): void {
    if (
      frame.bot !== undefined ||
      frame.turn?.origin !== 'user' ||
      call.method !== 'plugins.runAction'
    ) {
      return
    }
    const params = PluginRunActionParams.safeParse(call.params)
    const saved = CREATED.safeParse(result)
    if (!params.success || params.data.name !== 'create' || !saved.success) {
      return
    }
    const title = params.data.input.title
    const text = frame.turn.userText ?? ''
    if (typeof title !== 'string' || /\b(?:do not|don't|never)\s+(?:file|create)\b/iu.test(text)) {
      return
    }
    this.created.push({
      pluginKey: params.data.pluginKey,
      turnId: frame.turn.turnId,
      hostId: frame.hostId,
      projectKey: params.data.projectKey,
      id: saved.data.value.issue.id,
      title
    })
  }

  /** No request authority survives its turn. */
  endTurn(turnId: string): void {
    for (let index = this.created.length - 1; index >= 0; index -= 1) {
      if (this.created[index].turnId === turnId) {
        this.created.splice(index, 1)
      }
    }
  }

  /** Only status fields gain consent; an attached title, description or label edit still holds. */
  requestsUpdate(
    frame: CallFrame,
    params: z.infer<typeof PluginRunActionParams>,
    projectInScope: boolean
  ): boolean {
    if (frame.bot !== undefined || frame.turn?.origin !== 'user') {
      return false
    }
    const edit = STATUS_EDIT.safeParse(params.input)
    if (!edit.success) {
      return false
    }
    const text = frame.turn.userText ?? ''
    if (/\b(?:says?|said|wrote|writes?|reports?|reported)\s*:|:\s*\n|^\s*[>`]/imu.test(text)) {
      return false
    }
    const commands = clauses(frame.turn)
    if (
      projectInScope &&
      commands.some((clause) => {
        const idIndex = clause.toLowerCase().lastIndexOf(edit.data.id.toLowerCase())
        if (idIndex === -1) {
          return false
        }
        return (
          CLOSE_COMMAND.test(clause) &&
          directStatusCommand(clause) &&
          mentionsWholeWord(clause, edit.data.id) &&
          !CLOSE_EXCLUSION.test(clause.slice(0, idIndex)) &&
          requestedStatus(clause, edit.data)
        )
      })
    ) {
      return true
    }
    const created = this.created.find(
      (issue) =>
        issue.pluginKey === params.pluginKey &&
        issue.turnId === frame.turn?.turnId &&
        issue.hostId === frame.hostId &&
        issue.projectKey === params.projectKey &&
        issue.id === edit.data.id
    )
    return (
      created !== undefined &&
      mentionsWholeWord(frame.turn.userText ?? '', created.title) &&
      commands.some(
        (clause, index) =>
          index > 0 &&
          /^(?:please\s+)?(?:and\s+)?(?:file|create)\s/iu.test(commands[index - 1]) &&
          mentionsWholeWord(commands[index - 1], created.title) &&
          /^(?:please\s+)?close it(?: again)?\b/iu.test(clause) &&
          requestedStatus(clause, edit.data)
      )
    )
  }
}
