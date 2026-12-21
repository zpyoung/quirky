import {
  bootSelects,
  createBootState,
  entryOfLocation,
  planBoot,
  rootSources,
  rootsAreRelevant,
  rootsMatchBoot,
  whenFirstCommit
} from './boot-runtime.js'
import {
  createModuleRegistry,
  factoryDefinition,
  isFactory,
  moduleFailure,
  sameArtifact
} from './module-registry.js'
import { createRefreshTransactions } from './refresh-transaction.js'
import { createRevisionQueue, waitFor } from './revision-queue.js'
import { registerState, stageState } from './state-runtime.js'
import { createStableValues } from './stable-runtime.js'
import { activateModuleStyles, stageStyles } from './style-runtime.js'

const installed = { revision: 0, modules: [], chatOverride: false }
const artifactOrigin = 'quirky-local-module://artifact/'
const artifactUrlPattern = /quirky-local-module:\/\/artifact\/[a-z0-9._/-]+/gi
const deliveryTimeout = 15_000
const bootCommitTimeout = 15_000
const bootStyleTimeout = 10_000
const listenerCensus = 'src/renderer/src/store/store-listener-census.ts'

function validateArtifact(url, id) {
  if (
    !url.startsWith(artifactOrigin) ||
    !/^[a-z0-9._-]+(?:\/[a-z0-9._-]+)+$/i.test(url.slice(artifactOrigin.length)) ||
    url
      .slice(artifactOrigin.length)
      .split('/')
      .some((segment) => segment === '.' || segment === '..')
  ) {
    throw moduleFailure(id, `Invalid local module artifact URL for ${id}`)
  }
}

function explain(error) {
  const message = typeof error === 'string' ? error : error?.message
  if (typeof message === 'string' && message) {
    return message.slice(0, 8192).replace(artifactUrlPattern, '[local module artifact]')
  }
  return 'Local module update failed'
}

function uniqueBinding(sources) {
  let first
  for (const source of sources) {
    if (first && source.bindingId !== first.bindingId) {
      return
    }
    first ??= source
  }
  return first?.id
}

function artifactUrls(text) {
  return typeof text === 'string' ? (text.match(artifactUrlPattern) ?? []) : []
}

function firstArtifactFrame(error) {
  const stack = error?.stack
  return artifactUrls(
    typeof stack === 'string' ? stack.slice(stack.indexOf('\n') + 1) : undefined
  )[0]
}

function changedSources(next, previous) {
  const changed = []
  for (const [id, source] of next) {
    if (!source.pseudo && !sameArtifact(source, previous.get(id))) {
      changed.push(source)
    }
  }
  for (const [id, source] of previous) {
    if (!next.has(id)) {
      changed.push(source)
    }
  }
  return changed
}

export function startLocalModules(refresh) {
  const host = window
  const document = host.document
  const api = host.api?.localModules
  const refreshTransactions = createRefreshTransactions(refresh, host)
  const registry = createModuleRegistry(importLazy)
  const scripts = new WeakMap()
  const pendingUrls = new Map()
  const demanded = new Set()
  const passedGates = new WeakMap()
  const deferrals = new Map()
  const failedRevisions = new Set()
  const queue = createRevisionQueue(reconcile)
  const initial = Promise.withResolvers()
  const boot = {
    entry: entryOfLocation(host.location),
    options: Promise.withResolvers(),
    decision: Promise.withResolvers(),
    settled: false
  }
  let current = { snapshot: installed, overlay: new Map(), definitions: new Map(), urls: new Map() }
  let gate
  let capabilityVersion = 0
  let nativeVersion = 0
  let offeredIds = new Set()
  let presentedGate
  let committing
  let acknowledgedRevision
  let bootState
  let bootRevision
  let bootPlanId
  let offered = false
  let updates = 0
  let closed = false

  refresh.injectIntoGlobalHook(host)
  refreshTransactions.observeRoots()

  function define(id, imports, factory, exports, reexports, locals) {
    const delivery = scripts.get(document.currentScript)
    if (!delivery) {
      return
    }
    if (id !== delivery.id || delivery.definition || typeof factory !== 'function') {
      delivery.error = moduleFailure(delivery.id, `Invalid factory registration for ${delivery.id}`)
      return
    }
    delivery.definition = factoryDefinition(imports, factory, exports, reexports, locals)
  }

  function loadDefinition(source, signal) {
    signal.throwIfAborted()
    const script = document.createElement('script')
    script.crossOrigin = 'anonymous'
    script.referrerPolicy = 'no-referrer'
    script.dataset.labPatch = source.id
    const delivery = { id: source.id }
    scripts.set(script, delivery)
    pendingUrls.set(source.url, delivery)

    return new Promise((resolve, reject) => {
      function finish(error) {
        clearTimeout(timeout)
        signal.removeEventListener('abort', abort)
        scripts.delete(script)
        pendingUrls.delete(source.url)
        script.onload = null
        script.onerror = null
        script.remove()
        if (error) {
          reject(error)
        } else {
          resolve(delivery.definition)
        }
      }
      function abort() {
        finish(signal.reason)
      }
      function unavailable(code) {
        finish(
          Object.assign(
            moduleFailure(
              source.id,
              `Failed to load local module artifact for ${source.id} (${code})`
            ),
            { delivery: true }
          )
        )
      }
      const timeout = setTimeout(() => unavailable('artifact-timeout'), deliveryTimeout)
      signal.addEventListener('abort', abort, { once: true })
      script.onload = () =>
        finish(
          delivery.error ??
            (delivery.definition
              ? undefined
              : moduleFailure(source.id, `Artifact did not register ${source.id}`))
        )
      script.onerror = () => unavailable('artifact-load-failed')
      script.src = source.url
      document.head.append(script)
    })
  }

  function report(revision, error, failedId, flags) {
    if (closed) {
      return
    }
    const message = explain(error)
    if (bootState && !flags?.deferred) {
      console.error('[local modules] Cannot apply revision', revision, failedId, message)
    }
    api?.acknowledge({
      revision,
      error: message,
      ...(failedId === undefined ? {} : { failedId }),
      ...flags
    })
  }

  function renderFailure(error, detail, uncaught) {
    const { snapshot, urls } = current
    if (failedRevisions.has(snapshot.revision) || (!urls.size && !snapshot.chatOverride)) {
      return
    }
    const frame = firstArtifactFrame(error)
    if (frame && !urls.has(frame)) {
      return
    }
    const hints = artifactUrls(detail)
    const sources = frame ? [urls.get(frame)] : hints.map((url) => urls.get(url)).filter(Boolean)
    if (!sources.length && (hints.length || !uncaught)) {
      return
    }
    const failedId = uniqueBinding(sources.length ? sources : (committing?.changes ?? []))
    failedRevisions.add(snapshot.revision)
    report(snapshot.revision, error, failedId)
  }

  function browserError(event) {
    const pending = pendingUrls.get(event.filename)
    if (pending) {
      pending.error = moduleFailure(
        pending.id,
        `Artifact error in ${pending.id}: ${explain(event.error ?? event.message)}`
      )
      return
    }
    renderFailure(event.error ?? event.message, event.filename, Boolean(committing))
  }

  function index(snapshot) {
    const overlay = new Map()
    for (const source of snapshot.modules) {
      validateArtifact(source.url, source.id)
      if (source.styleUrl) {
        validateArtifact(source.styleUrl, source.id)
      }
      if (source.kind === 'root') {
        // a root only ever applies at a boot, so a window keeps just the ones it booted with
        const booted = bootState?.roots.get(source.id)
        if (booted && sameArtifact(source, booted)) {
          overlay.set(source.id, bootState.tag(source))
        }
      } else {
        overlay.set(source.id, bootState ? bootState.tag(source) : source)
      }
    }
    bootState?.fill(overlay)
    return overlay
  }

  function receive(snapshot) {
    if (queue.offer(snapshot)) {
      offered = true
      offeredIds = new Set(
        snapshot.modules.filter(({ kind }) => kind !== 'root').map(({ id }) => id)
      )
      initial.resolve()
      for (const revisions of [failedRevisions, deferrals]) {
        for (const revision of revisions.keys()) {
          if (revision !== current.snapshot.revision) {
            revisions.delete(revision)
          }
        }
      }
    }
  }

  async function fetchLatest(signal) {
    if (api) {
      const response = api.snapshot()
      receive(await (signal ? waitFor(response, signal) : response))
    }
  }

  async function gateError(snapshot, signal) {
    const version = capabilityVersion
    if (passedGates.get(snapshot) === version) {
      return
    }
    let required
    for (const source of snapshot.modules) {
      for (const capability of source.requires ?? []) {
        required ??= new Set()
        required.add(capability)
      }
    }
    if (!required && !snapshot.chatOverride) {
      return
    }
    if (!gate) {
      return 'waiting'
    }
    try {
      await waitFor(gate(required ? [...required] : [], snapshot.chatOverride), signal)
      signal.throwIfAborted()
      passedGates.set(snapshot, version)
    } catch (error) {
      signal.throwIfAborted()
      return error instanceof Error ? error : new Error(explain(error))
    }
  }

  async function transact(snapshot, signal) {
    const previous = current
    const sameSnapshot = previous.snapshot === snapshot
    const overlay = sameSnapshot ? previous.overlay : index(snapshot)
    const changes = sameSnapshot ? [] : changedSources(overlay, previous.overlay)
    const definitions = new Map()
    for (const [id, cached] of previous.definitions) {
      if (overlay.get(id)?.url === cached.url) {
        definitions.set(id, cached)
      }
    }
    for (const [id, source] of overlay) {
      if (source.pseudo && !definitions.has(id)) {
        definitions.set(id, { url: source.url, definition: registry.bootDefinition(id) })
      }
    }
    const resolved = new Map()
    for (const [id, cached] of definitions) {
      resolved.set(id, cached.definition)
    }
    const approvedRemounts = new Set(snapshot.remount)
    let plan
    let styles
    let remount
    const states = []
    try {
      if (!sameSnapshot) {
        styles = await stageStyles(snapshot, previous.snapshot, signal)
      }
      for (;;) {
        signal.throwIfAborted()
        plan = registry.plan(overlay, resolved, demanded)
        if (!plan.pending.size && !plan.native.size) {
          break
        }
        if (plan.native.size) {
          await waitFor(
            Promise.all(
              [...plan.native].map(async ([id, importer]) => {
                try {
                  bootState?.checkNative(id, importer)
                  await registry.loadNative(id)
                } catch (error) {
                  throw moduleFailure(
                    importer,
                    `Failed to load installed dependency ${id} for ${importer}: ${explain(error)}`,
                    error
                  )
                }
              })
            ),
            signal
          )
        }
        if (plan.pending.size) {
          const batch = new AbortController()
          const deliverySignal = AbortSignal.any([signal, batch.signal])
          try {
            await Promise.all(
              [...plan.pending].map(async ([id, source]) => {
                const definition = await loadDefinition(source, deliverySignal)
                resolved.set(id, definition)
                definitions.set(id, { url: source.url, definition })
              })
            )
          } finally {
            batch.abort()
          }
        }
      }
      signal.throwIfAborted()
      if (!plan.work.size && sameSnapshot) {
        if (snapshot.chatOverride && presentedGate !== capabilityVersion) {
          presentedGate = capabilityVersion
          notifyChat()
        }
        return
      }

      const react = refreshTransactions.begin(plan.work.keys())
      const statePlans = []
      const staged = registry.stage(plan, react.capture, (slots) => {
        for (const [id, slot] of slots) {
          if (slot && isFactory(slot.item.kind)) {
            react.validate(
              id,
              slot.item.kind,
              !slot.causes.size,
              slot.module.exports,
              slot.definition,
              approvedRemounts.has(id)
            )
          }
          if (slot?.item.kind === 'stateful') {
            statePlans.push({
              id,
              previous: slot.previous,
              next: slot.causes.size ? slot.module.exports : undefined
            })
          }
        }
      })
      for (const { id, previous, next } of statePlans) {
        try {
          states.push(stageState(id, previous, next, staged.withStaged))
        } catch (error) {
          throw moduleFailure(id, `Could not stage ${id}: ${explain(error)}`, error)
        }
      }
      // After this point, a render failure needs a compensating revision, not a discarded stage.
      signal.throwIfAborted()
      remount = react.measureRemount()
      committing = { changes }
      staged.commit()
      const urls = sameSnapshot
        ? previous.urls
        : new Map(
            snapshot.modules
              .filter((source) => isFactory(source.kind) || source.kind === 'root')
              .map((source) => [source.url, source])
          )
      current = { snapshot, overlay, definitions, urls }
      runtime.chatOverride = snapshot.chatOverride
      for (const state of states) {
        state.commit()
      }
      styles?.commit()
      for (const [id, item] of plan.work) {
        if (item.kind && isFactory(item.kind)) {
          activateModuleStyles(id, true)
        }
      }
      if (plan.work.size) {
        updates++
      }
      react.commit()
      remount?.finish()
      if (snapshot.chatOverride && (!sameSnapshot || presentedGate !== capabilityVersion)) {
        presentedGate = capabilityVersion
        notifyChat()
      } else if (!snapshot.chatOverride && previous.snapshot.chatOverride) {
        notifyChat()
      }
      for (const id of demanded) {
        if (!overlay.has(id)) {
          demanded.delete(id)
        }
      }
    } catch (error) {
      const id =
        error?.moduleId ?? error?.failedId ?? current.urls.get(firstArtifactFrame(error))?.id
      const direct = overlay.get(id) ?? previous.overlay.get(id)
      const work = plan?.work.get(id)
      const origins = plan?.causes.get(id) ?? work?.previousOrigins
      const relevant = changes.filter(
        (source) =>
          source.id === id || origins?.has(source.id) || work?.previousOrigins?.has(source.id)
      )
      const failedId = relevant.some((source) => source.id === id)
        ? id
        : uniqueBinding(
            relevant.length
              ? relevant
              : direct
                ? [direct]
                : origins?.size
                  ? origins.values()
                  : changes
          )
      throw Object.assign(new Error(explain(error), { cause: error }), {
        delivery: error?.delivery,
        windowOnly: error?.windowOnly,
        failedId
      })
    } finally {
      committing = undefined
      for (let index = states.length - 1; index >= 0; index--) {
        states[index].discard()
      }
      styles?.discard()
    }
  }

  function notifyChat() {
    host.dispatchEvent(new CustomEvent('quirky:local-chat', { detail: runtime.chatOverride }))
  }

  function linkStyles(urls) {
    return Promise.all(
      urls.map(
        (href) =>
          new Promise((resolve) => {
            const link = document.createElement('link')
            link.rel = 'stylesheet'
            link.href = href
            link.addEventListener('load', resolve, { once: true })
            link.addEventListener('error', resolve, { once: true })
            setTimeout(resolve, bootStyleTimeout)
            document.head.append(link)
          })
      )
    )
  }

  function bootFailed(revision, error) {
    if (!bootState) {
      console.error('[local modules] Window boot failed:', explain(error))
    }
    boot.failed = true
    failedRevisions.add(revision)
    report(revision, error, error?.failedId ?? error?.moduleId)
    boot.decision.resolve({ boot: true })
  }

  // The first render must not hold the revision queue, because the entry waits for the queue
  // to settle before it renders at all.
  async function acknowledgeBoot(snapshot, committed) {
    try {
      await committed
      if (!closed && !failedRevisions.has(snapshot.revision)) {
        api?.acknowledge({ revision: snapshot.revision })
        acknowledgedRevision = snapshot.revision
      }
      boot.decision.resolve({ boot: true })
    } catch (error) {
      bootFailed(snapshot.revision, error)
    } finally {
      bootRevision = undefined
    }
  }

  async function bootWindow(snapshot) {
    // evaluating the entry cannot be rolled back, so a newer snapshot never aborts it
    const { signal } = new AbortController()
    try {
      const options = await boot.options.promise
      await options.loadBoot()
      const planned = planBoot({
        entryModule: options.module,
        sources: snapshot.modules,
        registry
      })
      bootState = createBootState({ entryModule: options.module, planned, registry })
      bootPlanId = entryPlan(snapshot)
      demanded.add(options.module)
      bootRevision = snapshot.revision
      await linkStyles(options.styles ?? [])
      const commit = whenFirstCommit(host, bootCommitTimeout)
      commit.promise.catch(() => {})
      try {
        await transact(snapshot, signal)
      } catch (error) {
        commit.cancel()
        throw error
      }
      void acknowledgeBoot(snapshot, commit.promise)
    } catch (error) {
      bootFailed(snapshot.revision, error)
    }
  }

  function entryPlan(snapshot) {
    return snapshot.boot?.plans?.[boot.entry] ?? snapshot.boot?.planId
  }

  function unappliedRoots(snapshot) {
    if (!rootsAreRelevant(snapshot, boot.entry)) {
      return
    }
    const booted = bootState?.roots ?? new Map()
    const roots = rootSources(snapshot)
    if (!rootsMatchBoot(snapshot, booted)) {
      const names = (roots.length ? roots : [...booted.values()]).map(({ id }) => id)
      return `Reload this window to evaluate root modules: ${names.slice(0, 3).join(', ')}`
    }
    // a document started before this entry's boot plan keeps its code until the reload starts it
    const planId = bootSelects(snapshot, boot.entry) ? entryPlan(snapshot) : undefined
    if (planId !== undefined && planId !== bootPlanId) {
      return `Reload this window to start plan ${planId}`
    }
  }

  async function reconcile(snapshot, signal) {
    let attempted = snapshot
    try {
      if (boot.failed) {
        return
      }
      if (boot.entry && !boot.settled) {
        boot.settled = true
        if (bootSelects(snapshot, boot.entry)) {
          await bootWindow(snapshot)
          return
        }
        boot.decision.resolve({ boot: false })
      }
      const deferred = deferrals.get(snapshot.revision)
      const sameDeferral =
        deferred?.version === capabilityVersion &&
        (deferred.nativeVersion === undefined || deferred.nativeVersion === nativeVersion)
      if (failedRevisions.has(snapshot.revision) || sameDeferral) {
        if (current.snapshot !== snapshot && !failedRevisions.has(current.snapshot.revision)) {
          attempted = current.snapshot
          await transact(current.snapshot, signal)
        }
        return
      }
      const rootReason = unappliedRoots(snapshot)
      if (rootReason) {
        deferrals.set(snapshot.revision, { version: capabilityVersion })
        report(snapshot.revision, rootReason, undefined, { deferred: true })
        return
      }

      const revalidate = deferred !== undefined
      if (revalidate) {
        await fetchLatest(signal)
        signal.throwIfAborted()
      }
      const error = await gateError(snapshot, signal)
      signal.throwIfAborted()
      if (error === 'waiting') {
        return
      }
      if (error) {
        const previousError =
          current.snapshot === snapshot ? error : await gateError(current.snapshot, signal)
        signal.throwIfAborted()
        const wasOverlaid = current.snapshot.revision !== 0
        if (previousError) {
          await transact(installed, signal)
        }
        deferrals.set(snapshot.revision, { version: capabilityVersion })
        report(snapshot.revision, error, undefined, {
          deferred: true,
          ...(wasOverlaid && current.snapshot.revision === 0 ? { installed: true } : {})
        })
        return
      }

      await transact(snapshot, signal)
      deferrals.delete(snapshot.revision)
      if (
        !closed &&
        !failedRevisions.has(snapshot.revision) &&
        bootRevision !== snapshot.revision &&
        (acknowledgedRevision !== snapshot.revision || revalidate)
      ) {
        api?.acknowledge({ revision: snapshot.revision })
        acknowledgedRevision = snapshot.revision
      }
    } catch (error) {
      if (signal.aborted || closed) {
        return
      }
      if (error.delivery) {
        try {
          await fetchLatest(signal)
        } catch {
          // Keep the original delivery error when main did not offer a replacement.
        }
        if (signal.aborted || closed) {
          return
        }
      }
      if (error.windowOnly) {
        deferrals.set(attempted.revision, { version: capabilityVersion, nativeVersion })
        report(attempted.revision, error, undefined, { deferred: true })
      } else if (!failedRevisions.has(attempted.revision)) {
        failedRevisions.add(attempted.revision)
        report(attempted.revision, error, error?.failedId ?? error?.moduleId)
      }
    }
  }

  async function importInstalled(id, load) {
    if (!bootState?.omega.has(id) && !registry.hasCompleteProvider(id) && !registry.hasLayer(id)) {
      bootState?.checkNative(id, id)
      const pending = registry.loadNative(id, load)
      if (pending) {
        await pending
        nativeVersion++
      }
    }
    if (current.overlay.has(id) || offeredIds.has(id)) {
      demanded.add(id)
    }
    queue.reconcile()
    await queue.settled()
    const result = registry.namespace(id)
    if (!result) {
      throw moduleFailure(id, `Installed loader did not expose ${id}`)
    }
    activateModuleStyles(id, current.overlay.get(id)?.kind === 'style')
    return result
  }

  async function importLazy(id, spec) {
    // Read the edge after any synchronous factory commit.
    await Promise.resolve()
    const key = registry.lazyEdge(id, spec)
    if (current.overlay.has(key) || offeredIds.has(key)) {
      demanded.add(key)
      queue.reconcile()
      await queue.settled()
      const result = registry.namespace(key)
      if (result) {
        activateModuleStyles(key, true)
        return result
      }
    }
    return importInstalled(key)
  }

  const runtime = {
    provide: registry.provide,
    reuseProvider: registry.reuseProvider,
    provideLoader: registry.provideLoader,
    hasLazyProvider: registry.hasLazyProvider,
    provideLazy: registry.provideLazy,
    register: refreshTransactions.register,
    signatures: refreshTransactions.signatures,
    baseline: registry.baseline,
    bootFactory: registry.bootFactory,
    bootNative: registry.bootNative,
    provideBoot() {},
    registerState,
    stable: createStableValues(),
    loaded(id, imports, read) {
      registry.loaded(id, imports, read)
      nativeVersion++
      activateModuleStyles(id)
      queue.reconcile()
    },
    importInstalled,
    define,
    /**
     * The fixed first module of a companion page. It evaluates the installed entry unless the
     * first snapshot asks this entry to boot, in which case `loadBoot` supplies the factories and
     * the entry module is evaluated through the registry instead, before any installed code runs.
     */
    bootstrap(options, loadNative, loadBoot) {
      if (!boot.entry) {
        boot.entry = options.entry
        if (offered) {
          boot.settled = true
          boot.decision.resolve({ boot: false })
        }
      }
      boot.options.resolve({ ...options, loadBoot })
      return boot.decision.promise.then(({ boot: selected }) =>
        selected || closed ? undefined : loadNative()
      )
    },
    async beforeFirstRender() {
      await initial.promise
      await queue.settled()
      return !closed
    },
    chatOverride: false,
    setCapabilities(check) {
      gate = check
      capabilityVersion++
      queue.reconcile(true)
    },
    uncaught(error, info) {
      renderFailure(error, info?.componentStack, true)
      if (typeof host.reportError === 'function') {
        host.reportError(error)
      } else {
        console.error(error)
      }
    },
    caught(error, info) {
      renderFailure(error, info?.componentStack, false)
      console.error(error, info?.componentStack)
    },
    /**
     * The digest of the overlay implementation this window has evaluated for a module, or
     * undefined when the window runs the installed code or never evaluated the module.
     */
    loadedDigest(id) {
      const source = current.overlay.get(id)
      if (source && !source.pseudo && current.definitions.has(id) && registry.hasLayer(id)) {
        return source.digest
      }
    },
    stats() {
      const census = registry.namespace(listenerCensus)?.readStoreListenerCount
      return {
        ...registry.counts(),
        families: refresh.count(),
        updates,
        scripts: pendingUrls.size,
        storeSubscriptions: typeof census === 'function' ? census() : null
      }
    }
  }

  host.__quirkyLocalModules = runtime
  let unsubscribe
  host.addEventListener('error', browserError)
  host.addEventListener(
    'pagehide',
    () => {
      closed = true
      initial.resolve()
      boot.decision.resolve({ boot: false })
      queue.close()
      unsubscribe?.()
      host.removeEventListener('error', browserError)
    },
    { once: true }
  )
  if (api) {
    unsubscribe = api.onSnapshot(receive)
    void fetchLatest().catch((error) => {
      console.error('Could not read local module snapshot', error)
      initial.resolve()
      boot.settled = true
      boot.decision.resolve({ boot: false })
    })
  } else {
    initial.resolve()
    boot.settled = true
    boot.decision.resolve({ boot: false })
  }
  return runtime
}
