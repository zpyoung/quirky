import { snapshotRelativePath } from '../../../../shared/plugins/execution-snapshots'
import {
  LOOP_RUBRIC_TOO_LARGE,
  LoopRubricSchema,
  type LoopRubric
} from '../../../../shared/fork-loops/loop-rubric'
import type { RubricEvidenceKind } from '../../../../shared/fork-loops/rubric-assessment'
import { structuralValuesEqual } from '../../../../shared/structural-value-equality'
import { nextFreeId } from './next-free-id'
import {
  hasPath,
  minimumBelowAll,
  rubricDraftOf,
  sharesKind,
  type CriteriaRubricDraft,
  type RubricCriterionDraft,
  type RubricDraft,
  type RubricEvidenceDraft
} from './rubric-draft'

const RUBRIC_ID = 'loop-rubric'

type Artifact = { id: string; kind: RubricEvidenceKind; path?: string }

/** What was typed without the space around it; stored text that nobody touched stays exact. */
function typed(text: string, before: string | undefined): string {
  return text === before ? text : text.trim()
}

/** Finds or makes the artifact of each row, so an edited row never changes what another one reads. */
function artifactsFrom(stored: LoopRubric | undefined) {
  const kept: readonly Artifact[] = stored?.artifacts ?? []
  const taken = new Set(kept.map(({ id }) => id))
  const added: Artifact[] = []
  const used = new Set<string>()
  const idOf = ({ key, source, path }: RubricEvidenceDraft): string => {
    const isSame = (artifact: Artifact): boolean =>
      artifact.kind === source &&
      (!hasPath(source) || artifact.path === path || artifact.path === path.trim())
    const same =
      kept.find((artifact) => artifact.id === key && isSame(artifact)) ??
      [...kept, ...added].find(isSame)
    if (same) {
      return same.id
    }
    const id = nextFreeId(source, taken)
    added.push({ id, kind: source, ...(hasPath(source) ? { path: path.trim() } : {}) })
    return id
  }
  return {
    use: (rows: readonly RubricEvidenceDraft[]): string[] => {
      const ids = [...new Set(rows.map(idOf))]
      ids.forEach((id) => used.add(id))
      return ids
    },
    selected: (): Artifact[] => [...kept, ...added].filter(({ id }) => used.has(id))
  }
}

/** Lays the draft over the stored rubric; what the person didn't touch keeps its id and wording. */
function changedRubric(
  draft: CriteriaRubricDraft,
  stored: LoopRubric | undefined,
  comparesVersions: boolean
): unknown {
  const shown = rubricDraftOf(stored)
  const shownCriteria = shown.kind === 'criteria' ? shown.criteria : []
  const storedCriteria = stored?.rubric.criteria ?? []
  const artifacts = artifactsFrom(stored)
  const read = new Map(draft.criteria.map(({ key, evidence }) => [key, artifacts.use(evidence)]))
  artifacts.use(draft.extraEvidence)
  const selected = artifacts.selected()
  const isAmbiguous = (kind: RubricEvidenceKind): boolean =>
    selected.filter((artifact) => artifact.kind === kind).length > 1
  const taken = new Set(storedCriteria.map(({ id }) => id))
  const criterionFrom = (criterion: RubricCriterionDraft) => {
    const { key, levels, evidence, passesFrom } = criterion
    const before = storedCriteria.find(({ id }) => id === key)
    const seen = shownCriteria.find((entry) => entry.key === key)
    const kinds = [...new Set(evidence.map(({ source }) => source))]
    // without names, a file that another criterion brings would count for this one too
    const isNamed =
      !(criterion.takesAny && sharesKind(evidence)) &&
      (before?.artifacts !== undefined || kinds.some(isAmbiguous))
    return {
      id: before?.id ?? nextFreeId('criterion', taken),
      name: typed(criterion.name, seen?.name),
      role: criterion.role,
      anchors: levels.map(({ key: level, score, text }) => ({
        score,
        observable: typed(text, seen?.levels.find((entry) => entry.key === level)?.text)
      })),
      passAt: levels.find((level) => level.key === passesFrom)?.score,
      evidence: before && structuralValuesEqual(seen?.evidence, evidence) ? before.evidence : kinds,
      ...(isNamed ? { artifacts: read.get(key) } : {})
    }
  }
  const scored = draft.criteria.filter(({ role }) => role === 'scored').length
  return {
    rubric: {
      version: 1,
      id: stored?.rubric.id ?? RUBRIC_ID,
      revision: (stored?.rubric.revision ?? 0) + 1,
      criteria: draft.criteria.map(criterionFrom),
      minimumScored: minimumBelowAll(draft) ?? scored
    },
    ...(draft.requirements.trim() === ''
      ? {}
      : { requirements: typed(draft.requirements, stored?.requirements) }),
    artifacts: selected,
    maxSamples: draft.maxSamples,
    pairwise: comparesVersions
  }
}

function leavesWorkspace({ criteria, extraEvidence }: CriteriaRubricDraft): boolean {
  return [...criteria.flatMap(({ evidence }) => evidence), ...extraEvidence].some(
    ({ source, path }) =>
      hasPath(source) && path.trim() !== '' && !snapshotRelativePath.safeParse(path.trim()).success
  )
}

/** A changed rubric is a new revision; an unchanged one stays the same, so its judgments count. */
export function rubricFromDraft(
  draft: RubricDraft,
  stored: LoopRubric | undefined,
  comparesVersions: boolean
): { rubric?: LoopRubric } | { error: 'rubric' | 'rubricPath' | 'rubricTooLarge' } {
  if (draft.kind === 'none') {
    return {}
  }
  const parsed = LoopRubricSchema.safeParse(
    stored && structuralValuesEqual(rubricDraftOf(stored), draft)
      ? { ...stored, pairwise: comparesVersions }
      : changedRubric(draft, stored, comparesVersions)
  )
  if (parsed.success) {
    return { rubric: parsed.data }
  }
  if (leavesWorkspace(draft)) {
    return { error: 'rubricPath' }
  }
  const isTooLarge = parsed.error.issues.some(
    ({ code, message }) => message === LOOP_RUBRIC_TOO_LARGE || code === 'too_big'
  )
  return { error: isTooLarge ? 'rubricTooLarge' : 'rubric' }
}
