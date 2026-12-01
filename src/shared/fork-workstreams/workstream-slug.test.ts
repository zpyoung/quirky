import { describe, expect, it } from 'vitest'
import { uniqueWorkstreamSlug, workstreamBranchBase, workstreamSlug } from './workstream-slug'

describe('workstreamSlug', () => {
  it('prefixes the lowercased tracker key', () => {
    expect(workstreamSlug('checkout tax', 'ACME-412')).toBe('acme-412-checkout-tax')
  })

  it('does not double the tracker key when the name already starts with it', () => {
    expect(workstreamSlug('ACME-412 checkout tax', 'ACME-412')).toBe('acme-412-checkout-tax')
  })

  it('falls back to "workstream" when nothing usable remains', () => {
    expect(workstreamSlug('!!!')).toBe('workstream')
  })

  it('caps at 48 characters, cutting at a dash boundary when possible', () => {
    const slug = workstreamSlug('alpha beta gamma delta epsilon zeta eta theta iota kappa lambda')
    expect(slug.length).toBeLessThanOrEqual(48)
    expect(slug).toBe('alpha-beta-gamma-delta-epsilon-zeta-eta-theta')
  })
})

describe('uniqueWorkstreamSlug', () => {
  it('appends the first free numeric suffix', () => {
    expect(uniqueWorkstreamSlug('x', new Set(['x', 'x-2']))).toBe('x-3')
    expect(uniqueWorkstreamSlug('x', new Set())).toBe('x')
  })
})

describe('workstreamBranchBase', () => {
  it('joins prefix and slug, or returns the slug when the prefix is empty', () => {
    expect(workstreamBranchBase('you', 'x')).toBe('you/x')
    expect(workstreamBranchBase(null, 'x')).toBe('x')
    expect(workstreamBranchBase('', 'x')).toBe('x')
  })
})
