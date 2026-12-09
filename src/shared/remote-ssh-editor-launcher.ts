const VSCODE_LAUNCHER_NAMES = new Set(['code', 'code-insiders', 'code - insiders'])
const ZED_MAC_BUNDLE_CLI = /\/Zed[^/]*\.app\/Contents\/MacOS\/cli$/

/** `vscode-remote` editors take `--remote ssh-remote+<authority>`; Zed takes an `ssh://` URL. */
export type RemoteSshEditorKind = 'vscode-remote' | 'zed'

function stripMatchingQuotes(value: string): string {
  const trimmed = value.trim()
  const quote = trimmed[0]
  if ((quote === '"' || quote === "'") && trimmed.endsWith(quote)) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function getLauncherName(command: string): string {
  const segments = stripMatchingQuotes(command).split('/')
  return (segments.at(-1) ?? '').toLowerCase()
}

export function isVsCodeLauncherExecutable(command: string): boolean {
  return VSCODE_LAUNCHER_NAMES.has(getLauncherName(command))
}

export function getRemoteSshEditorKind(executable: string): RemoteSshEditorKind | null {
  const name = getLauncherName(executable)
  if (VSCODE_LAUNCHER_NAMES.has(name) || name === 'cursor') {
    return 'vscode-remote'
  }
  // macOS bundles the Zed CLI as Zed*.app/Contents/MacOS/cli.
  return name === 'zed' || ZED_MAC_BUNDLE_CLI.test(stripMatchingQuotes(executable)) ? 'zed' : null
}

export function isRemoteSshEditorCommand(command: string | undefined): boolean {
  const trimmed = command?.trim() || 'code'
  const unquoted = stripMatchingQuotes(trimmed)
  if (!/\s/.test(unquoted)) {
    return getRemoteSshEditorKind(unquoted) !== null
  }

  return unquoted.startsWith('/') && getRemoteSshEditorKind(unquoted) !== null
}
