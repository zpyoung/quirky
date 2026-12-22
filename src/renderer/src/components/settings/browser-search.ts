import type { SettingsSearchEntry } from './settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from './settings-search-keywords'
import { catalogEntry } from './settings-search-catalog'
import { getBrowserUserAgentSearchEntry } from './browser-user-agent-search'
import { getBrowserSitePermissionsSearchEntry } from './browser-site-permissions-search'
import { getBrowserMemorySaverSearchEntry } from './browser-memory-saver-search'
import { getBrowserProfileScopeSearchEntry } from './browser-profile-scope-search'
import {
  getBrowserLinkRoutingDescription,
  getLinkRoutingBackgroundSearchEntry,
  getLinkRoutingModifierDescription,
  getLinkRoutingModifierTitle
} from './browser-link-routing-copy'
import {
  getBrowserClientHostedRemoteDescription,
  getBrowserClientHostedRemoteTitle
} from './browser-client-hosted-remote-copy'
import {
  getBrowserSshWorkspaceRoutingDescription,
  getBrowserSshWorkspaceRoutingTitle
} from './browser-ssh-workspace-routing-copy'

export type BrowserShortcutPlatform = {
  isMac: boolean
}

function getDefaultBrowserShortcutPlatform(): BrowserShortcutPlatform {
  return {
    isMac: typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
  }
}

export function getTerminalLinkActionSearchKeywords(platform: BrowserShortcutPlatform): string[] {
  return [
    ...translateSearchKeyword('auto.components.settings.browser.search.2d2d995c58', 'browser'),
    ...translateSearchKeyword('auto.components.settings.browser.search.bea27bac4b', 'links'),
    ...translateSearchKeyword(
      'auto.components.settings.browser.search.terminalLinkActions.terminal',
      'terminal'
    ),
    ...translateSearchKeyword(
      'auto.components.settings.browser.search.terminalLinkActions.chat',
      'chat'
    ),
    ...translateSearchKeyword(
      'auto.components.settings.browser.search.terminalLinkActions.click',
      'click'
    ),
    ...translateSearchKeyword(
      'auto.components.settings.browser.search.terminalLinkActions.actions',
      'actions'
    ),
    ...translateSearchKeyword(
      'auto.components.settings.browser.search.terminalLinkActions.popover',
      'popover'
    ),
    ...translateSearchKeyword(
      'auto.components.settings.browser.search.terminalLinkActions.menu',
      'menu'
    ),
    ...translateSearchKeyword(
      'auto.components.settings.browser.search.terminalLinkActions.disable',
      'disable'
    ),
    'link click behavior',
    'open directly',
    'modifier-click only',
    'middle click',
    'mouse 3',
    platform.isMac ? 'cmd' : 'ctrl'
  ]
}

export function getBrowserPaneSearchEntries(
  platform: BrowserShortcutPlatform = getDefaultBrowserShortcutPlatform()
): SettingsSearchEntry[] {
  return [
    catalogEntry('auto.components.settings.browser.search.', {
      title: ['c3903322d2', 'Default Home Page'],
      description: [
        'a942905148',
        'URL opened when creating a new browser tab. Leave empty to open a blank tab.'
      ],
      keywords: {
        '2d2d995c58': 'browser',
        '291f480a5e': 'home',
        '0dbb1eaf4e': 'homepage',
        '5448f4097b': 'default',
        '4fda4fb066': 'url',
        '483a0eb5e0': 'new tab',
        '5164c47e31': 'blank',
        '4596a52cf7': 'landing'
      }
    }),
    catalogEntry('auto.components.settings.browser.search.', {
      title: ['5e755920c9', 'Default Search Engine'],
      description: [
        '0628d5943b',
        'Search engine used when typing non-URL text in the address bar.'
      ],
      keywords: {
        '2d2d995c58': 'browser',
        '16bd69cd82': 'search',
        '72b4b89970': 'engine',
        '8a489aab8d': 'google',
        '1f8153acfb': 'duckduckgo',
        ad40e75d13: 'bing',
        e1c2a57f07: 'kagi',
        '66dd641a47': 'session',
        '0732ebe6fb': 'private',
        '3538b3aaeb': 'token',
        '8b8ed06e4b': 'omnibox',
        '0bb34eacc9': 'query'
      }
    }),
    catalogEntry('auto.components.settings.browser.search.', {
      title: ['072b7f5c1f', 'Default Zoom'],
      description: ['c3d89ed4d0', 'Zoom level applied to newly opened browser tabs.'],
      keywords: {
        '2d2d995c58': 'browser',
        '4a98ed195f': 'zoom',
        '54f4ea55f7': 'scale',
        '5448f4097b': 'default',
        '726f2a8556': 'page zoom',
        '483a0eb5e0': 'new tab',
        '95944898e0': 'percentage'
      }
    }),
    catalogEntry('auto.components.settings.browser.search.', {
      title: ['5cb082b3e3', 'Link Routing'],
      description: getBrowserLinkRoutingDescription(platform),
      keywords: {
        '2d2d995c58': 'browser',
        '44d14df30d': 'preview',
        bea27bac4b: 'links',
        '82ba1c80ea': 'localhost',
        '72c58f7792': 'webview',
        '90425d313c': 'shift',
        '68d1db8929': 'markdown',
        '8dd4805991': 'file',
        a7a07d5415: 'editor'
      },
      extraKeywords: [platform.isMac ? 'cmd' : 'ctrl']
    }),
    catalogEntry('auto.components.settings.browser.search.linkRoutingModifier.', {
      title: getLinkRoutingModifierTitle(false),
      description: getLinkRoutingModifierDescription({
        openLinksInApp: false,
        isMac: platform.isMac
      }),
      keywords: {
        'auto.components.settings.browser.search.2d2d995c58': 'browser',
        'auto.components.settings.browser.search.bea27bac4b': 'links',
        'auto.components.settings.browser.search.90425d313c': 'shift',
        routing: 'routing',
        modifier: 'modifier',
        invert: 'invert',
        opposite: 'opposite'
      },
      extraKeywords: [
        // Why: the row renders live copy but this entry is built with openLinksInApp
        // false, so index the other title too or the row is unfindable by its own text.
        getLinkRoutingModifierTitle(true),
        platform.isMac ? 'cmd' : 'ctrl'
      ]
    }),
    {
      title: translate(
        'auto.components.settings.BrowserTerminalLinkActionsSetting.title',
        'Terminal URL clicks'
      ),
      description: translate(
        'auto.components.settings.BrowserTerminalLinkActionsSetting.descriptionV2',
        'Control clicks on detected URLs printed in terminal panes and chat transcripts.'
      ),
      keywords: getTerminalLinkActionSearchKeywords(platform)
    },
    catalogEntry('auto.components.settings.browser.search.', {
      title: ['19ea5607cf', 'Localhost Worktree Labels'],
      description: [
        '4e0fdf0a3f',
        'Open workspace ports as worktree-specific Quirky localhost URLs so browser tabs are easier to tell apart.'
      ],
      keywords: {
        '2d2d995c58': 'browser',
        '82ba1c80ea': 'localhost',
        '6f5199381e': 'ports',
        '8f036ea11f': 'worktree',
        c4e3bf3282: 'tabs',
        a8c55c9c91: 'favicon',
        '660c1dd007': 'labels'
      }
    }),
    catalogEntry('auto.components.settings.browser.search.', {
      title: ['96afedcb5c', 'Session & Cookies'],
      description: [
        '060ac1fcba',
        'Import cookies from Chrome, Edge, or other browsers to use existing logins inside Quirky.'
      ],
      keywords: {
        '8a489aab8d': 'google',
        'browser.googleCookieClear.signInKeyword': 'sign-in',
        '2d2d995c58': 'browser',
        '29193a51d5': 'cookies',
        '66dd641a47': 'session',
        '2e7f951773': 'import',
        'browser.dataImport.searchHistory': 'history',
        '3910a41f32': 'auth',
        '854ef6ce83': 'login',
        '75a0d435b7': 'chrome',
        '533a253deb': 'edge',
        '1c1e097985': 'arc',
        '7539f6336c': 'profile'
      }
    }),
    // Appended, not inserted: BrowserPane selects these entries by index.
    catalogEntry('auto.components.settings.browser.search.clientHostedRemote.', {
      title: getBrowserClientHostedRemoteTitle(),
      description: getBrowserClientHostedRemoteDescription(),
      keywords: {
        'auto.components.settings.browser.search.2d2d995c58': 'browser',
        remote: 'remote',
        client: 'client',
        host: 'host',
        desktop: 'desktop',
        'auto.components.settings.browser.search.72c58f7792': 'webview',
        placement: 'placement'
      }
    }),
    catalogEntry('auto.components.settings.browser.search.sshWorkspaceRouting.', {
      title: getBrowserSshWorkspaceRoutingTitle(),
      description: getBrowserSshWorkspaceRoutingDescription(),
      keywords: {
        'remoteHostBrowserControl.stoppedHosts': 'SSH hosts with browser control stopped',
        'auto.components.settings.browser.search.2d2d995c58': 'browser',
        ssh: 'ssh',
        proxy: 'proxy',
        tunnel: 'tunnel',
        routing: 'routing',
        network: 'network'
      }
    }),
    getBrowserUserAgentSearchEntry(),
    getLinkRoutingBackgroundSearchEntry(),
    getBrowserSitePermissionsSearchEntry(),
    getBrowserMemorySaverSearchEntry(),
    getBrowserProfileScopeSearchEntry()
  ]
}
