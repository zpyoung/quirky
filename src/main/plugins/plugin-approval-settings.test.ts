import { describe, expect, it } from 'vitest'
import { normalizePluginApprovals, removePluginApprovalSettings } from './plugin-approval-settings'

const approved = { decision: 'approved', fingerprint: 'sha256-kept' }
const off = { fingerprint: 'sha256-kept', reason: 'froze' }
const notRecords = [null, 'junk', 7, true, ['junk'], [approved]]

/** Stored settings are whatever the file holds, whatever their declared types say. */
function remove(stored: Record<string, unknown>) {
  return removePluginApprovalSettings(JSON.parse(JSON.stringify(stored)), 'lab.gone')
}

describe('removePluginApprovalSettings', () => {
  it.for(notRecords)('cleans up when every setting is %j', (value) => {
    expect(
      remove({ pluginApprovals: value, chatViewByAgent: value, pluginViewsOff: value })
    ).toEqual({ pluginApprovals: {}, chatViewByAgent: {}, pluginViewsOff: {} })
  })

  it('drops malformed entries and keeps those of other plugins', () => {
    const malformed = Object.fromEntries(notRecords.map((value, index) => [`bad${index}`, value]))
    expect(
      remove({
        pluginApprovals: {
          ...malformed,
          'lab.gone': { 'agent:a': approved },
          'lab.kept': { ...malformed, 'agent:a': approved }
        },
        chatViewByAgent: {
          ...malformed,
          one: 'lab.gone/board',
          two: 'lab.kept/board',
          three: 'builtin'
        },
        pluginViewsOff: { ...malformed, 'lab.gone/board': off, 'lab.kept/board': off }
      })
    ).toEqual({
      pluginApprovals: { 'lab.kept': { 'agent:a': approved } },
      chatViewByAgent: { two: 'lab.kept/board', three: 'builtin' },
      pluginViewsOff: { 'lab.kept/board': off }
    })
  })
})

describe('normalizePluginApprovals', () => {
  it('reads an approval with or without the version check it was given for', () => {
    const stored = {
      'lab.kept': {
        'agent:a': { ...approved, commandLine: ['a'] },
        'agent:b': { ...approved, commandLine: ['b'], versionCommandLine: ['b', '-v'] }
      }
    }
    expect(normalizePluginApprovals(stored)).toEqual(stored)
  })

  it('keeps an extension on, with the default for when it shows reports, over a choice it can’t read', () => {
    const extension = { ...approved, modules: ['present'], allowUntested: false }
    const read = (cards: string) =>
      normalizePluginApprovals({ 'lab.kept': { 'extension:a': { ...extension, cards } } })
    expect(read('automatic')).toEqual({
      'lab.kept': { 'extension:a': { ...extension, cards: 'automatic' } }
    })
    expect(read('from-a-newer-quirky')).toEqual({ 'lab.kept': { 'extension:a': extension } })
  })

  it.for([
    ...notRecords,
    { 'lab.kept': null },
    { 'lab.kept': [approved] },
    { 'lab.kept': { 'agent:a': 'approved' } },
    { 'lab.kept': { 'agent:a': { decision: 'approved' } } },
    { 'lab.kept': { a: approved } },
    [{ 'agent:a': approved }]
  ])('reads nothing as approved from %j', (value) => {
    const records = Object.values(normalizePluginApprovals(value)).flatMap(Object.values)
    expect(records).toEqual([])
  })
})
