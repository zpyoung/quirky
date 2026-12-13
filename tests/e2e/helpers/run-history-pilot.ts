import { getQuirkyProfileDirectory } from '../../../src/main/quirky-profiles/profile-storage-paths'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../../src/shared/quirky-profiles'
import { readFileSync } from 'node:fs'
import { cp, mkdir, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { buildPlugin, createPlugin } from '../../../src/cli/plugin-build'
import { makeStage } from '../../../src/main/fork-workstreams/pipeline-test-fixtures'
import { workstreamSchema } from '../../../src/shared/fork-workstreams/workstream-schema'
import type { PipelineDefinition } from '../../../src/shared/fork-workstreams/workstream-pipeline-types'

export const pilotVersion: string = JSON.parse(
  readFileSync(resolve('package.json'), 'utf8')
).version
export const pilotEnv = { QUIRKY_PLUGIN_API_2: '1', QUIRKY_PLUGIN_PROJECT_ID: 'demo-project' }
export const pilotPipeline: PipelineDefinition = {
  id: 'pilot',
  name: 'History inspection',
  description: 'Run history pilot',
  defaultFor: [],
  stages: [makeStage({ id: 'review', name: 'Review work', gate: { kind: 'approval' } })]
}

export async function prepareWorkstream(directory: string, running: boolean) {
  const at = new Date().toISOString()
  const folderPath = join(directory, 'pilot')
  await mkdir(folderPath, { recursive: true })
  const record = workstreamSchema.parse({
    id: 'ws_pilot',
    schemaVersion: 1,
    name: 'History pilot',
    slug: 'pilot',
    ownerHostId: 'local',
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    tracker: null,
    branchBase: 'main',
    settings: { defaultWorkerAgent: null },
    home: { hostId: 'local', workspaceKey: 'folder:pilot', folderPath },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: null,
      providerSessionId: null,
      state: 'stopped',
      restarts: []
    },
    runId: 'run_pilot',
    members: [],
    todos: [],
    activity: [],
    anchorRepoId: 'demo-project',
    pipelineRun: running
      ? {
          id: 'prun_pilot',
          pipelineId: 'pilot',
          definition: pilotPipeline,
          status: 'running',
          currentStageId: 'review',
          stages: {
            review: {
              stageId: 'review',
              status: 'open',
              openedAt: at,
              sessions: [
                {
                  sessionId: 'session_pilot',
                  role: 'work',
                  memberKey: null,
                  hostId: 'local',
                  surface: 'chat',
                  agent: 'claude',
                  model: null,
                  family: null,
                  castReason: 'Pilot session',
                  round: null,
                  relaunchOf: null,
                  taintedAsAuthor: false,
                  startedAt: at,
                  endedAt: null
                }
              ]
            }
          },
          appliedAt: at,
          updatedAt: at
        }
      : null
  })
  const profile = getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, directory)
  const workstreams = join(profile, 'workstreams')
  await mkdir(workstreams, { recursive: true })
  await writeFile(join(workstreams, 'ws_pilot.json'), JSON.stringify(record))
}

export async function buildPilot(base: string, id = 'run-history') {
  const root = await createPlugin(base, id, 'lab')
  await cp(resolve('examples', 'plugins', id), root, { recursive: true })
  const modules = join(root, 'node_modules')
  await mkdir(join(modules, '@quirky'), { recursive: true })
  await symlink(join(root, 'sdk'), join(modules, '@quirky', 'plugin-sdk'), 'dir')
  await symlink(resolve('node_modules', 'esbuild'), join(modules, 'esbuild'), 'dir')
  const first = await buildPlugin(root, pilotVersion)
  return { root, first }
}
