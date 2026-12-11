import { afterEach, describe, expect, it, vi } from 'vitest'
import { submitHeldDshDraft } from './dsh-held-prompt'

describe('held DSH launch draft', () => {
  afterEach(() => vi.useRealTimers())

  it('retries only while newer output shows the original draft still held', async () => {
    vi.useFakeTimers()
    const prompt = 'inspect the build log'
    let current = { outputSequence: 11, draft: prompt }
    const submit = vi.fn(() => {
      current = {
        outputSequence: current.outputSequence + 1,
        draft: current.outputSequence === 11 ? prompt : ''
      }
      return true
    })
    const retries = submitHeldDshDraft({
      prompt,
      firstSubmitSequence: 10,
      read: () => current,
      beforeRetry: async () => {},
      submit,
      signal: new AbortController().signal
    })
    await vi.advanceTimersByTimeAsync(3_000)
    await expect(retries).resolves.toBe(2)
    expect(submit).toHaveBeenCalledTimes(2)
  })

  it.each(['stale screen', 'draft edited during foreground check'] as const)(
    'does not retry on %s',
    async (reason) => {
      vi.useFakeTimers()
      let current = { outputSequence: reason === 'stale screen' ? 10 : 11, draft: 'run checks' }
      const submit = vi.fn(() => true)
      const retries = submitHeldDshDraft({
        prompt: 'run checks',
        firstSubmitSequence: 10,
        read: () => current,
        beforeRetry: async () => {
          current = { outputSequence: 12, draft: 'different draft' }
        },
        submit,
        signal: new AbortController().signal
      })
      await vi.advanceTimersByTimeAsync(1_000)
      await expect(retries).resolves.toBe(0)
      expect(submit).not.toHaveBeenCalled()
    }
  )

  it.each([
    [20, 1],
    [21, 0]
  ] as const)(
    'matches folded localized drafts only with the right expanded size (%s)',
    async (characters, count) => {
      vi.useFakeTimers()
      let stillHeld = true
      const retries = submitHeldDshDraft({
        prompt: 'ab\n\t界\n1\n2\n3\n4',
        firstSubmitSequence: 10,
        read: () =>
          stillHeld ? { outputSequence: 11, draft: `▸ 6 行・${characters} 字・ab` } : null,
        beforeRetry: async () => {},
        submit: () => {
          stillHeld = false
          return true
        },
        signal: new AbortController().signal
      })
      await vi.advanceTimersByTimeAsync(2_000)
      await expect(retries).resolves.toBe(count)
    }
  )
})
