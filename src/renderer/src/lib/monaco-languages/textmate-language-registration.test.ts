import { describe, expect, it, vi } from 'vitest'
import { registerTextMateLanguage } from './textmate-language-registration'
import { createMonacoMock } from './textmate-registration-test-fixture'

describe('registerTextMateLanguage', () => {
  it('registers metadata and lazily installs the TextMate tokens provider', async () => {
    const { monaco, createTokensProvider } = createMonacoMock()
    const provider = {
      getInitialState: vi.fn(),
      tokenize: vi.fn()
    }
    const createTextMateTokensProvider = vi.fn(async () => provider)
    const loadProviderModule = vi.fn(async () => ({ createTextMateTokensProvider }))
    const loadGrammar = vi.fn()
    const configuration = { comments: { lineComment: '#' } }

    registerTextMateLanguage(monaco, {
      language: {
        id: 'nim',
        extensions: ['.nim'],
        aliases: ['Nim']
      },
      configuration,
      loadGrammar,
      loadProviderModule
    })

    expect(monaco.languages.register).toHaveBeenCalledWith({
      id: 'nim',
      extensions: ['.nim'],
      aliases: ['Nim']
    })
    expect(monaco.languages.setLanguageConfiguration).toHaveBeenCalledWith('nim', configuration)
    expect(monaco.languages.registerTokensProviderFactory).toHaveBeenCalledWith(
      'nim',
      expect.objectContaining({ create: expect.any(Function) })
    )
    expect(loadProviderModule).not.toHaveBeenCalled()

    const providerPromise = createTokensProvider()
    expect(createTokensProvider()).toBe(providerPromise)

    await expect(providerPromise).resolves.toBe(provider)
    expect(createTokensProvider()).toBe(providerPromise)
    expect(loadProviderModule).toHaveBeenCalledTimes(1)
    expect(createTextMateTokensProvider).toHaveBeenCalledTimes(1)
    expect(createTextMateTokensProvider).toHaveBeenCalledWith({ loadGrammar })
  })

  it('does not register duplicate language ids', () => {
    const { monaco } = createMonacoMock([{ id: 'nim' }])

    registerTextMateLanguage(monaco, {
      language: {
        id: 'nim',
        extensions: ['.nim']
      },
      loadGrammar: vi.fn()
    })

    expect(monaco.languages.register).not.toHaveBeenCalled()
    expect(monaco.languages.registerTokensProviderFactory).not.toHaveBeenCalled()
  })
})
