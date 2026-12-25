import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ApprovedRequirementsContext, ObjectiveRequirementsStatus } from '@quirky/plugin-sdk'

type Answer<Name extends keyof ApprovedRequirementsContext> = Extract<
  Awaited<ReturnType<ApprovedRequirementsContext[Name]>>,
  { state: 'ok' }
>

/** Written by a host test from a real objective, in the order the owner approved the revisions. */
const RECORDED: { list: Answer<'list'>; revisions: Answer<'read'>[] } = JSON.parse(
  readFileSync(join(import.meta.dirname, 'undo-turn', 'approved-scope.json'), 'utf8')
)
export const UNDO_OBJECTIVE = RECORDED.list.objectives[0]!.objectiveId

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** Stands in for the host's approved requirements of one objective. */
export function approvedUndoTurn() {
  const state = {
    running: true,
    listed: true,
    status: 'approved' as ObjectiveRequirementsStatus['status'],
    revision: 1,
    revisions: structuredClone(RECORDED.revisions),
    /** Runs before each read answers, so that a test can change something halfway. */
    beforeRead: null as (() => void) | null
  }
  const approved = (revision = state.revision) =>
    state.revisions.find((one) => one.revision === revision)

  function status(): ObjectiveRequirementsStatus {
    const { revision, sourceDigest } = approved()!
    return state.status === 'approved'
      ? { status: 'approved', revision, sourceDigest, changePending: false, sourceChanged: false }
      : {
          status: state.status,
          revision: null,
          sourceDigest: null,
          changePending: state.status === 'awaiting-approval',
          sourceChanged: false
        }
  }

  const approvedRequirements: ApprovedRequirementsContext = {
    async list() {
      return state.running
        ? {
            state: 'ok',
            objectives: state.listed
              ? [{ objectiveId: UNDO_OBJECTIVE, workspaceId: null, ended: false, ...status() }]
              : [],
            cursor: null
          }
        : { state: 'unavailable' }
    },
    async read({ objectiveId, revision }) {
      if (!state.running) {
        return { state: 'unavailable' }
      }
      state.beforeRead?.()
      if (!state.listed || objectiveId !== UNDO_OBJECTIVE) {
        throw new Error('scope_denied')
      }
      const known = { state: 'ok' as const, objectiveId, cursor: null }
      if (state.status !== 'approved') {
        return { ...known, ...status(), current: true, requirements: [] }
      }
      const found = approved(revision)
      if (!found) {
        throw new Error('revision_not_found')
      }
      return { ...found, sourceChanged: false, current: found.revision === state.revision }
    },
    /** No independent review has looked at this objective yet. */
    async verdicts({ objectiveId, requirementId }) {
      if (!state.running) {
        return { state: 'unavailable' }
      }
      if (!state.listed || objectiveId !== UNDO_OBJECTIVE) {
        throw new Error('scope_denied')
      }
      const requirements = state.status === 'approved' ? approved()!.requirements : []
      return {
        state: 'ok',
        objectiveId,
        workspaceId: null,
        ...status(),
        asOfMs: 0,
        workspaceRead: 'not_needed',
        requirements: requirements
          .filter(({ id }) => requirementId === undefined || id === requirementId)
          .map(({ id, digest: wording, required }) => ({
            id,
            digest: wording,
            required,
            planned: null,
            verdict: 'unverified',
            recorded: null,
            late: false,
            applicability: 'unavailable',
            reasons: ['missing_result'],
            inputDigest: null,
            evidenceId: null,
            tested: null
          })),
        ...(requirementId === undefined ? {} : { history: { entries: [], earlierOmitted: 0 } })
      }
    }
  }

  /** The owner approves the same requirements with other words. Null takes one out. */
  function approve(edit: (text: string, id: string) => string | null): number {
    const revision = Math.max(...state.revisions.map((one) => one.revision ?? 0)) + 1
    const requirements = approved()!.requirements.flatMap((one) => {
      const text = edit(one.text, one.id)
      return text === null
        ? []
        : [text === one.text ? one : { ...one, text, digest: digest([text, one.kind]) }]
    })
    state.revisions.push({
      ...approved()!,
      revision,
      sourceDigest: digest(requirements),
      requirements
    })
    state.revision = revision
    return revision
  }

  return { state, approvedRequirements, approve }
}
