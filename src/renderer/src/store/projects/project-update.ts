import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { Project } from '../../../../shared/project-types'
import { callRuntimeRpc } from '../../runtime/runtime-rpc-client'
import type { RepoSlice } from '../repos/repo-state'
import { getProjectSetupRuntimeTarget } from './project-host-routing'
import { mergeProjectCompatibilityProject } from '../../../../shared/project-compatibility-merge'
import { normalizeProjectRow } from '../../../../shared/project-catalog-row-normalization'

export function createProjectUpdateActions(
  set: Parameters<StateCreator<AppState>>[0]
): Pick<RepoSlice, 'updateProject'> {
  return {
    updateProject: async (projectId, updates, hostId) => {
      try {
        // Why: the caller names the host whose project row it edits; focus never picks it.
        const target = getProjectSetupRuntimeTarget(hostId)
        const updatedProject =
          target.kind === 'local'
            ? await window.api.projects.update({ projectId, updates })
            : (
                await callRuntimeRpc<{ project: Project }>(
                  target,
                  'project.update',
                  { projectId, updates },
                  { timeoutMs: 15_000 }
                )
              ).project
        if (!updatedProject) {
          return false
        }
        // Why: the merge spreads updatedProject.sourceRepoIds, which throws if the host sent a non-array.
        const normalizedProject = normalizeProjectRow(updatedProject)
        set((state) => ({
          projects: state.projects.map((project) =>
            project.id === projectId
              ? mergeProjectCompatibilityProject(project, normalizedProject)
              : project
          ),
          folderWorkspacePathStatuses: {}
        }))
        return true
      } catch (err) {
        console.error('Failed to update project:', err)
        return false
      }
    }
  }
}
