import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { decodeTextWithByteOrderMark } from '../../shared/byte-order-mark'
import type { WorkflowDetail } from '../../shared/issues/workflows/workflow-run-types'
import { workflowStarterById } from '../../shared/issues/workflows/workflow-starters'
import type { WorkflowDefinition } from '../../shared/issues/workflows/workflow-types'
import {
  applyWorkflowPatchToYaml,
  parseWorkflowYaml,
  serializeWorkflow
} from '../../shared/issues/workflows/workflow-yaml'
import { readStdinBytes } from '../flag-or-stdin-payload'
import { RuntimeClientError } from '../runtime-client'

const MAX_SLUG_LENGTH = 60

export type DefinitionPatch = Partial<
  Pick<WorkflowDefinition, 'name' | 'maxActive' | 'approval' | 'claimsIssue'>
>

/** The text of a workflow file given as a path, or `-` for stdin. */
export async function readWorkflowFile(path: string, cwd: string): Promise<string> {
  const bytes =
    path === '-'
      ? await readStdinBytes('workflow')
      : await readFile(isAbsolute(path) ? path : join(cwd, path))
  const text = decodeTextWithByteOrderMark(bytes)
  if (text === undefined) {
    throw new RuntimeClientError(
      'invalid_argument',
      `${path === '-' ? 'stdin' : path} is UTF-32 text. Save it as UTF-8 and try again.`
    )
  }
  return text
}

/** The `id` a workflow file declares, which becomes its slug; null when it declares none. */
export function declaredWorkflowId(yaml: string): string | null {
  try {
    const raw: unknown = parseYaml(yaml)
    return typeof raw === 'object' && raw !== null && 'id' in raw && typeof raw.id === 'string'
      ? raw.id
      : null
  } catch {
    return null
  }
}

function slugFromName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, '')
  return slug.length > 0 ? slug : 'workflow'
}

function freeSlug(base: string, taken: ReadonlySet<string>): string {
  let slug = base
  for (let suffix = 2; taken.has(slug); suffix += 1) {
    slug = `${base}-${suffix}`
  }
  return slug
}

/** A starter's YAML under a slug nobody has taken, named `name` when given. */
export function starterWorkflowYaml(
  template: string,
  name: string | undefined,
  taken: ReadonlySet<string>
): string {
  const starter = workflowStarterById(template)
  if (!starter) {
    throw new RuntimeClientError('invalid_argument', `Unknown --template ${template}`)
  }
  const id = freeSlug(name === undefined ? starter.definition.id : slugFromName(name), taken)
  return serializeWorkflow({ ...starter.definition, id, name: name ?? starter.definition.name })
}

/**
 * A file's YAML for a new workflow. A file that declares a slug someone already has would edit
 * that workflow, so it is refused; `name` renames what the file describes.
 */
export function newWorkflowYaml(
  yaml: string,
  name: string | undefined,
  taken: ReadonlySet<string>
): string {
  const declared = declaredWorkflowId(yaml)
  if (declared !== null && taken.has(declared)) {
    throw new RuntimeClientError('conflict', `A workflow named ${declared} already exists`, {
      reason: 'workflow_exists',
      nextSteps: [`Edit it with: quirky issue workflow edit ${declared} --file <path>`]
    })
  }
  if (name === undefined) {
    return yaml
  }
  const id = declared ?? freeSlug(slugFromName(name), taken)
  const { definition } = parseWorkflowYaml(id, yaml)
  return definition ? applyWorkflowPatchToYaml(yaml, { ...definition, id, name }) : yaml
}

/** The workflow's working copy with the changed fields written into it, keeping its comments and layout. */
export function patchedWorkflowYaml(detail: WorkflowDetail, patch: DefinitionPatch): string {
  return applyWorkflowPatchToYaml(detail.yaml, { ...detail.definition, ...patch })
}
