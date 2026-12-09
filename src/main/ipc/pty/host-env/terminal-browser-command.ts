import { posix } from 'node:path'

/** One executable that takes the URL: tools like Expo and Claude spawn BROWSER without a shell. */
export function resolveTerminalBrowserCommand(cliLauncher: string | null): string {
  if (!cliLauncher) {
    return 'quirky'
  }
  // xdg-open splits BROWSER on spaces and ':', Python reads '%s' as a template, gh eats '\'
  if (!/[\s:]|%s/.test(cliLauncher)) {
    return cliLauncher
  }
  // the launcher's directory was just put first on PATH, so its bare name reaches it
  return posix.basename(cliLauncher)
}
