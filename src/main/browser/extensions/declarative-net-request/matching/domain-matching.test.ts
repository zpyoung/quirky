import { expect, it } from 'vitest'
import { sameDomainOrHost } from './domain-matching'

it('treats siblings on an unlisted registry as first party without conflating other sites', () => {
  expect(sameDomainOrHost('api.workspace.test', 'cdn.workspace.test')).toBe(true)
  expect(sameDomainOrHost('api.workspace.test', 'cdn.other.test')).toBe(false)
  expect(sameDomainOrHost('api.workspace.test.evil.example', 'cdn.workspace.test')).toBe(false)
  expect(sameDomainOrHost('127.0.0.1', '127.0.0.2')).toBe(false)
})
