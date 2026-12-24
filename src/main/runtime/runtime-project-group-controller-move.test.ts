import { describe, expect, it } from 'vitest'
import {
  ProjectGroupCreate,
  ProjectGroupMoveProject,
  ProjectGroupUpdate
} from '../../shared/rpc-contract/repo-params'

describe('project group params', () => {
  it.each([
    [ProjectGroupCreate, { name: 123 }],
    [ProjectGroupUpdate, { groupId: 'group-1', updates: { isCollapsed: 'yes' } }],
    [ProjectGroupMoveProject, { repo: 'dup', groupId: null, repoHostId: 'not a host' }]
  ])('rejects malformed arguments %#', (schema, args) => {
    expect(schema.safeParse(args).success).toBe(false)
  })
})
