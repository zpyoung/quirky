import { describe, expect, it } from 'vitest'
import { mobileNativeChatRowsEndingInView } from './mobile-native-chat-read-ends'

describe('mobileNativeChatRowsEndingInView', () => {
  it('counts a row once a later row shows below it', () => {
    expect(mobileNativeChatRowsEndingInView([4, 5, 6], false)).toEqual([4, 5])
  })

  it('counts the last row in view only when the list sits at its end', () => {
    expect(mobileNativeChatRowsEndingInView([8, 9], false)).toEqual([8])
    expect(mobileNativeChatRowsEndingInView([8, 9], true)).toEqual([8, 9])
  })

  it('never counts a tall row whose end is below the screen', () => {
    expect(mobileNativeChatRowsEndingInView([3], false)).toEqual([])
  })

  // a work-run member joined into the run above draws nothing, so the list never reports it
  it('counts a reply followed by a row that draws nothing', () => {
    expect(mobileNativeChatRowsEndingInView([4, 6], false)).toEqual([4])
  })

  it('counts a reply at the end of the list when only rows that draw nothing follow it', () => {
    expect(mobileNativeChatRowsEndingInView([7, 8], true)).toEqual([7, 8])
  })
})
