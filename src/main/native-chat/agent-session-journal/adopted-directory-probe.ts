import { dirname } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { pickAllowedEnv, RUNTIME_ENV_ALLOWLIST } from '../../ai-vault/session-scanner-service-env'

export const ADOPTED_DIRECTORY_PROBE_TIMEOUT_MS = 5_000
export const ADOPTED_DIRECTORY_PROBE_MAX_OUTPUT_BYTES = 4_096

// Static source travels in both host bundles; paths stay stdin data, never executable text.
export const ADOPTED_DIRECTORY_PROBE_SOURCE = String.raw`
const {realpath, stat} = require('node:fs/promises');
const {isAbsolute, dirname, join, relative, sep} = require('node:path');
// Match normalizeRuntimePathForComparison; never resolve or normalize source dot segments.
function comparison(raw) {
  const path = raw.normalize('NFC').replace(/\/+/g, '/');
  return path === '/' ? path : path.replace(/\/+$/, '');
}
async function main() {
  process.stdin.setEncoding('utf8');
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const request = JSON.parse(input);
  if (request.version !== 1 || typeof request.workspaceCwd !== 'string' ||
      typeof request.sourceCwd !== 'string' || !isAbsolute(request.workspaceCwd)) throw Error('invalid request');
  const workspace = request.workspaceCwd;
  const source = comparison(request.sourceCwd.trim());
  if (request.allowSubfolder) {
    const recorded = request.sourceCwd.trim();
    if (!isAbsolute(recorded) || recorded.split(sep).some(part => part === '.' || part === '..')) {
      process.stdout.write(JSON.stringify({version:1, matched:false}));
      return;
    }
    const [root, target, info] = await Promise.all([realpath(workspace), realpath(recorded), stat(recorded)]);
    const suffix = relative(root, target);
    const matched = info.isDirectory() && !isAbsolute(suffix) &&
      suffix !== '..' && !suffix.startsWith('..' + sep);
    process.stdout.write(JSON.stringify({
      version:1, matched, launchDirectory: matched && suffix ? join(workspace, suffix) : undefined
    }));
    return;
  }
  let prefix = workspace;
  let unavailable = false;
  for (;;) {
    const resolved = await realpath(prefix).catch(() => { unavailable = true; return null; });
    const suffix = workspace.slice(prefix.length);
    const candidate = resolved && (suffix
      ? (resolved.endsWith(sep) ? resolved.slice(0, -1) : resolved) +
        (suffix.startsWith(sep) ? '' : sep) + suffix
      : resolved);
    if (candidate && comparison(candidate) === source) {
      process.stdout.write(JSON.stringify({version:1, matched:true}));
      return;
    }
    const parent = dirname(prefix);
    if (parent === prefix) break;
    prefix = parent;
  }
  if (unavailable) throw Error('unavailable directory verification');
  process.stdout.write(JSON.stringify({version:1, matched:false}));
}
main().catch(() => { process.exitCode = 1; });
`

/** Logical requests finish independently; process-host retains each child until its close callback. */
export class AdoptedDirectoryProbes {
  private readonly owned = new Set<object>()

  get ownedCount(): number {
    return this.owned.size
  }

  async matches(workspaceCwd: string, sourceCwd: string, signal?: AbortSignal): Promise<boolean> {
    return (await this.probe(workspaceCwd, sourceCwd, false, signal)).matched
  }

  async containedDirectory(
    workspaceCwd: string,
    sourceCwd: string,
    signal?: AbortSignal
  ): Promise<{ matched: boolean; launchDirectory?: string }> {
    return this.probe(workspaceCwd, sourceCwd, true, signal)
  }

  private async probe(
    workspaceCwd: string,
    sourceCwd: string,
    allowSubfolder: boolean,
    signal?: AbortSignal
  ): Promise<{ matched: boolean; launchDirectory?: string }> {
    const job = {}
    this.owned.add(job)
    const env = pickAllowedEnv(RUNTIME_ENV_ALLOWLIST, process.env, process.platform)
    env.ELECTRON_RUN_AS_NODE = '1'
    try {
      const result = await runProcess({
        program: process.execPath,
        args: ['-e', ADOPTED_DIRECTORY_PROBE_SOURCE],
        cwd: dirname(process.execPath),
        env,
        input: JSON.stringify({ version: 1, workspaceCwd, sourceCwd, allowSubfolder }),
        signal,
        timeoutMs: ADOPTED_DIRECTORY_PROBE_TIMEOUT_MS,
        maxOutputBytes: ADOPTED_DIRECTORY_PROBE_MAX_OUTPUT_BYTES,
        killOnOutputLimit: true,
        onChildTerminated: () => this.owned.delete(job)
      })
      if (signal?.aborted || result.timedOut || result.code !== 0 || result.outputTruncated) {
        throw new Error('The conversation directory could not be verified. Try Resume again.')
      }
      const value: unknown = JSON.parse(result.stdout)
      if (
        !value ||
        typeof value !== 'object' ||
        !('version' in value) ||
        value.version !== 1 ||
        !('matched' in value) ||
        typeof value.matched !== 'boolean'
      ) {
        throw new Error('Invalid directory verification response')
      }
      return {
        matched: value.matched,
        ...('launchDirectory' in value && typeof value.launchDirectory === 'string'
          ? { launchDirectory: value.launchDirectory }
          : {})
      }
    } catch {
      throw new Error('The conversation directory could not be verified. Try Resume again.')
    }
  }
}

export const adoptedDirectoryProbes = new AdoptedDirectoryProbes()
