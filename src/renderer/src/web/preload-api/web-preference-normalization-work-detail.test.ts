import { describe, expect, it } from 'vitest'
import {
  runtimeWorkDetail,
  runtimeWorkDetailUpdate,
  withRuntimeWorkDetail
} from './web-preference-normalization'

describe('Work detail on a paired host', () => {
  it('treats a host without the key as one that does not store it', () => {
    expect(runtimeWorkDetail({ nativeChatAutoName: true })).toBeNull()
    expect(runtimeWorkDetail({})).toBeNull()
  })

  it('never sends the patch to a host that has not confirmed it stores the setting', () => {
    expect(
      runtimeWorkDetailUpdate({ nativeChatAppearance: { workDetail: 'detailed' } }, null)
    ).toEqual({})
  })

  it('sends only a change to the value the host holds', () => {
    expect(
      runtimeWorkDetailUpdate({ nativeChatAppearance: { workDetail: 'detailed' } }, 'compact')
    ).toEqual({ nativeChatWorkDetail: 'detailed' })
    expect(runtimeWorkDetailUpdate({ nativeChatAppearance: { fontSize: 16 } }, 'compact')).toEqual(
      {}
    )
    expect(runtimeWorkDetailUpdate({ compactWorktreeCards: true }, 'detailed')).toEqual({})
  })

  it('adopts the host choice without touching local display keys', () => {
    expect(withRuntimeWorkDetail({ fontSize: 16 }, 'detailed')).toEqual({
      fontSize: 16,
      workDetail: 'detailed'
    })
    expect(withRuntimeWorkDetail({ workDetail: 'detailed' }, 'compact')).toBeUndefined()
  })
})
