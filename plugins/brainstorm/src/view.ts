import type { ChatBlock, ChatView, ChatInput } from '@quirky/plugin-sdk'
import type { State } from './model.ts'
import { BRAINSTORM_STAGES } from './brainstorm-steps.ts'

const labels = [
  'Context',
  'Gray areas',
  'Questions',
  'Approaches',
  'UX review',
  'Design',
  'Spec',
  'Hand-off'
]
export const processes = [
  { id: 'from-spec', label: 'Implement from the spec', skill: '' },
  { id: 'sdd', label: 'Subagent-driven development', skill: 'quirk:subagent-driven-development' },
  { id: 'executing-plans', label: 'Execute a plan', skill: 'quirk:executing-plans' }
]
const feedback = { id: 'feedback', label: 'Comment', kind: 'text' } as const
function diagram(value?: string) {
  return value ? ['```mermaid', value, '```'].join('\n') : undefined
}
function cards({ open, mock, inventory, threads }: State, input: ChatInput): ChatBlock[] {
  if (!open) {
    return []
  }
  const s = open.step
  const approve = { id: 'approve', label: 'Looks right', style: 'primary' } as const
  const change = { id: 'change', label: 'Request changes' }
  const submit = { id: 'submit', label: 'Continue', submit: true, style: 'primary' } as const
  const end: ChatBlock = { id: 'response', fields: [feedback], actions: [approve, change] }
  switch (s.kind) {
    case 'questions':
      return [
        ...s.questions.map((q): ChatBlock => ({
          id: `question-${q.id}`,
          title: q.header,
          body: [q.prompt.length > 256 ? q.prompt : undefined, diagram(q.diagram)]
            .filter(Boolean)
            .join('\n'),
          html: q.content_html,
          layout: open.layout ?? 'stack',
          fields: [
            {
              id: `q.${q.id}`,
              label: q.prompt.slice(0, 256),
              kind: q.type,
              choices:
                q.type === 'text'
                  ? undefined
                  : q.options.map((o) => ({
                      id: o.id,
                      label: o.label,
                      detail: o.description,
                      recommended: q.recommended === o.id,
                      preview: o.preview_html
                    }))
            },
            ...(q.type === 'text'
              ? []
              : [{ id: `other.${q.id}`, label: 'Other', kind: 'text' as const }])
          ]
        })),
        {
          ...end,
          actions: [open.layout === 'columns' ? { ...submit, label: 'Send answers' } : submit]
        }
      ]
    case 'approaches':
      return [
        {
          id: 'approaches',
          fields: [
            {
              id: 'pick',
              label: 'Approach',
              kind: 'single',
              required: true,
              choices: s.approaches.map((a) => ({
                id: a.id,
                label: a.title,
                recommended: a.recommended,
                detail: [
                  a.summary_md,
                  ...a.pros.map((p) => `+ ${p}`),
                  ...a.cons.map((c) => `− ${c}`),
                  ...a.sources.map((r) => `${r.title} ${r.url}`)
                ].join('\n')
              }))
            }
          ]
        },
        { ...end, actions: [submit] }
      ]
    case 'mock-review': {
      const screens = inventory?.screens ?? []
      const pins = threads.filter((t) => t.block.startsWith(`mock:v${mock}/`)).length
      const gaps = inventory?.ui_layer
        ? screens.flatMap((s) =>
            s.elements.filter((e) => !e.component).map((e) => `- ${s.title} · ${e.label}`)
          )
        : []
      return [
        {
          id: 'overview',
          title: `Version ${mock} · ${screens.length || 1} screens · ${pins} pins`,
          body: [
            ...screens.map((s) => `**${s.title}** · ${s.purpose} (${s.states.join(', ')})`),
            ...(gaps.length ? ['**Component gaps**', ...gaps] : []),
            ...(inventory?.changed.length ? [`**Changed** ${inventory.changed.join(', ')}`] : [])
          ].join('\n\n'),
          fields: screens.length
            ? [
                {
                  kind: 'multi',
                  id: 'visited',
                  label: 'Screens reviewed',
                  choices: screens.map(({ id, title }) => ({ id, label: title }))
                }
              ]
            : []
        },

        ...(mock > 1
          ? [
              {
                id: 'prior',
                collapsed: true,
                title: 'Previous version',
                artifact: { id: `mock-${mock - 1}`, format: 'html' as const }
              }
            ]
          : []),
        {
          id: 'mock',
          title: 'Interactive review',
          artifact: { id: `mock-${mock}`, format: 'html', pointField: 'position' },
          fields: [
            ...(screens.length
              ? [
                  {
                    id: 'screen',
                    kind: 'single' as const,
                    label: 'Pin to screen',
                    initial: screens[0]!.id,
                    choices: screens.map(({ id, title }) => ({ id, label: title }))
                  }
                ]
              : []),
            {
              id: 'position',
              kind: 'text',
              label: 'Position (%)',
              hint: 'Horizontal,vertical from the top left. Example 50,25'
            },
            { id: 'variant', kind: 'text', label: 'Screen state' },
            {
              id: 'element',
              kind: 'text',
              label: 'Element key',
              hint: screens
                .flatMap((s) => s.elements.map((e) => `${s.title} · ${e.label} (${e.pin})`))
                .join('\n')
            },
            { id: 'note.mock', kind: 'text', label: 'Comment' }
          ],
          actions: [{ id: 'comment.mock', label: 'Pin comment' }]
        },
        { ...end, actions: [approve, change, { id: 'skip', label: 'Skip review' }] }
      ]
    }
    case 'design-section':
      return [
        ...s.sections.map((b) => ({
          id: `section-${b.id}`,
          title: b.title,
          body: [b.body_md, diagram(b.diagram)].filter(Boolean).join('\n'),
          html: b.body_html
        })),
        end
      ]
    case 'spec-review':
      return [
        ...s.sections.map((b) => ({ id: `section-${b.id}`, title: b.title, body: b.body_md })),
        {
          id: 'document',
          title: 'Full spec for approval',
          artifact: { id: 'spec', format: 'markdown' }
        },
        {
          ...end,
          actions: [
            { id: 'sign', label: 'Sign off', style: 'primary', confirm: 'authorize' },
            change
          ]
        }
      ]
    case 'edit-card':
      return [
        {
          id: 'edit',
          title: `${s.from} → ${s.to}`,
          body: s.invalidates.map((i) => `Revisit · ${i.label}`).join('\n'),
          actions: [
            { id: 'confirm', label: 'Confirm change', style: 'primary' },
            { id: 'cancel', label: 'Keep decision' }
          ]
        }
      ]
    case 'hand-off':
      return [
        {
          id: 'launch',
          artifact: { id: 'spec', format: 'markdown' },
          fields: [
            {
              id: 'where',
              kind: 'single',
              label: 'Destination',
              initial: 'current',
              required: true,
              choices: [
                { id: 'current', label: 'Here' },
                ...(input.workspace === 'git' ? [{ id: 'worktree', label: 'New worktree' }] : [])
              ]
            },
            {
              id: 'process',
              kind: 'single',
              label: 'Process',
              initial:
                processes.find((p) => p.skill && input.skills.includes(p.skill))?.id ?? 'from-spec',
              required: true,
              choices: processes
                .filter((p) => !p.skill || input.skills.includes(p.skill))
                .map(({ id, label }) => ({
                  id,
                  label,
                  detail: s.choices.find((c) => c.id === id)?.description
                }))
            }
          ],
          actions: [
            {
              id: 'launch',
              label: 'Start implementation',
              style: 'primary',
              confirm: 'launch',
              submit: true
            }
          ]
        }
      ]
    case 'done':
      return [
        {
          id: 'done',
          body: s.message_md,
          actions: [{ id: 'finish', label: 'Finish', confirm: 'authorize' }]
        }
      ]
  }
}
export function present(state: State, input: ChatInput): ChatView {
  const { stage, open, status, threads, decisions, finished } = state
  const current = BRAINSTORM_STAGES.indexOf(stage)
  const blocks: ChatBlock[] = state.history.slice(-24).map((h) => ({
    id: h.id,
    title: (h.redo ? 'Revisit · ' : '') + h.title,
    body: h.text,
    collapsed: true
  }))
  const rail: ChatBlock[] = []
  if (!finished) {
    if (state.warning) {
      blocks.push({
        id: 'warning',
        title: 'Project files changed during read-only design. Review the diff.'
      })
    }
    if (state.research === 'skipped') {
      rail.push({ id: 'research', title: 'Offline mode · validation pending' })
    }
    if (status.text) {
      blocks.push({
        id: 'status',
        body: [status.text, status.progress].filter(Boolean).join(' '),
        actions: status.interruptible ? [{ id: 'continue', label: 'Continue now' }] : []
      })
    }
    for (const d of decisions) {
      rail.push({
        id: `decision.${d.id}`,
        title: `${d.label} · ${d.id === state.edit ? 'changing' : d.status}`.slice(0, 256),
        body: [d.area, d.value, d.note].filter(Boolean).join('\n'),
        fields: [{ id: `to.${d.id}`, kind: 'text', label: 'Proposed change' }],
        actions: [{ id: `edit.${d.id}`, label: 'Change decision' }]
      })
    }
    if (state.stalls > 1) {
      blocks.push({
        id: 'stalled',
        title: 'The agent stopped before posting a step.',
        actions: [{ id: 'retry', label: 'Ask again' }]
      })
    }
    if (open) {
      const step = open.step
      blocks.push({
        id: 'intro',
        title: step.title,
        body: [step.intro_md, step.changed?.summary, ...(step.changed?.blocks ?? [])]
          .filter(Boolean)
          .join('\n')
      })
      for (const card of cards(state, input)) {
        blocks.push(card)
        if (!card.actions && !card.collapsed) {
          blocks.push({
            id: `pin.${card.id}`,
            collapsed: true,
            title: 'Pin a comment',
            fields: [{ kind: 'text', id: `note.${card.id}`, label: 'Comment' }],
            actions: [{ id: `comment.${card.id}`, label: 'Send comment' }]
          })
        }
      }
    }
    for (const t of threads.slice(-24)) {
      blocks.push({
        id: t.id,
        title: `${t.block} · ${t.resolved ? 'Addressed' : 'Pinned'}`,
        messages: t.messages,
        collapsed: t.resolved,
        fields: [{ kind: 'text', id: `note.${t.id}`, label: 'Reply' }],
        actions: [{ id: `reply.${t.id}`, label: 'Reply' }]
      })
    }
    rail.push({
      id: 'controls',
      title: input.provider === 'codex' ? 'Read-only requested · changes monitored' : 'Read-only',
      actions: [
        {
          id: 'pause',
          label: 'Pause',
          style: input.actionStyles?.includes('warning') ? 'warning' : undefined
        }
      ]
    })
  }
  return {
    version: 1,
    stepId: open?.key ?? null,
    title: finished ? 'Brainstorm complete' : 'Brainstorm',
    attention: open?.step.title ?? (state.stalls > 1 ? 'Agent stalled' : undefined),
    blocks,
    rail,
    progress: BRAINSTORM_STAGES.map((id, i) => ({
      id,
      label: labels[i]!,
      state: finished || i < current ? 'past' : i === current ? 'current' : 'future'
    }))
  }
}
