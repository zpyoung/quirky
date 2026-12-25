// The folder an isolated agent has besides its workspace: empty stand-ins for the person's shell and
// GitHub settings, Git settings with only a name and email, and a place for temporary files.

import { createHash } from 'node:crypto'
import { mkdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitExecFileAsync } from '../git/runner'

export type IsolatedAgentFolder = {
  path: string
  temporary: string
  /** Keeps shells, Git and gh off the person's own files. The agent can set them back. */
  env: Record<string, string>
}

async function gitIdentity(workspace: string, key: string): Promise<string | null> {
  try {
    const { stdout } = await gitExecFileAsync(['config', '--get', key], { cwd: workspace })
    return stdout.trim() || null
  } catch {
    return null
  }
}

/** `temporary` is kept between starts of the chat; the rest is made anew, as the agent can write there. */
export async function prepareIsolatedAgentFolder(
  sessionId: string,
  workspace: string
): Promise<IsolatedAgentFolder> {
  // Short, because a socket path under it may have only 104 characters.
  const id = createHash('sha256').update(sessionId).digest('hex').slice(0, 12)
  const path = join(await realpath(tmpdir()), `qi-${id}`)
  const shell = join(path, 'shell')
  const github = join(path, 'github')
  const gitConfig = join(path, 'gitconfig')
  const temporary = join(path, 'tmp')
  await Promise.all(
    [shell, github, gitConfig].map((own) => rm(own, { recursive: true, force: true }))
  )
  for (const own of [path, shell, github, temporary]) {
    await mkdir(own, { recursive: true, mode: 0o700 })
  }
  for (const [key, value] of [
    ['user.name', await gitIdentity(workspace, 'user.name')],
    ['user.email', await gitIdentity(workspace, 'user.email')],
    // Housekeeping would write outside what the agent may write to.
    ['gc.auto', '0'],
    ['maintenance.auto', 'false']
  ]) {
    if (key && value) {
      await gitExecFileAsync(['config', '--file', gitConfig, key, value], { cwd: path })
    }
  }
  return {
    path,
    temporary,
    env: {
      TMPDIR: temporary,
      // zsh reads its start files from ZDOTDIR; bash has no such switch.
      SHELL: '/bin/zsh',
      ZDOTDIR: shell,
      GH_CONFIG_DIR: github,
      GIT_CONFIG_GLOBAL: gitConfig,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_ALLOW_PROTOCOL: 'file',
      GIT_TERMINAL_PROMPT: '0'
    }
  }
}
