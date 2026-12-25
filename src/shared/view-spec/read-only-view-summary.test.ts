import { describe, expect, it } from 'vitest'
import { readOnlyViewSummary } from './read-only-view-summary'
import { splitViewSpec } from './stored-view-spec'
import { EVERY_FIELD_VIEW, INTERACTIVE_VIEWS } from './view-interaction.test-fixture'
import type { StoredViewInteraction } from './view-interaction-types'
import { INTERACTIVE_VIEW_EXAMPLES } from './view-spec-catalog-interaction'
import type { ViewNode, ViewSpec } from './view-spec-types'
import { MAX_DEPTH, MAX_NODES } from './view-spec-types'
import { validateViewSpec } from './view-spec-validation'

function stored(spec: ViewSpec): { content: unknown; interaction: StoredViewInteraction } {
  const { content, interaction } = splitViewSpec(spec)
  if (!interaction) {
    throw new Error('expected an interactive view')
  }
  return { content, interaction }
}

function nodesOf(node: ViewNode): ViewNode[] {
  return [node, ...(node.children ?? []).flatMap(nodesOf)]
}

const callout = (text: string) => ({ type: 'callout', props: { tone: 'info', text } })

describe('readOnlyViewSummary', () => {
  it.each(INTERACTIVE_VIEWS)('is a passive spec any reader accepts for %s', (_name, spec) => {
    const summary = readOnlyViewSummary(stored(spec))

    expect(validateViewSpec(summary)).toEqual({ ok: true, spec: summary })
    expect(summary.title).toBe(spec.title)
    expect(summary.root.children?.[0]).toEqual(callout(spec.interaction?.text ?? ''))
    const types = nodesOf(summary.root).map((node) => node.type)
    expect(types).not.toContain('button')
    expect(types).not.toContain('field')
  })

  it('names the choices and keeps the rest of the content', () => {
    const { root } = readOnlyViewSummary(stored(INTERACTIVE_VIEW_EXAMPLES.action))

    expect(root.children?.slice(1)).toEqual([
      { type: 'kv', props: { items: [{ key: 'Options', value: 'Lazy-load zxcvbn / Keep it' }] } },
      callout('Answer in a message. This card cannot take an answer here.'),
      INTERACTIVE_VIEW_EXAMPLES.action.root.children?.[0]
    ])
  })

  it('lists each question of a form with what it takes', () => {
    const { root } = readOnlyViewSummary(stored(EVERY_FIELD_VIEW))

    expect(root.children?.[1]).toEqual({
      type: 'kv',
      props: {
        items: [
          { key: 'Which channel?', value: 'Beta channel / Stable channel' },
          { key: 'Which targets?', value: 'Mac / iPhone' },
          { key: 'Which ticket?', value: 'Text' },
          { key: 'Who to email?', value: 'Text' },
          { key: 'Anything else?', value: 'Text' },
          { key: 'Days to bake?', value: 'A number' },
          { key: 'Notify users?', value: 'Yes / No' }
        ]
      }
    })
  })

  it('shows the answer in place of the choices', () => {
    const { content, interaction } = stored(EVERY_FIELD_VIEW)
    const { root } = readOnlyViewSummary({
      content,
      interaction: {
        ...interaction,
        reply: {
          viewVersion: 1,
          messageId: 'message-1',
          actionId: 'save',
          actionLabel: 'Use this plan',
          fields: [
            { id: 'targets', question: 'Which targets?', value: ['mac'], optionLabels: ['Mac'] },
            { id: 'notes', question: 'Anything else?', value: ' ' },
            { id: 'notify', question: 'Notify users?', value: false }
          ]
        }
      }
    })

    expect(root.children?.slice(0, 2)).toEqual([
      callout(interaction.text),
      {
        type: 'kv',
        props: {
          items: [
            { key: 'Answer', value: 'Use this plan' },
            { key: 'Which targets?', value: 'Mac' },
            { key: 'Anything else?', value: 'None' },
            { key: 'Notify users?', value: 'No' }
          ]
        }
      }
    ])
    expect(JSON.stringify(root)).not.toContain('Answer in a message')
  })

  it('says a closed question is closed', () => {
    const summary = readOnlyViewSummary({
      ...stored(INTERACTIVE_VIEW_EXAMPLES.action),
      closed: true
    })
    expect(JSON.stringify(summary)).toContain('This question is closed.')
  })

  it('falls back to the text when the content is unreadable or leaves no room', () => {
    const { interaction } = stored(INTERACTIVE_VIEW_EXAMPLES.action)
    const textOnly = {
      type: 'stack',
      children: [
        callout(interaction.text),
        callout('Answer in a message. This card cannot take an answer here.')
      ]
    }
    const paragraph: ViewNode = { type: 'markdown', props: { text: 'x' } }
    const crowded: ViewSpec = {
      title: 'Crowded',
      root: {
        type: 'stack',
        children: [
          { type: 'button', props: { label: 'Go', action: 'go' } },
          ...Array.from({ length: MAX_NODES - 2 }, () => paragraph)
        ]
      }
    }

    expect(validateViewSpec(crowded).ok).toBe(true)
    expect(readOnlyViewSummary({ content: undefined, interaction, title: 'Kept title' })).toEqual({
      title: 'Kept title',
      root: textOnly
    })
    expect(readOnlyViewSummary({ content: crowded, interaction })).toEqual({
      title: 'Crowded',
      root: textOnly
    })
  })

  it('still names a card and its choices with a kind of content this build does not know', () => {
    const newer = ({ title, root }: ViewSpec) => ({
      title,
      root: { type: 'stack', children: [{ type: 'hologram', children: [root] }] }
    })
    const { action } = INTERACTIVE_VIEW_EXAMPLES
    const choice = readOnlyViewSummary({
      content: newer(action),
      interaction: stored(action).interaction
    })
    expect(choice.title).toBe(action.title)
    expect(choice.root.children).toEqual([
      callout(action.interaction?.text ?? ''),
      { type: 'kv', props: { items: [{ key: 'Options', value: 'Lazy-load zxcvbn / Keep it' }] } },
      callout('Answer in a message. This card cannot take an answer here.')
    ])

    const form = readOnlyViewSummary({
      content: newer(EVERY_FIELD_VIEW),
      interaction: stored(EVERY_FIELD_VIEW).interaction
    })
    expect(JSON.stringify(form)).toContain('Beta channel / Stable channel')
    expect(validateViewSpec(form).ok).toBe(true)
  })

  it('keeps the content of a view as deep as a spec may be', () => {
    const { interaction } = stored(INTERACTIVE_VIEW_EXAMPLES.action)
    const button: ViewNode = { type: 'button', props: { label: 'Go', action: 'go' } }
    let root: ViewNode = { type: 'markdown', props: { text: 'deepest' } }
    for (let depth = 1; depth < MAX_DEPTH; depth++) {
      root = { type: 'stack', children: depth === MAX_DEPTH - 1 ? [root, button] : [root] }
    }
    const content = { title: 'Deep', root }
    expect(validateViewSpec(content).ok).toBe(true)

    const summary = readOnlyViewSummary({ content, interaction })

    expect(JSON.stringify(summary)).toContain('deepest')
  })
})
