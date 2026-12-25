import type { Page, CDPSession, Locator } from '@stablyai/playwright-test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { getQuirkyProfileDirectory } from '../../../src/main/quirky-profiles/profile-storage-paths'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../../src/shared/quirky-profiles'
import { test, expect } from './quirky-app'
const key = 'quirky.issues'
const project = resolve('plugins/issues')
type Archive = 'empty' | 'history' | 'automation'
export async function prepareIssueArchive(directory: string, archive: Archive = 'empty') {
  const profile = getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, directory)
  await mkdir(join(profile, 'issues'), { recursive: true })
  const rehearsal = await runProcess({
    program: process.execPath,
    cwd: project,
    env: process.env,
    timeoutMs: 30000,
    args: [
      '--input-type=module',
      '-e',
      `
        import assert from 'node:assert/strict'
        import {DatabaseSync} from 'node:sqlite'
        import {readFileSync,renameSync} from 'node:fs'
        import {join} from 'node:path'
        import {setup} from './src/import/setup.mjs'
        import {upgradePrivateCopy} from './src/import/backfill.mjs'
        import {digest} from './src/profile.mjs'
        const profile=process.argv[1]
        const source=join(profile,'issues')
        const db=new DatabaseSync(join(source,'issues.db'))
        db.exec(readFileSync('src/import/v1.sql','utf8'))
        db.exec("PRAGMA user_version=1; INSERT INTO projects(project_key,prefix) VALUES('folder:archive','ARC')")
        if(process.argv[2]==='history'){
          const now=Date.now()
          const human=JSON.stringify({kind:'human'})
          db.prepare("UPDATE meta SET value='23' WHERE key='revision'").run()
          const archiveDecision=db.prepare("INSERT INTO decisions(uid,project_key,number,title,status,context,related_issue_uids_json,filed_by_json,revision,created_at,updated_at) VALUES (?,'folder:archive',?,?,'accepted',?,?,?,1,?,?)")
          for(let n=1;n<=40;n++){
            archiveDecision.run('decision-'+n,n,'Archive policy '+n,'Original review notes',JSON.stringify(['archive-uid']),human,now,now)
          }
          db.prepare("INSERT INTO issues VALUES ('archive-uid','folder:archive',41,'task','Review the archive','Check the migration', 'todo',NULL,'medium',NULL,?,NULL,7,?,?,?)").run(human,now-2,now,now)
          db.prepare("INSERT INTO activity VALUES ('archive-comment','archive-uid',?,?,'comment','Recorded before import',NULL,NULL)").run(now,human)
        }
        if(process.argv[2]==='automation'){
          const human=JSON.stringify({kind:'human'})
          const yaml=[
            'id: annotate','name: Annotate a new bug','claims_issue: false','approval: ask',
            'max_active: 1','trigger:','  type: issue','  match: { kind: [bug] }',
            '  accept_automation_filed: false','start: annotate','steps:','  annotate:',
            '    issue_action: { comment: "Please include reproduction steps." }','    next: end'
          ].join('\\n')
          const issue=db.prepare("INSERT INTO issues VALUES (?,'folder:archive',?,'bug',?,'','done',NULL,'medium',NULL,?,NULL,1,?,?,?)")
          const now=Date.now()
          for(let n=1;n<=26;n++){
            issue.run('issue-'+n,n,'Imported bug '+n,human,now,now,now)
          }
          upgradePrivateCopy(db)
          db.exec("INSERT INTO workflows(uid,project_key,slug,position,enabled,live_rev,created_at,updated_at) VALUES ('w','folder:archive','annotate',0,0,1,1,1)")
          db.prepare("INSERT INTO workflow_revisions(workflow_uid,rev,status,yaml,definition_json,content_hash,source,author_json,created_at) VALUES ('w',1,'live',?,'{}',?,'editor',?,1)").run(yaml,digest(yaml),human)
          const run=db.prepare("INSERT INTO workflow_runs(id,workflow_uid,workflow_rev,project_key,issue_uid,origin,claiming,state,started_by_json,created_at,updated_at,ended_at) VALUES (?,'w',1,'folder:archive',?,'manual',0,'done',?,?,?,?)")
          const event=db.prepare("INSERT INTO workflow_events(id,project_key,issue_uid,run_id,workflow_uid,at,kind,actor_json,summary) VALUES (?,'folder:archive',?,?,'w',?,'matched',?,?)")
          for(let n=1;n<=26;n++){
            const at=now-26+n
            run.run('run-'+n,'issue-'+n,human,at,at,at)
            event.run(n,'issue-'+n,'run-'+n,at,human,'Archived event '+n)
          }
        }
        db.close()
        const {approval}=await setup({profile})
        const report=await setup({profile,approval,action:'apply'})
        renameSync(source,join(profile,'old-offline'))
        const retry=await setup({profile,approval,action:'apply'})
        assert.deepEqual(retry, JSON.parse(JSON.stringify(report)))
        const automation=process.argv[2]==='automation'
        assert.equal(report.counts.issues,automation?26:process.argv[2]==='history'?1:0)
        assert.equal(report.counts.activity,process.argv[2]==='history'?1:0)
        if(automation){
          assert.equal(report.counts.workflow_runs,26)
          assert.equal(report.counts.workflow_events,26)
        }
        assert.equal(report.counts.decisions,process.argv[2]==='history'?40:0)
        const {counts,migration,sourceVersion,targetVersion,fingerprint}=report
        console.log(JSON.stringify({counts,migration,sourceVersion,targetVersion,fingerprint}))
      `,
      profile,
      archive
    ]
  })
  if (rehearsal.code !== 0) {
    throw new Error(rehearsal.stderr)
  }
  return JSON.parse(rehearsal.stdout)
}
export async function exerciseIssuePanel(
  page: Page,
  root: string,
  first: { hash: string },
  rebuild: (edit?: string | RegExp) => Promise<{ hash: string }>,
  archive: Archive = 'empty'
) {
  const frame = page.frameLocator('iframe[title="Issues"]')
  // Native pointer coordinates in hidden Electron can miss a sandboxed frame.
  const click = async (name: string | RegExp) => {
    const button = frame.getByRole('button', { name, exact: typeof name === 'string' })
    await expect(button).toBeVisible()
    await expect(button).toBeEnabled()
    await expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')
    await button.dispatchEvent('click')
  }
  const nextId = archive === 'history' ? 'ARC-42' : 'ARC-1'
  if (archive === 'history') {
    await expect(frame.getByRole('button', { name: /ARC-41.*Review the archive/ })).toBeVisible({
      timeout: 20000
    })
    await click(/ARC-41.*Review the archive/)
    await expect(frame.getByText('Recorded before import')).toBeVisible()
    await click('Back to issues')
  } else {
    await expect(frame.getByText('No issues here.', { exact: false })).toBeVisible({
      timeout: 20000
    })
  }
  await click('New issue')
  await expect(frame.getByRole('heading', { name: 'New issue' })).toBeVisible()
  await frame.getByLabel('Title', { exact: true }).fill('Remember the selected file')
  await frame.getByLabel('Description').fill('Switching tabs clears the selection.')
  await click('File issue')
  await expect(
    frame.getByRole('heading', { name: new RegExp(`${nextId} · Remember`) })
  ).toBeVisible()
  await frame.getByLabel('Comment', { exact: true }).fill('Found the cause')
  await click('Add comment')
  await expect(frame.getByText('Found the cause')).toBeVisible()
  await frame.getByLabel('Comment', { exact: true }).fill('Keep this draft')
  const cdp = await page.context().newCDPSession(page)
  const capture = (name: string) => captureIssuePanel(page, cdp, name)
  try {
    await capture('issues-detail')
    const started = Date.now()
    const html = join(root, 'src/ui/tracker.html')
    const triage = join(root, 'src/issues-triage.ts')
    const originalHtml = await readFile(html, 'utf8')
    const originalTriage = await readFile(triage, 'utf8')
    await writeFile(
      html,
      originalHtml.replace('Refresh issues', 'Refresh tracker').replace('>Refresh<', '>Reload<')
    )
    await writeFile(triage, originalTriage.replace('now - staleDays * DAY_MS', 'now + DAY_MS'))
    // the bundle may rename DAY_MS where several modules declare it.
    const changed = await rebuild(/\bnow \+ DAY_MS\d*\b/)
    expect(changed.hash).not.toBe(first.hash)
    await expect(frame.getByRole('button', { name: 'Reload', exact: true })).toBeVisible({
      timeout: 30000
    })
    await expect(frame.getByLabel('Comment', { exact: true })).toHaveValue('Keep this draft')
    const timing = { initial: first.hash, changed: changed.hash, reloadMs: Date.now() - started }
    console.log(JSON.stringify(timing))
    await click('Back to issues')
    await expect(
      frame.getByRole('button', { name: new RegExp(`${nextId}.*Remember`) })
    ).toBeVisible()
    await capture('issues-list')
    await click(/^Triage/)
    await expect(frame.getByRole('button', { name: new RegExp(`${nextId}.*Stale`) })).toBeVisible()
    await capture('issues-triage')
    await click(/^Reviews/)
    await expect(frame.getByRole('heading', { name: 'Owner review' })).toBeVisible()
    await frame.getByText('Import receipt', { exact: true }).dispatchEvent('click')
    await expect(frame.getByText(/native-to-plugin-v1/)).toBeVisible()
    await capture('issues-receipt')
    await click('Decisions')
    await click('New decision')
    await frame.getByLabel('Title', { exact: true }).fill('Persist selection')
    await frame.getByLabel('Related issues').fill(nextId)
    await click('Save decision')
    await expect(frame.getByText('Persist selection')).toBeVisible()
    if (archive === 'history') {
      await expect(frame.getByRole('button', { name: /ARC-D41.*Persist selection/ })).toBeVisible()
      await expect(frame.getByText('Archive policy 1', { exact: true })).toHaveCount(0)
      await click('Older')
      await expect(frame.getByText('Archive policy 1', { exact: true })).toBeVisible()
      await expect(frame.getByText('Persist selection')).toHaveCount(0)
      await capture('issues-decisions')
      await click(/ARC-D1.*Archive policy 1/)
      await expect(frame.getByLabel('Context', { exact: true })).toHaveValue(
        'Original review notes'
      )
      await expect(frame.getByLabel('Related issues')).toHaveValue('ARC-41')
      await click('Cancel')
      await click('Newer')
      await expect(frame.getByText('Persist selection')).toBeVisible()
    }
    await click(/^Workflows/)
    const limit = frame.getByLabel('Maximum concurrent starts')
    await limit.fill('2')
    await click('Save limit')
    await click('Pause automation')
    await expect(
      frame.getByRole('heading', { name: 'Automation paused on this host' })
    ).toBeVisible()
    await expect(limit).toHaveValue('2')
    await capture('issues-automation')
    await click('Resume and dismiss held runs')
    await expect(frame.getByRole('button', { name: 'Pause automation' })).toBeVisible()
    await click('New workflow')
    await click('Validate')
    await expect(frame.getByText('No validation problems.')).toBeVisible()
    await click('Save rule')
    await expect(frame.getByRole('heading', { name: 'Annotate a new bug' })).toBeVisible()
    await capture('issues-rule')
    const status = () =>
      page.evaluate(
        async (key) => (await window.api.plugins.list()).find((p) => p.pluginKey === key),
        key
      )
    const manage = (action: 'rollback' | 'unlink') =>
      page.evaluate(
        async ({ action, pluginKey }) => {
          const active = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
          if (!active?.generation || !window.api.plugins.manage) {
            throw new Error('No active revision')
          }
          return window.api.plugins.manage({
            action,
            pluginKey,
            expectedGeneration: active.generation
          })
        },
        { action, pluginKey: key }
      )
    await writeFile(html, '<script>throw new Error("broken view")</script>', { flag: 'a' })
    const broken = await rebuild()
    await expect
      .poll(async () => (await status())?.failedRevision, { timeout: 20000 })
      .toBe(broken.hash)
    expect((await status())?.revision).toBe(changed.hash)
    await expect(frame.getByRole('heading', { name: 'Annotate a new bug' })).toBeVisible()
    await manage('rollback')
    await expect.poll(status).toMatchObject({ revision: first.hash, paused: true })
    await expect(frame.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible()
    await click(/^Triage/)
    await expect(frame.getByText('Triage is clear.')).toBeVisible()
    await click(/^Issues/)
    await frame
      .getByRole('button', { name: new RegExp(`${nextId}.*Remember`) })
      .dispatchEvent('click')
    await expect(frame.getByLabel('Comment', { exact: true })).toHaveValue('Keep this draft')
    await click('Edit')
    const title = frame.getByLabel('Title', { exact: true })
    await title.fill('Keep my proposed title')
    const concurrent = await page.evaluate(
      ({ pluginKey, id }) =>
        window.api.plugins.invokeCommand({
          pluginKey,
          commandId: 'panel.action',
          args: {
            projectKey: 'folder:archive',
            name: 'update',
            input: { id, title: 'Title saved elsewhere', priority: 'high' }
          }
        }),
      { pluginKey: key, id: nextId }
    )
    expect(concurrent).toMatchObject({ ok: true })
    await click('Refresh')
    const conflict = frame.getByRole('alert').filter({ hasText: 'Review your draft' })
    await expect(conflict).toContainText('Title saved elsewhere')
    await expect(conflict).toContainText('Keep my proposed title')
    await expect(frame.locator('form[data-draft]')).toHaveAttribute('inert', '')
    await capture('issues-draft-review')
    await click('Apply my changes')
    await expect(title).toHaveValue('Keep my proposed title')
    await expect(frame.getByLabel('Priority', { exact: true })).toHaveValue('high')
    await click('Save changes')
    await expect(frame.getByRole('heading', { name: /Keep my proposed title/ })).toBeVisible()
    await click('Mark done')
    await expect(frame.getByRole('button', { name: 'Mark done' })).toHaveCount(0)
    await expect(frame.getByLabel('Comment', { exact: true })).toHaveValue('Keep this draft')
    if (archive === 'history') {
      await click('Back to issues')
      await click(/ARC-41.*Review the archive/)
      await expect(frame.getByText('Recorded before import')).toBeVisible()
      await capture('issues-imported-history')
    }
    await manage('unlink')
    // The bundled release takes over, unapproved, once the development link is gone.
    await expect.poll(async () => (await status())?.isDev).toBe(false)
    await expect(page.locator('iframe[title="Issues"]')).toHaveCount(0)
    const outcome = { rejected: broken.hash, rolledBack: first.hash, unlinked: true }
    console.log(JSON.stringify(outcome))
    return { ...timing, ...outcome, nextId }
  } finally {
    await cdp.detach()
  }
}

export async function captureIssuePanel(
  page: Page,
  cdp: CDPSession,
  name: string,
  frame = page.frameLocator('iframe[title="Issues"]')
) {
  // A hidden window can still display the previous compositor frame after the DOM settles.
  await expect(frame.locator('main')).not.toHaveAttribute('aria-busy', 'true')
  await frame.locator('main').evaluate(async () => {
    await document.fonts.ready
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1500)
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          clearTimeout(timer)
          resolve()
        })
      )
    })
  })
  await cdp.send('Page.captureScreenshot', { format: 'png' })
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
  const dir = test.info().outputPath('appearance-screenshots')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, `${name}.png`), Buffer.from(data, 'base64'))
}

/** Captures `<name>-light` and `<name>-dark`; a theme change rebuilds the panel, so `reopen` brings `shown` back. */
export async function captureIssuePanelThemes(
  page: Page,
  cdp: CDPSession,
  name: string,
  { shown, reopen }: { shown: Locator; reopen: () => Promise<void> }
) {
  const root = page.frameLocator('iframe[title="Issues"]').locator('html')
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((theme) => window.__store?.getState().updateSettings({ theme }), theme)
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*dark)/)
    await expect(root).toHaveClass(theme)
    await expect(async () => {
      if (!(await shown.isVisible())) {
        await reopen()
      }
      await expect(shown).toBeVisible({ timeout: 3000 })
    }).toPass({ timeout: 60000 })
    await captureIssuePanel(page, cdp, `${name}-${theme}`)
  }
}
