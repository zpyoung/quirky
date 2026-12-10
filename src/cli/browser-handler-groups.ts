import { QUIRKY_BROWSER_CLI_COMMAND_KEYS } from '../shared/quirky-browser-cli-commands'
import type { HandlerGroup } from './handler-group-manifest'

// Why split out: the browser command surface is a third of the CLI's groups and
// changes as a unit, so it keeps handler-group-manifest.ts readable at a glance.
export const BROWSER_HANDLER_GROUPS: readonly HandlerGroup[] = [
  {
    name: 'browser-identity',
    keys: QUIRKY_BROWSER_CLI_COMMAND_KEYS['browser-identity'],
    load: async () => (await import('./handlers/browser-identity.js')).BROWSER_IDENTITY_HANDLERS
  },
  {
    name: 'browser-extension',
    keys: ['extension list', 'extension reload'],
    load: async () => (await import('./handlers/browser-extension.js')).BROWSER_EXTENSION_HANDLERS
  },
  {
    name: 'browser-nav',
    keys: QUIRKY_BROWSER_CLI_COMMAND_KEYS['browser-nav'],
    load: async () => (await import('./handlers/browser-nav.js')).BROWSER_NAV_HANDLERS
  },
  {
    name: 'browser-interact',
    keys: QUIRKY_BROWSER_CLI_COMMAND_KEYS['browser-interact'],
    load: async () => (await import('./handlers/browser-interact.js')).BROWSER_INTERACT_HANDLERS
  },
  {
    name: 'browser-tab',
    keys: QUIRKY_BROWSER_CLI_COMMAND_KEYS['browser-tab'],
    load: async () => (await import('./handlers/browser-tab.js')).BROWSER_TAB_HANDLERS
  },
  {
    name: 'browser-profile',
    keys: QUIRKY_BROWSER_CLI_COMMAND_KEYS['browser-profile'],
    load: async () => (await import('./handlers/browser-profile.js')).BROWSER_PROFILE_HANDLERS
  },
  {
    name: 'browser-cookie',
    keys: QUIRKY_BROWSER_CLI_COMMAND_KEYS['browser-cookie'],
    load: async () => (await import('./handlers/browser-cookie.js')).BROWSER_COOKIE_HANDLERS
  },
  {
    name: 'browser-capture',
    keys: QUIRKY_BROWSER_CLI_COMMAND_KEYS['browser-capture'],
    load: async () => (await import('./handlers/browser-capture.js')).BROWSER_CAPTURE_HANDLERS
  },
  {
    name: 'browser-env',
    keys: QUIRKY_BROWSER_CLI_COMMAND_KEYS['browser-env'],
    load: async () => (await import('./handlers/browser-env.js')).BROWSER_ENV_HANDLERS
  },
  {
    name: 'browser-storage',
    keys: QUIRKY_BROWSER_CLI_COMMAND_KEYS['browser-storage'],
    load: async () => (await import('./handlers/browser-storage.js')).BROWSER_STORAGE_HANDLERS
  }
]
