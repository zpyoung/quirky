import { describe, expect, it } from 'vitest'
import type { TaskSpec } from './pipeline-stage-kinds-types'
import { validateTaskGraph } from './pipeline-task-graph-validation'

function task(id: string, overrides: Partial<TaskSpec> = {}): TaskSpec {
  return {
    id,
    title: `Task ${id}`,
    contract: 'Do the thing',
    acceptance: ['pnpm test'],
    scopeFiles: [`src/${id}.ts`],
    memberKey: 'app',
    dependsOn: [],
    orderAfter: [],
    ...overrides
  }
}

const members = ['app', 'lib']

describe('validateTaskGraph', () => {
  it('accepts a valid graph', () => {
    expect(
      validateTaskGraph([task('a'), task('b', { dependsOn: ['a'], memberKey: 'lib' })], members)
    ).toEqual([])
  })

  it('reports an empty graph once', () => {
    expect(validateTaskGraph([], members)).toEqual([
      expect.objectContaining({ code: 'empty_graph' })
    ])
  })

  it('reports duplicate task ids on the later task', () => {
    const issues = validateTaskGraph([task('a'), task('a')], members)
    expect(issues).toEqual([expect.objectContaining({ taskId: 'a', code: 'duplicate_task_id' })])
  })

  it('reports each missing field on the task', () => {
    const issues = validateTaskGraph(
      [task('a', { title: ' ', contract: '', acceptance: [], scopeFiles: [], memberKey: '' })],
      members
    )
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ taskId: 'a', code: 'missing_field' })
    for (const field of ['title', 'contract', 'acceptance', 'scopeFiles', 'memberKey']) {
      expect(issues[0].message).toContain(field)
    }
  })

  it.each(['', '   '])('reports a blank task id %j as a missing id', (id) => {
    const issues = validateTaskGraph([task(id)], members)
    expect(issues).toEqual([
      {
        code: 'missing_field',
        message: 'Task at index 0 is missing: id.'
      }
    ])
  })

  it('reports an unknown member', () => {
    expect(validateTaskGraph([task('a', { memberKey: 'ghost' })], members)).toEqual([
      expect.objectContaining({ taskId: 'a', code: 'unknown_member' })
    ])
  })

  it('reports unknown ids in dependsOn and orderAfter', () => {
    const issues = validateTaskGraph([task('a', { dependsOn: ['x'], orderAfter: ['y'] })], members)
    expect(issues.map((issue) => issue.code)).toEqual(['unknown_dependency', 'unknown_dependency'])
    expect(issues[0].message).toContain('"x"')
    expect(issues[1].message).toContain('"y"')
  })

  it('detects a cycle through mixed dependsOn and orderAfter edges', () => {
    const issues = validateTaskGraph(
      [
        task('a', { dependsOn: ['c'] }),
        task('b', { orderAfter: ['a'] }),
        task('c', { dependsOn: ['b'] }),
        task('d')
      ],
      members
    )
    expect(issues).toHaveLength(1)
    expect(issues[0].code).toBe('cycle')
    for (const id of ['a', 'b', 'c']) {
      expect(issues[0].message).toMatch(new RegExp(`\\b${id}\\b`))
    }
    expect(issues[0].message).not.toMatch(/\bd\b/)
  })

  it('treats a self-reference as a cycle', () => {
    const issues = validateTaskGraph([task('a', { orderAfter: ['a'] })], members)
    expect(issues).toEqual([expect.objectContaining({ code: 'cycle' })])
  })

  it('orders issues by task, then rule, with the cycle last', () => {
    const issues = validateTaskGraph(
      [
        task('a', { memberKey: 'ghost', dependsOn: ['b'] }),
        task('b', { title: '', dependsOn: ['a'] })
      ],
      members
    )
    expect(issues.map((issue) => `${issue.taskId}:${issue.code}`)).toEqual([
      'a:unknown_member',
      'b:missing_field',
      'a:cycle'
    ])
  })
})
