import { describe, expect, it } from 'vitest'
import type { LoopRubric } from '../../../../shared/fork-loops/loop-rubric'
import {
  newRubricCriterion,
  rubricDraftOf,
  rubricDraftOfCriteria,
  withAddedLevel,
  withoutLevel,
  type CriteriaRubricDraft,
  type RubricCriterionDraft,
  type RubricEvidenceDraft
} from './rubric-draft'
import { rubricFromDraft } from './rubric-from-draft'

/** Uses everything the contract allows, so a field the form drops shows up here. */
const fromFile: LoopRubric = {
  rubric: {
    version: 1,
    id: 'report-quality',
    revision: 7,
    criteria: [
      {
        id: 'accuracy',
        name: 'Accurate\nand sourced',
        role: 'mandatory',
        anchors: [
          { score: 0, observable: ' Claims without a source' },
          { score: 5, observable: 'Most claims\nhave a source' },
          { score: 10, observable: 'Every claim has a source' }
        ],
        passAt: 5,
        evidence: ['diff', 'text'],
        artifacts: ['report', 'plan', 'changes']
      },
      {
        id: 'layout',
        name: 'Clear layout',
        role: 'scored',
        anchors: [
          { score: 0, observable: 'Cluttered' },
          { score: 1, observable: 'Clear' }
        ],
        passAt: 1,
        evidence: ['screenshot']
      },
      {
        id: 'wording',
        name: 'Plain words',
        role: 'scored',
        anchors: [
          { score: 0, observable: 'Jargon' },
          { score: 1, observable: 'Plain' }
        ],
        passAt: 1,
        evidence: ['text']
      },
      {
        id: 'length',
        name: 'Short',
        role: 'preference',
        anchors: [
          { score: 0, observable: 'Long' },
          { score: 1, observable: 'Short' }
        ],
        passAt: 1,
        evidence: ['text'],
        artifacts: ['report-again']
      }
    ],
    minimumScored: 1
  },
  requirements: 'Explain the outage.\nName the cause. ',
  artifacts: [
    { id: 'report', kind: 'text', path: 'docs/report.md' },
    { id: 'plan', kind: 'text', path: 'docs/plan.md' },
    { id: 'changes', kind: 'diff' },
    { id: 'report-again', kind: 'text', path: 'docs/report.md' },
    { id: 'screen', kind: 'screenshot', path: 'shots/page.png' },
    { id: 'checks', kind: 'test-report' }
  ],
  maxSamples: 3,
  pairwise: false
}

function draftOf(rubric: LoopRubric): CriteriaRubricDraft {
  const draft = rubricDraftOf(rubric)
  if (draft.kind === 'none') {
    throw new Error('a stored rubric has a draft')
  }
  return draft
}

function edited(
  draft: CriteriaRubricDraft,
  key: string,
  change: (criterion: RubricCriterionDraft) => Partial<RubricCriterionDraft>
): CriteriaRubricDraft {
  return {
    ...draft,
    criteria: draft.criteria.map((entry) =>
      entry.key === key ? { ...entry, ...change(entry) } : entry
    )
  }
}

function file(key: string, path: string): RubricEvidenceDraft {
  return { key, source: 'text', path }
}

function saved(draft: CriteriaRubricDraft, stored?: LoopRubric): LoopRubric {
  const built = rubricFromDraft(draft, stored, false)
  if ('error' in built || !built.rubric) {
    throw new Error('the draft is complete')
  }
  return built.rubric
}

/** What each criterion names, by its id. */
function namesOf({ rubric }: LoopRubric): Record<string, string[] | undefined> {
  return Object.fromEntries(rubric.criteria.map(({ id, artifacts }) => [id, artifacts]))
}

function withRevision(rubric: LoopRubric, change: Partial<LoopRubric['rubric']>): LoopRubric {
  return {
    ...rubric,
    rubric: { ...rubric.rubric, revision: rubric.rubric.revision + 1, ...change }
  }
}

function filled(key: string, evidence: RubricEvidenceDraft[]): RubricCriterionDraft {
  const criterion = newRubricCriterion()
  return {
    ...criterion,
    key,
    name: `Judges ${key}`,
    levels: criterion.levels.map((level) => ({ ...level, text: `Looks like ${level.score}` })),
    evidence
  }
}

describe('a rubric from a file', () => {
  it('opens and saves as the same rubric, so its judgments still count', () => {
    expect(saved(draftOf(fromFile), fromFile)).toEqual(fromFile)
  })

  it('changes one name and nothing else', () => {
    const draft = edited(draftOf(fromFile), 'layout', () => ({ name: 'Calm layout ' }))
    expect(saved(draft, fromFile)).toEqual(
      withRevision(fromFile, {
        criteria: fromFile.rubric.criteria.map((criterion) =>
          criterion.id === 'layout' ? { ...criterion, name: 'Calm layout' } : criterion
        )
      })
    )
  })

  it('leaves the file of one criterion alone when another one reads a different file', () => {
    const shared: LoopRubric = {
      ...fromFile,
      rubric: {
        ...fromFile.rubric,
        criteria: fromFile.rubric.criteria
          .filter(({ role }) => role === 'scored')
          .map((criterion) => ({ ...criterion, evidence: ['text' as const] }))
      },
      artifacts: [{ id: 'report', kind: 'text', path: 'docs/report.md' }]
    }
    const moved = edited(draftOf(shared), 'wording', ({ evidence }) => ({
      evidence: evidence.map((entry) => ({ ...entry, path: 'docs/summary.md' }))
    }))
    const rubric = saved(moved, shared)
    expect(rubric.artifacts).toEqual([
      ...shared.artifacts,
      { id: 'text-1', kind: 'text', path: 'docs/summary.md' }
    ])
    expect(namesOf(rubric)).toEqual({ layout: ['report'], wording: ['text-1'] })
  })

  it('asks for one of each kind only when the file did, and for all of it once that is off', () => {
    const [, , wording] = draftOf(fromFile).criteria
    expect(wording).toMatchObject({ takesAny: true })
    expect(wording.evidence.map(({ key }) => key)).toEqual(['report', 'plan', 'report-again'])
    const strict = edited(draftOf(fromFile), 'wording', () => ({ takesAny: false }))
    expect(namesOf(saved(strict, fromFile)).wording).toEqual(['report', 'plan', 'report-again'])
    // one file left is that file, not any file another criterion brings
    const single = edited(draftOf(fromFile), 'wording', ({ evidence }) => ({
      evidence: evidence.slice(0, 1)
    }))
    expect(namesOf(saved(single, fromFile)).wording).toEqual(['report'])
  })

  it('asks for all of the scored criteria once fewer count than it wanted', () => {
    const draft = edited(draftOf(fromFile), 'layout', () => ({ role: 'preference' }))
    expect(saved(draft, fromFile).rubric.minimumScored).toBe(1)
    expect(draftOf(saved(draft, fromFile)).minimumScored).toBeNull()
  })
})

describe('a rubric made in the form', () => {
  it('reopens as it was made when its criteria read different files', () => {
    const rubric = saved(
      rubricDraftOfCriteria([
        filled('a', [file('one', 'docs/plan.md')]),
        filled('b', [file('two', 'docs/report.md')])
      ])
    )
    expect(namesOf(rubric)).toEqual({ 'criterion-1': ['text-1'], 'criterion-2': ['text-2'] })
    expect(draftOf(rubric).criteria).toMatchObject([
      { key: 'criterion-1', name: 'Judges a', evidence: [{ path: 'docs/plan.md' }] },
      { key: 'criterion-2', name: 'Judges b', evidence: [{ path: 'docs/report.md' }] }
    ])
  })

  it('keeps a second file of one criterion from passing another', () => {
    const plain = saved(
      rubricDraftOfCriteria([
        filled('a', [file('one', 'plan.md')]),
        filled('b', [{ key: 'two', source: 'diff', path: '' }])
      ])
    )
    expect(namesOf(plain)).toEqual({ 'criterion-1': undefined, 'criterion-2': undefined })
    const more = edited(draftOf(plain), 'criterion-2', ({ evidence }) => ({
      evidence: [...evidence, file('three', 'notes.md')]
    }))
    expect(namesOf(saved(more, plain))).toEqual({
      'criterion-1': ['text-1'],
      'criterion-2': ['diff-1', 'text-2']
    })
  })

  it('says it is too large instead of incomplete', () => {
    const many = Array.from({ length: 17 }, (_, n) => file(`file-${n}`, `docs/${n}.md`))
    const errorOf = (criteria: RubricCriterionDraft[]) =>
      rubricFromDraft(rubricDraftOfCriteria(criteria), undefined, false)
    expect(errorOf([filled('a', many)])).toEqual({ error: 'rubricTooLarge' })
    const long = Array.from({ length: 18 }, (_, n) => {
      const criterion = filled(`c${n}`, [file(`file-${n}`, 'docs/report.md')])
      return {
        ...criterion,
        levels: criterion.levels.map((level) => ({ ...level, text: 'x'.repeat(1000) }))
      }
    })
    expect(errorOf(long)).toEqual({ error: 'rubricTooLarge' })
    const wordy = filled('a', [file('file', 'docs/report.md')])
    expect(errorOf([{ ...wordy, name: 'x'.repeat(201) }])).toEqual({ error: 'rubricTooLarge' })
    expect(errorOf([newRubricCriterion()])).toEqual({ error: 'rubric' })
  })

  it.each(['/Users/me/page.png', './page.png', '../page.png'])(
    'says that %s is no path in the workspace, once something is typed',
    (path) => {
      const errorOf = (typed: string) =>
        rubricFromDraft(
          rubricDraftOfCriteria([filled('a', [file('file', typed)])]),
          undefined,
          false
        )
      expect(errorOf(path)).toEqual({ error: 'rubricPath' })
      expect(errorOf(' ')).toEqual({ error: 'rubric' })
    }
  )
})

describe('the scores of a criterion', () => {
  it('numbers them again when one is added, and moves the pass with its level', () => {
    const three = withAddedLevel(newRubricCriterion())
    expect(three.levels.map(({ score }) => score)).toEqual([0, 1, 2])
    expect(three.passesFrom).toBe(three.levels[2].key)
    const passesInTheMiddle = { ...three, passesFrom: three.levels[1].key }
    const two = withoutLevel(passesInTheMiddle, three.levels[1].key)
    expect(two.levels.map(({ score }) => score)).toEqual([0, 1])
    expect(two.passesFrom).toBe(two.levels[1].key)
  })

  it('keeps the scores a file chose when one is taken out, and never the best or the worst', () => {
    const [accuracy] = draftOf(fromFile).criteria
    expect(withoutLevel(accuracy, 'score-5').levels.map(({ score }) => score)).toEqual([0, 10])
    expect(withoutLevel(accuracy, 'score-0')).toBe(accuracy)
    expect(withoutLevel(accuracy, 'score-10')).toBe(accuracy)
  })
})
