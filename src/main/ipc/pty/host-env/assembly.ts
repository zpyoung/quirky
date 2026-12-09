import { resolveTerminalInlineImagesEnabled } from '../../../../shared/terminal-inline-images-settings'
import { resolveSetupAgentSequenceLaunchCommand } from '../../../../shared/setup-agent-sequencing'
import {
  detectExplicitPiAgentKindFromCommand,
  isPiCompatibleAgentType
} from '../../../../shared/pi-agent-kind'
import { applyTerminalGitCredentialPromptGuard } from '../../../../shared/terminal-git-credential-guard'
import { ensureOpenCodeStartupPromptForLaunch } from '../../../opencode/opencode-startup-prompt-installer'
import { mimoCodeHookService } from '../../../mimo/hook-service'
import { agentHookServer } from '../../../agent-hooks/server'
import { piTitlebarExtensionService } from '../../../pi/titlebar-extension-service'
import { prependQuirkyCliDirToChildPath } from '../../../cli/quirky-cli-child-path'
import { resolveTerminalBrowserCommand } from './terminal-browser-command'
import { appendManagedAgentDirsToChildPath } from '../../../managed-agent-cli/managed-agent-cli-registry'
import { stripLegacyTerminalShimEnv } from '../../../pty/legacy-terminal-shim-dir'
import { resolveCodexShellLaunchPreflightCommand } from '../../../pty/codex-shell-launch-preflight'
import { scheduleCodexHookReconcile } from '../../../codex/codex-hook-reconcile'
import { buildConfiguredProxyEnv } from '../../../../shared/network-proxy'
import { isTuiAgentEnabled } from '../../../../shared/tui-agent-selection'
import type { BuildPtyHostEnvOptions } from './types'
import { stripInheritedQuirkyCodexHomeOverride } from './codex-home'
import {
  clearPiAgentShadowEnv,
  exposePiManagedExtensionEnv,
  isMimoLaunchCommand,
  resolveMimocodeSourceConfigDir,
  resolvePiAgentSourceDir,
  resolveScopedPiAgentSourceDir
} from './pi-agent'
import { restoreOrStripOverlayEnv } from '../../../../shared/agent-overlay-env'
import { AGENT_HOOK_RUNTIME_ENV_KEYS } from './spawn-env-keys'
import { applyManagedDataAccountEnvironment } from '../../../managed-data-accounts/launch-environment'
import { applyOpenCodeStatusPluginEnv, captureOpenCodeSourceConfig } from './opencode-config'
import { applyRemoteViewerClipboardEnv } from './remote-viewer-clipboard-env'

/**
 * Mutates `baseEnv` in place with all host-local PTY env vars and returns it.
 *
 * Do NOT call when `args.connectionId` is set (SSH): every injection is host-loopback
 * or references local filesystem paths meaningless to a remote shell.
 */
export function buildPtyHostEnv(
  id: string,
  baseEnv: Record<string, string>,
  opts: BuildPtyHostEnvOptions
): Record<string, string> {
  Object.assign(baseEnv, buildConfiguredProxyEnv(opts.networkProxySettings))

  // Claude currently recognizes image support only in a short terminal allowlist.
  if (
    opts.launchAgent === 'claude' &&
    resolveTerminalInlineImagesEnabled(opts.terminalInlineImages) &&
    baseEnv.CLAUDE_CODE_FORCE_TERMINAL_IMAGES === undefined &&
    process.env.CLAUDE_CODE_FORCE_TERMINAL_IMAGES === undefined
  ) {
    baseEnv.CLAUDE_CODE_FORCE_TERMINAL_IMAGES = '1'
  }

  const openCodeConfig = captureOpenCodeSourceConfig(baseEnv, opts.userDataPath)
  const launchCommandHint = resolveSetupAgentSequenceLaunchCommand(baseEnv, opts.launchCommand)
  applyManagedDataAccountEnvironment(baseEnv, { ...opts, launchCommand: launchCommandHint })
  const explicitPiAgentKind = isPiCompatibleAgentType(opts.launchAgent)
    ? opts.launchAgent
    : opts.launchAgent === undefined
      ? detectExplicitPiAgentKindFromCommand(launchCommandHint)
      : null
  const piAgentKind = explicitPiAgentKind ?? 'pi'
  const hasLaunchCommand =
    typeof launchCommandHint === 'string' && launchCommandHint.trim().length > 0

  // Why: unattended agents must fail instead of looping on OS credential prompts; user terminals keep normal Git behavior.
  applyTerminalGitCredentialPromptGuard(baseEnv, {
    launchCommand: launchCommandHint,
    isUnattended: opts.launchAgent !== undefined,
    deferGitConfigGuardToHost: opts.deferGitConfigGuardToDaemon
  })

  const shouldPrepareOmpShadow = piAgentKind === 'omp' || !hasLaunchCommand
  const shouldInstallPiExtensions =
    opts.agentStatusHooksEnabled && isTuiAgentEnabled('pi', opts.disabledTuiAgents)
  const shouldInstallOmpExtensions =
    opts.agentStatusHooksEnabled && isTuiAgentEnabled('omp', opts.disabledTuiAgents)
  const shouldInstallPrimeAgentExtensions =
    opts.agentStatusHooksEnabled && isTuiAgentEnabled('prime-agent', opts.disabledTuiAgents)
  // Why: source shadows are agent-scoped; trusting the other kind's source reintroduces Pi/OMP extension-state shadowing.
  const preexistingPiAgentDir = resolvePiAgentSourceDir(baseEnv, 'pi')
  const preexistingOmpAgentDir =
    piAgentKind === 'omp'
      ? resolvePiAgentSourceDir(baseEnv, 'omp')
      : resolveScopedPiAgentSourceDir(baseEnv, 'omp')
  const preexistingPrimeAgentDir =
    piAgentKind === 'prime-agent'
      ? resolvePiAgentSourceDir(baseEnv, 'prime-agent')
      : resolveScopedPiAgentSourceDir(baseEnv, 'prime-agent')

  applyOpenCodeStatusPluginEnv(id, baseEnv, openCodeConfig, opts, launchCommandHint)
  // Older builds redirected MIMOCODE_HOME; a nested pane must not inherit that overlay.
  restoreOrStripOverlayEnv(baseEnv, {
    primary: 'MIMOCODE_HOME',
    overlay: 'QUIRKY_MIMOCODE_HOME',
    source: 'QUIRKY_MIMOCODE_SOURCE_HOME'
  })
  restoreOrStripOverlayEnv(baseEnv, {
    primary: 'MIMOCODE_CONFIG_DIR',
    overlay: 'QUIRKY_MIMOCODE_CONFIG_DIR',
    source: 'QUIRKY_MIMOCODE_SOURCE_CONFIG_DIR',
    preserveExplicitPrimary: true
  })
  const mimoSourceConfigDir = resolveMimocodeSourceConfigDir(baseEnv)
  if (opts.agentStatusHooksEnabled && isMimoLaunchCommand(launchCommandHint)) {
    mimoCodeHookService.carryOverLegacyAuth({ ...process.env, ...baseEnv })
    const overlay = mimoCodeHookService.buildPtyEnv(id, mimoSourceConfigDir).MIMOCODE_CONFIG_DIR
    if (overlay && overlay !== mimoSourceConfigDir) {
      baseEnv.MIMOCODE_CONFIG_DIR = overlay
      baseEnv.QUIRKY_MIMOCODE_CONFIG_DIR = overlay
      if (mimoSourceConfigDir) {
        baseEnv.QUIRKY_MIMOCODE_SOURCE_CONFIG_DIR = mimoSourceConfigDir
      }
    }
  }

  // Why: strip inherited hook coordinates before injecting this PTY's fresh loopback receiver, so nested-terminal callbacks route to the owning pane.
  for (const key of AGENT_HOOK_RUNTIME_ENV_KEYS) {
    delete baseEnv[key]
  }
  if (opts.agentStatusHooksEnabled) {
    Object.assign(baseEnv, agentHookServer.buildPtyEnv())
  }

  // Why: PI_CODING_AGENT_DIR is the user's config/session root; install only Quirky-owned extension files, don't override it.
  if (opts.agentStatusHooksEnabled) {
    clearPiAgentShadowEnv(baseEnv, 'pi')
    clearPiAgentShadowEnv(baseEnv, 'omp')
    clearPiAgentShadowEnv(baseEnv, 'prime-agent')
    // Why: bare shells historically defaulted to Pi + OMP shadow prep and
    // created ~/.<agent>/agent even when the user never launches those agents
    // (#10196). Only create default homes on an explicit Pi/OMP launch;
    // otherwise install only into an existing agent dir (or userData for OMP
    // status so a typed `omp` still gets the shell wrapper extension).
    if (shouldInstallPiExtensions && piAgentKind === 'pi') {
      const piEnv = piTitlebarExtensionService.buildPtyEnv(id, preexistingPiAgentDir, 'pi', {
        materializeDefaultHome: explicitPiAgentKind === 'pi'
      })
      Object.assign(baseEnv, piEnv)
      exposePiManagedExtensionEnv(baseEnv, 'pi', piEnv)
    }

    if (shouldInstallOmpExtensions && shouldPrepareOmpShadow) {
      const ompEnv = piTitlebarExtensionService.buildPtyEnv(id, preexistingOmpAgentDir, 'omp', {
        materializeDefaultHome: explicitPiAgentKind === 'omp',
        ...(baseEnv.PI_CONFIG_DIR !== undefined ? { configDirName: baseEnv.PI_CONFIG_DIR } : {})
      })
      Object.assign(baseEnv, ompEnv)
      exposePiManagedExtensionEnv(baseEnv, 'omp', ompEnv)
    } else if (shouldPrepareOmpShadow) {
      // Keep guarded OMP launches supplied with a fresh config even when its
      // managed status extension is disabled.
      Object.assign(baseEnv, piTitlebarExtensionService.buildFreshOmpEnv())
    }

    if (shouldInstallPrimeAgentExtensions && piAgentKind === 'prime-agent') {
      const primeEnv = piTitlebarExtensionService.buildPtyEnv(
        id,
        preexistingPrimeAgentDir,
        'prime-agent',
        { materializeDefaultHome: explicitPiAgentKind === 'prime-agent' }
      )
      Object.assign(baseEnv, primeEnv)
      exposePiManagedExtensionEnv(baseEnv, 'prime-agent', primeEnv)
    }
  } else {
    // Why: nested PTYs must not inherit stale source or overlay state from another agent.
    restoreOrStripOverlayEnv(baseEnv, {
      primary: 'PI_CODING_AGENT_DIR',
      overlay: 'QUIRKY_PI_CODING_AGENT_DIR',
      source: 'QUIRKY_PI_SOURCE_AGENT_DIR'
    })
    restoreOrStripOverlayEnv(baseEnv, {
      primary: 'PI_CODING_AGENT_DIR',
      overlay: 'QUIRKY_OMP_CODING_AGENT_DIR',
      source: 'QUIRKY_OMP_SOURCE_AGENT_DIR'
    })
    if (shouldPrepareOmpShadow) {
      Object.assign(baseEnv, piTitlebarExtensionService.buildFreshOmpEnv())
    }
    delete baseEnv.QUIRKY_OMP_STATUS_EXTENSION
    delete baseEnv.QUIRKY_PRIME_AGENT_SOURCE_AGENT_DIR
    delete baseEnv.QUIRKY_PRIME_AGENT_STATUS_EXTENSION
  }

  // Why: keep the Codex home override PTY-scoped so dev/prod Quirkys don't share hooks through ~/.codex.
  if (opts.skipCodexHomeEnv) {
    delete baseEnv.CODEX_HOME
    delete baseEnv.QUIRKY_CODEX_HOME
    delete baseEnv.QUIRKY_CODEX_LAUNCH_PREFLIGHT
  } else if (opts.selectedCodexHomePath) {
    baseEnv.CODEX_HOME = opts.selectedCodexHomePath
    // Why: user startup files may re-export CODEX_HOME; shell-ready wrappers restore this runtime home before Codex launches.
    baseEnv.QUIRKY_CODEX_HOME = opts.selectedCodexHomePath
    const preflightCommand = resolveCodexShellLaunchPreflightCommand({
      hooksEnabled:
        opts.agentStatusHooksEnabled && isTuiAgentEnabled('codex', opts.disabledTuiAgents),
      isPackaged: opts.isPackaged,
      managedHomePath: opts.selectedCodexHomePath,
      resourcesPath: opts.resourcesPath
    })
    if (preflightCommand) {
      baseEnv.QUIRKY_CODEX_LAUNCH_PREFLIGHT = preflightCommand
    } else {
      delete baseEnv.QUIRKY_CODEX_LAUNCH_PREFLIGHT
    }
  } else if (opts.stripInheritedQuirkyCodexHome) {
    stripInheritedQuirkyCodexHomeOverride(baseEnv)
    delete baseEnv.QUIRKY_CODEX_LAUNCH_PREFLIGHT
  } else {
    delete baseEnv.QUIRKY_CODEX_LAUNCH_PREFLIGHT
  }

  // Why each native spawn: a codex typed in the pane reads ~/.codex, and Codex may have updated since.
  scheduleCodexHookReconcile()

  if (!opts.isPackaged) {
    baseEnv.QUIRKY_USER_DATA_PATH ??= opts.userDataPath
  }
  delete baseEnv.QUIRKY_CLI_COMMAND
  delete baseEnv.QUIRKY_WSL_CLI_DIR
  const cliLauncher = prependQuirkyCliDirToChildPath(baseEnv, {
    isPackaged: opts.isPackaged,
    userDataPath: opts.userDataPath,
    resourcesPath: opts.resourcesPath
  })
  appendManagedAgentDirsToChildPath(baseEnv)

  if (
    opts.routeBrowserOpensToClient === true &&
    baseEnv.BROWSER === undefined &&
    process.env.BROWSER === undefined
  ) {
    baseEnv.BROWSER = resolveTerminalBrowserCommand(cliLauncher)
  }
  // Why the browser-relay flag: both mean a headless runtime whose viewer is another machine.
  applyRemoteViewerClipboardEnv(baseEnv, {
    launchAgent: opts.launchAgent,
    viewerIsRemote: opts.routeBrowserOpensToClient === true
  })

  // Why: must run after the prepends above — they re-read PATH from the unscrubbed
  // process.env when baseEnv carries none, which is the daemon path's normal shape.
  stripLegacyTerminalShimEnv(baseEnv, process.platform)

  ensureOpenCodeStartupPromptForLaunch(baseEnv)
  return baseEnv
}
