import { describe, expect, it } from 'vitest'
import { peerUsageText } from './mobile-native-chat-peer-card-text'

describe("a peer's usage on its card", () => {
  it('says when the cost is only an estimate', () => {
    const usage = { inputTokens: 3_000, outputTokens: 100, costUsd: 0.12 }
    expect(peerUsageText({ ...usage, costQuality: 'estimated' })).toBe('3.1k tokens · $0.12 est.')
    expect(peerUsageText(usage)).toBe('3.1k tokens · $0.12')
  })
})
