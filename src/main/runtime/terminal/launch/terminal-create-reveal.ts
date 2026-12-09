import * as dependencies from '../../quirky-runtime-create-terminal-dependencies'
import type { RuntimeNotifier } from '../../runtime-notifier-contract'
import type { TerminalWorkspaceLaunchScope } from '../../runtime-legacy-worker-terminal-recovery-types'
import type { RuntimeTerminalPresentation } from '../../../../shared/runtime-types'

export function revealCreatedTerminal(args: {
  notifier: RuntimeNotifier | null
  workspace: Pick<TerminalWorkspaceLaunchScope, 'id' | 'path'>
  ptyId: string
  handle: string
  cwd: string
  launchOpts: dependencies.TerminalCreateOptions
  effectiveLaunchConfig: dependencies.TerminalCreateOptions['launchConfig']
  launchToken: string | undefined
  presentation: RuntimeTerminalPresentation | undefined
  opts: dependencies.TerminalCreateOptions
  tabId: string
  leafId: string
  adoptedStablePane: boolean
}):
  | Pick<dependencies.RuntimeTerminalCreate, 'surface' | 'warning'>
  | Promise<Pick<dependencies.RuntimeTerminalCreate, 'surface' | 'warning'>> {
  const {
    notifier,
    workspace,
    ptyId,
    handle,
    cwd,
    launchOpts,
    effectiveLaunchConfig,
    launchToken,
    presentation,
    opts,
    tabId,
    leafId,
    adoptedStablePane
  } = args
  const reveal = notifier?.revealTerminalSession?.bind(notifier)
  // background skips focus, not the tab; only a pane minted here, not caller-named or adopted, needs one
  const background = presentation === 'background'
  if ((!background || (opts.leafId === undefined && !adoptedStablePane)) && reveal) {
    return (async () => {
      try {
        await reveal(workspace.id, {
          ptyId,
          title: launchOpts.title ?? null,
          ...(cwd !== workspace.path ? { cwd } : {}),
          ...(effectiveLaunchConfig ? { launchConfig: effectiveLaunchConfig } : {}),
          ...(launchToken ? { launchToken } : {}),
          ...(launchOpts.launchAgent ? { launchAgent: launchOpts.launchAgent } : {}),
          ...(launchOpts.viewMode ? { viewMode: launchOpts.viewMode } : {}),
          activate: presentation === 'focused',
          ...(presentation ? { presentation } : {}),
          ...dependencies.terminalRevealViewerOptions(opts),
          tabId,
          leafId
        })
        return { surface: 'visible' as const }
      } catch (err) {
        console.warn(`[terminal-create] failed to create inactive tab for ${ptyId}:`, err)
        return {
          surface: 'background' as const,
          warning: background ? undefined : dependencies.createTerminalRevealWarning(handle, err)
        }
      }
    })()
  }
  // no window reveal ran (a caller-named or adopted background pane, or no notifier); only an explicit focus request goes unmet
  return {
    surface: 'background',
    warning:
      presentation === 'focused' ? dependencies.createTerminalRevealWarning(handle) : undefined
  }
}
