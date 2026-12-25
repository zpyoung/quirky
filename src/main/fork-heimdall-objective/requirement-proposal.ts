import type { ObjectiveEnrollmentPayload } from '../../shared/fork-heimdall-objective/contract-types'
import {
  REQUIREMENTS_MAX,
  REQUIREMENT_CONTRACT_VERSION,
  REQUIREMENT_EXCERPT_MAX_LENGTH,
  REQUIREMENT_SOURCES_MAX,
  REQUIREMENT_SUMMARY_MAX_LENGTH,
  RequirementProposalSchema,
  RequirementSourceSchema,
  reducedRequirementIds,
  type ObjectiveRequirement,
  type RequirementChange,
  type RequirementEdit,
  type RequirementProposal,
  type RequirementRequest,
  type RequirementRequestRefusal,
  type RequirementRevision,
  type RequirementSource,
  type RequirementSourceRevision,
  type RetiredRequirement,
  type UncapturedSource
} from '../../shared/fork-heimdall-objective/requirement-contract'
import { objectiveResultDigest } from './execution-context'
import { readRequirementSourceItems } from './requirement-source-items'

const SUMMARY_UNCAPTURED_MAX = 5

type SourceRequest = Extract<RequirementRequest, { kind: 'source' }>
type EditRequest = Extract<RequirementRequest, { kind: 'edit' }>
type SourceText = SourceRequest['source'] & { text: string }
type RequirementDraft = Pick<ObjectiveRequirement, 'text' | 'kind' | 'required' | 'verification'>

/** The approved revision or the open proposal an edit starts from. */
export type RequirementScope = Pick<
  RequirementRevision,
  'sources' | 'requirements' | 'retired' | 'highestIssuedId'
>

export class RequirementRequestError extends Error {
  constructor(
    readonly reason: RequirementRequestRefusal,
    message: string
  ) {
    super(message)
  }
}

export function requirementDigest(draft: RequirementDraft): string {
  return objectiveResultDigest([draft.text, draft.kind, draft.required, draft.verification])
}

function sourceDigestOf(sources: readonly RequirementSourceRevision[]): string {
  return objectiveResultDigest(
    sources.map(({ kind, sourceId, revision, digest }) => [kind, sourceId, revision, digest])
  )
}

export function requirementExcerpt(text: string): string {
  const line = text.replaceAll(/\s+/gu, ' ').trim()
  return line.length > REQUIREMENT_EXCERPT_MAX_LENGTH
    ? `${line.slice(0, REQUIREMENT_EXCERPT_MAX_LENGTH - 1)}…`
    : line
}

/** Starts at the first change when the two excerpts would otherwise read the same. */
function correctedExcerpt(before: string, after: string): string {
  if (before === after || requirementExcerpt(before) !== requirementExcerpt(after)) {
    return requirementExcerpt(after)
  }
  let changedAt = 0
  while (before[changedAt] === after[changedAt]) {
    changedAt += 1
  }
  return requirementExcerpt(`… ${after.slice(Math.max(0, changedAt - 80))}`)
}

/** The enrolled texts requirements are first derived from. */
export function enrolledRequirementSources(
  contract: Pick<ObjectiveEnrollmentPayload, 'objectiveText' | 'existingPlan'>
): SourceText[] {
  return [
    { kind: 'brief', sourceId: 'objective-text', revision: null, text: contract.objectiveText },
    ...(contract.existingPlan === undefined
      ? []
      : [
          {
            kind: 'imported-plan' as const,
            sourceId: 'existing-plan',
            revision: null,
            text: contract.existingPlan
          }
        ])
  ]
}

/** True once an enrolled text differs from its approved digest, or was never reviewed at all. */
export function enrolledSourceChanged(
  contract: Pick<ObjectiveEnrollmentPayload, 'objectiveText' | 'existingPlan'>,
  approved: Pick<RequirementRevision, 'sources'>
): boolean {
  return enrolledRequirementSources(contract).some(
    (source) =>
      approved.sources.find(
        (reviewed) => reviewed.kind === source.kind && reviewed.sourceId === source.sourceId
      )?.digest !== objectiveResultDigest(source.text)
  )
}

class RequirementScopeEditor {
  private readonly requirements: ObjectiveRequirement[]
  private readonly retired: RetiredRequirement[]
  private readonly sources: RequirementSourceRevision[]
  private readonly changes: RequirementChange[] = []
  private readonly uncaptured: UncapturedSource[] = []
  private highestIssuedId: number

  constructor(
    scope: RequirementScope,
    private readonly baseRevision: number,
    issuedBefore: number
  ) {
    this.requirements = [...scope.requirements]
    this.retired = [...scope.retired]
    this.sources = [...scope.sources]
    this.highestIssuedId = Math.max(scope.highestIssuedId, issuedBefore)
  }

  private add(draft: RequirementDraft, source: RequirementSource): string {
    this.highestIssuedId += 1
    const id = `R${this.highestIssuedId}`
    const { text, required, verification } = draft
    this.requirements.push({
      id,
      kind: draft.kind,
      required,
      text,
      verification,
      digest: requirementDigest(draft),
      source
    })
    const namesake = this.retired.findLast(
      ({ source: held }) =>
        held.kind === source.kind &&
        held.sourceId === source.sourceId &&
        held.itemId === source.itemId
    )
    this.changes.push({
      kind: 'added',
      requirementId: id,
      ...(namesake ? { reusesSourceOf: namesake.id } : {})
    })
    return id
  }

  private find(id: string): number {
    const index = this.requirements.findIndex((requirement) => requirement.id === id)
    if (index !== -1) {
      return index
    }
    throw this.retired.some((requirement) => requirement.id === id)
      ? new RequirementRequestError('retired-requirement', `Requirement ${id} is retired`)
      : new RequirementRequestError('unknown-requirement', `Requirement ${id} does not exist`)
  }

  private retire(id: string, supersededBy: string | null): void {
    const [requirement] = this.requirements.splice(this.find(id), 1)
    this.retired.push({
      id,
      source: requirement.source,
      retiredInRevision: this.baseRevision + 1,
      supersededBy
    })
    this.changes.push({
      kind: supersededBy === null ? 'removed' : 'superseded',
      requirementId: id
    })
  }

  private revise(index: number, draft: RequirementDraft, source: RequirementSource): void {
    const before = this.requirements[index]
    const digest = requirementDigest(draft)
    this.requirements[index] = { ...before, ...draft, digest, source }
    if (digest !== before.digest) {
      const weakened =
        (before.required && !draft.required) ||
        before.kind !== draft.kind ||
        (before.verification !== null && draft.verification === null)
      this.changes.push({ kind: weakened ? 'weakened' : 'corrected', requirementId: before.id })
    } else if (JSON.stringify(source) !== JSON.stringify(before.source)) {
      this.changes.push({ kind: 'relinked', requirementId: before.id })
    }
  }

  private ownerSource(draft: RequirementDraft): RequirementSource {
    const digest = requirementDigest(draft)
    return {
      kind: 'owner',
      sourceId: 'owner',
      itemId: `text:${digest.slice(0, 16)}`,
      revision: null,
      range: null,
      digest,
      itemDigest: digest
    }
  }

  edit(edit: RequirementEdit): void {
    if (edit.op === 'add') {
      const { op: _op, ...draft } = edit
      this.add(draft, this.ownerSource(draft))
      return
    }
    if (edit.op === 'remove') {
      this.retire(edit.id, null)
      return
    }
    if (edit.op === 'supersede') {
      this.find(edit.id)
      this.retire(edit.id, this.add(edit.replacement, this.ownerSource(edit.replacement)))
      return
    }
    const index = this.find(edit.id)
    const before = this.requirements[index]
    this.revise(
      index,
      {
        text: edit.text ?? before.text,
        kind: edit.kind ?? before.kind,
        required: edit.required ?? before.required,
        verification: edit.verification === undefined ? before.verification : edit.verification
      },
      before.source
    )
  }

  readSource(
    source: SourceText,
    replaces: SourceRequest['replaces'] = source,
    limit?: number
  ): void {
    const { text, ...identity } = source
    const digest = objectiveResultDigest(text)
    const read = readRequirementSourceItems(text, limit)
    if (read.items.length === 0) {
      throw new RequirementRequestError('empty-scope', 'The source holds no requirement')
    }
    const previous = new Map(
      this.requirements
        .filter(
          ({ source: held }) => held.kind === replaces.kind && held.sourceId === replaces.sourceId
        )
        .map((requirement) => [requirement.source.itemId, requirement])
    )
    for (const item of read.items) {
      const reviewed = RequirementSourceSchema.parse({
        ...identity,
        itemId: item.itemId,
        range: item.range,
        digest,
        itemDigest: objectiveResultDigest(item.text)
      })
      const known = previous.get(item.itemId)
      previous.delete(item.itemId)
      if (!known) {
        this.add({ text: item.text, kind: item.kind, required: true, verification: null }, reviewed)
        continue
      }
      this.revise(
        this.find(known.id),
        {
          // an owner's own correction stands while the source it came from says the same thing
          text: known.source.itemDigest === reviewed.itemDigest ? known.text : item.text,
          kind: known.kind,
          required: known.required,
          verification: known.verification
        },
        reviewed
      )
    }
    for (const missing of previous.values()) {
      this.retire(missing.id, null)
    }
    this.uncaptured.push(
      ...read.uncaptured.map((range) => ({
        kind: source.kind,
        sourceId: source.sourceId,
        range
      }))
    )
    const reviewed = {
      kind: source.kind,
      sourceId: source.sourceId,
      revision: source.revision,
      digest
    }
    const index = this.sources.findIndex(
      (candidate) => candidate.kind === source.kind && candidate.sourceId === source.sourceId
    )
    this.sources.splice(index === -1 ? this.sources.length : index, 1, reviewed)
  }

  dropDuplicateItems(): void {
    const seen = new Set<string>()
    const duplicates = this.requirements.filter(({ text }) => {
      const repeated = seen.has(text)
      seen.add(text)
      return repeated
    })
    for (const { id } of duplicates) {
      this.requirements.splice(this.find(id), 1)
      const added = this.changes.findIndex((change) => change.requirementId === id)
      this.changes.splice(added, 1)
    }
  }

  proposal(id: string, reason: string): RequirementProposal {
    if (this.requirements.length === 0) {
      throw new RequirementRequestError('empty-scope', 'An approved scope needs a requirement')
    }
    if (
      this.requirements.length > REQUIREMENTS_MAX ||
      this.sources.length > REQUIREMENT_SOURCES_MAX
    ) {
      throw new RequirementRequestError(
        'too-many-requirements',
        `An objective tracks at most ${REQUIREMENTS_MAX} requirements from ${REQUIREMENT_SOURCES_MAX} sources`
      )
    }
    return RequirementProposalSchema.parse({
      version: REQUIREMENT_CONTRACT_VERSION,
      id,
      baseRevision: this.baseRevision,
      reason,
      sources: this.sources,
      sourceDigest: sourceDigestOf(this.sources),
      requirements: this.requirements,
      retired: this.retired,
      highestIssuedId: this.highestIssuedId,
      changes: this.changes,
      uncaptured: this.uncaptured.slice(0, REQUIREMENTS_MAX)
    })
  }
}

const EMPTY_SCOPE: RequirementScope = {
  sources: [],
  requirements: [],
  retired: [],
  highestIssuedId: 0
}

export const DERIVED_PROPOSAL_ID = 'derived-from-enrollment'

/** Deterministic, so the first proposal needs no row until someone approves or edits it. */
export function deriveRequirementProposal(
  contract: Pick<ObjectiveEnrollmentPayload, 'objectiveText' | 'existingPlan'>
): RequirementProposal {
  const editor = new RequirementScopeEditor(EMPTY_SCOPE, 0, 0)
  const sources = enrolledRequirementSources(contract)
  for (const source of sources) {
    editor.readSource(source, source, Math.floor(REQUIREMENTS_MAX / sources.length))
  }
  editor.dropDuplicateItems()
  return editor.proposal(DERIVED_PROPOSAL_ID, 'Derived from the enrolled brief and imported plan')
}

/** `issuedBefore` covers IDs that earlier proposals handed out and never got approved. */
export function proposeRequirementChange(args: {
  base: RequirementScope
  baseRevision: number
  issuedBefore: number
  request: SourceRequest | EditRequest
  id: string
}): RequirementProposal {
  const editor = new RequirementScopeEditor(args.base, args.baseRevision, args.issuedBefore)
  if (args.request.kind === 'source') {
    editor.readSource(
      { ...args.request.source, text: args.request.text },
      args.request.replaces ?? args.request.source
    )
  } else {
    args.request.edits.forEach((edit) => editor.edit(edit))
  }
  const proposal = editor.proposal(args.id, args.request.reason)
  if (proposal.changes.length === 0 && args.baseRevision > 0) {
    throw new RequirementRequestError('no-change', 'The request changes nothing that was approved')
  }
  return proposal
}

function uncapturedPassages(uncaptured: readonly UncapturedSource[]): string {
  const named = uncaptured
    .slice(0, SUMMARY_UNCAPTURED_MAX)
    .map(
      ({ sourceId, range }) => `${sourceId.slice(0, 80)} lines ${range.startLine}-${range.endLine}`
    )
  const rest = uncaptured.length - named.length
  return [...named, ...(rest > 0 ? [`${rest} more`] : [])].join(', ')
}

/** What the approver reads: every change with its wording, cut at the end when the scope is long. */
export function summarizeRequirementProposal(
  proposal: RequirementProposal,
  previous: readonly ObjectiveRequirement[]
): string {
  const texts = new Map(previous.map(({ id, text }) => [id, requirementExcerpt(text)]))
  const previousTexts = new Map(previous.map(({ id, text }) => [id, text]))
  for (const { id, text } of proposal.requirements) {
    texts.set(id, correctedExcerpt(previousTexts.get(id) ?? text, text))
  }
  const initial = proposal.baseRevision === 0
  const unchangedIds = proposal.changes
    .filter((change) => change.kind === 'relinked')
    .map((change) => change.requirementId)
  const lines = initial
    ? proposal.requirements.map(
        ({ id, kind, required }) =>
          `${id} ${kind}${required ? '' : ' (optional)'}: ${texts.get(id)}`
      )
    : proposal.changes
        .filter((change) => change.kind !== 'relinked')
        .map(({ kind, requirementId, reusesSourceOf }) => {
          const reused = reusesSourceOf ? ` (not the retired ${reusesSourceOf})` : ''
          return `${requirementId} ${kind}${reused}: ${texts.get(requirementId) ?? ''}`
        })
  const reduced = reducedRequirementIds(proposal.changes)
  const header = [
    `${proposal.requirements.length} requirements`,
    ...(reduced.length > 0
      ? [`${initial ? 'leaves out derived' : 'reduces approved'} scope: ${reduced.join(', ')}`]
      : []),
    ...(unchangedIds.length > 0 ? [`source updated only: ${unchangedIds.join(', ')}`] : []),
    ...(proposal.uncaptured.length > 0
      ? [`not captured from the source: ${uncapturedPassages(proposal.uncaptured)}`]
      : [])
  ].join('; ')
  const summary = [header, ...lines].join('\n').trim()
  return summary.length > REQUIREMENT_SUMMARY_MAX_LENGTH
    ? `${summary.slice(0, REQUIREMENT_SUMMARY_MAX_LENGTH - 1)}…`
    : summary
}
