import type { TuiAgent } from '../../../../shared/tui-agent'
import {
  CODEX_REMOTE_VIEWER_SSH_CONNECTION,
  REMOTE_VIEWER_CLIPBOARD_ENV
} from '../../../../shared/remote-viewer-clipboard-env'

export { CODEX_REMOTE_VIEWER_SSH_CONNECTION }

/**
 * Makes an Quirky-launched Codex copy through the viewer's terminal (OSC 52) when the
 * viewer is on another machine, so selection copy and Ctrl+C reach the user's clipboard.
 * The fake SSH session is scoped to Codex launches: bare shells keep their real SSH posture.
 */
export function applyCodexRemoteViewerClipboardEnv(
  env: Record<string, string>,
  options: {
    launchAgent: TuiAgent | undefined
    viewerIsRemote: boolean
    inheritedEnv?: NodeJS.ProcessEnv
  }
): void {
  if (!options.viewerIsRemote) {
    return
  }
  // Why every shell: the codex wrapper reads this marker to cover Codex started by hand.
  env[REMOTE_VIEWER_CLIPBOARD_ENV] = '1'
  if (options.launchAgent !== 'codex') {
    return
  }
  const inherited = options.inheritedEnv ?? process.env
  // Why process.env too: daemon spawns merge the host's inherited env after this build.
  const alreadySsh = ['SSH_CONNECTION', 'SSH_TTY'].some(
    (key) => env[key] !== undefined || inherited[key] !== undefined
  )
  if (!alreadySsh) {
    env.SSH_CONNECTION = CODEX_REMOTE_VIEWER_SSH_CONNECTION
  }
}
