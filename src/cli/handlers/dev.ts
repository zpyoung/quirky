import { readFileSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import {
  LocalCliBuildManifestSchema,
  type LocalCliBuildManifest
} from '../../shared/local-modules/cli-build'
import {
  LOCAL_MODULE_ACTIVATION_ACTIONS,
  LocalModuleActivationActionSchema,
  type LocalModuleActivationPlan,
  type LocalModuleExplanation
} from '../../shared/local-modules/activation-plan'
import {
  LocalModuleCommandSchema,
  type LocalModuleCommand,
  type LocalModuleDiagnostic,
  type LocalModuleResult,
  type LocalModuleBindingStatus
} from '../../shared/local-modules/control'
import {
  resolveLocalModuleRoot,
  UNSAFE_LOCAL_PATH_CHARACTERS
} from '../../shared/local-modules/source-root'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { getPresentStringFlag } from '../flags'
import { printResult } from '../format'
import { callLocalModules } from '../local-modules-client'
import { rejectRemoteSelectionFlags } from '../remote-selection-flag-rejection'
import { RuntimeClientError } from '../runtime/types'
import { quoteCliCommandArgument } from '../shell-command-quote'

type DevAction = LocalModuleCommand['action']

const PLAN_ID = /^[a-f0-9]{64}$/u
const APPLY_ROUTES = LOCAL_MODULE_ACTIVATION_ACTIONS.filter((action) => action !== 'blocked')
const MANIFEST_MAX_BYTES = 64 * 1024
const OLDER_HOST_REJECTION = /^Invalid or unauthorized local modules CLI request/u

function argument(flags: HandlerContext['flags'], name: string): string {
  const value = getPresentStringFlag(flags, name)
  if (value === undefined) {
    throw new RuntimeClientError('invalid_argument', `Missing required <${name}>.`)
  }
  return value
}

/** Loads the manifest a local CLI build wrapper passes; absent flag means an installed CLI. */
function readBuildManifest(flags: HandlerContext['flags']): LocalCliBuildManifest | undefined {
  const path = getPresentStringFlag(flags, 'local-build-manifest')
  if (path === undefined) {
    return undefined
  }
  const invalid = (detail: string): RuntimeClientError =>
    new RuntimeClientError('invalid_argument', `Invalid --local-build-manifest: ${detail}`)
  let text: string
  try {
    if (statSync(path).size > MANIFEST_MAX_BYTES) {
      throw invalid(`file is larger than ${MANIFEST_MAX_BYTES} bytes.`)
    }
    text = readFileSync(path, 'utf8')
  } catch (error) {
    throw error instanceof RuntimeClientError
      ? error
      : invalid(`cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw invalid('file is not valid JSON.')
  }
  const parsed = LocalCliBuildManifestSchema.safeParse(json)
  if (!parsed.success) {
    const details = parsed.error.issues.map(
      ({ path: at, message }) => `${at.join('.')}: ${message}`
    )
    throw invalid(details.join('; '))
  }
  return parsed.data
}

async function rootedRelativePath(
  raw: string,
  { flags, cwd }: HandlerContext
): Promise<{ root: string; selection: string }> {
  const selection = raw.replace(/^(['"])(.*)\1$/su, '$2')
  // Joining must not turn an absolute path or parent traversal into a different valid selection.
  if (
    !selection.trim() ||
    isAbsolute(selection) ||
    UNSAFE_LOCAL_PATH_CHARACTERS.test(selection) ||
    /(?:^|\/)\.\.(?:\/|$)/u.test(selection)
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Expected a relative local module selection without parent traversal.'
    )
  }
  const explicitRoot = getPresentStringFlag(flags, 'root')
  const { root, base } = await resolveLocalModuleRoot(cwd, explicitRoot).catch((error: unknown) => {
    throw new RuntimeClientError(
      'invalid_argument',
      `Cannot resolve the local module root: ${error instanceof Error ? error.message : String(error)}`
    )
  })
  if (/[?*[{]|[+!@]\(/u.test(base)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'The current directory contains glob characters. Run from the checkout root or pass --root with a root-relative selection.'
    )
  }
  return { root, selection: join(base, selection) }
}

async function selectionCommand(
  action: 'preview' | 'attach',
  ctx: HandlerContext
): Promise<LocalModuleCommand> {
  const { flags } = ctx
  const raw = argument(flags, 'selection')
  const rooted = await rootedRelativePath(raw, ctx)
  const replaceId = getPresentStringFlag(flags, 'replace')
  const revision = getPresentStringFlag(flags, 'expected-revision')
  if ((replaceId === undefined) !== (revision === undefined)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass --replace and --expected-revision together.'
    )
  }
  let expectedRevision: number | undefined
  if (revision !== undefined) {
    expectedRevision = Number(revision)
    if (!/^\d+$/u.test(revision) || !Number.isSafeInteger(expectedRevision)) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--expected-revision must be a non-negative integer.'
      )
    }
  }
  return {
    action,
    root: rooted.root,
    selection: rooted.selection,
    ...(replaceId === undefined ? {} : { replaceId, expectedRevision })
  }
}

async function commandFromArgs(
  action: DevAction,
  ctx: HandlerContext
): Promise<LocalModuleCommand> {
  switch (action) {
    case 'preview':
    case 'attach':
      return selectionCommand(action, ctx)
    case 'detach':
      return {
        action,
        id: argument(ctx.flags, 'id'),
        ...(ctx.flags.has('cascade') ? { cascade: true } : {})
      }
    case 'rollback':
    case 'resume':
      return { action, id: argument(ctx.flags, 'id') }
    case 'mode': {
      const state = ctx.flags.get('state')
      if (state !== 'on' && state !== 'off') {
        throw new RuntimeClientError(
          'invalid_argument',
          'Use `quirky dev mode on` or `quirky dev mode off`.'
        )
      }
      return { action, enabled: state === 'on' }
    }
    case 'explain': {
      const { root, selection } = await rootedRelativePath(argument(ctx.flags, 'path'), ctx)
      return { action, root, path: selection }
    }
    case 'plan':
      return { action, id: argument(ctx.flags, 'id') }
    case 'apply': {
      const planId = argument(ctx.flags, 'plan-id')
      if (!PLAN_ID.test(planId)) {
        throw new RuntimeClientError(
          'invalid_argument',
          '<plan-id> must be the 64-character plan ID shown by `quirky dev plan` or `quirky dev status`.'
        )
      }
      const route = getPresentStringFlag(ctx.flags, 'route')
      if (route === undefined) {
        return { action, planId }
      }
      const parsedRoute = LocalModuleActivationActionSchema.safeParse(route)
      if (!parsedRoute.success || parsedRoute.data === 'blocked') {
        throw new RuntimeClientError(
          'invalid_argument',
          `--route must be one of: ${APPLY_ROUTES.join(', ')}.`
        )
      }
      return { action, planId, route: parsedRoute.data }
    }
    case 'status':
    case 'reset':
      return { action }
  }
}

function diagnosticText({ message, moduleId, importChain }: LocalModuleDiagnostic): string {
  const location = moduleId ? `${moduleId}: ` : ''
  return `${location}${message}${importChain?.length ? ` (via ${importChain.join(' -> ')})` : ''}`
}

function revisionDetails({
  activeRevision,
  pendingRevision,
  timing
}: Pick<LocalModuleBindingStatus, 'activeRevision' | 'pendingRevision' | 'timing'>): string {
  const parts: string[] = []
  if (activeRevision !== undefined) {
    parts.push(`active r${activeRevision}`)
  }
  if (pendingRevision !== undefined) {
    parts.push(`pending r${pendingRevision}`)
  }
  if (timing?.compileMs !== undefined) {
    parts.push(`compile ${timing.compileMs} ms`)
  }
  if (timing?.deliveryMs !== undefined) {
    parts.push(`delivery ${timing.deliveryMs} ms`)
  }
  if (timing?.commitMs !== undefined) {
    parts.push(`commit ${timing.commitMs} ms`)
  }
  return parts.length > 0 ? ` (${parts.join(', ')})` : ''
}

function listOrNone(values: readonly string[]): string {
  return values.length > 0 ? values.join(', ') : 'none'
}

function explanationLines(explanation: LocalModuleExplanation): string[] {
  const {
    moduleId,
    target,
    kind,
    action,
    reason,
    line,
    chain,
    windows,
    importers,
    loaderVariants,
    installed
  } = explanation
  const lines = [
    `${moduleId} [${target}${installed ? '' : ', not installed'}]: ${kind ?? 'unclassified'} -> ${action}`
  ]
  if (reason) {
    lines.push(`  reason: ${reason}${line === undefined ? '' : ` (line ${line})`}`)
  }
  if (chain.length > 0) {
    lines.push(`  chain: ${chain.join(' -> ')}`)
  }
  lines.push(
    `  windows: ${listOrNone(windows)}`,
    `  importers: ${importers}`,
    `  loader variants: ${listOrNone(loaderVariants)}`
  )
  return lines
}

function planGroupLines(
  { groups }: Pick<LocalModuleActivationPlan, 'groups'>,
  indent: string
): string[] {
  const lines: string[] = []
  for (const group of groups) {
    lines.push(
      `${indent}${group.action}: ${group.moduleIds.join(', ')}`,
      `${indent}  reason: ${group.reason}`
    )
    if (group.chain.length > 0) {
      lines.push(`${indent}  chain: ${group.chain.join(' -> ')}`)
    }
    if (group.windows.length > 0) {
      lines.push(`${indent}  windows: ${group.windows.join(', ')}`)
    }
    if (group.services.length > 0) {
      lines.push(`${indent}  services: ${group.services.join(', ')}`)
    }
    if (group.stateAtRisk.length > 0) {
      lines.push(`${indent}  state at risk: ${group.stateAtRisk.join(', ')}`)
    }
    if (group.alternatives.length > 0) {
      lines.push(`${indent}  alternatives: ${group.alternatives.join(', ')}`)
    }
    if (group.owners.length > 0) {
      lines.push(`${indent}  owners: ${group.owners.join(', ')}`)
    }
  }
  return lines
}

function planLines(plan: LocalModuleActivationPlan): string[] {
  return [
    `Plan ${plan.id}: ${plan.action}${plan.automatic ? ' (automatic)' : ''}`,
    `  consent: ${listOrNone(plan.consent)}`,
    ...planGroupLines(plan, '  ')
  ]
}

function revisionStateLine(revisions: NonNullable<LocalModuleBindingStatus['revisions']>): string {
  const parts = (['desired', 'staged', 'active', 'lastGood'] as const).flatMap((name) => {
    const value = revisions[name]
    return value === undefined ? [] : [`${name} r${value}`]
  })
  return parts.join(', ')
}

function formatDevResult({
  status,
  bindingId,
  preview,
  plan,
  explanations
}: LocalModuleResult): string {
  const lines = [`Instance: ${status.instance}`, `Graph revision: ${status.revision}`]
  for (const explanation of explanations ?? []) {
    lines.push(...explanationLines(explanation))
  }
  if (plan) {
    lines.push(...planLines(plan))
  }
  if (preview) {
    lines.push(`Root: ${preview.root}`, `Selection: ${preview.selection}`)
    if (preview.moduleIds.length === 0) {
      lines.push('No matching modules.')
    }
    for (const id of preview.moduleIds) {
      lines.push(`  matched ${id}`)
    }
    for (const id of preview.impactedModuleIds ?? []) {
      lines.push(`  affected importer: ${id}`)
    }
    for (const conflict of preview.conflicts ?? []) {
      lines.push(`  conflict: ${conflict.moduleId} is owned by ${conflict.bindingId}`)
    }
    for (const diagnostic of preview.diagnostics ?? []) {
      lines.push(`  ${diagnosticText(diagnostic)}`)
    }
    return lines.join('\n')
  }
  lines.push(`Local modules: ${status.available ? (status.enabled ? 'on' : 'off') : 'unavailable'}`)
  if (bindingId !== undefined) {
    lines.push(`Binding: ${bindingId}`)
  }
  if (status.error) {
    lines.push(status.error)
  }
  if (status.bindings.length === 0) {
    lines.push('No bindings.')
  }
  for (const binding of status.bindings) {
    lines.push(
      `${binding.id}: ${binding.state}${revisionDetails(binding)}`,
      `  ${binding.root} :: ${binding.selection}`
    )
    if (binding.revisions) {
      lines.push(`  revisions: ${revisionStateLine(binding.revisions)}`)
    }
    for (const id of binding.moduleIds) {
      lines.push(`  matched ${id}`)
    }
    for (const id of binding.impactedModuleIds ?? []) {
      lines.push(`  affected importer: ${id}`)
    }
    if (binding.plan) {
      lines.push(`  staged plan ${binding.plan.id}: ${binding.plan.action}`)
      for (const group of binding.plan.groups) {
        lines.push(`    ${group.action}: ${group.reason}`)
      }
    }
    for (const diagnostic of binding.diagnostics ?? []) {
      lines.push(`  ${diagnosticText(diagnostic)}`)
    }
  }
  for (const window of status.windows) {
    lines.push(
      `Window ${window.id}${window.entry ? ` (${window.entry})` : ''}${revisionDetails(window)}`
    )
    if (window.error) {
      lines.push(`  ${window.error}`)
    }
  }
  return lines.join('\n')
}

function handler(action: DevAction): CommandHandler {
  return async (ctx) => {
    rejectRemoteSelectionFlags(
      ctx.flags,
      '`quirky dev`; it only controls a desktop instance on this Mac.'
    )
    if (process.env.QUIRKY_CLI_CWD) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Run `quirky dev` from a local shell, not over the SSH CLI relay.'
      )
    }
    const instance = getPresentStringFlag(ctx.flags, 'instance')
    if (
      instance !== undefined &&
      !/^(?:desktop-[1-9]\d*|localbuild-[a-f0-9]{12})$/u.test(instance)
    ) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--instance requires a local desktop ID, such as desktop-1234.'
      )
    }
    const manifest = readBuildManifest(ctx.flags)
    const parsed = LocalModuleCommandSchema.safeParse(await commandFromArgs(action, ctx))
    if (!parsed.success) {
      const details = parsed.error.issues.map(
        ({ path, message }) => `${path.join('.')}: ${message}`
      )
      throw new RuntimeClientError(
        'invalid_argument',
        `Invalid local module command: ${details.join('; ')}`
      )
    }
    const result = await (
      manifest === undefined
        ? callLocalModules(parsed.data, instance)
        : callLocalModules(parsed.data, instance, manifest)
    ).catch((error: unknown) => {
      if (
        (action === 'explain' || action === 'plan' || action === 'apply') &&
        error instanceof Error &&
        OLDER_HOST_REJECTION.test(error.message)
      ) {
        throw new RuntimeClientError(
          'runtime_error',
          `This Quirky build does not support \`quirky dev ${action}\`; update the app.`
        )
      }
      throw error
    })
    if (action !== 'status' && result.status.error !== undefined) {
      const command = parsed.data
      const blockers = result.blockers
      const nextSteps =
        command.action === 'detach' && !command.cascade && blockers?.length
          ? [
              {
                command: `quirky dev detach ${quoteCliCommandArgument(command.id)} --cascade --instance ${quoteCliCommandArgument(result.status.instance)}`,
                why: `also removes dependent bindings: ${blockers.join(', ')}`
              }
            ]
          : undefined
      throw new RuntimeClientError('runtime_error', result.status.error, { ...result, nextSteps })
    }
    printResult(
      { id: 'local', ok: true, result, _meta: { runtimeId: result.status.instance } },
      ctx.json,
      formatDevResult
    )
  }
}

export const DEV_HANDLERS: Record<string, CommandHandler> = {
  'dev status': handler('status'),
  'dev mode': handler('mode'),
  'dev preview': handler('preview'),
  'dev attach': handler('attach'),
  'dev rollback': handler('rollback'),
  'dev resume': handler('resume'),
  'dev detach': handler('detach'),
  'dev reset': handler('reset'),
  'dev explain': handler('explain'),
  'dev plan': handler('plan'),
  'dev apply': handler('apply')
}
