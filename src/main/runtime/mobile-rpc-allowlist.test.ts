import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  WORKSTREAM_LIAISON_MOBILE_RPC_METHODS,
  WORKSTREAM_LIAISON_RPC_METHODS,
  WORKSTREAM_PIPELINE_RPC_METHODS
} from '../../shared/fork-workstreams/workstream-rpc-contract'
import { ALL_RPC_METHODS } from './rpc/methods'
import { MOBILE_RPC_METHOD_ALLOWLIST } from './runtime-rpc/runtime-rpc-mobile-method-allowlist'
import { MOBILE_RPC_METHOD_ROUTES } from './runtime-rpc/runtime-rpc-mobile-method-routing'

const MOBILE_DYNAMIC_RPC_METHODS = [
  // Why: computed sendRequest method names do not appear as literals in the
  // mobile source scan below, but still must stay mobile-authorized.
  'accounts.selectClaude',
  'accounts.selectCodex',
  'accounts.selectCodexForTarget',
  'terminal.createAgentSession',
  'terminal.ensureAgentSession',
  'github.updateIssue',
  'github.updatePRState',
  'gitlab.updateIssue',
  'gitlab.updateMR',
  // PR-sidebar reads/mutations: the mobile github-pr-rpc/mutations wrappers pass
  // the method name as a positional arg to sendGithubPrRead/sendMutation, so the
  // literal sendRequest('...') scan below cannot see them. List them here so the
  // allowlist + registration are still enforced.
  'github.repoSlug',
  'github.prForBranch',
  'github.workItemDetails',
  'github.prChecks',
  'github.prCheckDetails',
  'github.listAssignableUsers',
  'github.mergePR',
  'github.setPRAutoMerge',
  'github.requestPRReviewers',
  'github.removePRReviewers',
  'github.rerunPRChecks',
  'github.updatePRTitle',
  'github.addPRReviewCommentReply',
  'github.addIssueComment',
  'github.resolveReviewThread',
  'github.project.updateIssueCommentBySlug',
  'github.project.deleteIssueCommentBySlug',
  'hostedReview.forBranch',
  // Phone issue chips read one issue and its summary on the owning host; the resolver
  // passes the method name through its client wrapper, so no literal appears in mobile source.
  'issues.get',
  'issues.summary',
  'runtime.clientCapabilities.update',
  'agentSession.send',
  'agentSession.cancel',
  'agentSession.continueInterrupted',
  'agentSession.rewind',
  'agentSession.history',
  'agentSession.hold',
  'agentSession.release',
  'agentSession.switchHarness'
]

// Why: only a page built with QUIRKY_SIDEBAR_INPUTS=main calls these, and only such a host serves them.
const MOBILE_SIDEBAR_INPUTS_RPC_METHODS = [
  'sidebarInputs.read',
  'sidebarInputs.repoIcons',
  'ui.setCollapsed'
]

const MOBILE_STREAMING_CLEANUP_RPC_METHODS = [
  // Why: shared-control unsubscribe methods are sent from generated cleanup
  // paths, so literal mobile source scanning cannot discover every one.
  'accounts.unsubscribe',
  'browser.screencast.unsubscribe',
  'notifications.unsubscribe',
  'runtime.clientEvents.unsubscribe',
  'session.tabs.unsubscribe',
  'session.tabs.unsubscribeAll',
  'terminal.unsubscribe'
]

// the hosted relay is cut, so the desktop no longer serves these; the mobile relay code that names them is unreachable
const HOSTED_RELAY_RPC_METHODS = ['pairing.getEndpoints', 'pairing.provisionRelay']

function listSourceFiles(root: string): string[] {
  const entries = readdirSync(root)
  const files: string[] = []
  for (const entry of entries) {
    const path = join(root, entry)
    const stat = statSync(path)
    if (stat.isDirectory()) {
      files.push(...listSourceFiles(path))
      continue
    }
    if (!/\.[cm]?[jt]sx?$/.test(entry) || /\.test\.[cm]?[jt]sx?$/.test(entry)) {
      continue
    }
    files.push(path)
  }
  return files
}

function mobileLiteralRpcMethods(): string[] {
  const roots = [join(process.cwd(), 'mobile/app'), join(process.cwd(), 'mobile/src')]
  const methods = new Set<string>()
  for (const file of roots.flatMap(listSourceFiles)) {
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(/sendRequest\(\s*['"]([^'"]+)/g)) {
      methods.add(match[1]!)
    }
    for (const match of source.matchAll(/subscribe\(\s*['"]([^'"]+)/g)) {
      methods.add(match[1]!)
    }
    for (const match of source.matchAll(/method:\s*['"]([^'"]+)/g)) {
      const method = match[1]!
      if (method.includes('.')) {
        methods.add(method)
      }
    }
  }
  return [...methods].sort()
}

function mobileRpcMethods(): string[] {
  return [...new Set([...mobileLiteralRpcMethods(), ...MOBILE_DYNAMIC_RPC_METHODS])]
    .filter((method) => !MOBILE_SIDEBAR_INPUTS_RPC_METHODS.includes(method))
    .filter((method) => !HOSTED_RELAY_RPC_METHODS.includes(method))
    .sort()
}

function mobileRpcAllowlist(): ReadonlySet<string> {
  return MOBILE_RPC_METHOD_ALLOWLIST
}

function registeredRuntimeMethods(): Set<string> {
  return new Set(ALL_RPC_METHODS.map((method) => method.name))
}

describe('mobile RPC allowlist', () => {
  it('allows Jira setup and reads without exposing issue writes or account removal', () => {
    const allowed = mobileRpcAllowlist()
    for (const method of [
      'jira.connect',
      'jira.status',
      'jira.listIssues',
      'jira.searchIssues',
      'jira.getIssue',
      'jira.issueComments'
    ]) {
      expect(allowed.has(method), method).toBe(true)
    }
    for (const method of [
      'jira.disconnect',
      'jira.selectSite',
      'jira.createIssue',
      'jira.updateIssue',
      'jira.addIssueComment'
    ]) {
      expect(allowed.has(method), method).toBe(false)
    }
  })

  it('lets the phone answer and reopen decisions and mark the summary seen, and nothing else the liaison adds', () => {
    const allowed = mobileRpcAllowlist()
    const registered = registeredRuntimeMethods()
    expect(allowed.has('workstream.summaryMarkSeen')).toBe(true)
    expect(allowed.has('workstream.summarySet')).toBe(false)
    for (const method of WORKSTREAM_LIAISON_RPC_METHODS) {
      const mobile = WORKSTREAM_LIAISON_MOBILE_RPC_METHODS.some((entry) => entry === method)
      expect(allowed.has(method), method).toBe(mobile)
      expect(registered.has(method), method).toBe(true)
    }
  })

  it('registers all pipeline RPC methods without adding any to the mobile allowlist', () => {
    const allowed = mobileRpcAllowlist()
    const registered = registeredRuntimeMethods()
    for (const method of WORKSTREAM_PIPELINE_RPC_METHODS) {
      expect(registered.has(method), method).toBe(true)
      expect(allowed.has(method), method).toBe(false)
    }
  })

  it('allows every RPC method used by the mobile app', () => {
    // Why: mobile-scoped runtime tokens are checked before dispatch. A mobile
    // feature can compile and still fail at runtime if its method is missing here.
    const allowed = mobileRpcAllowlist()
    const missing = mobileRpcMethods().filter((method) => !allowed.has(method))

    expect(missing).toEqual([])
  })

  it('registers every RPC method used by the mobile app', () => {
    // Why: the allowlist check runs before dispatch, but an allowlisted mobile
    // method still fails at runtime if it was never added to ALL_RPC_METHODS.
    const registered = registeredRuntimeMethods()
    const missing = mobileRpcMethods().filter((method) => !registered.has(method))

    expect(missing).toEqual([])
  })

  it('allows and registers the sidebar feed the phone reads only in a switched-on build', async () => {
    expect(mobileLiteralRpcMethods()).toEqual(
      expect.arrayContaining(MOBILE_SIDEBAR_INPUTS_RPC_METHODS)
    )
    for (const method of MOBILE_SIDEBAR_INPUTS_RPC_METHODS) {
      expect(mobileRpcAllowlist().has(method)).toBe(false)
    }
    vi.resetModules()
    vi.doMock('../../shared/sidebar-inputs-switch', () => ({ QUIRKY_SIDEBAR_INPUTS_IS_MAIN: true }))
    try {
      const { MOBILE_RPC_METHOD_ALLOWLIST: switchedOn } =
        await import('./runtime-rpc/runtime-rpc-mobile-method-allowlist')
      const { ALL_RPC_METHODS: switchedOnMethods } = await import('./rpc/methods')
      const registered = new Set<string>(switchedOnMethods.map((method) => method.name))
      for (const method of MOBILE_SIDEBAR_INPUTS_RPC_METHODS) {
        expect(switchedOn.has(method)).toBe(true)
        expect(registered.has(method)).toBe(true)
      }
    } finally {
      vi.doUnmock('../../shared/sidebar-inputs-switch')
      vi.resetModules()
    }
  })

  it('allows every cleanup RPC for mobile streaming subscriptions', () => {
    const allowed = mobileRpcAllowlist()
    const missing = MOBILE_STREAMING_CLEANUP_RPC_METHODS.filter((method) => !allowed.has(method))

    expect(missing).toEqual([])
  })

  it('does not expose host rollback, recovery or lifecycle removal to phones', () => {
    const allowed = mobileRpcAllowlist()
    expect(
      [
        'managedServer.rollback',
        'managedServer.recover',
        'managedServer.stop',
        'managedServer.forget'
      ].filter((method) => allowed.has(method))
    ).toEqual([])
  })

  it('exposes only the mobile structured agent-session surface', () => {
    expect(
      [...mobileRpcAllowlist()].filter((method) => method.startsWith('agentSession.'))
    ).toEqual([
      'agentSession.createSupport',
      'agentSession.create',
      'agentSession.ensure',
      'agentSession.reveal',
      'agentSession.send',
      'agentSession.cancel',
      'agentSession.continueInterrupted',
      'agentSession.rewind',
      'agentSession.undoRewind',
      'agentSession.queuedMessageSend',
      'agentSession.queuedMessageDelete',
      'agentSession.queuedMessageUpdate',
      'agentSession.queuedMessageEditHold',
      'agentSession.queuedMessagesResume',
      'agentSession.queuedMessagesSendAll',
      'agentSession.close',
      'agentSession.respondToApproval',
      'agentSession.respondToQuestion',
      'agentSession.setOption',
      'agentSession.handoffStatus',
      'agentSession.options',
      'agentSession.modelCatalog',
      'agentSession.conversationCommand',
      'agentSession.commands',
      'agentSession.readSkillFile',
      'agentSession.history',
      'agentSession.fork',
      'agentSession.currentRequests',
      'agentSession.subscribe',
      'agentSession.unsubscribe',
      'agentSession.subscribeStatus',
      'agentSession.subscribeAvailability',
      'agentSession.switchHarness',
      'agentSession.readVisual',
      'agentSession.item',
      'agentSession.readPosition',
      'agentSession.markRead',
      'agentSession.brainstorm.start',
      'agentSession.brainstorm.submit',
      'agentSession.brainstorm.draft',
      'agentSession.brainstorm.comment',
      'agentSession.brainstorm.change',
      'agentSession.brainstorm.confirmEdit',
      'agentSession.brainstorm.continue',
      'agentSession.brainstorm.remind',
      'agentSession.brainstorm.resume',
      'agentSession.brainstorm.readMock',
      'agentSession.brainstorm.readSpec',
      'agentSession.brainstorm.readDraft',
      'agentSession.consult.ownerSend',
      'agentSession.consult.retry',
      'agentSession.consult.stopPeer',
      'agentSession.consult.startFresh',
      'agentSession.consult.markOpen',
      'agentSession.consult.resolve',
      'agentSession.consult.continueToLead',
      'agentSession.consult.debate.start',
      'agentSession.consult.debate.control',
      'agentSession.consult.debate.saveDecision',
      'agentSession.consult.roster',
      'agentSession.hold',
      'agentSession.release'
    ])
    expect(mobileRpcAllowlist().has('agentSession.attach')).toBe(false)
  })

  it('routes only issues.get and issues.summary to the owning execution host for phones', function () {
    const allowed = mobileRpcAllowlist()
    const registered = registeredRuntimeMethods()
    for (const method of ['issues.get', 'issues.summary']) {
      expect(allowed.has(method), method).toBe(true)
      expect(registered.has(method), method).toBe(true)
      expect(MOBILE_RPC_METHOD_ROUTES.get(method), method).toBe('execution-host')
    }
    expect(
      [...allowed]
        .filter(function (method) {
          return method.startsWith('issues.')
        })
        .sort()
    ).toEqual(['issues.get', 'issues.summary'])
  })

  it('lets a phone upload and preview chat attachments without broader store access', function () {
    expect(
      [...mobileRpcAllowlist()].filter((method) => method.startsWith('agentSessionAttachment.'))
    ).toEqual([
      'agentSessionAttachment.uploadStart',
      'agentSessionAttachment.uploadAppend',
      'agentSessionAttachment.uploadCommit',
      'agentSessionAttachment.uploadAbort',
      'agentSessionAttachment.read'
    ])
  })
})
