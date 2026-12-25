import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { ScopeMember } from './contracts/workstreams-scope-v1'
import { previewTestCommands } from './gates/member-test-commands'
import { testCommandOverrideSchema } from './library/test-command-overrides'
import { buildRuntimeCoordinators, type OpenedPluginContext } from './worker-providers'

function workspaceMember(workspaceId: string): ScopeMember {
  const path = workspaceId.split('::').at(-1) ?? workspaceId
  return {
    memberKey: workspaceId,
    workspaceId,
    hostId: 'local',
    repoId: null,
    label: path.split('/').findLast(Boolean) ?? workspaceId,
    kind: workspaceId.startsWith('folder:') ? 'folder' : 'git',
    ownership: 'owned',
    remote: false
  }
}

/** The commands a pipeline would run on a workstream or workspace, shown before it starts. */
export async function readTestCommandPreview(
  context: Context,
  opened: OpenedPluginContext,
  projectKey: string,
  input: { pipelineId: string; scopeId?: string; workspaceId?: string }
) {
  const definition = opened.library.get(projectKey, input.pipelineId)?.definition
  if (!definition) {
    return { checks: [] }
  }
  const { scope, gates } = buildRuntimeCoordinators(context, opened)
  const { scopeId, workspaceId } = input
  let members: ScopeMember[]
  if (scopeId) {
    const fetched = await scope.get(projectKey, scopeId)
    members = fetched.found ? fetched.snapshot.members : []
  } else if (workspaceId) {
    members = [workspaceMember(workspaceId)]
  } else {
    throw new Error('invalid_request')
  }
  return {
    checks: await previewTestCommands(
      {
        scope,
        overrides: opened.library.testCommands,
        readWorkspaceState: (query) => gates.readWorkspaceState(query)
      },
      projectKey,
      definition.stages,
      members,
      (member) =>
        scopeId
          ? { kind: 'member', scopeId, memberKey: member.memberKey }
          : { kind: 'workspace', workspaceId: member.workspaceId }
    )
  }
}

/** Saves the owner's command for one repository; an empty command goes back to discovery. */
export function saveTestCommand(
  opened: OpenedPluginContext,
  projectKey: string,
  payload: Record<string, unknown>
) {
  const { repoKey, command, cwd } = z
    .strictObject({
      repoKey: z.string().min(1).max(4096),
      command: z.string().max(4096),
      cwd: z.string().max(512).default('')
    })
    .parse(payload)
  const override = command.trim() ? testCommandOverrideSchema.parse({ command, cwd }) : null
  return {
    overrides: opened.library.testCommands.save(projectKey, repoKey, override, Date.now())
  }
}
