import { defineMethod } from '../core'
import { BrowserIdentitySet } from '../../../../shared/rpc-contract/browser-identity-params'
import {
  getBrowserIdentityModeStatus,
  isBrowserIdentityModeStoreInitialized,
  setBrowserIdentityMode
} from '../../../browser/browser-identity-mode-store'
import { BrowserError } from '../../../browser/browser-error'
import {
  runtimeBrowserEngineIdentity,
  type RuntimeBrowserIdentity
} from '../../runtime-browser-commands-factory'
import { getRuntimeBrowserPageRegistry } from '../../runtime-browser-page-registry'

const localIdentity: RuntimeBrowserIdentity = {
  get: async () => getBrowserIdentityModeStatus(),
  set: setBrowserIdentityMode
}

function hostIdentity(): RuntimeBrowserIdentity {
  if (isBrowserIdentityModeStoreInitialized()) {
    return localIdentity
  }
  const engine = runtimeBrowserEngineIdentity()
  if (!engine) {
    throw new BrowserError(
      'browser_identity_unavailable',
      "This host's browser has no identity setting."
    )
  }
  return engine
}

function clientHostedPagesNote(runtime: object): { clientHostedPagesNote?: string } {
  return getRuntimeBrowserPageRegistry(runtime).listPages().length
    ? {
        clientHostedPagesNote:
          'Pages shown on a paired desktop use that desktop’s browser identity, not this host’s.'
      }
    : {}
}

// Why separate from browser-core: these read and write this host's own process identity rather
// than driving a page, so they take no BrowserTarget and never reach the runtime browser commands.
export const BROWSER_IDENTITY_METHODS = [
  defineMethod({
    name: 'browser.identity.get',
    permission: 'workspace',
    params: null,
    handler: async (_params, { runtime }) => ({
      ...(await hostIdentity().get()),
      ...clientHostedPagesNote(runtime)
    })
  }),
  defineMethod({
    name: 'browser.identity.set',
    permission: 'workspace',
    params: BrowserIdentitySet,
    handler: async ({ mode, reset }, { runtime }) => {
      const result = await hostIdentity().set(mode, { reset })
      return result.ok ? { ...result, ...clientHostedPagesNote(runtime) } : result
    }
  })
] as const
