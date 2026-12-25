import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readResourceViewDefinition } from '../plugins/resource-view-definition'
import { readOnlyViewSummary } from './read-only-view-summary'
import { splitViewSpec } from './stored-view-spec'
import {
  CHOICE_REVISION,
  VIEW_DEFINITION_EXAMPLE,
  VIEW_GUIDE_EXAMPLE_NAMES,
  VIEW_PRODUCER_EXAMPLES,
  type ViewProducerExample
} from './view-producer-examples'
import { applyViewPatch } from './view-spec-patch'
import type { ViewNode } from './view-spec-types'
import { validateViewSpec } from './view-spec-validation'

const EXAMPLES: [string, ViewProducerExample][] = Object.entries(VIEW_PRODUCER_EXAMPLES)
const REPOSITORY = join(__dirname, '../../..')
const GUIDE = readFileSync(join(REPOSITORY, 'docs/readme/chat-views.md'), 'utf8')

function nodesOf(node: ViewNode): ViewNode[] {
  return [node, ...(node.children ?? []).flatMap(nodesOf)]
}

describe('the producer guide examples', () => {
  it.each(EXAMPLES)('%s is a spec every host that takes decisions accepts', (_name, { spec }) => {
    expect(validateViewSpec(spec, { interaction: true })).toEqual({ ok: true, spec })
  })

  it.each(EXAMPLES)(
    '%s reads whole on a host or client that only shows views',
    (_name, { spec }) => {
      const { content, interaction } = splitViewSpec(spec)
      const shown = interaction ? readOnlyViewSummary({ content, interaction }) : content
      expect(validateViewSpec(shown).ok).toBe(true)
      if (spec.interaction) {
        expect(JSON.stringify(shown)).toContain(spec.interaction.text)
      }
    }
  )

  it('cover a passive comparison, an explicit choice and a form grouped into sections', () => {
    const { comparison, choice, form } = VIEW_PRODUCER_EXAMPLES
    expect(comparison.spec).not.toHaveProperty('interaction')
    expect(choice.spec.interaction?.mode).toBe('action')
    expect(form.spec.interaction?.mode).toBe('form')
    const sections = nodesOf(form.spec.root).filter(({ type }) => type === 'section')
    expect(sections.map((section) => nodesOf(section).length - 1)).toEqual([2, 1])
  })

  it('revises the choice without breaking it', () => {
    const revised = applyViewPatch(VIEW_PRODUCER_EXAMPLES.choice.spec, CHOICE_REVISION)
    expect(revised).not.toEqual(VIEW_PRODUCER_EXAMPLES.choice.spec)
    expect(validateViewSpec(revised, { interaction: true }).ok).toBe(true)
  })

  it('show no resource value once its provider is unavailable', () => {
    const { resource, 'resource-unavailable': fallback } = VIEW_PRODUCER_EXAMPLES
    const values = nodesOf(resource.spec.root)
      .flatMap(({ props }) => (Array.isArray(props?.items) ? props.items : []))
      .map((item: { value: string }) => item.value)
    expect(values).toContain('Packed')
    const shown = JSON.stringify(fallback.spec)
    expect(values.filter((value) => shown.includes(value))).toEqual([])
  })

  it('include a definition that a host takes for review, and that is no card', () => {
    const { definition } = VIEW_DEFINITION_EXAMPLE
    expect(readResourceViewDefinition(definition)).toMatchObject({ ok: true })
    expect(validateViewSpec(definition).ok).toBe(false)
  })
})

describe('docs/readme/chat-views.md', () => {
  const blocks = [...GUIDE.matchAll(/```json\n([\s\S]*?)```/g)].map(([, text]): unknown =>
    JSON.parse(text)
  )

  it('prints the shipped examples and patch, and no spec of its own', () => {
    const { definition } = VIEW_DEFINITION_EXAMPLE
    const shipped: unknown[] = [
      ...EXAMPLES.map(([, { spec }]) => spec),
      CHOICE_REVISION,
      definition
    ]
    expect(blocks.length).toBeGreaterThan(0)
    for (const block of blocks) {
      expect(shipped).toContainEqual(block)
    }
    expect(blocks).toContainEqual(CHOICE_REVISION)
    expect(blocks).toContainEqual(definition)
  })

  it('names every example', () => {
    const named = (name: string) =>
      GUIDE.includes(`\`${name}\``) || GUIDE.includes(`--example ${name}\``)
    expect(VIEW_GUIDE_EXAMPLE_NAMES.filter((name) => !named(name))).toEqual([])
  })
})
