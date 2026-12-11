import { describe, expect, it } from 'vitest'
import { mobileNativeChatRowsEndingInView } from './mobile-native-chat-read-ends'

describe('mobileNativeChatRowsEndingInView', () => {
  it('counts a row once the next row shows below it', () => {
    expect(mobileNativeChatRowsEndingInView([4, 5, 6], 10, false)).toEqual([4, 5])
  })

  it('counts the last row only when the list sits at its end', () => {
    expect(mobileNativeChatRowsEndingInView([8, 9], 10, false)).toEqual([8])
    expect(mobileNativeChatRowsEndingInView([8, 9], 10, true)).toEqual([8, 9])
  })

  it('never counts a tall row whose end is below the screen', () => {
    expect(mobileNativeChatRowsEndingInView([3], 10, false)).toEqual([])
  })
})
