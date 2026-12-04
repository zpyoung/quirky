import { describe, expect, it } from 'vitest'
import { detectPeerMentionTrigger, parsePeerMentions } from './consult-peer-mention'

function tokens(text: string): string[] {
  return parsePeerMentions(text).mentions.map((mention) => mention.token)
}

describe('parsePeerMentions', () => {
  it('reads saved and ad hoc tokens with their spans', () => {
    const text = '@@neon and @@codex/gpt-6 is this retry loop bounded?'
    expect(parsePeerMentions(text)).toEqual({
      mentions: [
        { token: 'neon', from: 0, to: 6 },
        { token: 'codex/gpt-6', from: 11, to: 24 }
      ],
      body: 'and is this retry loop bounded?'
    })
  })

  it.each([
    ['@@neon, is it safe?', 'neon', 'is it safe?'],
    ['is it safe @@neon?', 'neon', 'is it safe ?'],
    ['@@codex/gpt-6.', 'codex/gpt-6', '.']
  ])('ends a token at trailing punctuation: %s', (text, token, body) => {
    expect(parsePeerMentions(text)).toMatchObject({ mentions: [{ token }], body })
  })

  it('matches only at the start of the text or after whitespace', () => {
    expect(tokens('hi\n@@sol look\t@@neon')).toEqual(['sol', 'neon'])
    expect(tokens('mail me@@neon or x@@sol')).toEqual([])
  })

  it('rejects tokens that are not peer names', () => {
    expect(tokens('@@Neon @@-x @@codex/ @@neon@@sol')).toEqual([])
  })

  it('never reads a mention inside fenced code, closed or not', () => {
    const text = '@@neon see\n```\n@@sol inside\n```\nafter @@fable\n```ts\n@@open'
    expect(tokens(text)).toEqual(['neon', 'fable'])
  })

  it('never matches a unified diff hunk header', () => {
    const diff = '@@ -12,4 +12,6 @@ function swap()\n-old\n+new'
    expect(parsePeerMentions(diff)).toEqual({ mentions: [], body: diff })
  })
})

describe('detectPeerMentionTrigger', () => {
  it('returns the query being typed after @@', () => {
    expect(detectPeerMentionTrigger('@@s', 3)).toEqual({ query: 's', from: 0, to: 3 })
    expect(detectPeerMentionTrigger('ask @@codex/gp', 14)).toEqual({
      query: 'codex/gp',
      from: 4,
      to: 14
    })
    expect(detectPeerMentionTrigger('hi @@', 5)).toEqual({ query: '', from: 3, to: 5 })
  })

  it('takes precedence over the single-@ file trigger and leaves a lone @ alone', () => {
    expect(detectPeerMentionTrigger('@@src', 5)).toEqual({ query: 'src', from: 0, to: 5 })
    expect(detectPeerMentionTrigger('@src', 4)).toBeNull()
  })

  it('needs the start of the text or whitespace before @@', () => {
    expect(detectPeerMentionTrigger('x@@neo', 6)).toBeNull()
  })

  it('does not trigger inside fenced code or on a diff hunk header', () => {
    expect(detectPeerMentionTrigger('```\n@@ne', 8)).toBeNull()
    expect(detectPeerMentionTrigger('@@ -12,4', 8)).toBeNull()
    expect(detectPeerMentionTrigger('@@ -12,4 +12,6 @@', 17)).toBeNull()
    expect(detectPeerMentionTrigger('see\n@@ -1 +1 @@', 15)).toBeNull()
  })

  it('still opens after a hunk header once the owner starts a new mention', () => {
    expect(detectPeerMentionTrigger('@@ -12,4 +12,6 @@ ask @@', 24)).toEqual({
      query: '',
      from: 22,
      to: 24
    })
  })

  it('reads only the text before the caret', () => {
    expect(detectPeerMentionTrigger('@@neon more', 4)).toEqual({ query: 'ne', from: 0, to: 4 })
    expect(detectPeerMentionTrigger('@@neon more', 11)).toBeNull()
  })
})
