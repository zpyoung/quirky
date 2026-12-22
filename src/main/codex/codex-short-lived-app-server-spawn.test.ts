import { describe, expect, it, vi } from 'vitest'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../codex-cli/codex-read-only-app-server-args'
import type { CodexAppServerInvocation } from './codex-app-server-session'

const CODEX_CLI = '/home/alice/.npm-global/bin/codex'

vi.mock('../codex-cli/command', () => ({ resolveCodexCommand: () => CODEX_CLI }))

import { buildNativeHealInvocation } from './codex-session-index-heal'
import { createCodexModelCatalogProbe } from './codex-model-catalog-probe'

describe('short-lived Codex app-server invocations', () => {
  it('hands the index-heal session the resolved CLI itself', () => {
    const invocation = buildNativeHealInvocation('/homes/a', 1_000)
    expect(invocation.command).toBe(CODEX_CLI)
    expect(invocation.cliPath).toBe(CODEX_CLI)
    expect(invocation.args).toEqual([...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS])
  })

  it('hands the model catalog probe session the resolved CLI itself', async () => {
    const invocations: CodexAppServerInvocation[] = []
    const probe = createCodexModelCatalogProbe({
      resolveEnvironment: async () => ({ PATH: '/opt/bin' }),
      resolveCommand: () => CODEX_CLI,
      runSession: async (invocation, body) => {
        invocations.push(invocation)
        return body({
          request: async () => ({
            data: [
              {
                model: 'gpt-live',
                displayName: 'GPT Live',
                hidden: false,
                supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
                isDefault: true
              }
            ],
            nextCursor: null
          }),
          notify: () => {}
        })
      }
    })
    await probe({ variable: 'CODEX_HOME', path: '/homes/a' })
    expect(invocations[0]?.command).toBe(CODEX_CLI)
    expect(invocations[0]?.args).toEqual([...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS])
  })
})
