import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getDefaultCreateProjectParent } from './default-create-project-parent'

const fallback = join(homedir(), 'quirky', 'projects')

describe('getDefaultCreateProjectParent', () => {
  it("suggests the host's own absolute Workspace Directory", () => {
    const custom = join(homedir(), 'Code', 'quirky')
    expect(getDefaultCreateProjectParent({ workspaceDir: custom })).toBe(custom)
  })

  it('keeps <home>/quirky/projects for a repo-relative Workspace Directory', () => {
    expect(getDefaultCreateProjectParent({ workspaceDir: '.quirky/worktrees' })).toBe(fallback)
  })
})
