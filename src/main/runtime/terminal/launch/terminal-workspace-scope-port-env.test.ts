import { describe, expect, it } from 'vitest'
import { QuirkyRuntimeWithResolveBrowserNetworkExecutionHostForWorktree } from './terminal-workspace-scope'
import { PORT_BLOCK_ENV_KEYS } from '../../../ports/worktree-port-blocks'

function buildEnv(
  store: unknown,
  scope: { id: string; connectionId: string | null },
  baseEnv: Record<string, string>
): Record<string, string> {
  const build: unknown = Object.getOwnPropertyDescriptor(
    QuirkyRuntimeWithResolveBrowserNetworkExecutionHostForWorktree.prototype,
    'buildTerminalWorkspaceEnv'
  )?.value
  if (typeof build !== 'function') {
    throw new Error('buildTerminalWorkspaceEnv missing')
  }
  return build.call({ store }, { ...scope, folderWorkspace: null }, baseEnv)
}

const inherited = { PORT: '3000', QUIRKY_PORT: '3001', CONDUCTOR_PORT: '3002', KEEP: 'x' }

describe('terminal workspace port env', () => {
  it('drops inherited port variables when the launch is remote and has no block', () => {
    const env = buildEnv({}, { id: 'w', connectionId: 'ssh-1' }, inherited)
    for (const key of PORT_BLOCK_ENV_KEYS) {
      expect(env).not.toHaveProperty(key)
    }
    expect(env.KEEP).toBe('x')
  })

  it('drops inherited port variables when the range is exhausted', () => {
    const store = {
      getRepos: () => [],
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: () => undefined,
      allocateWorktreePortBlock: () => null
    }
    const env = buildEnv(store, { id: 'w', connectionId: null }, inherited)
    for (const key of PORT_BLOCK_ENV_KEYS) {
      expect(env).not.toHaveProperty(key)
    }
  })
})
