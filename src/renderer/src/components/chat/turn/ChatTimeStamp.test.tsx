// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  formatNativeChatStamp,
  interpolateNativeChatCopy
} from '../../../../../shared/native-chat-transcript-stamps'
import { ChatTimeStamp } from './ChatTimeStamp'

afterEach(() => {
  cleanup()
})

describe('ChatTimeStamp', () => {
  it("fills a new day's stamp with its date and time through the English catalog", () => {
    const at = Date.UTC(2026, 11, 11, 15, 42)
    const { container } = render(<ChatTimeStamp at={at} showDate />)
    const stamp = container.querySelector('[data-chat-row="stamp"] time')
    // the catalog's "{{date}} · {{time}}" filled by hand: i18next must give the same, not the braces
    const expected = formatNativeChatStamp(
      { at, showDate: true },
      { translate: interpolateNativeChatCopy }
    )
    expect(expected).not.toContain('{{')
    expect(stamp?.textContent).toBe(expected)
  })
})
