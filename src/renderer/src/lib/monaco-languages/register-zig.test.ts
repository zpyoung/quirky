import { describe, expect, it, vi } from 'vitest'
import { createMonacoMock } from './textmate-registration-test-fixture'
import { loadNodeOniguruma } from '../syntax-highlighting/oniguruma-test-harness'
import { registerZigLanguage } from './register-zig'

const grammarLoads = vi.hoisted(() => vi.fn())
vi.mock('shiki/langs/zig.mjs', async (importOriginal) => {
  grammarLoads()
  return importOriginal()
})
vi.mock('../syntax-highlighting/oniguruma', () => ({ loadOniguruma: loadNodeOniguruma }))

describe('Zig lazy provider activation', () => {
  it('loads once on demand, preserves tokenizer state, and skips long lines without losing state', async () => {
    const { monaco, createTokensProvider } = createMonacoMock()
    registerZigLanguage(monaco)
    expect(grammarLoads).not.toHaveBeenCalled()
    const pending = createTokensProvider()
    expect(createTokensProvider()).toBe(pending)
    const provider = await pending
    if (!provider || !('tokenize' in provider)) {
      throw new Error('Expected Zig line tokenizer')
    }
    expect(grammarLoads).toHaveBeenCalledTimes(1)
    registerZigLanguage(monaco)
    expect(monaco.languages.register).toHaveBeenCalledTimes(1)

    const opening = provider.tokenize('const text = \\\\fn // literal', provider.getInitialState())
    expect(opening.tokens.map((token) => token.scopes)).toContain('string.multiline.zig')
    const clone = opening.endState.clone()
    expect(clone.equals(opening.endState)).toBe(true)
    const after = provider.tokenize('pub fn after() void {}', clone)
    expect(after.tokens).toEqual(
      provider.tokenize('pub fn after() void {}', provider.getInitialState()).tokens
    )
    expect(after.tokens.map((token) => token.scopes)).toContain('keyword.zig')
    const edited = provider.tokenize('pub fn other() void {}', provider.getInitialState())
    expect(edited.endState.equals(after.endState)).toBe(true)

    const started = performance.now()
    const skipped = provider.tokenize('x'.repeat(1001), provider.getInitialState())
    const tail = provider.tokenize('pub fn after() void {}', skipped.endState)
    expect(performance.now() - started).toBeLessThan(1000)
    expect(skipped.tokens).toEqual([{ startIndex: 0, scopes: 'source.zig' }])
    // an unscanned long line keeps the state before it, so the next line still highlights
    expect(skipped.endState.equals(provider.getInitialState())).toBe(true)
    expect(tail.tokens).toEqual(after.tokens)
  })
})
