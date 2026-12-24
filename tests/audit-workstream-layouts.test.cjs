'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// #3804 — audit-uat must see all three phase-archive layouts.
//
// listArchiveVersionDirs matched exactly one layout
// (`milestones/vX.Y-phases/<dir>/`). Two workstream layouts missed:
// archived workstream milestones (`milestones/ws-<slug>-<date>/phases/<dir>/`)
// and active workstream milestones
// (`workstreams/<ws>/milestones/vX.Y-phases/<dir>/`) — so a project using
// workstreams got an "All Clear" audit while items were open (the reporter's
// repo: 20 hidden phase artifacts), and `--ws` emptied the report entirely.
// ─────────────────────────────────────────────────────────────────────────────

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createTempProject, cleanup, runGsdTools } = require('./helpers.cjs');
const { isolatedEnv } = require('./helpers/isolated-env.cjs');

function seedPhaseArtifact(dir, kind) {
  fs.mkdirSync(dir, { recursive: true });
  if (kind === 'deferred') {
    fs.writeFileSync(path.join(dir, 'deferred-items.md'), [
      '## Deferred Items',
      '',
      '- open workstream item needing a human',
      '',
    ].join('\n'));
  } else {
    // The canonical UAT.md shape the parser reads: `### N. <name>` test
    // blocks with expected/result field lines (see tests/uat.test.cjs's
    // fixtures) — the numbered-list form parses to zero items.
    fs.writeFileSync(path.join(dir, `${path.basename(dir)}-UAT.md`), [
      '---',
      'status: testing',
      '---',
      '',
      '## Tests',
      '',
      '### 1. Boot Flow',
      'expected: Workstream phase boots',
      'result: pending',
      '',
    ].join('\n'));
  }
}

function runAudit(cwd, extraArgs = []) {
  const r = runGsdTools(['query', 'audit-uat', ...extraArgs], cwd);
  assert.ok(r.success, r.error);
  return JSON.parse(r.output);
}

describe('#5042: debug sessions use the shared root directory', () => {
  test('audit-open finds root debug sessions under an active workstream', (t) => {
    const tmpDir = createTempProject('gsd-5042-debug-');
    t.after(() => cleanup(tmpDir));
    fs.mkdirSync(path.join(tmpDir, '.planning', 'workstreams', 'alpha'), { recursive: true });
    const debugDir = path.join(tmpDir, '.planning', 'debug');
    fs.mkdirSync(debugDir);
    fs.writeFileSync(path.join(debugDir, 'login-fails.md'),
      '---\nstatus: investigating\n---\n## Current Focus\nlogin failure\n');

    const result = runGsdTools(['audit-open', '--json'], tmpDir, isolatedEnv({
      home: tmpDir, override: { GSD_WORKSTREAM: 'alpha' },
    }));
    assert.ok(result.success, result.error);
    const audit = JSON.parse(result.output);
    assert.equal(audit.counts.debug_sessions, 1);
    assert.equal(audit.items.debug_sessions[0].slug, 'login-fails');
  });

  test('audit-open ignores a workstream-scoped debug directory', (t) => {
    const tmpDir = createTempProject('gsd-5042-ws-debug-');
    t.after(() => cleanup(tmpDir));
    const workstreamDebugDir = path.join(tmpDir, '.planning', 'workstreams', 'alpha', 'debug');
    fs.mkdirSync(workstreamDebugDir, { recursive: true });
    fs.writeFileSync(path.join(workstreamDebugDir, 'wrong-location.md'),
      '---\nstatus: investigating\n---\n## Current Focus\nwrong location\n');

    const result = runGsdTools(['audit-open', '--json'], tmpDir, isolatedEnv({
      home: tmpDir, override: { GSD_WORKSTREAM: 'alpha' },
    }));
    assert.ok(result.success, result.error);
    const audit = JSON.parse(result.output);
    assert.equal(audit.counts.debug_sessions, 0);
    assert.deepEqual(audit.items.debug_sessions, []);
  });
});

describe('#3804: audit-uat sees all three phase layouts', () => {
  test('#3804: archived workstream milestones surface in audit-uat', (t) => {
    const tmpDir = createTempProject('gsd-3804-wsarch-');
    t.after(() => cleanup(tmpDir));
    const wsArchive = path.join(tmpDir, '.planning', 'milestones',
      'ws-v7-3-catalog-models-2026-08-23', 'phases', '185-catalog-admin');
    seedPhaseArtifact(wsArchive, 'deferred');

    const out = runAudit(tmpDir);
    const phase185 = out.results.filter((r) => String(r.phase).startsWith('185'));
    assert.ok(
      phase185.length >= 1 && phase185.some((r) => (r.items || []).length > 0),
      `#3804: the archived workstream phase must surface with its open item; got ${JSON.stringify(out.results.map((r) => ({ phase: r.phase, items: (r.items || []).length })))}`,
    );
  });

  test('#3804: active workstream milestones surface in audit-uat (and --ws does not empty the report)', (t) => {
    const tmpDir = createTempProject('gsd-3804-wsact-');
    t.after(() => cleanup(tmpDir));
    const wsMilestone = path.join(tmpDir, '.planning', 'workstreams', 'v7-2-boot-obs',
      'milestones', 'v1.0-phases', '176-boot-flow');
    seedPhaseArtifact(wsMilestone, 'uat');
    fs.mkdirSync(path.join(tmpDir, '.planning', 'workstreams', 'v7-2-boot-obs'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, '.planning', 'workstreams', 'v7-2-boot-obs', 'config.json'), '{}');

    const bare = runAudit(tmpDir);
    assert.ok(
      bare.results.some((r) => String(r.phase).startsWith('176') && (r.items || []).length > 0),
      `#3804: a flat (no --ws) audit must see the active workstream milestone's open item; got ${JSON.stringify(bare.summary)}`,
    );

    const scoped = runAudit(tmpDir, ['--ws', 'v7-2-boot-obs']);
    assert.ok(
      scoped.summary.total_items > 0,
      `#3804: --ws must not empty the report; got ${JSON.stringify(scoped.summary)}`,
    );
  });

  test('#3804 control: the flat archive layout still surfaces', (t) => {
    const tmpDir = createTempProject('gsd-3804-flat-');
    t.after(() => cleanup(tmpDir));
    seedPhaseArtifact(path.join(tmpDir, '.planning', 'milestones', 'v1.0-phases', '09-old'), 'deferred');

    const out = runAudit(tmpDir);
    assert.ok(
      out.results.some((r) => String(r.phase).startsWith('09') && (r.items || []).length > 0),
      'the pre-existing flat archive layout must keep surfacing',
    );
  });

  test('#3804 review: root and workstream v1.0 archives carry DISTINCT milestone labels', (t) => {
    // Two v1.0-phases trees (root + workstream) must not both label 'v1.0' —
    // audit acknowledge resolves --archived-milestone by strict label
    // equality, first-wins, so an ambiguous label can write the marker into
    // the wrong root's phase dir (#2237 class).
    const tmpDir = createTempProject('gsd-3804-labels-');
    t.after(() => cleanup(tmpDir));
    seedPhaseArtifact(path.join(tmpDir, '.planning', 'milestones', 'v1.0-phases', '42-root'), 'deferred');
    fs.mkdirSync(path.join(tmpDir, '.planning', 'workstreams', 'alpha'), { recursive: true });
    seedPhaseArtifact(path.join(tmpDir, '.planning', 'workstreams', 'alpha', 'milestones', 'v1.0-phases', '42-alpha'), 'deferred');

    const out = runAudit(tmpDir);
    const labels = out.results.map((r) => r.archived_milestone).filter(Boolean);
    assert.ok(labels.includes('v1.0'), `the root label stays the bare version; got ${JSON.stringify(labels)}`);
    assert.ok(labels.includes('alpha/v1.0'), `the workstream label is prefixed; got ${JSON.stringify(labels)}`);
    assert.equal(new Set(labels).size, labels.length, 'labels must be unique across roots');
  });
});

function seedAllFourCategories(dir, phasePrefix, label) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${phasePrefix}-UAT.md`), [
    '---',
    'status: testing',
    '---',
    '',
    '## Tests',
    '',
    `### 1. ${label} uat`,
    `expected: ${label} works`,
    'result: pending',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, `${phasePrefix}-VERIFICATION.md`), [
    '---',
    'status: gaps_found',
    '---',
    '',
    `# ${label} verification`,
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, `${phasePrefix}-CONTEXT.md`), [
    '---',
    `phase: ${phasePrefix}`,
    '---',
    '',
    '## Open Questions',
    '',
    `- Should ${label} preserve ordering?`,
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'deferred-items.md'), [
    '## Deferred Items',
    '',
    `- ${label} deferred item`,
    '',
  ].join('\n'));
}

describe('#7419: audit-open reports and acknowledges cross-workstream archived phases under --ws', () => {
  test('all four phase-scoped categories list identical archived items with and without --ws', (t) => {
    const tmpDir = createTempProject('gsd-7419-scan-');
    t.after(() => cleanup(tmpDir));

    seedAllFourCategories(
      path.join(tmpDir, '.planning', 'milestones', 'v1.0-phases', '01-old'),
      '01',
      'root-v1',
    );
    seedAllFourCategories(
      path.join(tmpDir, '.planning', 'workstreams', 'bar', 'milestones', 'v2.0-phases', '03-bar'),
      '03',
      'bar-v2',
    );
    seedAllFourCategories(
      path.join(tmpDir, '.planning', 'workstreams', 'foo', 'milestones', 'v3.0-phases', '04-foo'),
      '04',
      'foo-v3',
    );
    // Active root phase must stay scoped out when --ws foo is active.
    seedAllFourCategories(
      path.join(tmpDir, '.planning', 'phases', '02-root-active'),
      '02',
      'root-active',
    );

    const runOpen = (extraArgs) => {
      const r = runGsdTools(['audit-open', '--json', ...extraArgs], tmpDir);
      assert.ok(r.success, r.error);
      return JSON.parse(r.output);
    };

    const bare = runOpen([]);
    const wsFoo = runOpen(['--ws', 'foo']);
    const wsBar = runOpen(['--ws', 'bar']);

    const archivedOnly = (items) =>
      items
        .filter((it) => it.archived_milestone !== undefined)
        .map((it) => `${it.phase}|${it.archived_milestone}|${it.file}`)
        .sort();

    for (const cat of ['uat_gaps', 'verification_gaps', 'context_questions', 'deferred_items']) {
      const expected = archivedOnly(bare.items[cat]);
      assert.equal(expected.length, 3, `${cat} baseline should have 3 archived items`);
      assert.deepEqual(archivedOnly(wsFoo.items[cat]), expected, `${cat} under --ws foo must match bare`);
      assert.deepEqual(archivedOnly(wsBar.items[cat]), expected, `${cat} under --ws bar must match bare`);
      // Active root phase (02) must NOT leak into --ws foo.
      assert.ok(
        !wsFoo.items[cat].some((it) => it.phase === '02' && it.archived_milestone === undefined),
        `${cat} active root phase must not leak under --ws foo`,
      );
    }
  });

  test('archived items from root and other workstreams can be acknowledged under --ws without affecting siblings', (t) => {
    const tmpDir = createTempProject('gsd-7419-ack-');
    t.after(() => cleanup(tmpDir));

    seedAllFourCategories(
      path.join(tmpDir, '.planning', 'milestones', 'v1.0-phases', '01-old'),
      '01',
      'root-v1',
    );
    seedAllFourCategories(
      path.join(tmpDir, '.planning', 'workstreams', 'bar', 'milestones', 'v2.0-phases', '03-bar'),
      '03',
      'bar-v2',
    );
    seedAllFourCategories(
      path.join(tmpDir, '.planning', 'workstreams', 'foo', 'milestones', 'v3.0-phases', '04-foo'),
      '04',
      'foo-v3',
    );

    const beforeRes = runGsdTools(['audit-open', '--json', '--ws', 'foo'], tmpDir);
    assert.ok(beforeRes.success, beforeRes.error);
    const before = JSON.parse(beforeRes.output);

    // Acknowledge ONLY the root (v1.0) and bar (bar/v2.0) items across all four categories.
    for (const cat of ['uat_gaps', 'verification_gaps', 'context_questions', 'deferred_items']) {
      for (const item of before.items[cat]) {
        if (item.archived_milestone === 'foo/v3.0') continue;
        const ackArgs = [
          'audit-open', 'acknowledge',
          '--ws', 'foo',
          '--category', cat,
          '--milestone', 'v4.0',
          '--phase', item.phase,
          '--file', item.file,
          '--archived-milestone', item.archived_milestone,
        ];
        if (cat === 'deferred_items') ackArgs.push('--text', item.text);
        const ack = runGsdTools(ackArgs, tmpDir);
        assert.ok(ack.success, `ack failed for ${cat} ${item.phase}/${item.archived_milestone}: ${ack.error}`);
      }
    }

    const afterRes = runGsdTools(['audit-open', '--json', '--ws', 'foo'], tmpDir);
    assert.ok(afterRes.success, afterRes.error);
    const after = JSON.parse(afterRes.output);

    // Only foo/v3.0 should remain open in each of the four categories.
    for (const cat of ['uat_gaps', 'verification_gaps', 'context_questions', 'deferred_items']) {
      assert.deepEqual(
        after.items[cat].map((it) => `${it.phase}|${it.archived_milestone}`),
        ['04|foo/v3.0'],
        `${cat} should leave foo/v3.0 untouched after acknowledging root and bar`,
      );
    }
  });

  test('paths escaping the planning root via symlink or traversal remain refused under --ws', (t) => {
    const tmpDir = createTempProject('gsd-7419-sec-');
    const outsideDir = fs.mkdtempSync(path.join(path.dirname(tmpDir), 'gsd-7419-outside-'));
    t.after(() => {
      cleanup(tmpDir);
      cleanup(outsideDir);
    });

    const outsideFile = path.join(outsideDir, '01-VERIFICATION.md');
    fs.writeFileSync(outsideFile, '---\nstatus: gaps_found\n---\n# outside\n');
    const archivePhaseDir = path.join(tmpDir, '.planning', 'milestones', 'v1.0-phases', '01-escape');
    fs.mkdirSync(archivePhaseDir, { recursive: true });
    fs.mkdirSync(path.join(tmpDir, '.planning', 'workstreams', 'foo'), { recursive: true });
    fs.symlinkSync(outsideFile, path.join(archivePhaseDir, '01-VERIFICATION.md'));

    const scanRes = runGsdTools(['audit-open', '--json', '--ws', 'foo'], tmpDir);
    assert.ok(scanRes.success, scanRes.error);
    const scan = JSON.parse(scanRes.output);
    assert.deepEqual(scan.items.verification_gaps, [], 'symlink outside planning root must not be reported');

    const ackSymlink = runGsdTools([
      'audit-open', 'acknowledge',
      '--ws', 'foo',
      '--category', 'verification_gaps',
      '--milestone', 'v4.0',
      '--phase', '01',
      '--file', '01-VERIFICATION.md',
      '--archived-milestone', 'v1.0',
    ], tmpDir);
    assert.equal(ackSymlink.success, false, 'acknowledge must refuse symlink escaping planning root');
    assert.ok(
      !String(ackSymlink.error || '').includes('no phase directory found'),
      `expected containment refusal for symlink, got: ${ackSymlink.error}`,
    );

    const ackTraversal = runGsdTools([
      'audit-open', 'acknowledge',
      '--ws', 'foo',
      '--category', 'verification_gaps',
      '--milestone', 'v4.0',
      '--phase', '01',
      '--file', '../../../../outside.md',
      '--archived-milestone', 'v1.0',
    ], tmpDir);
    assert.equal(ackTraversal.success, false, 'acknowledge must refuse path traversal escaping planning root');
    assert.ok(
      !String(ackTraversal.error || '').includes('no phase directory found'),
      `expected containment refusal for traversal, got: ${ackTraversal.error}`,
    );
  });
});
