import { translate } from '@/i18n/i18n'

export function fileCountLabel(count: number): string {
  return count === 1
    ? translate('components.chat.cards.fileCountOne', '{{count}} file', { count })
    : translate('components.chat.cards.fileCountMany', '{{count}} files', { count })
}

export function commentCountLabel(count: number): string {
  return count === 1
    ? translate('components.chat.cards.commentCountOne', '{{count}} comment', { count })
    : translate('components.chat.cards.commentCountMany', '{{count}} comments', { count })
}
