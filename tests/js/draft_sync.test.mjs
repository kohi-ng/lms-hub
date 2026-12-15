import assert from 'node:assert/strict';
import test from 'node:test';

import { createEmptyDoc, resolveDraftConflict } from '../../frontend/js/wb/model.js';

function makeDoc(tag) {
  const d = createEmptyDoc({ tag });
  d.pages[0].items.push({ k: 'text', c: '#25283a', w: 18, a: 1, p: [[10, 10, 0.5]], t: tag });
  return d;
}

test('resolveDraftConflict: neither side exists', () => {
  const r = resolveDraftConflict({ local: null, server: { exists: false, rev: 0, doc: null } });
  assert.equal(r.winner, 'empty');
  assert.equal(r.baseRev, 0);
  assert.equal(r.conflict, null);
});

test('resolveDraftConflict: only server exists -> uses server cleanly', () => {
  const sDoc = makeDoc('from-server');
  const r = resolveDraftConflict({
    local: null,
    server: { exists: true, rev: 3, updated_at: '2026-12-15T10:00:00Z', doc: sDoc },
  });
  assert.equal(r.winner, 'server');
  assert.equal(r.baseRev, 3);
  assert.equal(r.dirty, false);
  assert.equal(r.doc.meta.tag, 'from-server');
});

test('resolveDraftConflict: only local exists -> uses local and requests push', () => {
  const lDoc = makeDoc('offline-local');
  const r = resolveDraftConflict({
    local: { doc: lDoc, base_rev: 0, dirty: true, saved_at: '2026-12-15T10:01:00Z' },
    server: { exists: false, rev: 0, doc: null },
  });
  assert.equal(r.winner, 'local');
  assert.equal(r.dirty, true);
  assert.equal(r.shouldPush, true);
  assert.equal(r.conflict, null);
});

test('resolveDraftConflict: local dirty matching server rev -> local wins and pushes', () => {
  const lDoc = makeDoc('local-edit');
  const sDoc = makeDoc('server-base');
  const r = resolveDraftConflict({
    local: { doc: lDoc, base_rev: 2, dirty: true, saved_at: '2026-12-15T10:05:00Z' },
    server: { exists: true, rev: 2, updated_at: '2026-12-15T10:00:00Z', doc: sDoc },
  });
  assert.equal(r.winner, 'local');
  assert.equal(r.baseRev, 2);
  assert.equal(r.shouldPush, true);
  assert.equal(r.conflict, null);
  assert.equal(r.doc.meta.tag, 'local-edit');
});

test('resolveDraftConflict: server rev > local base_rev when local clean -> server wins silently', () => {
  const lDoc = makeDoc('old-clean');
  const sDoc = makeDoc('new-remote');
  const r = resolveDraftConflict({
    local: { doc: lDoc, base_rev: 1, dirty: false, saved_at: '2026-12-15T10:00:00Z' },
    server: { exists: true, rev: 4, updated_at: '2026-12-15T10:10:00Z', doc: sDoc },
  });
  assert.equal(r.winner, 'server');
  assert.equal(r.baseRev, 4);
  assert.equal(r.conflict, null);
  assert.equal(r.backup, null);
});

test('resolveDraftConflict: conflict when server rev > local rev and local dirty (server newer)', () => {
  const lDoc = makeDoc('local-older');
  const sDoc = makeDoc('server-newer');
  const r = resolveDraftConflict({
    local: { doc: lDoc, base_rev: 1, dirty: true, saved_at: '2026-12-15T10:05:00Z' },
    server: { exists: true, rev: 2, updated_at: '2026-12-15T10:12:00Z', doc: sDoc },
  });
  assert.equal(r.winner, 'server');
  assert.equal(r.baseRev, 2);
  assert.equal(r.doc.meta.tag, 'server-newer');
  assert.ok(r.conflict);
  assert.equal(r.conflict.winner, 'server');
  assert.equal(r.conflict.backupSource, 'local');
  assert.equal(r.backup.source, 'local');
  assert.equal(r.backup.doc.meta.tag, 'local-older');
});

test('resolveDraftConflict: conflict when server rev > local rev and local dirty (local newer)', () => {
  const lDoc = makeDoc('local-newer');
  const sDoc = makeDoc('server-older');
  const r = resolveDraftConflict({
    local: { doc: lDoc, base_rev: 1, dirty: true, saved_at: '2026-12-15T10:20:00Z' },
    server: { exists: true, rev: 2, updated_at: '2026-12-15T10:12:00Z', doc: sDoc },
  });
  assert.equal(r.winner, 'local');
  assert.equal(r.baseRev, 2);
  assert.equal(r.shouldPush, true);
  assert.equal(r.doc.meta.tag, 'local-newer');
  assert.ok(r.conflict);
  assert.equal(r.conflict.winner, 'local');
  assert.equal(r.backup.source, 'server');
  assert.equal(r.backup.doc.meta.tag, 'server-older');
});
