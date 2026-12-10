import type { QuirkyUninstallPath } from '../../shared/uninstall/quirky-uninstall-types'

const CODEX_ACCOUNT_HOME = /^codex-accounts\/[^/]+\/home\/(.+)$/u

/** `~`-relative form of `path` when it sits under `root`, else the path unchanged. */
export function collapseHomePath(path: string, root: string): string {
  const base = root.replace(/\/+$/u, '')
  return base && path.startsWith(`${base}/`) ? `~${path.slice(base.length)}` : path
}

/** Paths inside Quirky's data folder (a managed Codex account home) read as a label, not a long path. */
export function describeQuirkyUninstallPath(
  path: string,
  roots: { homeDir: string; userDataPath: string }
): QuirkyUninstallPath {
  const display = collapseHomePath(path, roots.homeDir)
  // collapsing against userData instead of home yields `~/<relative>` only for paths inside it
  const inData = collapseHomePath(path, roots.userDataPath)
  if (inData === path) {
    return { path: display, quirkyData: null }
  }
  const relative = inData.slice(2)
  const codex = CODEX_ACCOUNT_HOME.exec(relative)
  return {
    path: display,
    quirkyData: codex
      ? { kind: 'codex-account', relative: codex[1] }
      : { kind: 'app-data', relative }
  }
}
