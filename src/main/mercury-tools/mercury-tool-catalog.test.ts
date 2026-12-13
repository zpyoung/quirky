import { describe, expect, it } from 'vitest'
import { AVATAR_VERBS } from '../../shared/avatar/avatar-verbs'
import { BOT_VERBS } from '../../shared/bots/bot-verbs'
import {
  mercuryInventoryMatches,
  mercuryMcpToolDefinition,
  mercuryPolicyDocument,
  mercuryToolSchemaDigest
} from '../mercury/mercury-execution-policy'
import { mercuryBotInstructions, mercuryBotRead, mercuryBotUpdate } from './mercury-bot-resource'
import { MercuryProposalService } from './mercury-proposal-service'
import { MercuryProposalStore } from './mercury-proposal-store'
import {
  mercuryScopedTools,
  mercuryToolCatalog,
  mercuryToolGrant,
  type MercuryToolSources
} from './mercury-tool-catalog'

function sources(withGate: boolean): MercuryToolSources {
  const port = { get: () => null, update: async () => null, offerInstructions: async () => false }
  const operations = [mercuryBotUpdate(port), mercuryBotInstructions(port)]
  return {
    gate: withGate ? { invoke: async () => ({ result: null }) } : null,
    reads: [mercuryBotRead(port)],
    operations,
    proposals: new MercuryProposalService({
      store: new MercuryProposalStore(':memory:'),
      operations,
      hold: async () => 'declined',
      actorPermitted: () => true
    })
  }
}

const BINDING = { profileId: 'profile-1', sessionId: 'session-1', authorityEpoch: 3 }

function readVerbFor(name: string, verbs: readonly { name: string; effect: string }[]) {
  return verbs.find((verb) => `quirky_read_${verb.name.replace(/[^A-Za-z0-9_-]/g, '_')}` === name)
}

describe('mercuryToolCatalog', () => {
  it('pins every tool by name, profile source and the digest of the definition the owner offers', () => {
    const tools = mercuryToolCatalog('avatar', sources(true))
    const grant = mercuryToolGrant('avatar', tools, 2)
    expect(grant).toMatchObject({ policyId: 'quirky-mercury-avatar', revision: 2, role: 'avatar' })
    expect(grant.tools).toHaveLength(tools.length)
    for (const [index, tool] of tools.entries()) {
      expect(grant.tools[index]).toEqual({
        name: `mcp__${tool.name}`,
        source: 'mcp:profile',
        schemaDigest: mercuryToolSchemaDigest(
          mercuryMcpToolDefinition('mcp', {
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema
          })
        ),
        required: true
      })
      expect(`mcp__${tool.name}`.length).toBeLessThanOrEqual(64)
    }
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(tools.length)
    expect(() => mercuryPolicyDocument(grant, BINDING)).not.toThrow()
  })

  it('offers gate verbs only as reads, and a bot only the reads of its own catalog', () => {
    const avatar = mercuryToolCatalog('avatar', sources(true))
    const bot = mercuryToolCatalog('bot', sources(true))
    for (const tool of avatar.filter((entry) => entry.name.startsWith('quirky_read_'))) {
      expect(readVerbFor(tool.name, AVATAR_VERBS)?.effect, tool.name).toBe('read')
      expect(tool.kind).toBe('read')
    }
    for (const tool of bot.filter((entry) => entry.name.startsWith('quirky_read_'))) {
      expect(readVerbFor(tool.name, BOT_VERBS)?.effect, tool.name).toBe('read')
    }
    const names = avatar.map((tool) => tool.name)
    expect(names).not.toContain('quirky_read_verbs_find')
    expect(names).toEqual(
      expect.arrayContaining([
        'quirky_bot_get',
        'quirky_bot_update_propose',
        'quirky_proposal_get',
        'quirky_proposal_retry',
        'quirky_proposal_restore'
      ])
    )
    expect(bot.map((tool) => tool.name)).not.toContain('quirky_read_bot_list')
    expect(avatar.filter((tool) => tool.kind === 'propose').map((tool) => tool.name)).toEqual([
      'quirky_bot_update_propose',
      'quirky_bot_instructions_propose',
      'quirky_proposal_retry',
      'quirky_proposal_restore'
    ])
  })

  it('grants a read-only chat no propose tool and a tool-free chat nothing', () => {
    const tools = mercuryToolCatalog('bot', sources(true))
    const read = mercuryScopedTools(tools, 'read')
    expect(read.length).toBeGreaterThan(0)
    expect(read.every((tool) => tool.kind === 'read')).toBe(true)
    expect(read.map((tool) => tool.name)).toContain('quirky_proposal_get')
    expect(mercuryScopedTools(tools, 'none')).toEqual([])
    expect(mercuryScopedTools(tools, 'propose')).toEqual(tools)
  })

  it('offers nothing when no source is bound, so the grant stays empty', () => {
    const empty = { ...sources(false), reads: [], operations: [] }
    expect(mercuryToolCatalog('avatar', empty)).toEqual([])
    expect(mercuryToolGrant('bot', [], 2).tools).toEqual([])
  })
})

describe('mercuryInventoryMatches', () => {
  const tools = mercuryToolCatalog('bot', sources(false))
  const document = mercuryPolicyDocument(mercuryToolGrant('bot', tools, 3), BINDING)
  const offered = document.tools.map((tool) => ({
    name: tool.name,
    source: tool.source,
    schema_digest: tool.schema_digest
  }))
  const builtin = [{ name: 'terminal', source: 'builtin', reason: 'not_granted' }]

  it('accepts exactly the granted tools, with ambient builtins withheld', () => {
    expect(mercuryInventoryMatches({ tools: offered, withheld: builtin }, document)).toBe(true)
  })

  it('refuses an unexpected server tool, a changed schema, a missing tool and a wrong source', () => {
    const extra = [
      ...builtin,
      { name: 'mcp__quirky_write_file', source: 'mcp:profile', reason: 'not_granted' }
    ]
    expect(mercuryInventoryMatches({ tools: offered, withheld: extra }, document)).toBe(false)
    const [first, ...rest] = offered
    expect(
      mercuryInventoryMatches(
        { tools: [{ ...first, schema_digest: 'sha256:0' }, ...rest] },
        document
      )
    ).toBe(false)
    expect(mercuryInventoryMatches({ tools: rest }, document)).toBe(false)
    expect(
      mercuryInventoryMatches({ tools: [{ ...first, source: 'builtin' }, ...rest] }, document)
    ).toBe(false)
    expect(mercuryInventoryMatches({ withheld: [] }, document)).toBe(false)
  })
})
