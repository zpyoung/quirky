// Run by the standalone kit workflow. Synthetic data only, no access to a user profile.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setup, storageDirectory } from './src/import/setup.mjs'
import { openStore, receipt, transaction } from './src/profile.mjs'
import { domainSchema, workflowSchema } from './src/schema.mjs'

const profile = mkdtempSync(join(tmpdir(), 'issues-history-'))
const source = join(profile, 'issues')
const directory = storageDirectory(profile)
const reportPath = process.argv[2]
const projects = 10
const issues = 10000
const activity = 100000

function generate() {
  mkdirSync(source)
  const db = new DatabaseSync(join(source, 'issues.db'))
  try {
    db.exec(domainSchema + workflowSchema)
    db.exec(`PRAGMA user_version=2;
      UPDATE meta SET value='110000' WHERE key='revision';
      WITH RECURSIVE seq(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM seq WHERE n<${projects - 1})
        INSERT INTO projects SELECT (CASE WHEN n%2=0 THEN 'project:' ELSE 'folder:' END)||n,
        'PR'||n,90,NULL,1,1,'[]' FROM seq;
      WITH RECURSIVE seq(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM seq WHERE n<${issues - 1})
        INSERT INTO issues(uid,project_key,number,kind,title,description,status,priority,filed_by_json,
          revision,created_at,updated_at,last_touched_at,last_external_touch_at,status_changed_at)
        SELECT 'i'||n, (CASE WHEN n%2=0 THEN 'project:' ELSE 'folder:' END)||(n%${projects}),
        n/${projects}+1,'task','Synthetic title '||n,printf('%0256d',n),'todo','medium','{"kind":"human"}',
        11,1,2,2,2,1 FROM seq;
      WITH RECURSIVE seq(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM seq WHERE n<${activity - 1})
        INSERT INTO activity SELECT 'a'||n,'i'||(n%${issues}),n,'{"kind":"human"}','comment',
        printf('%0128d',n),NULL,NULL FROM seq;`)
  } finally {
    db.close()
  }
}

async function measure() {
  generate()
  const sourceBytes = statSync(join(source, 'issues.db')).size
  // API 2 key-value limits from plugin-host-api. A real store must outgrow both.
  const limits = { valueBytes: 256 * 1024, totalBytes: 5 * 1024 * 1024 }
  assert.ok(sourceBytes > limits.totalBytes)
  await assert.rejects(setup({ profile, quota: limits.totalBytes }), /quota/)
  assert.equal(receipt(directory), null)
  const mappedKeys = new Set(['project:0', 'folder:1'])
  const started = performance.now()
  const preview = await setup({ profile, mappedKeys })
  const reviewed = performance.now()
  let pages = 0
  const request = { profile, mappedKeys, action: 'apply', approval: preview.approval }
  const result = await setup({
    ...request,
    progress(event) {
      if (event.phase === 'copy') {
        pages++
      }
    }
  })
  const completed = performance.now()
  assert.equal(preview.checksum, result.checksum)
  assert.equal(preview.counts.issues, issues)
  assert.equal(preview.counts.activity, activity)
  assert.equal(preview.counts.projects, projects)
  assert.equal(result.repaired, projects)
  assert.equal(result.unmapped.length, projects - mappedKeys.size)
  assert.ok(pages >= Math.ceil(activity / 256))
  renameSync(source, join(profile, 'unreachable'))
  assert.deepEqual(await setup(request), result)
  const live = openStore(directory)
  const readStart = performance.now()
  try {
    assert.equal(live.prepare('SELECT count(*) n FROM setup').get().n, 1)
    assert.equal(live.prepare('SELECT count(*) n FROM workflow_change_log').get().n, 0)
    const history = live.prepare('SELECT * FROM activity WHERE subject_uid=? ORDER BY at')
    for (let i = 0; i < issues; i++) {
      const rows = history.all('i' + i)
      assert.equal(rows.length, 10)
      assert.equal(rows[9].id, 'a' + (i + 9 * issues))
    }
    assert.equal(live.prepare('SELECT min(next_issue_seq) n FROM projects').get().n, 1001)
    transaction(live, () =>
      live.prepare("UPDATE issues SET title='Changed after activation' WHERE uid='i1'").run()
    )
  } finally {
    live.close()
  }
  const restarted = openStore(directory)
  assert.equal(
    restarted.prepare("SELECT title FROM issues WHERE uid='i1'").get().title,
    'Changed after activation'
  )
  restarted.close()
  return {
    sourceBytes,
    liveBytes: statSync(join(directory, 'records.db')).size,
    limits,
    projects,
    issues,
    activity,
    detached: result.unmapped.length,
    pages,
    sourceChecksum: result.checksum,
    previewMs: Math.round(reviewed - started),
    applyMs: Math.round(completed - reviewed),
    historyReadAndRestartMs: Math.round(performance.now() - readStart),
    peakRssKiB: process.resourceUsage().maxRSS
  }
}

try {
  const report = JSON.stringify(await measure())
  console.log(report)
  if (reportPath) {
    writeFileSync(reportPath, report + '\n', { flag: 'wx' })
  }
} finally {
  rmSync(profile, { recursive: true, force: true })
}
