/// <reference types="node" />
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  BRAINSTORM_STEP_KINDS,
  validateBrainstormStep,
  type BrainstormStepKind
} from './src/brainstorm-steps.ts'

const common = { v: 1, stage: 'questions', title: 'Step' }
const option = (id: string) => ({ id, label: `Option ${id}` })
const approach = (id: string, recommended: boolean) => ({
  id,
  title: `Approach ${id}`,
  summary_md: 'Summary',
  recommended
})
const question = (extra: Record<string, unknown> = {}) => ({
  id: 'scope',
  type: 'single',
  prompt: 'Which scope?',
  options: [option('a'), option('b')],
  ...extra
})
const questionsStep = (extra: Record<string, unknown> = {}) => ({
  ...common,
  kind: 'questions',
  questions: [question(extra)]
})

const VALID: Record<BrainstormStepKind, Record<string, unknown>> = {
  questions: {
    ...common,
    kind: 'questions',
    intro_md: 'A few questions',
    changed: { summary: 'Reworded', blocks: ['step:0001:scope'] },
    questions: [
      question({ recommended: 'a', header: 'Scope', diagram: 'graph TD; A-->B' }),
      { id: 'notes', type: 'text', prompt: 'Anything else?' },
      question({ id: 'extras', type: 'multi', options: [option('a'), option('b'), option('c')] })
    ]
  },
  approaches: {
    ...common,
    stage: 'approaches',
    kind: 'approaches',
    approaches: [
      {
        ...approach('lean', true),
        pros: ['Fast'],
        cons: ['Narrow'],
        sources: [{ title: 'Docs', url: 'https://example.com/docs' }]
      },
      approach('full', false)
    ]
  },
  'mock-review': { ...common, stage: 'ux-review', kind: 'mock-review', version: 2 },
  'design-section': {
    ...common,
    stage: 'design',
    kind: 'design-section',
    index: 1,
    total: 3,
    sections: [
      { id: 'data', title: 'Data', body_md: 'Tables' },
      { id: 'flow', title: 'Flow', body_html: '<p>Flow</p>', diagram: 'graph TD; A-->B' }
    ]
  },
  'spec-review': {
    ...common,
    stage: 'spec',
    kind: 'spec-review',
    format: 'markdown',
    sections: [{ id: 'goal', title: 'Goal', body_md: 'Ship it' }]
  },
  'edit-card': {
    ...common,
    kind: 'edit-card',
    decision_id: 'scope',
    from: 'Narrow',
    to: 'Broad',
    invalidates: [{ label: 'Approaches', step_id: '0004' }, { label: 'Spec' }],
    origin: 'rail'
  },
  'hand-off': {
    ...common,
    stage: 'hand-off',
    kind: 'hand-off',
    choices: [
      { id: 'here', label: 'Here', description: 'Same chat', recommended: true },
      { id: 'worktree', label: 'Worktree', description: 'New worktree', recommended: false }
    ]
  },
  done: { ...common, stage: 'hand-off', kind: 'done', message_md: 'All set' }
}

describe('validateBrainstormStep', () => {
  for (const kind of BRAINSTORM_STEP_KINDS) {
    it(`accepts a valid ${kind} step`, () => {
      const result = validateBrainstormStep(VALID[kind])
      assert.partialDeepStrictEqual(result, { ok: true, step: { kind } })
    })
  }

  it('fills the optional lists an approach leaves out', () => {
    const result = validateBrainstormStep(VALID.approaches)
    assert.partialDeepStrictEqual(
      result.ok && result.step.kind === 'approaches' && result.step.approaches[1],
      { pros: [], cons: [], sources: [] }
    )
  })

  const REJECTED: [string, unknown, string][] = [
    ['a non-object step', 'text', ''],
    ['an unsupported version', { ...VALID.done, v: 2 }, 'v'],
    ['an unknown kind', { ...common, kind: 'poll' }, 'kind'],
    ['an unknown stage', { ...VALID.done, stage: 'planning' }, 'stage'],
    ['an unknown top-level key', { ...VALID.done, intro_html: '<p>x</p>' }, 'intro_html'],
    ['an unknown key in a question', questionsStep({ weight: 3 }), 'questions[0].weight'],
    ['a blank title', { ...VALID.done, title: '  ' }, 'title'],
    ['a question id outside the pattern', questionsStep({ id: 'Scope!' }), 'questions[0].id'],
    [
      'a single question with one option',
      questionsStep({ options: [option('a')] }),
      'questions[0].options'
    ],
    [
      'a question with five options',
      questionsStep({ options: ['a', 'b', 'c', 'd', 'e'].map(option) }),
      'questions[0].options'
    ],
    [
      'a recommendation naming no option',
      questionsStep({ recommended: 'missing' }),
      'questions[0].recommended'
    ],
    [
      'a text question with options',
      questionsStep({ type: 'text', options: [option('a'), option('b')] }),
      'questions[0].options'
    ],
    ['an unknown question type', questionsStep({ type: 'rank' }), 'questions[0].type'],
    [
      'a repeated option id',
      questionsStep({ options: [option('a'), option('a')] }),
      'questions[0].options[1].id'
    ],
    ['html in a diagram', questionsStep({ diagram: '<q-flow></q-flow>' }), 'questions[0].diagram'],
    [
      'html in a design section diagram',
      {
        ...VALID['design-section'],
        sections: [{ id: 'flow', title: 'Flow', body_md: 'x', diagram: ' <svg/>' }]
      },
      'sections[0].diagram'
    ],
    [
      'a design section with no body',
      { ...VALID['design-section'], sections: [{ id: 'flow', title: 'Flow' }] },
      'sections[0]'
    ],
    ['a design total below its index', { ...VALID['design-section'], index: 3, total: 2 }, 'total'],
    [
      'a non-boolean approach recommendation',
      {
        ...VALID.approaches,
        approaches: [approach('a', true), { ...approach('b', false), recommended: 'yes' }]
      },
      'approaches[1].recommended'
    ],
    [
      'two recommended approaches',
      { ...VALID.approaches, approaches: [approach('a', true), approach('b', true)] },
      'approaches'
    ],
    ['a single approach', { ...VALID.approaches, approaches: [approach('a', true)] }, 'approaches'],
    [
      'a source without an http url',
      {
        ...VALID.approaches,
        approaches: [
          { ...approach('a', true), sources: [{ title: 'Docs', url: 'ftp://example.com' }] },
          approach('b', false)
        ]
      },
      'approaches[0].sources[0].url'
    ],
    ['a mock-review below version 1', { ...VALID['mock-review'], version: 0 }, 'version'],
    [
      'a spec-review in the interactive format',
      { ...VALID['spec-review'], format: 'interactive' },
      'format'
    ],
    ['an edit-card with an unknown origin', { ...VALID['edit-card'], origin: 'menu' }, 'origin'],
    [
      'a hand-off with no recommendation',
      {
        ...VALID['hand-off'],
        choices: [
          { id: 'a', label: 'A', description: 'a', recommended: false },
          { id: 'b', label: 'B', description: 'b', recommended: false }
        ]
      },
      'choices'
    ],
    [
      'a blank entry in changed.blocks',
      { ...VALID.done, changed: { summary: 'x', blocks: [''] } },
      'changed.blocks[0]'
    ]
  ]

  for (const [name, raw, field] of REJECTED) {
    it(`rejects ${name}`, () => {
      const result = validateBrainstormStep(raw)
      assert.equal(result.ok, false)
      if (!result.ok) {
        assert.equal(result.field, field)
        assert.equal(result.error.startsWith(`${field || 'step'}:`), true)
      }
    })
  }

  describe('size limits', () => {
    it('accepts a preview_html at exactly 64 KiB and rejects one byte more', () => {
      const withPreview = (size: number) =>
        questionsStep({
          options: [{ id: 'a', label: 'A', preview_html: 'x'.repeat(size) }, option('b')]
        })
      assert.equal(validateBrainstormStep(withPreview(64 * 1024)).ok, true)
      const over = validateBrainstormStep(withPreview(64 * 1024 + 1))
      assert.partialDeepStrictEqual(over, {
        ok: false,
        field: 'questions[0].options[0].preview_html'
      })
    })

    it('counts preview_html in bytes, not characters', () => {
      const result = validateBrainstormStep(
        questionsStep({
          options: [{ id: 'a', label: 'A', preview_html: 'é'.repeat(40 * 1024) }, option('b')]
        })
      )
      assert.partialDeepStrictEqual(result, {
        ok: false,
        field: 'questions[0].options[0].preview_html'
      })
    })

    it('rejects a step over 512 KiB even when no single field is over its limit', () => {
      const preview = 'x'.repeat(60 * 1024)
      const heavy = (id: string) =>
        question({
          id,
          options: ['a', 'b', 'c', 'd'].map((each) => ({ ...option(each), preview_html: preview }))
        })
      const result = validateBrainstormStep({
        ...common,
        kind: 'questions',
        questions: ['q1', 'q2', 'q3'].map(heavy)
      })
      assert.partialDeepStrictEqual(result, { ok: false, field: '' })
    })
  })
})
