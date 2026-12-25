import {
  definePlugin,
  type ChatInput,
  type ChatEffect,
  type ChatTransition,
  type ChatValues
} from '@quirky/plugin-sdk'
import { snapshot, post, type State } from './model.ts'
import { present, processes } from './view.ts'
import { skill } from './skill.ts'

// Hosts refuse a longer turn, counted after escaping.
const TURN_TEXT_MAX = 65536
const SHORTENED = [
  'This snapshot was too long to send whole. Text ending in … was cut, and previews, diagrams,',
  'comments or the step itself may be missing. The owner still sees the full step. Read the step or',
  'spec file in $QUIRKY_CHAT_SCRATCH_DIR, if it is there, before you revise or quote it.'
].join(' ')

function turn(state: State, kind: string, payload: unknown): Extract<ChatEffect, { kind: 'turn' }> {
  const data = JSON.stringify({ kind, stepId: state.open?.key, payload }).replaceAll('<', '\\u003c')
  return { kind: 'turn', text: `<brainstorm-event kind="${kind}">\n${data}\n</brainstorm-event>` }
}

function resumeSnapshot({ idea, guidance, stage, decisions, open, threads }: State) {
  return {
    idea,
    instructions: guidance,
    stage,
    decisions,
    openStepId: open?.key,
    step: open?.step,
    threads
  }
}
type ResumeSnapshot = ReturnType<typeof resumeSnapshot>

function copy<T>(value: T, replace: (key: string, item: unknown) => unknown): T {
  return JSON.parse(JSON.stringify(value, replace))
}

function clip<T>(value: T, limit: number, keep: string[] = []): T {
  return copy(value, (key, item) =>
    typeof item === 'string' && item.length > limit && !keep.includes(key)
      ? `${item.slice(0, limit)}…`
      : item
  )
}

const markup = ['preview_html', 'content_html', 'body_html', 'diagram']
const names = ['title', 'label', 'header', 'prompt']
/** Least needed first. Decision values go last because `decide` must repeat them exactly. */
const reductions: ((s: ResumeSnapshot) => ResumeSnapshot)[] = [
  (s) => ({
    ...s,
    ...copy({ step: s.step }, (key, item) => (markup.includes(key) ? undefined : item))
  }),
  ...[16384, 8192, 4096, 2048, 1024].map((limit) => (s: ResumeSnapshot) => ({
    ...s,
    ...clip({ step: s.step }, limit, names)
  })),
  (s) => ({ ...s, threads: s.threads.filter((t) => !t.resolved) }),
  ...[16, 4, 1].map((count) => (s: ResumeSnapshot) => ({
    ...s,
    threads: s.threads.map((t) => ({ ...t, messages: t.messages.slice(-count) }))
  })),
  ...[1024, 256].map((limit) => (s: ResumeSnapshot) => ({
    ...s,
    threads: clip(s.threads, limit)
  })),
  ...[4096, 1024].map((limit) => (s: ResumeSnapshot) => ({
    ...s,
    ...clip({ idea: s.idea, instructions: s.instructions }, limit)
  })),
  ...[1024, 256].map((limit) => (s: ResumeSnapshot) => ({
    ...s,
    ...clip({ step: s.step }, limit)
  })),
  ...[1024, 256, 64].map((limit) => (s: ResumeSnapshot) => ({
    ...s,
    decisions: clip(s.decisions, limit, ['value'])
  })),
  (s) => ({ ...s, step: undefined, threads: [] }),
  ...[1024, 256, 64].map((limit) => (s: ResumeSnapshot) => ({
    ...s,
    decisions: clip(s.decisions, limit)
  }))
]

function resume(state: State): ChatEffect {
  let snapshot = resumeSnapshot(state)
  let effect = turn(state, 'brainstorm-resume', { snapshot })
  for (const reduce of reductions) {
    if (effect.text.length <= TURN_TEXT_MAX) {
      break
    }
    snapshot = reduce(snapshot)
    effect = turn(state, 'brainstorm-resume', { shortened: SHORTENED, snapshot })
  }
  return effect
}

function answer(
  state: State,
  action: string,
  values: ChatValues,
  key: string,
  input: ChatInput
): ChatEffect[] {
  const [verb, target] = action.split('.')
  if (action === 'pause') {
    state.paused = true
    return []
  }
  if (action === 'retry' || action === 'continue') {
    state.stalls = 0
    state.status = {}
    return [turn(state, action === 'retry' ? 'brainstorm-reminder' : 'continue', {})]
  }
  if (verb === 'edit' && target) {
    state.edit = target
    return [turn(state, 'edit-request', { decisionId: target, to: values[`to.${target}`] })]
  }
  if (target && (verb === 'comment' || verb === 'reply')) {
    const text = String(values[`note.${target}`] ?? '').trim()
    if (!text || text.length > 4096) {
      throw new Error('Enter a comment up to 4096 characters')
    }
    let block = target
    if (verb === 'comment' && target === 'mock') {
      const item = state.inventory?.screens.find((s) => s.id === values.screen)
      const point = String(values.position || '50,50')
      if (!/^(?:100|[0-9]{1,2}),(?:100|[0-9]{1,2})$/.test(point)) {
        throw new Error('Select a position in the preview')
      }
      const screenState = values.variant || item?.states[0] || 'default'
      const pin = values.element || 'page'
      if (
        item &&
        (!item.states.some((v) => v === screenState) ||
          (pin !== 'page' && !item.elements.some((e) => e.pin === pin)))
      ) {
        throw new Error('Choose a state and pin from this screen')
      }
      block = `mock:v${state.mock}/${item?.id ?? 'start'}/${screenState}/${pin}/x${point.replace(',', '-y')}`
    }
    const thread =
      verb === 'comment'
        ? {
            id: `thread-${key}`,
            step: state.open!.key,
            block,
            resolved: false,
            messages: []
          }
        : state.threads.find((t) => t.id === target)
    if (!thread) {
      throw new Error('Missing thread')
    }
    if (verb === 'comment') {
      state.threads.push(thread)
    }
    thread.resolved = false
    thread.messages.push({ id: key, author: 'You', text })
    return [turn(state, 'comment', { threadId: thread.id, blockId: thread.block, text })]
  }
  const open = state.open
  if (!open) {
    throw new Error('No open step')
  }
  const s = open.step
  let effect: ChatEffect | undefined
  let result: unknown
  const comment = values.feedback
  switch (s.kind) {
    case 'questions': {
      const answers = Object.fromEntries(
        s.questions.map((q) => {
          const value = values[`q.${q.id}`],
            other = values[`other.${q.id}`]
          if (!value?.length && !other) {
            return [q.id, { skipped: true }]
          }
          return [
            q.id,
            q.type === 'text'
              ? { text: value }
              : { selected: Array.isArray(value) ? value : value ? [value] : [], other }
          ]
        })
      )
      for (const q of s.questions) {
        const pick = values[`q.${q.id}`]
        const selected = Array.isArray(pick) ? pick : [pick]
        const value = [
          ...(q.type === 'text'
            ? selected
            : q.options.filter((o) => selected.includes(o.id)).map((o) => o.label)),
          values[`other.${q.id}`]
        ]
          .filter(Boolean)
          .join(', ')
          .trim()
        const prior = state.decisions.find((d) => d.id === q.id)
        if (prior && prior.status !== 'open') {
          if (prior.value !== value) {
            throw new Error('Use a new question ID or request a decision change')
          }
          continue
        }
        if (value.length > 4096) {
          throw new Error('Enter an answer up to 4096 characters')
        }
        const choice = {
          id: q.id,
          area: s.title,
          label: (q.header || q.prompt).slice(0, 4096),
          value: value || 'Unanswered',
          status: value ? ('confirmed' as const) : ('open' as const),
          stage: s.stage
        }
        if (prior) {
          Object.assign(prior, choice)
        } else {
          state.decisions.push(choice)
        }
      }
      result = {
        kind: s.kind,
        answers,
        comment,
        decisions: state.decisions.filter((d) => s.questions.some((q) => q.id === d.id))
      }
      break
    }
    case 'approaches':
      result = { kind: s.kind, pick: values.pick, comment }
      break
    case 'mock-review':
    case 'design-section':
      result = {
        kind: s.kind,
        ...(s.kind === 'mock-review' ? { visited: values.visited ?? [] } : {}),
        verdict:
          action === 'skip' ? 'skip' : action === 'approve' ? 'looks-right' : 'needs-changes',
        comment
      }
      break
    case 'spec-review':
      state.signed = action === 'sign'
      result = { kind: s.kind, verdict: state.signed ? 'sign-off' : 'changes', comment }
      break
    case 'edit-card': {
      if (action === 'confirm') {
        const changed = state.decisions.find((d) => d.id === s.decision_id)
        if (!changed || changed.value !== s.from) {
          throw new Error('Decision changed')
        }
        changed.value = s.to
        changed.status = 'confirmed'
        for (const past of state.history) {
          if (s.invalidates.some((i) => i.step_id === past.id)) {
            past.redo = true
          }
        }
        for (const item of state.decisions) {
          if (s.invalidates.some((i) => i.label === item.label)) {
            item.status = 'open'
          }
        }
        state.signed = false
        state.spec = false
      }
      result = { decision: action }
      effect = turn(state, 'edit-decision', result)
      state.edit = undefined
      break
    }
    case 'hand-off': {
      const process = processes.find((p) => p.id === values.process)
      if (!state.signed || !process || (process.skill && !input.skills.includes(process.skill))) {
        throw new Error('Unavailable process')
      }
      state.finished = true
      result = { where: values.where, process: process.label }
      effect = {
        kind: 'launch',
        target: values.where === 'worktree' ? 'worktree' : 'current',
        artifact: 'spec',
        prompt: `${process.skill ? `Use the ${process.skill} skill` : process.label}. The approved spec is at`
      }
      break
    }
    case 'done':
      state.finished = true
      result = s.message_md
      break
  }
  state.history.push({ id: open.key, title: s.title, text: JSON.stringify(result, null, 2) })
  if (!effect && !state.finished) {
    effect = turn(state, 'submit', { answer: result })
  }
  state.open = action === 'cancel' ? state.interrupted : undefined
  state.interrupted = undefined
  return effect ? [effect] : []
}

export function transition(input: ChatInput): ChatTransition {
  const { event } = input
  const state = snapshot.parse(event.kind === 'start' ? { v: 1, idea: event.text } : input.state)
  let effects: ChatEffect[] = []
  let result: unknown
  const key = `step-${input.revision + 1}`
  switch (event.kind) {
    case 'start':
      state.guidance = input.preferences.instructions ?? ''
      effects.push(
        turn(state, 'brainstorm-start', {
          idea: state.idea,
          instructions: input.preferences.instructions ?? ''
        })
      )
      break
    case 'action':
      effects = answer(state, event.id, event.values, key, input)
      break
    case 'tool':
      result = post(state, event.id, event.input, key, effects)
      break
    case 'settled':
      state.warning ||= event.changed
      if (event.outcome === 'failed') {
        state.paused = true
      } else if (!state.open && ++state.stalls === 1) {
        effects.push(turn(state, 'brainstorm-reminder', {}))
      }
      break
    case 'resume':
      state.paused = false
      effects.push({ kind: 'restart' }, resume(state))
      break
  }
  return {
    version: 1,
    state: JSON.parse(JSON.stringify(snapshot.parse(state))),
    effects,
    result,
    policy: state.finished ? 'finished' : state.paused ? 'paused' : 'restricted',
    view: present(state, input),
    instructions: { version: 'v2', text: skill }
  }
}
export default definePlugin({
  prepare(registry) {
    registry.workflow('brainstorm.transition', transition)
  }
})
