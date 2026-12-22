import { translate } from '@/i18n/i18n'
import type { PluginChatViewUnavailableReason } from '../../../shared/plugins/plugin-chat-view'

export type PluginChatViewReason =
  | PluginChatViewUnavailableReason
  | 'crashed'
  | 'load-error'
  | 'removed'
  | 'recovery'

/** What went wrong with a view whose chats then use the built-in one. */
function cause(
  reason: Exclude<PluginChatViewReason, 'crashed' | 'froze' | 'crashed-window' | 'recovery'>,
  plugin: string | null
): string {
  const name = plugin ?? ''
  switch (reason) {
    case 'removed':
      return plugin === null
        ? translate(
            'components.chatPlugin.pluginView.chosenViewRemoved',
            'The chosen view is no longer installed'
          )
        : translate(
            'components.chatPlugin.pluginView.removed',
            '{{name}}’s view is no longer installed',
            { name }
          )
    case 'unchecked':
      return plugin === null
        ? translate(
            'components.chatPlugin.pluginView.viewsUnchecked',
            'Chat views couldn’t be checked'
          )
        : translate(
            'components.chatPlugin.pluginView.unchecked',
            '{{name}}’s view couldn’t be checked',
            { name }
          )
    case 'load-error':
      return translate(
        'components.chatPlugin.pluginView.loadError',
        '{{name}}’s view couldn’t load',
        {
          name
        }
      )
    case 'contract-unsupported':
      return translate(
        'components.chatPlugin.pluginView.needsNewerQuirky',
        '{{name}}’s view needs a newer Quirky',
        { name }
      )
    case 'bundled-react':
      return translate(
        'components.chatPlugin.pluginView.bundledReact',
        '{{name}}’s view bundles its own copy of React',
        { name }
      )
    case 'files-missing':
      return translate(
        'components.chatPlugin.pluginView.filesMissing',
        '{{name}}’s view is missing files',
        { name }
      )
    case 'pending':
      return translate(
        'components.chatPlugin.pluginView.notAllowed',
        '{{name}}’s view isn’t allowed yet',
        { name }
      )
    case 'declined':
      return translate(
        'components.chatPlugin.pluginView.declined',
        'You didn’t allow {{name}}’s view',
        { name }
      )
    case 'changed':
      return translate(
        'components.chatPlugin.pluginView.changed',
        '{{name}}’s view changed since you allowed it',
        { name }
      )
    case 'plugin-off':
      return translate('components.chatPlugin.pluginView.pluginOff', 'The {{name}} plugin is off', {
        name
      })
  }
}

/** Why a plugin's chat view isn't drawn, naming the plugin when it is known, as one chat or as the
 *  settings for all of an agent's chats say it. */
export function pluginChatViewReasonText(
  reason: PluginChatViewReason,
  plugin: string | null,
  about: 'this-chat' | 'these-chats'
): string {
  const name = plugin ?? ''
  switch (reason) {
    case 'recovery':
      return translate(
        'components.chatPlugin.pluginView.recovery',
        'Quirky is in plugin recovery mode, so chats use the built-in view.'
      )
    case 'crashed':
      return translate(
        'components.chatPlugin.pluginView.crashed',
        '{{name}}’s chat view stopped working, so this chat moved to the built-in view. Nothing was lost.',
        { name }
      )
    case 'froze':
      return translate(
        'components.chatPlugin.pluginView.froze',
        'The window froze while {{name}}’s chat view was open, so Quirky turned that view off.',
        { name }
      )
    case 'crashed-window':
      return translate(
        'components.chatPlugin.pluginView.crashedWindow',
        'The window stopped while {{name}}’s chat view was open, so Quirky turned that view off.',
        { name }
      )
    case 'load-error':
    case 'contract-unsupported':
    case 'bundled-react':
    case 'files-missing':
    case 'pending':
    case 'declined':
    case 'changed':
    case 'plugin-off':
    case 'removed':
    case 'unchecked':
      return about === 'this-chat'
        ? translate(
            'components.chatPlugin.pluginView.thisChatBuiltIn',
            '{{cause}}, so this chat uses the built-in view.',
            { cause: cause(reason, plugin) }
          )
        : translate(
            'components.chatPlugin.pluginView.theseChatsBuiltIn',
            '{{cause}}, so these chats use the built-in view.',
            { cause: cause(reason, plugin) }
          )
  }
}
