import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  resolveDefaultHermesSkillsRoot,
  resolveEnvironmentHermesSkillsRoot,
  resolveEnvironmentSkillProviderRoots,
  withClaudeSkillProviderRoot
} from './skill-provider-runtime-roots'

describe('skill provider runtime roots', () => {
  it('maps Claude and Grok config homes to their global skill roots', () => {
    const claudeRoot = resolve('/srv/claude')
    const grokRoot = resolve('/srv/grok')
    expect(
      resolveEnvironmentSkillProviderRoots({
        CLAUDE_CONFIG_DIR: claudeRoot,
        GROK_HOME: grokRoot
      })
    ).toEqual({
      claude: join(claudeRoot, 'skills'),
      grok: join(grokRoot, 'skills')
    })
  })

  it('rejects relative config roots and lets a target-specific Claude root win', () => {
    const roots = resolveEnvironmentSkillProviderRoots({
      CLAUDE_CONFIG_DIR: '../claude',
      GROK_HOME: '../grok'
    })
    expect(roots).toEqual({})
    const managedClaudeRoot = resolve('/managed/claude')
    expect(withClaudeSkillProviderRoot(roots, managedClaudeRoot)).toEqual({
      claude: join(managedClaudeRoot, 'skills')
    })
  })

  it('falls back to the default folder for a home at the root, the user home or above it', () => {
    const userHome = resolve('/home/dev')
    for (const unusable of [resolve('/'), resolve('/home'), userHome]) {
      expect(
        resolveEnvironmentSkillProviderRoots(
          { GROK_HOME: unusable, KIRO_HOME: unusable },
          userHome
        ),
        unusable
      ).toEqual({})
    }
    const inside = join(userHome, 'profiles', 'kiro')
    expect(resolveEnvironmentSkillProviderRoots({ KIRO_HOME: inside }, userHome)).toEqual({
      kiro: join(inside, 'skills')
    })
  })

  it('maps a relocated HERMES_HOME to its skill root and ignores relative ones', () => {
    const hermesRoot = resolve('/srv/hermes')
    expect(resolveEnvironmentHermesSkillsRoot({ HERMES_HOME: hermesRoot })).toBe(
      join(hermesRoot, 'skills')
    )
    expect(resolveEnvironmentHermesSkillsRoot({ HERMES_HOME: '../hermes' })).toBeNull()
    expect(resolveEnvironmentHermesSkillsRoot({})).toBeNull()
  })

  it('defaults the Hermes skills root to the home dotfolder', () => {
    expect(resolveDefaultHermesSkillsRoot({ homeDir: join('/users', 'alice') })).toBe(
      join('/users', 'alice', '.hermes', 'skills')
    )
  })
})
