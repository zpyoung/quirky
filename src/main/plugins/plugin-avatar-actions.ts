import { createHash } from 'node:crypto'
import type { z } from 'zod'
import { toolCatalog } from '../../shared/plugins/plugin-tools'
import type { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import type { PluginService } from './plugin-service'
import { deviceGrants } from './plugin-device-grants'

type PairedReader = { kind: 'paired-device'; subject: string }

function allowsProject(reader: PairedReader | undefined, pluginKey: string, projectKey: string) {
  return !reader || deviceGrants(reader.subject, pluginKey).includes(projectKey)
}

type AvatarAction = Omit<z.infer<typeof PluginRunActionParams>, 'input'> &
  z.infer<typeof toolCatalog>['tools'][number] & {
    createSummary?: string
    statusSummary?: string
    changeSummary?: string
    previewAction?: string
  }

export type PluginActionHost = Pick<
  PluginService,
  'whenReady' | 'getDiscovered' | 'findValidPlugin' | 'activationState' | 'invokeCommand'
> & { options: Pick<PluginService['options'], 'projectId'> }

function caller(sessionId: string, pluginKey: string, project: string) {
  // Keep the actual Avatar session private and unlinkable across projects and plugins.
  const subject = createHash('sha256')
    .update(JSON.stringify([pluginKey, project, sessionId]))
    .digest('hex')
  return { kind: 'avatar' as const, subject }
}

type ListedAction = AvatarAction & { readOnly: boolean; listedInFull?: true }

// keeps one reply well inside a paired client's 1 MiB inbound frame
const LISTING_BUDGET_BYTES = 384 * 1024

const listedBytes = (entries: ListedAction[]) =>
  entries.reduce((total, entry) => total + Buffer.byteLength(JSON.stringify(entry), 'utf8'), 0)

/**
 * Lists approved project actions; paired devices receive only declared reads in their grants.
 * Every declared read is listed. Writes are listed per plugin and project, whole or not at all, and
 * each entry of a project whose actions are all listed carries `listedInFull`. `onlyProject` asks no
 * plugin about any other project.
 */
export async function listAvatarActions(
  host: PluginActionHost,
  sessionId: string,
  reader?: PairedReader,
  onlyProject?: string
) {
  await host.whenReady('invocation')
  const selectedProject = host.options.projectId ?? onlyProject
  if (onlyProject && selectedProject !== onlyProject) {
    return []
  }
  const reads: ListedAction[] = []
  const groups: { reads: ListedAction[]; writes: ListedAction[] }[] = []
  for (const plugin of host.getDiscovered()) {
    if (
      'error' in plugin ||
      !plugin.projectScopes?.length ||
      (selectedProject && !plugin.projectScopes.includes(selectedProject)) ||
      !plugin.generation ||
      host.activationState(plugin) !== 'approved'
    ) {
      continue
    }
    const { tools, avatarActions, avatarReadActions = [] } = plugin.manifest.contributes
    if (!tools || !avatarActions) {
      continue
    }
    const { pluginKey, generation } = plugin
    const projects = selectedProject ? [selectedProject] : plugin.projectScopes
    for (const projectKey of new Set(projects)) {
      if (!allowsProject(reader, pluginKey, projectKey)) {
        continue
      }
      try {
        const catalog = toolCatalog.parse(
          await host.invokeCommand(
            pluginKey,
            tools,
            { method: 'list', projectKey },
            reader ?? caller(sessionId, pluginKey, projectKey)
          )
        )
        const group: { reads: ListedAction[]; writes: ListedAction[] } = { reads: [], writes: [] }
        for (const tool of catalog.tools) {
          if (
            avatarActions.includes(tool.name) &&
            (!reader || avatarReadActions.includes(tool.name))
          ) {
            const creation = plugin.manifest.contributes.avatarCreateActions?.find(
              ({ name }) => name === tool.name
            )
            const status = plugin.manifest.contributes.avatarStatusActions?.find(
              ({ name }) => name === tool.name
            )
            const change = plugin.manifest.contributes.avatarPreviewActions?.find(
              ({ name }) => name === tool.name
            )
            const action: ListedAction = {
              pluginKey,
              projectKey,
              generation,
              version: 1 as const,
              ...tool,
              readOnly: avatarReadActions.includes(tool.name),
              ...(creation === undefined ? {} : { createSummary: creation.summary }),
              ...(status === undefined ? {} : { statusSummary: status.summary }),
              ...(change === undefined
                ? {}
                : { changeSummary: change.summary, previewAction: change.preview })
            }
            if (action.readOnly) {
              group.reads.push(action)
            } else {
              group.writes.push(action)
            }
          }
        }
        reads.push(...group.reads)
        groups.push(group)
      } catch {
        // an unavailable project must not hide the other approved contributions
      }
    }
  }
  // declared reads must remain discoverable even when writes fill the budget
  let budget = LISTING_BUDGET_BYTES - listedBytes(reads)
  const writes: ListedAction[] = []
  // an unlisted write may still run, except one you review first, so those projects go first
  const previewed = groups.filter(({ writes }) => writes.some((action) => action.previewAction))
  for (const group of new Set([...previewed, ...groups])) {
    const bytes = listedBytes(group.writes)
    if (bytes > budget) {
      continue
    }
    budget -= bytes
    writes.push(...group.writes)
    for (const entry of [...group.reads, ...group.writes]) {
      entry.listedInFull = true
    }
  }
  return [...reads, ...writes]
}

/** Invokes an approved project action; read-only calls require a reviewed read declaration. */
export async function runAvatarAction(
  host: PluginActionHost,
  sessionId: string,
  params: z.infer<typeof PluginRunActionParams>,
  reader?: PairedReader
) {
  await host.whenReady('invocation')
  const { pluginKey, projectKey, generation, name, input, readOnly = false } = params
  const plugin = host.findValidPlugin(pluginKey)
  if (
    (host.options.projectId && host.options.projectId !== projectKey) ||
    !allowsProject(reader, pluginKey, projectKey) ||
    (reader && !readOnly) ||
    !plugin ||
    (readOnly && !plugin.manifest.contributes.avatarReadActions?.includes(name)) ||
    host.activationState(plugin) !== 'approved' ||
    !plugin.projectScopes?.includes(projectKey) ||
    !plugin.manifest.contributes.avatarActions?.includes(name) ||
    !plugin.manifest.contributes.tools
  ) {
    throw new Error('scope_denied')
  }
  if (plugin.generation !== generation) {
    throw new Error(
      'stale_generation: No action ran. Call plugins.listActions again on this same host, then retry using the newly listed action, generation and input schema. If the action is no longer listed, do not retry.'
    )
  }
  if (
    params.reviewed !== true &&
    plugin.manifest.contributes.avatarPreviewActions?.some((action) => action.name === name)
  ) {
    throw new Error(
      "review_required: No action ran. The user must review this change first, and Quirky couldn't prepare that review. Call plugins.listActions again on this same host, then retry."
    )
  }
  return host.invokeCommand(
    pluginKey,
    plugin.manifest.contributes.tools,
    { method: 'call', projectKey, name, input },
    reader ?? caller(sessionId, pluginKey, projectKey)
  )
}
