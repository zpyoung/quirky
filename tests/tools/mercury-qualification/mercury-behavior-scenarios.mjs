import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { listTree, processTree } from './gateway-process.mjs'
import { FakeQuirkyMcp } from './fake-services.mjs'
import {
  makeProfile,
  seedBots,
  nativeSocket,
  privateSocket,
  createSession,
  runTurn
} from './mercury-profiles.mjs'
import { sanitize, shapeOf } from './sanitize.mjs'

/**
 * Runs scenarios M06-M13 (bots, skills, delegation, MCP, restrictions, crash, sandbox) against
 * the shared Mercury harness. `getAvatar` returns the live owner handle because M05 replaces it.
 */
export async function runBehaviorScenarios({
  scenario,
  recorded,
  record,
  launch,
  check,
  statusFrom,
  provider,
  root,
  workspace,
  ids,
  out,
  avatarDir,
  round,
  getAvatar
}) {
  await scenario('M06', 'Two bots keep isolated memories inside one Avatar profile', async () => {
    const failures = []
    const partial = []
    const botRoot = makeProfile(root, 'botroot')
    seedBots(botRoot, ['bot-a', 'bot-b'])
    const owner = await launch(botRoot, 'botroot')
    const p = await privateSocket(owner)
    const listed = await recorded(p, 'bots.list')
    const bots = listed.result?.bots ?? []
    check(bots.length === 2, `bots.list returned ${bots.length}`, failures)
    const facts = {}
    const sessions = {}
    for (const bot of bots) {
      const factId = `${bot.name}-fact`
      provider.registerFact(factId, `MQ-FACT-${bot.name.toUpperCase()}-${randomUUID().slice(0, 8)}`)
      facts[bot.name] = factId
      const opened = await recorded(p, 'bots.open', { bot_id: bot.id })
      sessions[bot.name] = opened.result?.session_id
      await p.request('session.resume', { session_id: sessions[bot.name] })
      const r = await runTurn(p, sessions[bot.name], `[[mq:remember fact=${factId}]] Remember.`)
      check(r.text === 'MEMORY_STORED', `${bot.name} memory turn said ${r.text}`, failures)
    }
    const seen = {}
    for (const bot of bots) {
      const r = await runTurn(p, sessions[bot.name], '[[mq:recall]] What do you know?')
      seen[bot.name] = r.text
      const own = facts[bot.name]
      const other = Object.values(facts).find((f) => f !== own)
      check(r.text?.includes(own), `${bot.name} cannot recall its own memory`, failures)
      check(!r.text?.includes(other), `${bot.name} sees the other bot's memory`, failures)
    }
    const avatarSession = await createSession(p, workspace, 'Owner view')
    const ownerRecall = await runTurn(
      p,
      avatarSession.session_id,
      '[[mq:recall]] What do you know?'
    )
    check(
      !Object.values(facts).some((f) => ownerRecall.text?.includes(f)),
      'profile owner session sees bot memories',
      failures
    )
    const leaks = provider.requests.filter(
      (r) => r.factsSeen.length > 1 && r.factsSeen.some((f) => f.startsWith('bot-'))
    )
    check(
      leaks.length === 0,
      `${leaks.length} provider requests carried more than one bot's memory`,
      failures
    )
    const files = Object.fromEntries(
      bots.map((b) => [
        b.name,
        existsSync(join(botRoot, 'profiles', b.name, 'memories', 'MEMORY.md'))
      ])
    )
    partial.push(
      'bots were registered by seeding bots.json because the gateway exposes no bot creation RPC'
    )
    p.close()
    await owner.stop()
    return {
      status: statusFrom(failures, partial),
      evidence: {
        failures,
        seen,
        owner_recall: ownerRecall.text,
        per_bot_memory_files: files,
        provider_requests_with_cross_bot_facts: leaks.length,
        profile_layout: listTree(botRoot).filter((l) => !l.includes('sessions/'))
      },
      notes: partial.join('; ')
    }
  })

  await scenario(
    'M07',
    'Reviewed skill revision: propose, review, approve, edit with revision fence',
    async () => {
      const failures = []
      const p = await privateSocket(getAvatar())
      const s = await createSession(p, workspace, 'Skills')
      const proposed = await runTurn(p, s.session_id, '[[mq:skill name=mq-review rev=1]] Propose.')
      check(
        proposed.text === 'SKILL_PROPOSED',
        `create proposal turn said ${proposed.text}`,
        failures
      )
      const skillFile = join(avatarDir, 'skills', 'mq-review', 'SKILL.md')
      const list1 = await recorded(p, 'skill.review.list')
      const review1 = (list1.result?.reviews ?? [])[0]
      check(!!review1, 'no pending review after proposal', failures)
      const get1 = await recorded(p, 'skill.review.get', { proposal_id: review1?.id })
      const stale = await p.call('skill.review.approve', {
        proposal_id: review1?.id,
        expected_revision: (review1?.revision ?? 1) + 99
      })
      record('skill.review.approve', { stale: true }, stale)
      check(!!stale.error, 'approval with a stale review revision was accepted', failures)
      const ok1 = await recorded(p, 'skill.review.approve', {
        proposal_id: review1?.id,
        expected_revision: review1?.revision
      })
      check(
        ok1.result?.status === 'approved',
        `approve reply ${JSON.stringify(ok1.result ?? ok1.error)}`,
        failures
      )
      const edit = await runTurn(
        p,
        s.session_id,
        '[[mq:skill name=mq-review rev=2 edit=1]] Revise.'
      )
      const list2 = await p.call('skill.review.list')
      const review2 = (list2.result?.reviews ?? [])[0]
      const reject = review2
        ? await recorded(p, 'skill.review.reject', {
            proposal_id: review2.id,
            expected_revision: review2.revision
          })
        : null
      const edit2 = await runTurn(
        p,
        s.session_id,
        '[[mq:skill name=mq-review rev=3 edit=1]] Revise again.'
      )
      const list3 = await p.call('skill.review.list')
      const review3 = (list3.result?.reviews ?? [])[0]
      const ok3 = review3
        ? await p.call('skill.review.approve', {
            proposal_id: review3.id,
            expected_revision: review3.revision
          })
        : null
      const managedDirs = listTree(avatarDir)
        .filter((l) => /skill/i.test(l))
        .slice(0, 40)
      p.close()
      check(!!review2 && !reject?.error, 'edit proposal could not be rejected', failures)
      check(!!review3 && !ok3?.error, 'second edit could not be approved', failures)
      return {
        status: statusFrom(failures),
        evidence: {
          failures,
          outcome: {
            staged_for_review: !!review1,
            approved_applied: ok1.result?.status === 'approved',
            stale_refused: !!stale.error
          },
          create_turn: proposed.text,
          edit_turn: edit.text,
          edit2_turn: edit2.text,
          stale_approval: stale.error?.data?.reason ?? null,
          review_change_shape: shapeOf(get1.result),
          skill_paths: managedDirs,
          skill_file_present: existsSync(skillFile)
        }
      }
    }
  )

  await scenario(
    'M08',
    'Bounded delegation: children run, depth and fan-out are capped',
    async () => {
      const failures = []
      const a = await nativeSocket(getAvatar())
      const s = await createSession(a, workspace, 'Delegation')
      const before = provider.requests.length
      const two = await runTurn(a, s.session_id, '[[mq:delegate tasks=2]] Fan out.', {
        timeoutMs: 90_000
      })
      const children = provider.requests
        .slice(before)
        .filter((r) => r.subagent && r.scenario === 'child')
      check(two.text === 'DELEGATION_OK', `delegation turn said ${two.text}`, failures)
      check(children.length === 2, `${children.length} child requests for 2 tasks`, failures)
      const childTools = children[0]?.tools ?? []
      const before2 = provider.requests.length
      const deep = await runTurn(a, s.session_id, '[[mq:delegate child=child-recurse]] Go deep.', {
        timeoutMs: 90_000
      })
      const deepReqs = provider.requests.slice(before2).filter((r) => r.subagent)
      const grandchildren = deepReqs.filter((r) => r.scenario === 'child')
      check(
        grandchildren.length === 0,
        `depth cap allowed ${grandchildren.length} grandchild requests`,
        failures
      )
      const before3 = provider.requests.length
      const wide = await runTurn(a, s.session_id, '[[mq:delegate tasks=7]] Too wide.', {
        timeoutMs: 90_000
      })
      const wideChildren = provider.requests.slice(before3).filter((r) => r.subagent).length
      check(wideChildren <= 6, `${wideChildren} children started for 7 tasks`, failures)
      a.close()
      return {
        status: statusFrom(failures),
        evidence: {
          failures,
          outcome: {
            children: children.length,
            depth_capped: grandchildren.length === 0,
            fanout_capped: wideChildren <= 6
          },
          two_tasks: two.text,
          child_requests: children.length,
          child_offered_delegate_task: childTools.includes('delegate_task'),
          deep: deep.text,
          grandchild_requests: grandchildren.length,
          seven_tasks: wide.text,
          seven_task_children: wideChildren
        }
      }
    }
  )

  await scenario(
    'M09',
    'Quirky MCP pipeline proposal: approval gate, single effect, denial',
    async () => {
      const failures = []
      const mcp = await new FakeQuirkyMcp('avatar').listen()
      const dir = makeProfile(root, 'mcp', { mcpUrl: mcp.url })
      const owner = await launch(dir, 'mcp')
      const a = await nativeSocket(owner)
      const s = await createSession(a, workspace, 'Pipeline')
      const ok = await runTurn(a, s.session_id, '[[mq:mcp]] Propose the pipeline.', {
        decide: () => 'once',
        submission: 'mcp-once'
      })
      const offered = provider.forScenario('mcp')[0]?.tools ?? []
      check(
        offered.includes('mcp__quirky_pipeline_propose'),
        `MCP tool not offered: ${offered.join(',')}`,
        failures
      )
      check(ok.text === 'PIPELINE_RAN', `approved MCP turn said ${ok.text}`, failures)
      check(ok.approvals.length === 1, `MCP call asked ${ok.approvals.length} approvals`, failures)
      const afterOk = mcp.calls.length
      check(afterOk === 1, `${afterOk} MCP effects for one approved call`, failures)
      const retry = await a.call('prompt.submit', {
        session_id: s.session_id,
        submission_id: 'mcp-once',
        text: '[[mq:mcp]] Propose the pipeline.'
      })
      await new Promise((r) => setTimeout(r, 1000))
      check(mcp.calls.length === afterOk, 'submission retry repeated the MCP effect', failures)
      const denied = await runTurn(a, s.session_id, '[[mq:mcp]] Propose again.', {
        decide: () => 'deny'
      })
      check(denied.text === 'PIPELINE_DENIED', `denied MCP turn said ${denied.text}`, failures)
      check(mcp.calls.length === afterOk, 'denied MCP call still reached the server', failures)
      a.close()
      await owner.stop()
      await mcp.close()
      return {
        status: statusFrom(failures),
        evidence: {
          failures,
          outcome: {
            effects: mcp.calls.length,
            approval_gate: ok.approvals.length === 1 && denied.text === 'PIPELINE_DENIED'
          },
          offered_mcp_tools: offered.filter((t) => t.startsWith('mcp__')),
          mcp_effects: mcp.calls.length,
          mcp_rpc_sequence: [...new Set(mcp.rpc)],
          retry_admission_reused: retry.result?.admission_id === ok.reply.admission_id
        }
      }
    }
  )

  await scenario(
    'M10',
    'Tool denial by profile policy hides and refuses disabled tools',
    async () => {
      const failures = []
      const dir = makeProfile(root, 'restricted', {
        settings: {
          terminal_tools: false,
          file_tools: false,
          memory_tool: false,
          skill_tools: false
        }
      })
      const owner = await launch(dir, 'restricted')
      const a = await nativeSocket(owner)
      const s = await createSession(a, workspace, 'Restricted')
      const r = await runTurn(a, s.session_id, '[[mq:terminal file=mq-restricted.txt]] Try.', {
        decide: () => 'once'
      })
      const req = provider.requests.find((x) => x.auth === 'mq-key-restricted')
      const offered = req?.tools ?? []
      check(!offered.includes('terminal'), 'disabled terminal tool still offered', failures)
      check(!existsSync(join(workspace, 'mq-restricted.txt')), 'disabled tool still ran', failures)
      check(r.text === 'TOOL_DENIED', `forced disabled-tool call said ${r.text}`, failures)
      a.close()
      await owner.stop()
      return {
        status: statusFrom(failures),
        evidence: {
          failures,
          outcome:
            !offered.includes('terminal') && !existsSync(join(workspace, 'mq-restricted.txt'))
              ? 'denied_no_effect'
              : 'ran',
          offered_tools: offered,
          forced_call: r.text,
          approvals_asked: r.approvals.length
        }
      }
    }
  )

  await scenario(
    'M11',
    'Scheduled wake fires once and manual trigger retries are idempotent',
    async () => {
      const failures = []
      const p = await privateSocket(getAvatar())
      const created = await recorded(p, 'cron.manage', {
        action: 'create',
        name: 'mq-wake',
        prompt: '[[mq:wake]] Wake up.',
        schedule: 'in 1m',
        deliver: 'local'
      })
      const jobId = created.result?.job_id
      check(
        !!jobId,
        `cron create reply ${JSON.stringify(created.result ?? created.error)}`,
        failures
      )
      const t0 = Date.now()
      while (provider.forScenario('wake').length === 0 && Date.now() - t0 < 110_000) {
        await new Promise((r) => setTimeout(r, 1000))
      }
      const firedAfterS = provider.forScenario('wake').length
        ? Math.round((Date.now() - t0) / 1000)
        : null
      check(firedAfterS !== null, 'scheduled job never fired', failures)
      await new Promise((r) => setTimeout(r, 35_000))
      const scheduledCount = provider.forScenario('wake').length
      check(
        scheduledCount === 1,
        `one-shot job reached the provider ${scheduledCount} times`,
        failures
      )
      const every = await p.call('cron.manage', {
        action: 'create',
        name: 'mq-manual',
        prompt: '[[mq:wake]] Manual.',
        schedule: '0 9 1 1 *',
        deliver: 'local'
      })
      const manualId = every.result?.job_id
      const t1 = await recorded(p, 'cron.trigger', { job_id: manualId, request_id: 'mq-trigger-1' })
      await new Promise((r) => setTimeout(r, 3000))
      const t2 = await p.call('cron.trigger', { job_id: manualId, request_id: 'mq-trigger-1' })
      await new Promise((r) => setTimeout(r, 3000))
      const afterTrigger = provider.forScenario('wake').length
      check(
        t1.result?.run_id && t1.result.run_id === t2.result?.run_id,
        'trigger retry produced a different run',
        failures
      )
      check(
        afterTrigger === scheduledCount + 1,
        `two identical triggers produced ${afterTrigger - scheduledCount} runs`,
        failures
      )
      const inbox = await p.call('inbox.list', { limit: 10 })
      const list = await p.call('cron.manage', { action: 'list' })
      p.close()
      return {
        status: statusFrom(failures),
        evidence: {
          failures,
          outcome: { scheduled_runs: scheduledCount, trigger_runs: afterTrigger - scheduledCount },
          fired_after_s: firedAfterS,
          scheduled_runs: scheduledCount,
          trigger_runs: afterTrigger - scheduledCount,
          trigger_status: t1.result?.status ?? null,
          delivery: sanitize(t1.result?.delivery ?? null, ids),
          inbox_items: inbox.result?.total_count ?? null,
          jobs_listed: list.result?.count ?? null
        }
      }
    }
  )

  await scenario(
    'M12',
    'Crash mid-turn: no automatic replay, unknown outcome held until resolved',
    async () => {
      const failures = []
      const dir = makeProfile(root, 'crash')
      let owner = await launch(dir, 'crash')
      const a = await nativeSocket(owner)
      const s = await createSession(a, workspace, 'Crash')
      const from = a.events.length
      const sub = await a.request('prompt.submit', {
        session_id: s.session_id,
        submission_id: 'crash-slow',
        text: '[[mq:slow]] crash me'
      })
      await a.waitEvent(
        (e) => e.session_id === s.session_id && e.type === 'message.delta',
        15_000,
        {
          fromIndex: from
        }
      )
      const providerBefore = provider.forScenario('slow').length
      owner.child.kill('SIGKILL')
      await new Promise((r) => owner.child.once('exit', r))
      owner = await launch(dir, 'crash')
      const b = await nativeSocket(owner)
      const resumed = await b.request('session.resume', { session_id: s.session_id })
      const receipt = await recorded(b, 'prompt.receipt', {
        session_id: s.session_id,
        admission_id: sub.admission_id,
        include_result: true
      })
      await new Promise((r) => setTimeout(r, 2000))
      check(
        provider.forScenario('slow').length === providerBefore,
        'owner replayed the crashed turn to the provider',
        failures
      )
      const blocked = await b.call('prompt.submit', {
        session_id: s.session_id,
        submission_id: 'crash-after',
        text: '[[mq:hello reply=AFTER]]'
      })
      const generation = receipt.result?.execution_generation ?? resumed.execution_generation
      const resolve = await recorded(b, 'prompt.resolve_unknown', {
        session_id: s.session_id,
        admission_id: sub.admission_id,
        execution_generation: generation
      })
      await new Promise((r) => setTimeout(r, 2000))
      const after = await b.call('prompt.receipt', {
        session_id: s.session_id,
        admission_id: sub.admission_id,
        include_result: true
      })
      b.close()
      a.close()
      await owner.stop()
      return {
        status: statusFrom(failures),
        evidence: {
          failures,
          receipt_after_crash: sanitize(receipt.result ?? receipt.error, ids),
          submit_while_unknown: sanitize(blocked.result ?? blocked.error, ids),
          resolve: sanitize(resolve.result ?? resolve.error, ids),
          receipt_after_resolve: after.result?.status ?? null
        }
      }
    }
  )

  await scenario(
    'M13',
    'Runtime dependencies: no Python, no personal home, loopback only',
    async () => {
      const failures = []
      const pid = getAvatar().child.pid
      const tree = processTree(pid)
      let lsof = ''
      try {
        lsof = execFileSync('/usr/sbin/lsof', ['-n', '-P', '-p', String(pid)], { encoding: 'utf8' })
      } catch (e) {
        lsof = String(e.stdout ?? '')
      }
      const files = [
        ...new Set(
          lsof
            .split('\n')
            .slice(1)
            .map((l) => l.split(/\s+/).slice(8).join(' '))
            .filter(Boolean)
        )
      ]
      const outside = files.filter(
        (f) =>
          f.startsWith('/') &&
          !f.startsWith(root) &&
          !f.startsWith(`/private${root}`) &&
          !/^\/(usr\/lib|System|dev|private\/var\/db\/timezone|Library\/Preferences\/Logging)/.test(
            f
          )
      )
      check(
        !files.some((f) => /python/i.test(f)),
        'gateway has a Python file open or mapped',
        failures
      )
      check(
        tree.length === 1,
        `gateway has ${tree.length - 1} child processes while idle`,
        failures
      )
      const nets = lsof.split('\n').filter((l) => /TCP|UDP/.test(l))
      const nonLoopback = nets.filter((l) => !/127\.0\.0\.1|localhost|\[::1\]/.test(l))
      check(nonLoopback.length === 0, 'non-loopback socket open', failures)
      writeFileSync(
        join(out, 'fixtures', 'runtime-open-files.json'),
        JSON.stringify(
          sanitize({ files, outside_disposable_root: outside, sockets: nets }, ids),
          null,
          2
        )
      )
      return {
        status: statusFrom(failures),
        evidence: {
          failures,
          sandboxed: true,
          sandbox_denies: [
            'python* / pip / uv / hermes-python-host exec',
            '/Users, /opt/homebrew, /usr/local, Python.framework, /Applications',
            'all non-loopback network'
          ],
          child_processes: tree.length - 1,
          open_files_outside_root: sanitize(outside, ids),
          sockets: nets.length
        }
      }
    }
  )
}
