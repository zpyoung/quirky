import { describe, expect, it } from 'vitest'
import { projectActivityForWire, projectWorkstreamForWire } from './workstream-activity-wire'
import type { ActivityEntry, ActivityKind, Workstream } from './workstream-types'

function entry(kind: ActivityKind): ActivityEntry {
  return { at: '2026-12-03T00:00:00.000Z', kind, summary: 'did a thing', subject: 'dec_1' }
}

const LIAISON_KINDS = [
  'decision-requested',
  'decision-settled',
  'decision-reopened',
  'rule-changed',
  'liaison-restarted',
  'liaison-toggled'
] as const

const STAGE_KIND_ACTIVITY_KINDS = [
  'stage-task-merged',
  'stage-task-stopped',
  'stage-checkpoint-closed',
  'stage-review-round-closed'
] as const

describe('projectActivityForWire', () => {
  it.each(STAGE_KIND_ACTIVITY_KINDS)('sends %s as a milestone carrying the real kind', (kind) => {
    expect(projectActivityForWire(entry(kind))).toEqual({
      ...entry(kind),
      kind: 'milestone',
      pipelineKind: kind
    })
  })

  it.each(LIAISON_KINDS)('sends %s as a milestone carrying the real kind', (kind) => {
    expect(projectActivityForWire(entry(kind))).toEqual({
      ...entry(kind),
      kind: 'milestone',
      liaisonKind: kind
    })
  })

  it.each(['worktree-created', 'milestone', 'escalated', 'closed'] as const)(
    'leaves %s unchanged',
    (kind) => {
      const original = entry(kind)
      expect(projectActivityForWire(original)).toEqual(original)
      expect(projectActivityForWire(original)).not.toHaveProperty('liaisonKind')
    }
  )

  it('does not mutate its input', () => {
    const original = entry('decision-settled')
    projectActivityForWire(original)
    expect(original).toEqual(entry('decision-settled'))
  })
})

describe('projectWorkstreamForWire', () => {
  it('projects every activity entry without touching the input record', () => {
    const activity = [entry('rule-changed'), entry('todo-changed')]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `activity` is read by the projection under test.
    const record = { id: 'ws_1', activity } as Workstream
    const projected = projectWorkstreamForWire(record)
    expect(projected.id).toBe('ws_1')
    expect(projected.activity.map((item) => item.kind)).toEqual(['milestone', 'todo-changed'])
    expect(projected.activity[0]?.liaisonKind).toBe('rule-changed')
    expect(record.activity).toEqual([entry('rule-changed'), entry('todo-changed')])
    expect(record.activity).toBe(activity)
  })
})
