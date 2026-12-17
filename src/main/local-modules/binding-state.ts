import type { LocalModuleActivationPlan } from '../../shared/local-modules/activation-plan'
import type {
  LocalModuleBuild,
  LocalModuleBuildInput,
  LocalModuleImport
} from '../../shared/local-modules/artifacts'
import type {
  LocalModuleBindingStatus,
  LocalModuleDiagnostic,
  LocalModulePreview
} from '../../shared/local-modules/control'
import { sourceModuleId } from './module-resolution'
import type { LocalModuleSelection } from './selection'

export type Grant = {
  readonly key: string
  readonly selection: string
  readonly scope: LocalModuleSelection
}

export type BindingVersion = {
  readonly grant: Grant
  readonly build: LocalModuleBuild
  readonly ids: readonly string[]
}

export type Binding = {
  readonly id: string
  readonly watchId: string
  grant: Grant
  ids: readonly string[]
  epoch: number
  sequence: number
  active?: BindingVersion
  previous?: BindingVersion
  activeRevision?: number
  pending: boolean
  paused: boolean
  revoked: boolean
  diagnostics?: LocalModuleDiagnostic[]
  compileMs?: number
  commitMs?: number
  timer?: ReturnType<typeof setTimeout>
  stopWatch?: () => void
  first?: PromiseWithResolvers<string | undefined>
  /** A built change that needs more than a compatible refresh; the active version keeps running. */
  staged?: { version: BindingVersion; plan: LocalModuleActivationPlan }
}

export function grantSelection(scope: LocalModuleSelection): Grant {
  const { root, rootIdentity, patterns } = scope
  const selection = patterns.map(({ kind, value }) => (kind === 'directory' ? `${value}/` : value))
  return {
    scope,
    selection: selection.join(', '),
    key: JSON.stringify([root, rootIdentity.dev, rootIdentity.ino, patterns])
  }
}

export function sameRoot(left: Grant, right: Grant): boolean {
  return (
    left.scope.root === right.scope.root &&
    left.scope.rootIdentity.dev === right.scope.rootIdentity.dev &&
    left.scope.rootIdentity.ino === right.scope.rootIdentity.ino
  )
}

export function matchIds(scope: LocalModuleSelection): string[] {
  return scope.files.map(({ id }) => id)
}

export function sameScannedFiles(left: LocalModuleSelection, right: LocalModuleSelection): boolean {
  return (
    left.files.length === right.files.length &&
    left.files.every((file, index) => {
      const other = right.files[index]
      return (
        other !== undefined &&
        other.id === file.id &&
        other.bytes === file.bytes &&
        other.identity.dev === file.identity.dev &&
        other.identity.ino === file.identity.ino &&
        other.stamp === file.stamp
      )
    })
  )
}

export function createBinding(id: string, grant: Grant, epoch: number): Binding {
  return {
    id,
    watchId: `${id}-${epoch}`,
    grant,
    ids: matchIds(grant.scope),
    epoch,
    sequence: 0,
    pending: false,
    paused: false,
    revoked: false
  }
}

export function bindingConflicts(
  bindings: Iterable<Binding>,
  ids: readonly string[],
  exceptId?: string
): NonNullable<LocalModulePreview['conflicts']> {
  const conflicts: NonNullable<LocalModulePreview['conflicts']> = []
  const requested = new Set(ids)
  const reported = new Set<string>()
  for (const binding of bindings) {
    if (binding.id === exceptId) {
      continue
    }
    const inspect = (claimed: readonly string[]) => {
      for (const id of claimed) {
        if (requested.has(id)) {
          const pair = `${id}\0${binding.id}`
          if (!reported.has(pair)) {
            reported.add(pair)
            conflicts.push({ moduleId: id, bindingId: binding.id })
          }
        }
      }
    }
    const active = binding.active?.ids
    if (active) {
      inspect(active)
    }
    if (!binding.revoked && active !== binding.ids) {
      inspect(binding.ids)
    }
  }
  return conflicts
}

export function bindingStatus(
  binding: Binding,
  revision: number,
  pending: boolean
): LocalModuleBindingStatus {
  const { id, grant, ids, activeRevision, diagnostics, compileMs, commitMs } = binding
  return {
    id,
    root: grant.scope.root,
    selection: grant.selection,
    moduleIds: [...ids],
    state: binding.revoked
      ? 'error'
      : pending
        ? 'building'
        : binding.paused
          ? 'paused'
          : diagnostics && !binding.staged
            ? 'error'
            : 'active',
    activeRevision,
    pendingRevision: pending ? revision + 1 : undefined,
    diagnostics,
    timing: compileMs !== undefined || commitMs !== undefined ? { compileMs, commitMs } : undefined,
    revisions: {
      desired: pending || binding.staged ? revision + 1 : activeRevision,
      staged: binding.staged ? binding.staged.plan.graphRevision + 1 : undefined,
      active: activeRevision,
      lastGood: activeRevision
    },
    plan: binding.staged?.plan
  }
}

export function validateBuild(input: LocalModuleBuildInput, build: LocalModuleBuild): void {
  if (
    input.bindingId !== build.bindingId ||
    input.epoch !== build.epoch ||
    input.sequence !== build.sequence ||
    input.baseRevision !== build.baseRevision
  ) {
    throw new Error('The local module compiler returned a stale or mismatched build.')
  }
  for (const { id } of build.modules) {
    if (!Object.hasOwn(input.sources, sourceModuleId(id))) {
      throw new Error(`The local module compiler returned an unapproved module: ${id}`)
    }
  }
}

function sameNames(previous: readonly string[], next: readonly string[]): boolean {
  return previous.length === next.length && previous.every((name, index) => name === next[index])
}

function sameImports(previous: LocalModuleImport[], next: LocalModuleImport[]): boolean {
  return (
    previous.length === next.length &&
    previous.every((edge, index) => {
      const candidate = next[index]
      return (
        candidate !== undefined &&
        candidate.spec === edge.spec &&
        candidate.key === edge.key &&
        candidate.lazy === edge.lazy &&
        candidate.reexport === edge.reexport &&
        sameNames(edge.names, candidate.names)
      )
    })
  )
}

export function sameVersion(current: BindingVersion | undefined, next: BindingVersion): boolean {
  if (
    !current ||
    current.grant !== next.grant ||
    current.ids.length !== next.ids.length ||
    current.build.modules.length !== next.build.modules.length ||
    current.ids.some((id, index) => id !== next.ids[index])
  ) {
    return false
  }
  const previous = current.build.modules
  let byId: ReadonlyMap<string, LocalModuleBuild['modules'][number]> | undefined
  return next.build.modules.every((nextModule, index) => {
    const expected = previous[index]
    const module =
      expected?.id === nextModule.id
        ? expected
        : (byId ??= new Map(previous.map((entry) => [entry.id, entry]))).get(nextModule.id)
    return (
      module !== undefined &&
      module.digest === nextModule.digest &&
      module.hash === nextModule.hash &&
      module.kind === nextModule.kind &&
      module.style?.hash === nextModule.style?.hash &&
      sameNames(module.exports, nextModule.exports) &&
      ((!module.requires && !nextModule.requires) ||
        sameNames(module.requires ?? [], nextModule.requires ?? [])) &&
      sameImports(module.imports, nextModule.imports)
    )
  })
}
