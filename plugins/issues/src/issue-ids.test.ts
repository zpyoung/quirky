import { describe, expect, it } from 'vitest'
import {
  deriveIssuePrefix,
  findClosingIssueIds,
  findIssueIdsInText,
  formatDecisionId,
  formatIssueId,
  issueWorktreeName,
  nextFreePrefix,
  parseIssueDisplayId
} from './issue-ids'

describe('deriveIssuePrefix', () => {
  it.each([
    ['quirky', 'QRK'],
    ['notes', 'NTS'],
    ['Agent Isles', 'AGN'],
    ['ab', 'AB'],
    ['x', 'ISS'],
    ['123app', 'APP'],
    ['', 'ISS']
  ])('derives %j as %s', (input, expected) => {
    expect(deriveIssuePrefix(input)).toBe(expected)
  })
})

describe('nextFreePrefix', () => {
  it('returns the base when free and appends the smallest free integer otherwise', () => {
    expect(nextFreePrefix('QRK', new Set())).toBe('QRK')
    expect(nextFreePrefix('QRK', new Set(['QRK']))).toBe('QRK2')
    expect(nextFreePrefix('QRK', new Set(['QRK', 'QRK2']))).toBe('QRK3')
  })

  it('truncates the base so the result stays a valid prefix', () => {
    const next = nextFreePrefix('ABCDEF', new Set(['ABCDEF']))
    expect(next).toBe('ABCDE2')
    expect(next).toMatch(/^[A-Z][A-Z0-9]{1,5}$/)
  })
})

describe('display ids', () => {
  it('formats issue and decision ids', () => {
    expect(formatIssueId('QRK', 42)).toBe('QRK-42')
    expect(formatDecisionId('QRK', 3)).toBe('QRK-D3')
  })

  it('parses case-insensitively and rejects legacy ledger ids', () => {
    expect(parseIssueDisplayId('qrk-42')).toEqual({ prefix: 'QRK', number: 42, decision: false })
    expect(parseIssueDisplayId('QRK-D3')).toEqual({ prefix: 'QRK', number: 3, decision: true })
    expect(parseIssueDisplayId('bug-12')).toBeNull()
    expect(parseIssueDisplayId('not an id')).toBeNull()
  })
})

describe('findIssueIdsInText', () => {
  it('finds ids inside a branch name', () => {
    expect(findIssueIdsInText('qrk-41-reattach-quarantine', 'QRK')).toEqual(['QRK-41'])
  })

  it('keeps only the project prefix, once each, in first-seen order', () => {
    expect(findIssueIdsInText('QRK-2 and ABC-9, QRK-1, qrk-2, QRK-D3', 'QRK')).toEqual([
      'QRK-2',
      'QRK-1'
    ])
  })
})

describe('findClosingIssueIds', () => {
  it('counts only ids after a closing word (SC-8)', () => {
    const body = 'fixes QRK-35, see QRK-12'
    expect(findClosingIssueIds(body, 'QRK')).toEqual(['QRK-35'])
    expect(findIssueIdsInText(body, 'QRK')).toEqual(['QRK-35', 'QRK-12'])
  })

  it('reads a comma and "and" list after one closing word', () => {
    expect(findClosingIssueIds('Fixes QRK-1, QRK-2 and QRK-3', 'QRK')).toEqual([
      'QRK-1',
      'QRK-2',
      'QRK-3'
    ])
  })

  it('accepts a colon and ignores mentions without a closing word', () => {
    expect(findClosingIssueIds('Closes: qrk-7', 'QRK')).toEqual(['QRK-7'])
    expect(findClosingIssueIds('related to QRK-7', 'QRK')).toEqual([])
  })
})

describe('issueWorktreeName', () => {
  it('uses the id plus the first five title words', () => {
    expect(
      issueWorktreeName('QRK-38', 'Evaluate whether focused handoffs open transcript refs')
    ).toBe('qrk-38-evaluate-whether-focused-handoffs-open')
  })

  it('caps the length without leaving a trailing hyphen', () => {
    const name = issueWorktreeName('QRK-1', `${'a'.repeat(54)} b`)
    expect(name.length).toBeLessThanOrEqual(60)
    expect(name.endsWith('-')).toBe(false)
  })
})
