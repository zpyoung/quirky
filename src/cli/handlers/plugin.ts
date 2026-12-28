import { listTools, callTool, serveTools } from './plugin-tools'
import { pluginChat } from './plugin-chat'
import { pluginApproveModel, pluginModels, pluginRemoveModel } from './plugin-agent-models'
import { pluginApprove } from './plugin-approve'
import { pluginTurnOn } from './plugin-system'
import { resolve } from 'node:path'
import type {
  PluginManageRequest,
  PluginManageResult
} from '../../shared/rpc-contract/plugins-params'
import { isAllowedPluginGitUrl } from '../../shared/plugins/plugin-install-lockfile'
import { readQuirkyCliVersion } from '../cli-version'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { getRepeatedStringFlag, getRequiredStringFlag } from '../flags'
import { packPlugin, createPlugin, watchPlugin } from '../plugin-build'
import { RuntimeClientError } from '../runtime/types'
import { printResult } from '../format'

function version() {
  const value = readQuirkyCliVersion()
  if (!value) {
    throw new Error('Missing CLI version')
  }
  return value
}
async function manage(ctx: HandlerContext, request: PluginManageRequest) {
  const response = await ctx.client.call<PluginManageResult>('plugins.manage', request)
  if (response.result.conflict) {
    throw new Error('Revision conflict. Refresh plugin status and retry.')
  }
  return response.result
}

function install(link: boolean): CommandHandler {
  return async (ctx) => {
    const value = getRequiredStringFlag(ctx.flags, link ? 'path' : 'source')
    const split = value.lastIndexOf('#')
    const git = !link && split > 0 && isAllowedPluginGitUrl(value.slice(0, split))
    if (!git && (isAllowedPluginGitUrl(value) || ctx.client.isRemote)) {
      throw new Error(
        'Use a Git URL with an explicit #ref or run the folder command on its destination host'
      )
    }
    const source = git
      ? { kind: 'git' as const, url: value.slice(0, split), ref: value.slice(split + 1) }
      : { kind: 'folder' as const, path: resolve(ctx.cwd, value) }
    const preview = await manage(ctx, { action: 'preview', source })
    if (!preview.hash) {
      throw new Error('Host did not return a revision')
    }
    if (preview.awaitingBuild && !link) {
      throw new Error('Build the release with quirky plugin pack before installing it')
    }
    const target = {
      pluginKey: preview.pluginKey,
      hash: preview.hash,
      expectedGeneration: preview.generation
    }
    const result = await manage(
      ctx,
      link && source.kind === 'folder'
        ? { action: 'link', path: source.path, ...target }
        : {
            action: 'apply',
            source: source.kind === 'git' ? { ...source, ref: preview.commit ?? '' } : source,
            ...target
          }
    )
    console.log(
      ctx.json
        ? JSON.stringify({
            ...result,
            hash: preview.hash,
            commit: preview.commit,
            awaitingBuild: preview.awaitingBuild
          })
        : preview.awaitingBuild
          ? `${result.pluginKey} · Waiting for quirky plugin dev. Review permissions after the first build.`
          : `${result.pluginKey} · ${preview.hash}\nReview permissions in Settings → Plugins.`
    )
  }
}

function change(
  action:
    | 'track'
    | 'untrack'
    | 'update'
    | 'status'
    | 'unlink'
    | 'reload'
    | 'rollback'
    | 'pause'
    | 'resume'
): CommandHandler {
  return async (ctx) => {
    const pluginKey = getRequiredStringFlag(ctx.flags, 'key')
    const response = await ctx.client.call<
      {
        pluginKey: string
        generation?: string
        revision?: string
        status: string
        reloadError?: string
      }[]
    >('plugins.list', null)
    const entry = response.result.find((plugin) => plugin.pluginKey === pluginKey)
    if (!entry) {
      throw new RuntimeClientError('not_found', `Unknown plugin ${pluginKey}`)
    }
    if (action === 'track') {
      const result = await manage(ctx, {
        action,
        pluginKey,
        expectedGeneration: entry.generation ?? null,
        branch: getRequiredStringFlag(ctx.flags, 'branch'),
        publicKey: getRequiredStringFlag(ctx.flags, 'public-key')
      })
      console.log(
        ctx.json
          ? JSON.stringify(result)
          : 'Review the repository, branch and signing key in Settings → Plugins.'
      )
      return
    }
    if (action === 'status') {
      printResult({ ...response, result: entry }, ctx.json, () =>
        [pluginKey, entry.status, entry.revision, entry.reloadError].filter(Boolean).join(' · ')
      )
      return
    }
    const result = await manage(ctx, {
      action,
      pluginKey,
      expectedGeneration: entry.generation ?? null,
      // Sent only when asked: a host that predates it refuses unknown params.
      ...(action === 'unlink' && ctx.flags.has('stop-running') ? { stopRunning: true } : {})
    })
    console.log(
      ctx.json ? JSON.stringify(result) : `${pluginKey} · ${result.revision ?? 'unlinked'}`
    )
  }
}

const grant: CommandHandler = async (ctx) => {
  const pluginKey = getRequiredStringFlag(ctx.flags, 'key')
  const projectKeys = getRepeatedStringFlag(ctx.flags, 'project')
  if (ctx.flags.has('auto-grant-future') && ctx.flags.has('no-auto-grant-future')) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass only one of --auto-grant-future and --no-auto-grant-future.'
    )
  }
  if (projectKeys.length === 0) {
    throw new RuntimeClientError('invalid_argument', 'Pass at least one --project <projectKey>')
  }
  if (ctx.client.isRemote) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Only the owner of a host can grant projects. Run this command on that host.'
    )
  }
  let response
  try {
    response = await ctx.client.call<
      { pluginKey: string; status: string; projectScopes?: string[] }[]
    >('plugins.grantProjects', {
      pluginKey,
      projectKeys,
      ...(ctx.flags.has('auto-grant-future') ? { autoGrantFuture: true } : {}),
      ...(ctx.flags.has('no-auto-grant-future') ? { autoGrantFuture: false } : {})
    })
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Quirky host cannot grant plugin projects. Update Quirky on the host and retry.'
      )
    }
    throw error
  }
  const entry = response.result.find((plugin) => plugin.pluginKey === pluginKey)
  printResult({ ...response, result: entry }, ctx.json, () =>
    entry?.status === 'pending'
      ? `${pluginKey} · Projects saved. Review permissions in Settings → Plugins.`
      : `${pluginKey} · Projects saved.`
  )
}

export const PLUGIN_HANDLERS: Record<string, CommandHandler> = {
  'plugin turn-on': pluginTurnOn,
  'plugin grant': grant,
  'plugin tools': listTools,
  'plugin call': callTool,
  'plugin mcp': serveTools,
  'plugin chat': pluginChat,
  'plugin approve': pluginApprove(),
  'plugin models': pluginModels,
  'plugin approve-model': pluginApproveModel(),
  'plugin remove-model': pluginRemoveModel,
  'plugin create': async ({ cwd, flags, json }) => {
    const path = await createPlugin(
      cwd,
      getRequiredStringFlag(flags, 'name'),
      getRequiredStringFlag(flags, 'publisher')
    )
    console.log(json ? JSON.stringify({ path }) : path)
  },
  'plugin pack': async ({ cwd, json }) => {
    const result = await packPlugin(cwd, version())
    console.log(json ? JSON.stringify(result) : result.path)
  },
  'plugin dev': async ({ cwd }) => watchPlugin(cwd, version()),
  'plugin install': install(false),
  'plugin link': install(true),
  'plugin track': change('track'),
  'plugin untrack': change('untrack'),
  'plugin update': change('update'),
  'plugin status': change('status'),
  'plugin rollback': change('rollback'),
  'plugin unlink': change('unlink'),
  'plugin reload': change('reload'),
  'plugin pause': change('pause'),
  'plugin resume': change('resume')
}
