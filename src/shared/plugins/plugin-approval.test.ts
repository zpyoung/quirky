import { describe, expect, it } from 'vitest'
import {
  pluginApprovalDecisionSchema,
  pluginApprovalOutcomeSchema,
  pluginApprovalRowSchema
} from './plugin-approval'

const ROW = {
  pluginKey: 'opensec.pi-bolt',
  pluginName: 'Pi-Bolt',
  pluginVersion: '1.0.0',
  subject: { kind: 'agent', id: 'pi-bolt' },
  title: 'Pi-Bolt',
  state: 'pending',
  fingerprint: null,
  problem: 'program-missing',
  agent: { driver: 'pi-rpc', commandLine: ['pi-bolt'], resolvedPath: null, fullAccess: true }
}
const DECISION = {
  pluginKey: 'opensec.pi-bolt',
  subject: { kind: 'view', id: 'bolt-view' },
  reviewedFingerprint: 'abc',
  decision: 'approve'
}

describe('plugin approval shapes', () => {
  it('reads a row that cannot be approved yet', () => {
    expect(pluginApprovalRowSchema.parse(ROW)).toEqual(ROW)
  })

  it('refuses a row whose review details are incomplete', () => {
    for (const override of [
      { fingerprint: undefined },
      { state: 'allowed' },
      { agent: { ...ROW.agent, commandLine: undefined } }
    ]) {
      expect(pluginApprovalRowSchema.safeParse({ ...ROW, ...override }).success).toBe(false)
    }
  })

  it('takes a decision only in its exact form', () => {
    expect(pluginApprovalDecisionSchema.parse(DECISION)).toEqual(DECISION)
    for (const override of [
      { decision: 'approved' },
      { reviewedFingerprint: '' },
      { reviewedFingerprint: null },
      { subject: { kind: 'plugin', id: 'bolt-view' } },
      { force: true }
    ]) {
      expect(pluginApprovalDecisionSchema.safeParse({ ...DECISION, ...override }).success).toBe(
        false
      )
    }
  })

  it('reads both outcomes', () => {
    expect(pluginApprovalOutcomeSchema.parse({ kind: 'opened-in-app' })).toEqual({
      kind: 'opened-in-app'
    })
    expect(pluginApprovalOutcomeSchema.parse({ kind: 'decided', row: ROW })).toEqual({
      kind: 'decided',
      row: ROW
    })
    expect(pluginApprovalOutcomeSchema.safeParse({ kind: 'decided' }).success).toBe(false)
  })
})
