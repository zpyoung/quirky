import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { startGateway, gatewayEnv } from './gateway-process.mjs'
import { openNative, openPrivate } from './gateway-client.mjs'

export const BASE_SETTINGS = {
  plugin_auto_update: false,
  memory_provider: 'notes',
  approval_mode: 'smart'
}

/** Creates a disposable profile directory seeded with settings before its owner first starts. */
export function makeProfile(root, name, { settings = {}, mcpUrl } = {}) {
  const dir = join(root, 'profiles', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'agent-settings.json'),
    JSON.stringify({ ...BASE_SETTINGS, ...settings }, null, 2)
  )
  if (mcpUrl) {
    writeFileSync(join(dir, 'mcp-endpoint.json'), JSON.stringify({ url: mcpUrl }))
  }
  return dir
}

/**
 * Registers bots exactly as `Library::create_bot` lays them out, because the gateway has no bot
 * creation RPC: roster row plus owner id in bots.json, an owner marker, SOUL.md and a settings copy.
 */
export function seedBots(profileDir, names) {
  const roster = { bots: [], profile_owners: {} }
  const mainSettings = readFileSync(join(profileDir, 'agent-settings.json'), 'utf8')
  for (const name of names) {
    const owner = `bot-owner-${randomUUID()}`
    const dir = join(profileDir, 'profiles', name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '.hermes-bot-owner.json'), JSON.stringify({ name, id: owner }))
    writeFileSync(join(dir, 'SOUL.md'), `# ${name}\n\nYou are ${name}, a named Hermes agent.\n`)
    writeFileSync(join(dir, 'agent-settings.json'), mainSettings)
    roster.bots.push({
      name,
      display_name: name,
      emoji: '',
      description: `Qualification bot ${name}`,
      created_at: new Date().toISOString()
    })
    roster.profile_owners[name] = owner
  }
  writeFileSync(join(profileDir, 'bots.json'), JSON.stringify(roster, null, 2))
}

/** Starts a standalone per-profile owner on loopback port 0 under the qualification sandbox. */
export async function launchOwner(ctx, profileDir, { label, extraEnv = {} } = {}) {
  const env = gatewayEnv(ctx.root, {
    HERMES_RUST_DATA_DIR: profileDir,
    HERMES_HOME: join(ctx.root, 'hermes-home'),
    HERMES_RUST_BASE_URL: ctx.provider.baseUrl,
    HERMES_RUST_MODEL: 'mq-fixture',
    HERMES_RUST_API_KEY: `mq-key-${label}`,
    NO_PROXY: '127.0.0.1,localhost',
    ...extraEnv
  })
  const handle = await startGateway({
    binary: ctx.binary,
    args: ['gateway', 'run', '--host', '127.0.0.1', '--port', '0', '--data-dir', profileDir],
    env,
    sandboxProfile: ctx.sandboxProfile,
    logPath: join(ctx.root, 'logs', `${label}-${Date.now()}.stderr.log`)
  })
  const tokenFile = handle.startup.token_file
  handle.token = tokenFile && existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8').trim() : null
  handle.profileDir = profileDir
  handle.label = label
  ctx.secrets.push(handle.token)
  return handle
}

export async function nativeSocket(handle) {
  return openNative(handle.startup, handle.token)
}

export async function privateSocket(handle) {
  return openPrivate(handle.startup, handle.profileDir)
}

/** Creates a session on an attached native socket. */
export async function createSession(client, workspace, title) {
  return client.request('session.create', {
    request_id: `create-${randomUUID()}`,
    source: 'gui',
    title,
    cwd: workspace,
    model: 'mq-fixture'
  })
}

/**
 * Submits one turn and settles it: approves or denies each approval request as `decide` says,
 * and resolves with the terminal message.complete plus timing marks.
 */
export async function runTurn(
  client,
  sessionId,
  text,
  { decide = () => 'once', timeoutMs = 60_000, submission } = {}
) {
  const from = client.events.length
  const submittedAt = performance.now()
  const reply = await client.call('prompt.submit', {
    session_id: sessionId,
    submission_id: submission ?? `submit-${randomUUID()}`,
    text
  })
  if (reply.error) {
    return { error: reply.error, reply }
  }
  const approvals = []
  const deadline = Date.now() + timeoutMs
  let seen = from
  for (;;) {
    if (Date.now() > deadline) {
      throw new Error(`turn did not settle: ${text}`)
    }
    const ev = await client.waitEvent(
      (e) =>
        e.session_id === sessionId &&
        (e.type === 'message.complete' || e.type === 'approval.request'),
      Math.max(1, deadline - Date.now()),
      { fromIndex: seen }
    )
    seen = client.events.indexOf(ev) + 1
    if (ev.type === 'approval.request') {
      const choice = decide(ev.payload)
      const generation = ev.execution_generation ?? ev.payload?.execution_generation
      const res = await client.call('approval.respond', {
        session_id: sessionId,
        prompt_id: ev.payload.prompt_id,
        execution_generation: generation,
        choice
      })
      approvals.push({ tool: ev.payload.tool_name, choice, reply: res.result ?? res.error })
      continue
    }
    const events = client.eventsFor(sessionId, from)
    const firstDelta = events.find((e) => e.type === 'message.delta')
    return {
      reply: reply.result,
      complete: ev,
      status: ev.payload?.status,
      text: ev.payload?.text,
      approvals,
      eventTypes: [...new Set(events.map((e) => e.type))],
      submitToFirstDeltaMs: firstDelta ? firstDelta.receivedAt - submittedAt : null,
      submitToCompleteMs: ev.receivedAt - submittedAt,
      submittedAt
    }
  }
}
