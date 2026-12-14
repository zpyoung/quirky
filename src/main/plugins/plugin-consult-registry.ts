import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { ConsultExport, ConsultReceipt } from '../../packages/plugin-sdk/worker'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import { deviceGrants } from './plugin-device-grants'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { PluginWorkerHandle } from './plugin-host-process'
import type { ProjectIdentities } from './plugin-project-scopes'

type Owner = { kind: 'desktop' | 'paired-device'; subject: string }
type Target = { pluginKey: string; projectKey: string; generation: string }
const text = z.string().max(20000)
const draft = z.strictObject({
  title: z.string().trim().min(1).max(300),
  context: text,
  summary: text,
  openPoints: text
})
const receipt = z.strictObject({
  reference: z
    .string()
    .min(1)
    .max(256)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u)
})

function projectFor(workspace: string, catalog: ProjectIdentities) {
  const key = parseWorkspaceKey(workspace)
  const id = key?.type === 'folder' ? key.folderWorkspaceId : (key?.worktreeId ?? workspace)
  const folders = key?.type === 'worktree' ? [] : catalog.folders.filter((f) => f.id === id)
  const trees = key?.type === 'folder' ? [] : catalog.worktrees.filter((w) => w.id === id)
  if (trees.length + folders.length !== 1) {
    return null
  }
  const tree = trees[0]
  if (!tree) {
    return `folder:${id}`
  }
  // Resolve ambiguity against all projects before filtering by the caller's grants.
  const owners = catalog.projects.filter(
    (p) => (!tree.projectId || tree.projectId === p.id) && p.sourceRepoIds.includes(tree.repoId)
  )
  return owners.length === 1 ? `project:${owners[0]!.id}` : null
}

export class PluginConsultRegistry {
  constructor(
    private readonly approved: () => readonly ValidDiscoveredPlugin[],
    private readonly ensure: (
      plugin: ValidDiscoveredPlugin
    ) => Promise<Pick<PluginWorkerHandle, 'invokeCommand'>>,
    private readonly catalog: () => Promise<ProjectIdentities | undefined>
  ) {}

  private async eligible(owner: Owner, workspace: string) {
    const identities = await this.catalog()
    const projectKey = identities && projectFor(workspace, identities)
    if (!projectKey) {
      return []
    }
    return this.approved().flatMap((plugin) => {
      const { pluginKey, generation } = plugin
      const contribution = plugin.manifest.contributes.consultExports
      if (
        !generation ||
        !contribution ||
        !plugin.projectScopes?.includes(projectKey) ||
        (owner.kind === 'paired-device' &&
          !deviceGrants(owner.subject, pluginKey).includes(projectKey))
      ) {
        return []
      }
      return [{ plugin, contribution, target: { pluginKey, generation, projectKey } }]
    })
  }
  async list(owner: Owner, workspace: string) {
    return (await this.eligible(owner, workspace)).map(({ target, contribution }) => ({
      ...target,
      title: contribution.title,
      translations: contribution.translations
    }))
  }

  async save(
    owner: Owner,
    workspace: string,
    target: Target,
    leadSessionId: string,
    debateId: string,
    fields: z.input<typeof draft>,
    checkSession?: () => void
  ): Promise<ConsultReceipt> {
    const reviewed = draft.parse(fields)
    const { pluginKey, generation, projectKey } = target
    const current = async () => {
      const matches = (await this.eligible(owner, workspace)).filter(
        (entry) =>
          entry.target.pluginKey === pluginKey &&
          entry.target.projectKey === projectKey &&
          entry.target.generation === generation
      )
      if (matches.length !== 1 || !matches[0]) {
        throw new Error('scope_denied')
      }
      return matches[0]
    }
    const { plugin, contribution } = await current()
    const fingerprint = plugin.consentFingerprint
    const worker = await this.ensure(plugin)
    const active = await current()
    if (
      active.plugin.consentFingerprint !== fingerprint ||
      active.contribution.command !== contribution.command
    ) {
      throw new Error('scope_denied')
    }
    // Stable across owner devices, worker reloads and retries. Never disclose chat identifiers.
    const subject = createHash('sha256')
      .update(JSON.stringify([pluginKey, projectKey, leadSessionId, debateId]))
      .digest('hex')
    const payload: ConsultExport = { version: 1, projectKey, ...reviewed }
    checkSession?.()
    const result = await worker.invokeCommand(contribution.command, payload, {
      kind: 'consult',
      subject,
      projectKeys: [projectKey]
    })
    await current()
    return receipt.parse(result)
  }
}
