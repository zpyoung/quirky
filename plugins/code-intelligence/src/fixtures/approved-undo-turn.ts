import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ApprovedRequirementsContext, ObjectiveRequirementsStatus } from '@quirky/plugin-sdk'

type Answer<Name extends keyof ApprovedRequirementsContext> = Extract<
  Awaited<ReturnType<ApprovedRequirementsContext[Name]>>,
  { state: 'ok' }
>

type RecordedScope = 'undo-turn' | 'prompt-once'

/** Written by a host test from a real objective, in the order the owner approved the revisions. */
const recorded = (folder: RecordedScope): { list: Answer<'list'>; revisions: Answer<'read'>[] } =>
  JSON.parse(readFileSync(join(import.meta.dirname, folder, 'approved-scope.json'), 'utf8'))
const objectiveOf = ({ list }: ReturnType<typeof recorded>) => list.objectives[0]!.objectiveId
export const UNDO_OBJECTIVE = objectiveOf(recorded('undo-turn'))

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export const approvedUndoTurn = () => approvedObjective('undo-turn')

/** Stands in for the host's approved requirements of one objective. */
export function approvedObjective(folder: RecordedScope) {
  const scope = recorded(folder)
  const objective = objectiveOf(scope)
  const state = {
    running: true,
    listed: true,
    status: 'approved' as ObjectiveRequirementsStatus['status'],
    revision: 1,
    revisions: scope.revisions,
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
              ? [{ objectiveId: objective, workspaceId: null, ended: false, ...status() }]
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
      if (!state.listed || objectiveId !== objective) {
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

  return { objectiveId: objective, state, approvedRequirements, approve }
}
