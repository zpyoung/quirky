import { seedHistory } from './import-workflow-fixture.mjs'
import { reviewSetup } from './src/import/review.mjs'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { readFailure } from './src/import/refusal.mjs'
import { setup, storageDirectory } from './src/import/setup.mjs'
import { digest, openStore, receipt, transaction } from './src/profile.mjs'
import { upgradePrivateCopy } from './src/import/backfill.mjs'

function fixture(t, version = 2) {
  const profile = mkdtempSync(join(tmpdir(), 'issues-'))
  const directory = storageDirectory(profile)
  const source = join(profile, 'issues')
  mkdirSync(source)
  const path = join(source, 'issues.db')
  const db = new DatabaseSync(path)
  t.after(() => {
    if (db.isOpen) {
      db.close()
    }
    rmSync(profile, { recursive: true, force: true })
  })
  db.exec(readFileSync(new URL('src/import/v1.sql', import.meta.url), 'utf8'))
  db.exec(`PRAGMA user_version=1;
    UPDATE meta SET value='87' WHERE key='revision';
    INSERT INTO projects VALUES ('project:p','QRK',30,77,3,101,'["r"]'),('folder:f','FLD',90,NULL,1,1,'[]');
    INSERT INTO project_key_aliases VALUES ('project:old','project:p');
    INSERT INTO issues VALUES ('a','project:p',8,'bug','private text','body','in_progress',NULL,'high','{"path":"README"}','{"kind":"human"}','{"kind":"unknown-agent"}',11,1,8,7),
    ('b','project:p',9,'task','other','','todo',NULL,'none',NULL,'{"kind":"human"}',NULL,1,2,2,2);
    INSERT INTO labels VALUES ('project:p','test','Test','gray');
    INSERT INTO issue_labels VALUES ('a','test');
    INSERT INTO links VALUES ('a','worktree:gone','{"kind":"worktree","worktreeId":"gone","name":"Test"}');
    INSERT INTO relations VALUES ('a','blocks','b');
    INSERT INTO activity VALUES ('first','a',4,'{"kind":"human"}','status',NULL,'{"status":"todo"}','{"status":"in_progress"}'),
      ('second','a',6,'{"kind":"human"}','undo',NULL,NULL,NULL);
    INSERT INTO aliases VALUES ('project:p','bug-12','a');
    INSERT INTO ledger_conversions VALUES ('legacy','bug-12','a');
    INSERT INTO decisions VALUES ('d','project:p',4,'choice','superseded','e','why','what','result','["a"]','{"kind":"human"}',3,1,7),
      ('e','project:p',5,'new','accepted',NULL,'why','what','result','[]','{"kind":"human"}',1,5,5);
    INSERT INTO saved_views VALUES ('v','project:p','Ready','{"readyOnly":true}',8);`)
  if (version === 2) {
    upgradePrivateCopy(db)
  }
  return { profile, source, path, db, directory }
}

test('v1 WAL snapshot, backfills, sparse numbering, ordered history and restart without the old profile data', async (t) => {
  const { profile, source, path, db, directory } = fixture(t, 1)
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
    INSERT INTO activity VALUES ('third','a',6,'{"kind":"human"}','comment','private text',NULL,NULL)`)
  const wal = readFileSync(`${path}-wal`)
  assert.ok(wal.length)
  const preview = await setup({ profile, mappedKeys: new Set(['project:p']) })
  assert.deepEqual(preview.unmapped, [digest('folder:f')])
  assert.equal(preview.counts.activity, 3)
  assert.equal(preview.completedAt, null)
  assert.equal(receipt(directory), null)
  const apply = { profile, action: 'apply', approval: preview.approval }
  const result = await setup(apply)
  assert.equal(result.checksum, preview.checksum)
  assert.equal(result.repaired, 1)
  assert.equal(JSON.stringify(result).includes('private text'), false)
  assert.deepEqual(readFileSync(`${path}-wal`), wal)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1)
  const backup = new DatabaseSync(join(directory, `backup-${result.fingerprint}`, 'issues.db'), {
    readOnly: true
  })
  assert.equal(backup.prepare('SELECT count(*) n FROM activity').get().n, 3)
  assert.equal(backup.prepare('PRAGMA user_version').get().user_version, 1)
  backup.close()
  db.close()
  renameSync(source, `${source}-offline`)
  const live = openStore(directory)
  const issue = live.prepare("SELECT * FROM issues WHERE uid='a'").get()
  assert.deepEqual(
    [issue.number, issue.revision, issue.last_external_touch_at, issue.status_changed_at],
    [8, 11, 7, 6]
  )
  assert.deepEqual(
    live
      .prepare('SELECT id FROM activity ORDER BY at,rowid')
      .all()
      .map((r) => r.id),
    ['first', 'second', 'third']
  )
  const project = live.prepare("SELECT * FROM projects WHERE prefix='QRK'").get()
  assert.deepEqual([project.next_issue_seq, project.next_decision_seq], [10, 101])
  assert.equal(live.prepare('SELECT subject_uid FROM ledger_conversions').get().subject_uid, 'a')
  assert.equal(
    live.prepare("SELECT superseded_by_uid FROM decisions WHERE uid='d'").get().superseded_by_uid,
    'e'
  )
  transaction(live, () => live.exec("UPDATE issues SET title='edited' WHERE uid='a'"))
  live.close()
  assert.deepEqual(await setup(apply), result)
  const restarted = openStore(directory)
  assert.equal(restarted.prepare("SELECT title FROM issues WHERE uid='a'").get().title, 'edited')
  restarted.close()
  await assert.rejects(setup({ profile, action: 'empty' }), /active/)
})

test('preserves workflow history and conflicting files, isolates interrupted work from dispatch', async (t) => {
  const { profile, source, db, directory } = fixture(t)
  const files = join(source, 'workflows', 'project-p')
  mkdirSync(files, { recursive: true })
  writeFileSync(join(files, 'flow.yaml'), 'id: changed')
  seedHistory(db)
  const { approval } = await setup({ profile })
  const result = await setup({ profile, action: 'apply', approval })
  assert.equal(result.review, 5)
  assert.deepEqual(result.yaml, { files: 1, conflicts: 1, missing: 0 })
  assert.ok(Object.values(result.counts).every((n) => n > 0))
  const live = openStore(directory)
  assert.deepEqual(
    live
      .prepare('SELECT identity FROM import_holds WHERE resolved_at IS NULL')
      .all()
      .map((row) => row.identity),
    ['r']
  )
  live.exec('DROP TABLE import_holds')
  const upgraded = openStore(directory)
  assert.equal(upgraded.prepare('SELECT identity FROM import_holds').get().identity, 'r')
  upgraded.close()
  assert.equal(live.prepare('SELECT enabled FROM workflows').get().enabled, 0)
  assert.equal(live.prepare('SELECT status FROM workflow_offers').get().status, 'review')
  assert.equal(live.prepare('SELECT state FROM workflow_runs').get().state, 'review')
  assert.equal(live.prepare('SELECT approved_at FROM workflow_steps').get().approved_at, null)
  assert.equal(live.prepare('SELECT processed FROM event_cursor').get().processed, 100)
  assert.equal(live.prepare('SELECT id FROM workflow_events').get().id, 72)
  assert.equal(live.prepare('SELECT * FROM issue_work_reservations').get(), undefined)
  assert.equal(
    Buffer.from(live.prepare('SELECT content FROM workflow_files').get().content).toString(),
    'id: changed'
  )
  live.close()
})

test('rejects a damaged approval or missing workflow dependency before activation', async (t) => {
  for (const [sql, reason] of [
    ["UPDATE workflow_revisions SET yaml='private text'", /Invalid workflow revision/],
    [
      "UPDATE workflow_pipeline_snapshots SET definition_json='{}'",
      /Invalid workflow pipeline snapshot/
    ],
    ['UPDATE workflow_pipeline_snapshots SET rev=2', /Unresolved workflow pipeline snapshot/],
    ["UPDATE workflow_offers SET plan_hash='different'", /Invalid workflow plan/],
    [
      "UPDATE workflow_steps SET plan_json=json_set(plan_json,'$.repoId','different')",
      /Invalid workflow plan/
    ],
    ["UPDATE workflow_runs SET preapproved_plan_json='{}'", /Invalid workflow plan/],
    ['UPDATE workflow_offers SET workflow_rev=2', /Offer does not match its step/],
    ["UPDATE workflow_step_attempts SET step_id='unknown'", /Attempt has no step/]
  ]) {
    const { profile, db, directory } = fixture(t)
    seedHistory(db)
    db.exec(sql)
    await assert.rejects(setup({ profile }), reason)
    assert.equal(receipt(directory), null)
  }
})

for (const phase of [
  'snapshot',
  'validated',
  'copy',
  'reconciled',
  'prepared',
  'sealed',
  'backup',
  'published'
]) {
  test(`process death at ${phase} can only publish once`, async (t) => {
    const { profile, directory } = fixture(t)
    const { approval } = await setup({ profile })
    const apply = { profile, action: 'apply', approval }
    // Abrupt exit skips every finally block, including closing live SQLite transactions.
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import {setup} from './src/import/setup.mjs'
      const [profile,approval,phase]=process.argv.slice(1)
      await setup({profile,action:'apply',approval,progress(event){
        if(event.phase===phase){ process.exit(77) }
      }})
    `,
        profile,
        approval,
        phase
      ],
      { cwd: new URL('.', import.meta.url), encoding: 'utf8' }
    )
    assert.equal(child.status, 77, child.stderr)
    assert.equal(!!receipt(directory), phase === 'published')
    const result = await setup(apply)
    assert.deepEqual(await setup(apply), result)
    assert.equal(result.counts.issues, 2)
  })
}

test('competing owners, changed source and an interrupted multi-page copy', async (t) => {
  const { profile, db, directory } = fixture(t)
  db.exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<10000)
    INSERT INTO activity SELECT 'comment-'||n,'a',n,'{"kind":"human"}','comment','text',NULL,NULL FROM seq`)
  const { approval } = await setup({ profile })
  const apply = { profile, action: 'apply', approval }
  await assert.rejects(
    setup({
      ...apply,
      progress: (event) => {
        if (event.table === 'activity' && event.after > 500) {
          throw new Error('stop')
        }
      }
    }),
    /stop/
  )
  db.exec("UPDATE issues SET revision=12 WHERE uid='a'")
  await assert.rejects(setup(apply), /Review/)
  const next = await setup({ profile })
  const changed = { ...apply, approval: next.approval }
  await assert.rejects(setup(changed), /Different staged/)
  assert.equal(receipt(directory), null)
  await setup({ profile, action: 'discard' })
  const results = await Promise.allSettled([setup(changed), setup(changed)])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(receipt(directory).counts.activity, 10002)
})

test('new profile needs explicit owner setup, no source is created or merged', async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'fresh-'))
  t.after(() => rmSync(profile, { force: true, recursive: true }))
  const directory = storageDirectory(profile)
  assert.throws(() => openStore(directory), /setup required/)
  const result = await setup({ profile, action: 'empty' })
  assert.equal(existsSync(join(profile, 'issues')), false)
  const db = openStore(directory)
  assert.equal(db.prepare('SELECT * FROM projects').get(), undefined)
  db.close()
  assert.deepEqual(await setup({ profile, action: 'empty' }), result)
  await assert.rejects(setup({ profile, action: 'apply', approval: 'unknown' }), /active/)
})

test('rejects unsupported schemas, locks, quotas, bad filters, broken edges and ambiguous aliases before publication', async (t) => {
  const { profile, db } = fixture(t)
  await assert.rejects(setup({ profile, quota: 1 }), /quota/)
  db.exec('BEGIN IMMEDIATE')
  await assert.rejects(setup({ profile }), /locked/)
  db.exec('ROLLBACK')
  for (const sql of [
    'PRAGMA user_version=3',
    "UPDATE saved_views SET filter_json='[]'",
    'UPDATE saved_views SET filter_json=\'{"status":["other"]}\'',
    'UPDATE issues SET created_at=-1',
    "UPDATE aliases SET alias='QRK-9'",
    'UPDATE decisions SET related_issue_uids_json=\'["missing"]\'',
    'DELETE FROM labels',
    "DELETE FROM issues WHERE uid='b'",
    'CREATE TABLE unknown (value TEXT)'
  ]) {
    const invalid = fixture(t)
    invalid.db.exec(sql)
    await assert.rejects(setup({ profile: invalid.profile }))
    assert.equal(receipt(invalid.directory), null)
  }
})

test('changing a sealed generation without corrupting SQLite blocks activation', async (t) => {
  const { profile, directory } = fixture(t)
  const { approval } = await setup({ profile })
  const apply = { profile, action: 'apply', approval }
  await assert.rejects(
    setup({
      ...apply,
      progress({ phase }) {
        if (phase === 'sealed') {
          throw new Error('stop')
        }
      }
    }),
    /stop/
  )
  const db = new DatabaseSync(join(directory, '.staging.db'))
  db.exec("UPDATE issues SET title='changed' WHERE uid='a'")
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  db.close()
  await assert.rejects(setup(apply), /Staged generation does not match/)
  assert.equal(receipt(directory), null)
  await setup({ profile, action: 'discard' })
  const { seal } = await setup(apply)
  assert.match(seal, /^[0-9a-f]{64}$/)
  const live = openStore(directory)
  assert.equal(live.prepare("SELECT title FROM issues WHERE uid='a'").get().title, 'private text')
  live.close()
})

test('a concurrent workflow edit or corrupted archive cannot publish a sealed stage', async (t) => {
  const { profile, source, directory } = fixture(t)
  const folder = join(source, 'workflows', 'project-p')
  mkdirSync(folder, { recursive: true })
  const path = join(folder, 'sample.yaml')
  writeFileSync(path, 'original')
  const { approval, fingerprint } = await setup({ profile })
  const apply = { profile, action: 'apply', approval }
  await assert.rejects(
    setup({
      ...apply,
      progress({ phase }) {
        if (phase === 'backup') {
          writeFileSync(path, 'changed')
        }
      }
    }),
    /Workflow files changed/
  )
  assert.equal(receipt(directory), null)
  writeFileSync(path, 'original')
  writeFileSync(
    join(directory, `backup-${fingerprint}`, 'workflows', 'project-p', 'sample.yaml'),
    'damaged'
  )
  await assert.rejects(setup(apply), /Backup mismatch/)
  assert.equal(receipt(directory), null)
})

test('owner review cancels safely, binds approval to the snapshot and never reopens a live destination', async (t) => {
  const { profile, directory } = fixture(t)
  const reports = []
  const show = (report) => reports.push(report)
  for (const answers of [[''], ['empty', ''], ['preview', 'stale']]) {
    const result = await reviewSetup(profile, async () => answers.shift(), show)
    assert.equal(result.cancelled, true)
    assert.equal(receipt(directory), null)
  }
  let step = 0
  const approved = await reviewSetup(
    profile,
    async () => (step++ === 0 ? 'preview' : reports.at(-1).fingerprint.slice(0, 12)),
    show
  )
  assert.equal(approved.counts.issues, 2)
  assert.doesNotMatch(JSON.stringify(reports), /private text/)
  assert.deepEqual(
    await reviewSetup(profile, () => assert.fail('must not prompt again'), show),
    approved
  )
})
test('an explicit owner decision starts a new profile empty without reading any legacy tables', async (t) => {
  const { profile } = fixture(t)
  const answers = ['empty', 'start empty']
  assert.equal(
    (
      await reviewSetup(
        profile,
        async () => answers.shift(),
        () => {}
      )
    ).migration,
    'empty'
  )
})

test('preflight rejects unreadable work, activity, actors and labels without including their content', async (t) => {
  for (const [table, field, bad] of [
    ['links', 'work_json', { kind: 'worktree', name: 'private title' }],
    ['links', 'work_json', { kind: 'pr', number: 7, title: 'private title' }],
    [
      'links',
      'work_json',
      { kind: 'session', session: { agentSessionId: 12 }, label: 'private title' }
    ],
    ['activity', 'from_json', ['private title']],
    ['activity', 'actor_json', { kind: 'agent', tool: 'private title', model: null, session: [] }],
    ['issues', 'filed_by_json', { kind: 'agent', tool: 'private title', session: {} }],
    ['decisions', 'filed_by_json', { kind: 'unknown-agent', branch: 123 }]
  ]) {
    const { profile, db, directory } = fixture(t)
    db.prepare(`UPDATE ${table} SET ${field}=?`).run(JSON.stringify(bad))
    await assert.rejects(setup({ profile }), { message: `Invalid JSON field in ${table}` })
    assert.equal(receipt(directory), null)
  }
  const { profile, db, directory } = fixture(t)
  db.exec("UPDATE labels SET color='unknown'")
  await assert.rejects(setup({ profile }), /Invalid label color/)
  db.exec("UPDATE labels SET color='gray'; UPDATE links SET work_json='private title'")
  await assert.rejects(setup({ profile }), { message: 'Invalid JSON field in links' })
  assert.equal(receipt(directory), null)
})

test('valid historical PR and session links do not require a reachable target', async (t) => {
  const { profile, source, db, directory } = fixture(t)
  const links = [
    {
      kind: 'pr',
      provider: 'github',
      number: 7,
      title: 'Deleted project',
      url: 'https://example.invalid/removed/7',
      state: 'closed',
      checks: 'none',
      via: 'branch'
    },
    { kind: 'session', session: { agentSessionId: 'former-agent' }, label: 'Previous work' }
  ]
  const insert = db.prepare("INSERT INTO links VALUES ('b',?,?)")
  for (const link of links) {
    insert.run(link.kind, JSON.stringify(link))
  }
  db.close()
  const { approval } = await setup({ profile })
  const imported = await setup({ profile, action: 'apply', approval })
  assert.equal(imported.counts.links, 3)
  renameSync(source, join(profile, 'offline'))
  const live = openStore(directory)
  try {
    assert.deepEqual(
      live
        .prepare("SELECT work_json FROM links WHERE issue_uid='b' ORDER BY link_key")
        .all()
        .map((row) => JSON.parse(row.work_json)),
      links
    )
    assert.equal(live.prepare('SELECT count(*) n FROM workflow_runs').get().n, 0)
  } finally {
    live.close()
  }
})

test('a change during backup verification cannot publish an unreadable generation', async (t) => {
  const { profile, directory } = fixture(t)
  const { approval } = await setup({ profile })
  const apply = { profile, action: 'apply', approval }
  await assert.rejects(
    setup({
      ...apply,
      progress({ phase }) {
        if (phase === 'backup') {
          const db = new DatabaseSync(join(directory, '.staging.db'))
          db.exec("UPDATE activity SET body='unexpected change'")
          db.close()
        }
      }
    }),
    /Staged generation does not match/
  )
  assert.equal(receipt(directory), null)
  await setup({ profile, action: 'discard' })
  assert.equal((await setup(apply)).counts.issues, 2)
})

test(
  'a replaced source file no longer belongs to the quiesced writer',
  { skip: false },
  async (t) => {
    const { profile, db, directory, path } = fixture(t)
    db.close()
    const { approval } = await setup({ profile })
    await assert.rejects(
      setup({
        profile,
        action: 'apply',
        approval,
        progress({ phase }) {
          if (phase === 'backup') {
            renameSync(path, join(profile, 'original.db'))
            writeFileSync(path, 'replacement')
          }
        }
      }),
      /Source database replaced/
    )
    assert.equal(receipt(directory), null)
    assert.equal(readFileSync(path, 'utf8'), 'replacement')
  }
)

test('first start without an old tracker is empty and stays that way', async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'fresh-'))
  t.after(() => rmSync(profile, { force: true, recursive: true }))
  const result = await setup({ profile, action: 'auto' })
  assert.equal(result.migration, 'empty')
  assert.deepEqual(await setup({ profile, action: 'auto' }), result)
})

test('first start imports the old tracker once and keeps its identities', async (t) => {
  const { profile, directory } = fixture(t)
  const [first, second] = await Promise.all([
    setup({ profile, action: 'auto' }),
    setup({ profile, action: 'auto' })
  ])
  assert.deepEqual(second, first)
  assert.deepEqual(await setup({ profile, action: 'auto' }), first)
  assert.ok(existsSync(join(directory, `backup-${first.fingerprint}`, 'issues.db')))
  const live = openStore(directory)
  assert.deepEqual(
    live
      .prepare('SELECT uid,number FROM issues ORDER BY uid')
      .all()
      .map((row) => [row.uid, row.number]),
    [
      ['a', 8],
      ['b', 9]
    ]
  )
  live.close()
})

test('a refused old tracker publishes nothing and imports once it is repaired', async (t) => {
  const { profile, source, path, db, directory } = fixture(t)
  db.close()
  const original = readFileSync(path)
  writeFileSync(path, 'not a database')
  await assert.rejects(setup({ profile, action: 'auto' }))
  renameSync(path, `${path}-journal`)
  await assert.rejects(setup({ profile, action: 'auto' }), /Source database missing/)
  rmSync(`${path}-journal`)
  writeFileSync(path, original)
  if (process.getuid() !== 0) {
    chmodSync(source, 0)
    try {
      await assert.rejects(setup({ profile, action: 'auto' }), { code: 'EACCES' })
    } finally {
      chmodSync(source, 0o700)
    }
  }
  assert.equal(receipt(directory), null)
  assert.equal((await setup({ profile, action: 'auto' })).counts.issues, 2)
})

test('first start replaces staging left by an interrupted import of older data', async (t) => {
  const { profile, db, directory } = fixture(t)
  const { approval } = await setup({ profile })
  await assert.rejects(
    setup({
      profile,
      action: 'apply',
      approval,
      progress({ phase }) {
        if (phase === 'sealed') {
          throw new Error('stop')
        }
      }
    }),
    /stop/
  )
  db.exec("UPDATE issues SET title='newer' WHERE uid='a'")
  await setup({ profile, action: 'auto' })
  const live = openStore(directory)
  assert.equal(live.prepare("SELECT title FROM issues WHERE uid='a'").get().title, 'newer')
  live.close()
})

test('a refused first start records which record is at fault and why, without its text', async (t) => {
  const { profile, db, directory } = fixture(t)
  db.exec("UPDATE issues SET created_at=-1 WHERE uid='b'")
  await assert.rejects(setup({ profile, action: 'auto' }), /Invalid timestamp/)
  const failure = readFailure(directory)
  assert.deepEqual(
    { ...failure, at: 0 },
    {
      reason: 'Invalid timestamp',
      field: 'created_at',
      table: 'issues',
      row: 2,
      id: 'b',
      ref: 'QRK-9',
      at: 0
    }
  )
  db.exec("UPDATE issues SET created_at=2 WHERE uid='b'; DELETE FROM labels")
  await assert.rejects(setup({ profile, action: 'auto' }), /Label not found/)
  const reference = readFailure(directory)
  assert.deepEqual([reference.table, reference.ref], ['issue_labels', 'QRK-8'])
  assert.equal(JSON.stringify(reference).includes('private'), false)
  db.exec("INSERT INTO labels VALUES ('project:p','test','Test','gray')")
  await setup({ profile, action: 'auto' })
  assert.equal(readFailure(directory), null)
})

const addIssue = (db, uid, number) =>
  db
    .prepare(
      `INSERT INTO issues (uid,project_key,number,kind,title,description,status,priority,filed_by_json,
        revision,created_at,updated_at,last_touched_at)
      VALUES (?,'project:p',?,'task',?,'','todo','none','{"kind":"human"}',1,9,9,9)`
    )
    .run(uid, number, uid)

test('what an older Quirky filed after the import arrives once, without replacing anything', async (t) => {
  const { profile, db, directory } = fixture(t)
  await setup({ profile, action: 'auto' })
  const before = openStore(directory)
  addIssue(before, 'plugin', 10)
  before.exec("UPDATE projects SET next_issue_seq=11 WHERE project_key='project:p'")
  before.close()

  addIssue(db, 'clashing', 10)
  addIssue(db, 'free', 11)
  db.exec(`UPDATE issues SET title='changed there' WHERE uid='a';
    INSERT INTO activity VALUES ('late','a',9,'{"kind":"human"}','comment','after downgrade',NULL,NULL)`)
  await setup({ profile, action: 'auto' })
  await setup({ profile, action: 'auto' })

  const live = openStore(directory)
  t.after(() => live.close())
  assert.deepEqual(
    live
      .prepare("SELECT uid,number FROM issues WHERE project_key='project:p' ORDER BY number")
      .all()
      .map((row) => [row.uid, row.number]),
    [
      ['a', 8],
      ['b', 9],
      ['plugin', 10],
      ['free', 11],
      ['clashing', 12]
    ]
  )
  assert.equal(live.prepare("SELECT title FROM issues WHERE uid='a'").get().title, 'private text')
  assert.equal(
    live.prepare("SELECT body FROM activity WHERE id='late'").get().body,
    'after downgrade'
  )
  const notes = live.prepare("SELECT body FROM activity WHERE subject_uid='clashing'").all()
  assert.equal(notes.length, 1)
  assert.match(notes[0].body, /QRK-10.*QRK-12/)
})

test('an owner who started empty on purpose gets no old records later', async (t) => {
  const { profile, directory } = fixture(t)
  await setup({ profile, action: 'empty' })
  await setup({ profile, action: 'auto' })
  const live = openStore(directory)
  assert.equal(live.prepare('SELECT count(*) AS total FROM issues').get().total, 0)
  live.close()
})
