import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { SharedSkillEngineHomes } from '../../../shared/native-chat-shared-skills'
import { engineNativeRoots, isPathWithin } from './engine-native-roots'

const HOME = '/home/me'
const WS = '/work/app'
const HOMES: SharedSkillEngineHomes = {
  claude: '/accounts/c/claude',
  codex: '/accounts/c/codex',
  pi: '/accounts/c/pi',
  grok: '/accounts/c/grok'
}

const roots = (engine: Parameters<typeof engineNativeRoots>[0], workspace: string | null = WS) =>
  engineNativeRoots(engine, HOME, HOMES, workspace)

describe('engineNativeRoots', () => {
  it('gives Claude its account home and the workspace .claude folder', () => {
    expect(roots('claude')).toEqual([join(HOMES.claude, 'skills'), join(WS, '.claude', 'skills')])
  })

  it('gives Codex the shared agents folders and its account home', () => {
    expect(roots('codex')).toEqual([
      join(HOME, '.agents', 'skills'),
      join(WS, '.agents', 'skills'),
      join(HOMES.codex, 'skills')
    ])
  })

  it('gives pi its account home, the agents folders and the workspace .pi folder', () => {
    expect(roots('pi')).toEqual([
      join(HOMES.pi, 'skills'),
      join(HOME, '.agents', 'skills'),
      join(WS, '.pi', 'skills'),
      join(WS, '.agents', 'skills')
    ])
  })

  it.each(['opencode', 'opencode2'] as const)(
    'gives %s the folders it reads from Claude too',
    (engine) => {
      expect(roots(engine)).toEqual([
        join(HOME, '.config', 'opencode', 'skills'),
        join(HOME, '.claude', 'skills'),
        join(HOME, '.agents', 'skills'),
        join(WS, '.opencode', 'skills'),
        join(WS, '.claude', 'skills'),
        join(WS, '.agents', 'skills')
      ])
    }
  )

  it('gives Grok, OMP and Antigravity one home folder each', () => {
    expect(roots('grok')).toEqual([join(HOMES.grok, 'skills')])
    expect(roots('omp')).toEqual([join(HOME, '.omp', 'agent', 'skills')])
    expect(roots('antigravity')).toEqual([join(HOME, '.gemini', 'config', 'skills')])
  })

  it('gives an unknown ACP agent nothing', () => {
    expect(roots('acp-other')).toEqual([])
  })

  it('leaves out workspace folders when the chat has no workspace', () => {
    expect(roots('claude', null)).toEqual([join(HOMES.claude, 'skills')])
    expect(roots('codex', null)).toEqual([
      join(HOME, '.agents', 'skills'),
      join(HOMES.codex, 'skills')
    ])
  })
})

describe('isPathWithin', () => {
  it('accepts the root itself and anything inside it', () => {
    expect(isPathWithin('/a/skills', '/a/skills')).toBe(true)
    expect(isPathWithin('/a/skills/pdf/SKILL.md', '/a/skills')).toBe(true)
  })

  it('refuses siblings that share a name prefix and parents', () => {
    expect(isPathWithin('/a/skills-extra/pdf/SKILL.md', '/a/skills')).toBe(false)
    expect(isPathWithin('/a', '/a/skills')).toBe(false)
  })
})
