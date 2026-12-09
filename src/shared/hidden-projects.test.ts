import { describe, expect, it } from 'vitest'
import { indexHiddenProjects } from './hidden-projects'

const local = { id: 'project', executionHostId: 'local' } as const
const paired = { id: 'project', executionHostId: 'runtime:server' } as const

describe('hidden project filtering', () => {
  it('hides the owning host without hiding a visible copy of the same project', () => {
    const projects = indexHiddenProjects([local, { ...paired, hiddenAt: 5 }], 'local')
    expect(projects.isHidden({ repoId: 'project', hostId: 'runtime:server' })).toBe(true)
    expect(projects.isHidden({ repoId: 'project', hostId: 'local' })).toBe(false)
    expect(projects.filterIds(['project'])).toEqual(['project'])
  })

  it('drops a saved filter for a fully hidden project without rewriting the saved list', () => {
    const projects = indexHiddenProjects([{ ...local, hiddenAt: 5 }], 'local')
    const saved = ['project', 'unrelated']
    expect(projects.filterIds(saved)).toEqual(['unrelated'])
    expect(saved).toEqual(['project', 'unrelated'])
  })
})
