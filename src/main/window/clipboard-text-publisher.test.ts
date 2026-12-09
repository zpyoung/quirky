import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_MEASURE_YIELD_CODE_UNITS } from '../../shared/clipboard-text'

const { writeText } = vi.hoisted(() => ({ writeText: vi.fn() }))
vi.mock('electron', () => ({ clipboard: { writeText } }))

import { publishClipboardText } from './clipboard-text-publisher'

describe('publishClipboardText', () => {
  beforeEach(() => writeText.mockReset())

  it('keeps a newer copy after a large copy that yields during validation', async () => {
    vi.useFakeTimers()
    try {
      const large = 'x'.repeat(CLIPBOARD_TEXT_MEASURE_YIELD_CODE_UNITS * 2)
      const first = publishClipboardText(large)
      const second = publishClipboardText('newer')
      await vi.runAllTimersAsync()
      await Promise.all([first, second])
      expect(writeText.mock.calls.map(([text]) => text === large)).toEqual([true, false])
      expect(writeText.mock.calls[1]?.[0]).toBe('newer')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps writing after an earlier copy was rejected', async () => {
    writeText.mockRejectedValueOnce(new Error('denied'))
    const failed = publishClipboardText('first')
    const next = publishClipboardText('second')
    await expect(failed).rejects.toThrow('denied')
    await next
    expect(writeText).toHaveBeenLastCalledWith('second')
  })
})
