import { createElement, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { isPluginUiLanguage } from '../../../shared/ui-language'
import { useAppStore } from '@/store'
import { usePluginLanguagePackStore } from '@/store/plugin-language-packs'
import { translate } from '@/i18n/i18n'
import { resolveUiLocale } from '@/i18n/supported-languages'
import { FULL_DISK_ACCESS_SETTINGS_TARGET_ID } from '@/lib/settings-navigation-types'
import { FullDiskAccessPromptIllustration } from '@/components/feature-wall/FullDiskAccessPromptIllustration'
import {
  dismissMacosTccPromptNotice,
  subscribeToMacosTccPromptNotice
} from './macos-tcc-prompt-notice-subscription'

/**
 * Shows the Full Disk Access hint after macOS raises a consent dialog naming
 * Quirky (#9756). Users who never see one never see this.
 */
export function useMacosTccPromptNotice(): void {
  const openSettingsPage = useAppStore((s) => s.openSettingsPage)
  const openSettingsTarget = useAppStore((s) => s.openSettingsTarget)
  const uiLanguage = useAppStore((s) => s.settings?.uiLanguage ?? null)
  const pluginLanguagePacks = usePluginLanguagePackStore((s) => s.entries)
  const pluginLanguagePacksLoaded = usePluginLanguagePackStore((s) => s.loaded)
  const { i18n } = useTranslation()
  const selectedPluginLanguage = pluginLanguagePacks.find((pack) => pack.id === uiLanguage)
  const targetLocale =
    uiLanguage === null || (isPluginUiLanguage(uiLanguage) && !pluginLanguagePacksLoaded)
      ? null
      : (selectedPluginLanguage?.resourceLanguage ??
        (isPluginUiLanguage(uiLanguage) ? 'en' : resolveUiLocale(uiLanguage)))
  const localeReady =
    targetLocale !== null &&
    i18n.language === targetLocale &&
    i18n.hasResourceBundle(targetLocale, 'translation')

  useEffect(() => {
    if (!localeReady) {
      return
    }
    return subscribeToMacosTccPromptNotice(
      window.api?.macosTccPrompts,
      ({ promptCount }, acknowledge) => {
        toast.warning(
          promptCount === 1
            ? translate(
                'auto.hooks.useMacosTccPromptNotice.titleOne',
                'macOS showed a file access prompt'
              )
            : translate(
                'auto.hooks.useMacosTccPromptNotice.titleMany',
                'macOS showed {{count}} file access prompts',
                { count: promptCount }
              ),
          {
            icon: createElement(FullDiskAccessPromptIllustration, { count: promptCount }),
            classNames: {
              toast: 'flex-wrap!',
              icon: 'size-auto!',
              content: 'min-w-0 flex-1 basis-2/3',
              actionButton: 'h-auto! min-h-6 bg-primary! text-primary-foreground!',
              cancelButton: 'h-auto! min-h-6'
            },
            closeButton: true,
            description: translate(
              'auto.hooks.useMacosTccPromptNotice.description',
              'Full Disk Access reduces prompts when Quirky or its tools open protected files.'
            ),
            duration: Infinity,
            onDismiss: acknowledge,
            action: {
              label: translate(
                'auto.hooks.useMacosTccPromptNotice.openSettings',
                'Turn on Full Disk Access'
              ),
              onClick: () => {
                acknowledge()
                openSettingsPage()
                openSettingsTarget({
                  pane: 'developer-permissions',
                  repoId: null,
                  sectionId: FULL_DISK_ACCESS_SETTINGS_TARGET_ID
                })
              }
            },
            cancel: {
              label: translate('auto.hooks.useMacosTccPromptNotice.dismiss', "Don't show again"),
              onClick: () => {
                void dismissMacosTccPromptNotice(window.api?.macosTccPrompts)
              }
            }
          }
        )
      }
    )
  }, [localeReady, openSettingsPage, openSettingsTarget])
}
