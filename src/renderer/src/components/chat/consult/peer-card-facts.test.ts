import { afterEach, describe, expect, it } from 'vitest'
import { i18n } from '@/i18n/i18n'
import { peerFailureText } from './peer-card-facts'

const NO_REPLY = {
  reason: 'no-reply',
  detail: 'The peer finished without an answer.',
  resetsAt: null
} as const

afterEach(async () => {
  await i18n.changeLanguage('en')
})

describe('the peer card words for a peer that ended without an answer', () => {
  it.each([
    ['en', 'No reply'],
    ['es', 'Sin respuesta'],
    ['fr', 'Aucune réponse'],
    ['ja', '返信なし'],
    ['ko', '답변 없음'],
    ['zh', '没有回复']
  ])('reads %s as %s', async (language, text) => {
    await i18n.changeLanguage(language)

    expect(peerFailureText(NO_REPLY)).toBe(text)
  })
})
