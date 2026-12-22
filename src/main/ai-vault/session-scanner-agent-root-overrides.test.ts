import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiVaultScanOptions } from './session-scanner-types'

/**
 * The six env-derived scan roots must ignore a non-absolute value (#13082).
 *
 * These assert at the *call sites*, not on the shared helper: four of the roots are module-level
 * consts evaluated at import time, so a helper that exists but is no longer wired into one of them
 * is exactly the regression a helper-only test cannot see.
 */

const NO_OPTIONS: AiVaultScanOptions = {}

async function rootDirsFor(
  agent: 'codex' | 'copilot' | 'devin' | 'openclaw' | 'kimi' | 'grok',
  env: Record<string, string>
): Promise<string[]> {
  vi.resetModules()
  for (const [key, value] of Object.entries(env)) {
    vi.stubEnv(key, value)
  }
  const sources = await import('./session-scanner-agent-sources.js')
  const source = sources.AI_VAULT_AGENT_SOURCES[agent]
  if (!source) {
    throw new Error(`no source table entry for ${agent}`)
  }
  return source.rootDirs(NO_OPTIONS)
}

// Every shape a relative value can take.
const RELATIVE_VALUES = ['.', '..', 'rel/path', '~/sessions'] as const

const CASES = [
  {
    agent: 'codex',
    envVar: 'CODEX_HOME',
    absolute: '/srv/codex',
    absoluteRoot: join('/srv/codex', 'sessions'),
    defaultRoot: () => join(homedir(), '.codex', 'sessions')
  },
  {
    agent: 'copilot',
    envVar: 'COPILOT_HOME',
    absolute: '/srv/copilot',
    absoluteRoot: join('/srv/copilot', 'session-state'),
    defaultRoot: () => join(homedir(), '.copilot', 'session-state')
  },
  {
    agent: 'devin',
    envVar: 'DEVIN_HOME',
    absolute: '/srv/devin',
    absoluteRoot: join('/srv/devin', 'transcripts'),
    // Mirrors the default in session-scanner-agent-sources.ts: $XDG_DATA_HOME/devin/cli.
    defaultRoot: () =>
      join(
        join(
          process.env.XDG_DATA_HOME?.trim() || join(homedir(), '.local', 'share'),
          'devin',
          'cli'
        ),
        'transcripts'
      )
  },
  {
    agent: 'openclaw',
    envVar: 'OPENCLAW_STATE_DIR',
    absolute: '/srv/openclaw',
    absoluteRoot: join('/srv/openclaw', 'agents'),
    defaultRoot: () => join(homedir(), '.openclaw', 'agents')
  },
  {
    agent: 'kimi',
    envVar: 'KIMI_CODE_HOME',
    absolute: '/srv/kimi',
    absoluteRoot: join('/srv/kimi', 'sessions'),
    defaultRoot: () => join(homedir(), '.kimi-code', 'sessions')
  },
  {
    agent: 'grok',
    envVar: 'GROK_HOME',
    absolute: '/srv/grok',
    absoluteRoot: join('/srv/grok', 'sessions'),
    defaultRoot: () => join(homedir(), '.grok', 'sessions')
  }
] as const

describe('agent scan roots from environment overrides', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('finds Devin transcripts in a relocated platform data directory', async () => {
    const dataDir = join(homedir(), 'relocated-agent-data')
    const roots = await rootDirsFor('devin', {
      DEVIN_HOME: '',
      ['XDG_DATA_HOME']: dataDir
    })
    expect(roots).toEqual(
      ['transcripts', 'agent_logs'].map((dir) => join(dataDir, 'devin', 'cli', dir))
    )
  })

  it('finds Devin transcripts when the platform data variable is empty', async () => {
    const roots = await rootDirsFor('devin', {
      DEVIN_HOME: '',
      XDG_DATA_HOME: ''
    })
    const dataDir = join(homedir(), '.local', 'share')
    expect(roots).toEqual(
      ['transcripts', 'agent_logs'].map((dir) => join(dataDir, 'devin', 'cli', dir))
    )
  })

  for (const testCase of CASES) {
    describe(testCase.envVar, () => {
      it('uses an absolute override', async () => {
        const roots = await rootDirsFor(testCase.agent, {
          [testCase.envVar]: testCase.absolute
        })
        expect(roots[0]).toBe(testCase.absoluteRoot)
      })

      it('tolerates whitespace around an absolute override', async () => {
        const roots = await rootDirsFor(testCase.agent, {
          [testCase.envVar]: `  ${testCase.absolute}  `
        })
        expect(roots[0]).toBe(testCase.absoluteRoot)
      })

      // A relative root is the actual #13082 failure: it resolves against whichever Quirky process
      // reads it, so the walk starts somewhere arbitrary and has no depth, entry or time cap.
      it.each(RELATIVE_VALUES)('falls back to the default root for %j', async (value) => {
        const roots = await rootDirsFor(testCase.agent, {
          [testCase.envVar]: value
        })
        expect(roots[0]).toBe(testCase.defaultRoot())
      })
    })
  }
})
