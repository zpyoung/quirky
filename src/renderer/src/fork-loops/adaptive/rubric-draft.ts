import { createBrowserUuid } from '@/lib/browser-uuid'
import type { LoopRubric, LoopRubricArtifact } from '../../../../shared/fork-loops/loop-rubric'
import {
  RUBRIC_LEVEL_LIMIT,
  type RubricCriterion,
  type RubricEvidenceKind
} from '../../../../shared/fork-loops/rubric-assessment'

export type RubricCriterionRole = RubricCriterion['role']

/** One score and what has to be seen for it. */
export type RubricLevelDraft = { key: string; score: number; text: string }

/** `key` is the artifact's id once it was saved. */
export type RubricEvidenceDraft = { key: string; source: RubricEvidenceKind; path: string }

/** `key` is the criterion's id once it was saved. */
export type RubricCriterionDraft = {
  key: string
  name: string
  role: RubricCriterionRole
  /** Worst first. */
  levels: RubricLevelDraft[]
  /** Key of the lowest level that passes. */
  passesFrom: string
  /** All of it is needed, unless `takesAny`. */
  evidence: RubricEvidenceDraft[]
  /** One piece of evidence of each kind is enough, also one that another criterion brought. */
  takesAny: boolean
}

export type CriteriaRubricDraft = {
  kind: 'criteria'
  criteria: RubricCriterionDraft[]
  /** How many scored criteria must pass; null is all of them. */
  minimumScored: number | null
  /** Empty means the loop's own prompt or queue item. */
  requirements: string
  maxSamples: LoopRubric['maxSamples']
  /** What the judge reads although no criterion asks for it. */
  extraEvidence: RubricEvidenceDraft[]
}

export type RubricDraft = { kind: 'none' } | CriteriaRubricDraft

export function newRubricCriterion(): RubricCriterionDraft {
  const [fails, passes] = [createBrowserUuid(), createBrowserUuid()]
  return {
    key: createBrowserUuid(),
    name: '',
    role: 'mandatory',
    levels: [
      { key: fails, score: 0, text: '' },
      { key: passes, score: 1, text: '' }
    ],
    passesFrom: passes,
    evidence: [newRubricEvidence('diff')],
    takesAny: false
  }
}

export function newRubricEvidence(source: RubricEvidenceKind): RubricEvidenceDraft {
  return { key: createBrowserUuid(), source, path: '' }
}

/** A rubric of these criteria that asks for nothing beyond them. */
export function rubricDraftOfCriteria(criteria: RubricCriterionDraft[]): CriteriaRubricDraft {
  return {
    kind: 'criteria',
    criteria,
    minimumScored: null,
    requirements: '',
    maxSamples: 1,
    extraEvidence: []
  }
}

export function hasPath(source: RubricEvidenceKind): source is 'text' | 'screenshot' {
  return source === 'text' || source === 'screenshot'
}

function numbered(levels: readonly RubricLevelDraft[]): RubricLevelDraft[] {
  return levels.map((level, score) => ({ ...level, score }))
}

/** Adds a level just below the best one. */
export function withAddedLevel(criterion: RubricCriterionDraft): RubricCriterionDraft {
  const added = { key: createBrowserUuid(), score: 0, text: '' }
  return criterion.levels.length >= RUBRIC_LEVEL_LIMIT
    ? criterion
    : { ...criterion, levels: numbered(criterion.levels.toSpliced(-1, 0, added)) }
}

/** Takes out a level between the worst and the best; a pass then starts one level higher. */
export function withoutLevel(criterion: RubricCriterionDraft, key: string): RubricCriterionDraft {
  const { levels, passesFrom } = criterion
  const at = levels.findIndex((level) => level.key === key)
  if (at <= 0 || at === levels.length - 1) {
    return criterion
  }
  const left = levels.toSpliced(at, 1)
  return {
    ...criterion,
    // scores someone chose in a file stay as they are
    levels: levels.every(({ score }, index) => score === index) ? numbered(left) : left,
    passesFrom: passesFrom === key ? levels[at + 1].key : passesFrom
  }
}

export function sharesKind(evidence: readonly RubricEvidenceDraft[]): boolean {
  return new Set(evidence.map(({ source }) => source)).size < evidence.length
}

/** How many scored criteria have to pass; null when it is all of them. */
export function minimumBelowAll({
  criteria,
  minimumScored
}: Pick<CriteriaRubricDraft, 'criteria' | 'minimumScored'>): number | null {
  const count = criteria.filter(({ role }) => role === 'scored').length
  return minimumScored !== null && minimumScored < count ? minimumScored : null
}

function evidenceDraft(artifact: LoopRubricArtifact): RubricEvidenceDraft {
  return {
    key: artifact.id,
    source: artifact.kind,
    path: 'path' in artifact ? artifact.path : ''
  }
}

function criterionDraft(
  { id, name, role, anchors, passAt, evidence, artifacts: named }: RubricCriterion,
  artifacts: readonly LoopRubricArtifact[]
): RubricCriterionDraft {
  const read = named
    ? named.flatMap((wanted) => artifacts.filter((artifact) => artifact.id === wanted))
    : evidence.flatMap((kind) => artifacts.filter((artifact) => artifact.kind === kind))
  const rows = read.map(evidenceDraft)
  return {
    key: id,
    name,
    role,
    levels: anchors.map(({ score, observable }) => ({
      key: `score-${score}`,
      score,
      text: observable
    })),
    passesFrom: `score-${passAt}`,
    evidence: rows,
    takesAny: named === undefined && sharesKind(rows)
  }
}

/** The rubric as the form shows it, with nothing left out. */
export function rubricDraftOf(stored: LoopRubric | undefined): RubricDraft {
  if (!stored) {
    return { kind: 'none' }
  }
  const { rubric, artifacts, requirements = '', maxSamples } = stored
  const criteria = rubric.criteria.map((criterion) => criterionDraft(criterion, artifacts))
  const read = new Set(criteria.flatMap(({ evidence }) => evidence.map(({ key }) => key)))
  return {
    kind: 'criteria',
    criteria,
    minimumScored: minimumBelowAll({ criteria, minimumScored: rubric.minimumScored }),
    requirements,
    maxSamples,
    extraEvidence: artifacts.filter(({ id }) => !read.has(id)).map(evidenceDraft)
  }
}
