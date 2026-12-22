import { describe, expect, it } from 'vitest'
import { resolveExpectedTeardownScope } from './expected-teardown-state'

describe('expected teardown state', () => {
  it('preserves existing update and renderer-reload scopes', () => {
    expect(
      resolveExpectedTeardownScope({
        isQuitting: false,
        isQuittingForUpdate: true,
        isExpectedRendererReload: false
      })
    ).toBe('app-shutdown')
    expect(
      resolveExpectedTeardownScope({
        isQuitting: false,
        isQuittingForUpdate: false,
        isExpectedRendererReload: true
      })
    ).toBe('renderer-reload')
  })
})
