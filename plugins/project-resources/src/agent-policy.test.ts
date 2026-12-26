import { describe, expect, it } from 'vitest'
import {
  agentHandleOf,
  agentManifestOf,
  buildEffectiveManifest,
  resolveAgentPolicy,
  type AgentPolicyOverride,
  type ManifestInput
} from './agent-policy'
import { holdsCredential } from './address-credentials'

const override = (
  partial: Partial<AgentPolicyOverride> &
    Pick<AgentPolicyOverride, 'scopeKind' | 'scopeId' | 'policy'>
): AgentPolicyOverride => ({ revision: 1, ...partial })

const base: ManifestInput = {
  id: 'res_one',
  title: 'Guide',
  kind: 'snippet',
  visibility: 'agents',
  revision: 2,
  bindingRevision: 1,
  includedText: 'Use the smaller cache',
  readCostBytes: 21,
  provenance: { savedFrom: 'desktop', capturedFrom: 'chat' }
}

const resolve = (overrides: AgentPolicyOverride[]) =>
  resolveAgentPolicy({
    visibility: 'agents',
    defaultPolicy: null,
    overrides,
    resourceId: 'res_one',
    taskId: 'task-1',
    branch: 'main'
  })

describe('resolving a policy', () => {
  it('defaults to human-only through people visibility, and a policy cannot widen it', () => {
    expect(
      resolveAgentPolicy({
        visibility: 'people',
        defaultPolicy: { policy: 'required', version: 1 },
        overrides: [override({ scopeKind: 'resource', scopeId: 'res_one', policy: 'required' })],
        resourceId: 'res_one'
      })
    ).toMatchObject({ policy: 'human-only', basis: 'visibility-people' })
  })

  it('lets the narrower denial win over a permissive wider scope', () => {
    expect(
      resolve([
        override({ scopeKind: 'resource', scopeId: 'res_one', policy: 'required' }),
        override({ scopeKind: 'task', scopeId: 'task-1', policy: 'human-only' })
      ])
    ).toMatchObject({ policy: 'human-only', basis: 'task' })
  })

  it('prefers resource, then task, then branch, then the project default', () => {
    expect(
      resolve([
        override({ scopeKind: 'branch', scopeId: 'main', policy: 'reference' }),
        override({ scopeKind: 'task', scopeId: 'task-1', policy: 'evidence' })
      ])
    ).toMatchObject({ policy: 'evidence', basis: 'task' })
    expect(
      resolveAgentPolicy({
        visibility: 'agents',
        defaultPolicy: { policy: 'reference', version: 3 },
        overrides: [],
        resourceId: 'res_one'
      })
    ).toMatchObject({ policy: 'reference', basis: 'default', basisRevision: 3 })
  })

  it('ignores overrides for another task or branch, so a new task inherits nothing stale', () => {
    expect(
      resolve([override({ scopeKind: 'task', scopeId: 'task-old', policy: 'required' })])
    ).toMatchObject({ policy: 'on-demand', basis: 'visibility-agents' })
  })
})

describe('building the effective manifest', () => {
  const build = (
    resources: ManifestInput[],
    overrides: AgentPolicyOverride[],
    budgetBytes = 12_000
  ) =>
    buildEffectiveManifest(resources, {
      defaultPolicy: null,
      overrides,
      taskId: 'task-1',
      budgetBytes,
      holdsCredential
    })

  it('offers a handle for on-demand and delivers no text, even when text was ticked', () => {
    const manifest = build(
      [base],
      [
        override({
          scopeKind: 'resource',
          scopeId: 'res_one',
          policy: 'on-demand',
          fields: ['title']
        })
      ]
    )
    const [item] = manifest.items
    expect(item).toMatchObject({
      disposition: 'handle-offered',
      deliveredBytes: 0,
      readCostBytes: 21,
      instructionAuthority: 'none'
    })
    expect(item?.handle).toMatch(/^res-handle-/)
    expect(agentManifestOf(manifest)[0]).not.toHaveProperty('text')
  })

  it('withholds the title from agents when field consent did not name it', () => {
    const manifest = build(
      [base],
      [override({ scopeKind: 'resource', scopeId: 'res_one', policy: 'on-demand', fields: [] })]
    )
    expect(agentManifestOf(manifest)[0]).not.toHaveProperty('title')
    expect(manifest.items[0]?.title).toBe('Guide')
  })

  it('changes the handle when the consented fields or the policy revision changes', () => {
    const one = agentHandleOf({
      resourceId: 'res_one',
      bindingRevision: 1,
      policyRevision: 1,
      fields: ['title']
    })
    const two = agentHandleOf({
      resourceId: 'res_one',
      bindingRevision: 1,
      policyRevision: 1,
      fields: []
    })
    const three = agentHandleOf({
      resourceId: 'res_one',
      bindingRevision: 1,
      policyRevision: 2,
      fields: ['title']
    })
    expect(new Set([one, two, three]).size).toBe(3)
  })

  it('pauses a required input whole when it is over budget, and never cuts it', () => {
    const manifest = build(
      [base],
      [override({ scopeKind: 'resource', scopeId: 'res_one', policy: 'required' })],
      4
    )
    expect(manifest.items[0]).toMatchObject({ disposition: 'unresolved', reason: 'over_budget' })
    expect(manifest.unresolved).toEqual([{ resourceId: 'res_one', reason: 'over_budget' }])
    expect(manifest.deliveredBytes).toBe(0)
  })

  it('refuses required text that looks like a credential', () => {
    const manifest = build(
      [{ ...base, includedText: 'AKIAIOSFODNN7EXAMPLE' }],
      [override({ scopeKind: 'resource', scopeId: 'res_one', policy: 'required' })]
    )
    expect(manifest.items[0]).toMatchObject({
      disposition: 'unresolved',
      reason: 'credentials_refused'
    })
  })

  it('passes evidence only as a verified frozen copy reference', () => {
    const policy = [override({ scopeKind: 'resource', scopeId: 'res_one', policy: 'evidence' })]
    const missing = build([base], policy)
    expect(missing.items[0]).toMatchObject({
      disposition: 'unresolved',
      reason: 'evidence_missing'
    })
    const copy = { id: 'inp_one', revision: 'r1:d1', digest: 'd1', valid: true, costBytes: 21 }
    const ok = build([{ ...base, frozenCopy: copy }], policy)
    expect(ok.items[0]).toMatchObject({
      disposition: 'evidence',
      evidence: { id: 'inp_one', revision: 'r1:d1', digest: 'd1' },
      deliveredBytes: 0,
      readCostBytes: 21
    })
    const stale = build([{ ...base, frozenCopy: { ...copy, valid: false } }], policy)
    expect(stale.items[0]).toMatchObject({ disposition: 'unresolved', reason: 'digest_mismatch' })
  })

  it('excludes human-only resources entirely from the agent manifest, with no count or title', () => {
    const manifest = build(
      [base, { ...base, id: 'res_two', title: 'Hidden marker title' }],
      [
        override({ scopeKind: 'resource', scopeId: 'res_one', policy: 'on-demand' }),
        override({ scopeKind: 'resource', scopeId: 'res_two', policy: 'human-only' })
      ]
    )
    const agent = agentManifestOf(manifest)
    expect(agent).toHaveLength(1)
    expect(JSON.stringify(agent)).not.toMatch(/Hidden marker|res_two/)
    expect(manifest.items[1]).toMatchObject({ disposition: 'excluded', reason: 'human_only' })
  })

  it('treats reference as discovery only, with provenance and read cost', () => {
    const manifest = build(
      [base],
      [override({ scopeKind: 'resource', scopeId: 'res_one', policy: 'reference' })]
    )
    expect(manifest.items[0]).toMatchObject({
      disposition: 'reference-only',
      deliveredBytes: 0,
      readCostBytes: 21,
      provenance: { savedFrom: 'desktop', capturedFrom: 'chat' }
    })
    // Reference is discovered by relevance through the catalog, never offered upfront.
    expect(agentManifestOf(manifest)).toEqual([])
  })
})

describe('required without reviewed text', () => {
  it('blocks instead of marking a zero-byte delivery', () => {
    const manifest = buildEffectiveManifest([{ ...base, includedText: null }], {
      defaultPolicy: null,
      overrides: [override({ scopeKind: 'resource', scopeId: 'res_one', policy: 'required' })]
    })
    expect(manifest.items[0]).toMatchObject({ disposition: 'unresolved', reason: 'not_included' })
    expect(manifest.deliveredBytes).toBe(0)
    expect(agentManifestOf(manifest)).toEqual([])
  })
})
