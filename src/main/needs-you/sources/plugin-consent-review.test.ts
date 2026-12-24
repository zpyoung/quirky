import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseHoldKey, PLUGIN_CONSENT_SOURCE_KIND } from '../../../shared/avatar/avatar-hold-keys'
import { countNeedsYou } from '../../../shared/needs-you/needs-you-types'
import { pluginManifestSchema } from '../../../shared/plugins/plugin-manifest'
import { normalizePluginConsents } from '../../../shared/plugins/plugin-consent-state'
import type { ValidDiscoveredPlugin } from '../../plugins/plugin-discovery'
import { PluginOwnerApprovalBroker } from '../../plugins/plugin-owner-approvals'
import { isCancellable } from '../needs-you-actions'
import { setNeedsYouLedger } from '../needs-you-ledger'
import {
  followPluginApprovalOwners,
  followPluginConsentReviews,
  type PluginApprovalOwners
} from './plugin-approval'
import { sourceTestLedger } from './source-test-ledger.test-fixture'

function plugin(id: string): ValidDiscoveredPlugin {
  return {
    pluginKey: `quirky.${id}`,
    rootDir: `/plugins/${id}`,
    manifest: pluginManifestSchema.parse({
      manifestVersion: 1,
      pluginApi: 2,
      id,
      publisher: 'quirky',
      name: id === 'workstreams' ? 'Workstreams' : 'Pipelines',
      version: '1.0.0',
      engines: { quirky: '>=1.0.0' },
      capabilities: [{ kind: 'projects:read' }],
      requires: { projects: 1 },
      contributes: {}
    }),
    consentFingerprint: 'updated-access',
    contentHash: null,
    isDev: false
  }
}

const disposers: (() => void)[] = []
afterEach(() => {
  for (const dispose of disposers.splice(0)) {
    dispose()
  }
  setNeedsYouLedger(null)
})

function host() {
  const { ledger, dispose } = sourceTestLedger()
  disposers.push(dispose)
  setNeedsYouLedger(ledger)
  const plugins = [plugin('workstreams'), plugin('pipelines')]
  const consents: Record<string, string> = {
    'quirky.workstreams': 'previous-access',
    'quirky.pipelines': 'previous-access'
  }
  const disabled: string[] = []
  let enabled = true
  const listeners = new Set<() => void>()
  const owners: PluginApprovalOwners = {
    getDiscovered: () => plugins,
    findValidPlugin: (key) => plugins.find((entry) => entry.pluginKey === key) ?? null,
    onChanged: (listener) => {
      const changed = () => listener({ contentPacksChanged: true })
      listeners.add(changed)
      return () => listeners.delete(changed)
    },
    options: {
      isPluginSystemEnabled: () => enabled,
      getDisabledPlugins: () => disabled,
      getPluginConsents: () => normalizePluginConsents(consents)
    }
  }
  const runtime = { dispatchMobileNotification: vi.fn() }
  const changed = () => listeners.forEach((listener) => listener())
  const follow = () => {
    const stop = followPluginConsentReviews(runtime, owners)
    disposers.push(stop)
    return stop
  }
  return {
    ledger,
    plugins,
    consents,
    disabled,
    owners,
    runtime,
    changed,
    follow,
    turnOff: () => {
      enabled = false
      changed()
    }
  }
}

describe('updated plugin consent in Needs you', () => {
  it('counts paused plugins without running them and keeps their review through refresh and restart', () => {
    const { ledger, runtime, owners, changed, follow } = host()
    const broker = new PluginOwnerApprovalBroker()
    disposers.push(followPluginApprovalOwners(broker, owners))
    const stop = follow()
    const before = ledger.snapshot()

    expect(countNeedsYou(before)).toBe(2)
    expect(before).toMatchObject([
      {
        source: { kind: PLUGIN_CONSENT_SOURCE_KIND, id: 'quirky.workstreams' },
        title: 'Workstreams is paused until you review its update',
        answerShape: 'none',
        floor: 'approval',
        counted: true
      },
      { source: { id: 'quirky.pipelines' }, answerShape: 'none', counted: true }
    ])
    for (const item of before) {
      expect(parseHoldKey(item.holdKey)?.kind).toBe('plugin-approval')
      expect(isCancellable(item)).toBe(false)
    }
    expect(runtime.dispatchMobileNotification).toHaveBeenCalledTimes(2)

    changed()
    stop()
    follow()
    changed()

    expect(ledger.snapshot().map((item) => item.id)).toEqual(before.map((item) => item.id))
    expect(runtime.dispatchMobileNotification).toHaveBeenCalledTimes(2)
  })

  it('leaves notification delivery to the hold when a review is held for the avatar', () => {
    const { ledger, runtime, changed, follow } = host()
    const record = ledger.record.bind(ledger)
    vi.spyOn(ledger, 'record').mockImplementation((input) => {
      record(input)
      return 'held'
    })

    follow()
    changed()

    expect(ledger.snapshot()).toHaveLength(2)
    expect(runtime.dispatchMobileNotification).not.toHaveBeenCalled()
  })

  it('does not nag for a first install, an explicit disable, or a disabled plugin system', () => {
    const { ledger, consents, disabled, follow, turnOff, runtime } = host()
    delete consents['quirky.workstreams']
    disabled.push('quirky.pipelines')
    follow()
    expect(ledger.snapshot()).toEqual([])
    expect(runtime.dispatchMobileNotification).not.toHaveBeenCalled()

    disabled.length = 0
    turnOff()
    expect(ledger.snapshot()).toEqual([])
  })

  it('ends reviews after approval, disable, removal, or turning off the system', () => {
    const { ledger, plugins, consents, disabled, changed, follow, turnOff } = host()
    follow()
    consents['quirky.workstreams'] = 'updated-access'
    changed()
    expect(ledger.snapshot().map((item) => item.source.id)).toEqual(['quirky.pipelines'])
    disabled.push('quirky.pipelines')
    changed()
    expect(ledger.snapshot()).toEqual([])

    disabled.length = 0
    changed()
    expect(countNeedsYou(ledger.snapshot())).toBe(1)
    plugins.pop()
    changed()
    expect(ledger.snapshot()).toEqual([])

    consents['quirky.workstreams'] = 'previous-access'
    changed()
    expect(countNeedsYou(ledger.snapshot())).toBe(1)
    turnOff()
    expect(ledger.snapshot()).toEqual([])
  })

  it('replaces a stale review with the next update and uses the qualified grant identity', () => {
    const { ledger, plugins, consents, changed, follow, runtime } = host()
    const workstreams = plugins[0]!
    workstreams.grantKey = `dev.${'a'.repeat(64)}`
    consents[workstreams.grantKey] = 'updated-access'
    follow()
    expect(ledger.snapshot().map((item) => item.source.id)).toEqual(['quirky.pipelines'])
    const previous = ledger.snapshot()[0]!

    plugins[1]!.consentFingerprint = 'another-update'
    changed()

    expect(ledger.snapshot()).toHaveLength(1)
    expect(ledger.snapshot()[0]?.holdKey).not.toBe(previous.holdKey)
    expect(ledger.get(previous.id)?.state).toBe('resolved')
    expect(runtime.dispatchMobileNotification).toHaveBeenCalledTimes(2)
  })
})
