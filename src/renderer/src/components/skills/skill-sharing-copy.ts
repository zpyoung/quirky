import { getIntlLocale, translate } from '@/i18n/i18n'
import type { SkillProvider } from '../../../../shared/skills'

function engineWords(provider: SkillProvider): string {
  switch (provider) {
    case 'claude':
      return translate('auto.components.skills.sharing.claudeChats', 'Claude chats')
    case 'codex':
      return translate('auto.components.skills.sharing.codexChats', 'Codex chats')
    case 'agent-skills':
      return translate(
        'auto.components.skills.sharing.agentSkillsEngines',
        'engines that read this folder'
      )
  }
}

/** What the page says when sharing starts: the change waits for the chats' engines to start again. */
export function skillSharingHint(): string {
  return translate(
    'auto.components.skills.sharing.hint',
    'Applies to native chats on their next start.'
  )
}

/**
 * What an unshared skill still reaches: the engines that load it from their own folders keep
 * doing so, because Quirky never writes to those folders.
 */
export function unsharedSkillHint(providers: readonly SkillProvider[]): string {
  if (providers.length === 0) {
    return translate(
      'auto.components.skills.sharing.offNoEngines',
      'Native chats stop getting it on their next start.'
    )
  }
  const engines = new Intl.ListFormat(getIntlLocale(), {
    style: 'long',
    type: 'conjunction'
  }).format(providers.map(engineWords))
  return translate(
    'auto.components.skills.sharing.offKept',
    'Still loads in {{engines}}. Other engines stop getting it on their next start.',
    { engines }
  )
}
