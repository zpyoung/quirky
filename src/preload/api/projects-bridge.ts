import type { Project, ProjectHostSetup } from '../../shared/project-types'
import type { PreloadApi } from '../api-types'
import { callOwnRuntime } from './own-runtime-call'

// Why here and not in the renderer: the web client keeps no projects of its own to read or edit.
export const projectsApi = {
  list: async () => (await callOwnRuntime<{ projects: Project[] }>('project.list')).projects,
  update: async (args) => {
    try {
      return (await callOwnRuntime<{ project: Project }>('project.update', args)).project
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Project not found')) {
        return null
      }
      throw error
    }
  },
  listHostSetups: async () =>
    (await callOwnRuntime<{ setups: ProjectHostSetup[] }>('projectHostSetup.list')).setups,
  createHostSetup: (args) => hostSetupCall('projectHostSetup.create', args),
  setupExistingFolder: (args) => hostSetupCall('projectHostSetup.setupExistingFolder', args),
  updateHostSetup: (args) => hostSetupCall('projectHostSetup.update', args),
  deleteHostSetup: (args) => hostSetupCall('projectHostSetup.delete', args)
} satisfies PreloadApi['projects']

async function hostSetupCall<T>(method: string, args: unknown): Promise<T> {
  return (await callOwnRuntime<{ result: T }>(method, args)).result
}
