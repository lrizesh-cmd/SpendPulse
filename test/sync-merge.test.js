const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  planCloudSync,
  buildSheetPayload,
  pushPreservesSheetRows,
  pruneTombstones,
  sameRecordList
} = require('../sync-merge.js');

function rec(partial) {
  return {
    id: partial.id,
    date: partial.date,
    amount: partial.amount,
    type: partial.type || 'expense',
    category: partial.category || 'other',
    note: partial.note == null ? '' : partial.note,
    tags: partial.tags || []
  };
}

const phone = [
  rec({ id: 'fin_100', date: '2026-12-01', amount: 20, category: 'food', note: '早餐' }),
  rec({ id: 'fin_200', date: '2026-12-03', amount: 48, category: 'fitness', note: '羽毛球' })
];

const sheet = [
  rec({ id: 'fin_100', date: '2026-12-01', amount: 26, category: 'food', note: '早餐' }),
  rec({ id: 'fin_200', date: '2026-12-03', amount: 48, category: 'fitness', note: '羽毛球' }),
  rec({ id: 'fin_300', date: '2026-12-04', amount: 15, category: 'commute', note: '地铁' })
];

test('walkthrough: sheet edits and appended rows survive a phone backup', () => {
  const opened = planCloudSync({
    localRecords: phone,
    sheetRecords: sheet,
    deletedIds: [],
    pullOk: true
  });

  assert.equal(opened.stats.added, 1);
  assert.equal(opened.stats.updated, 1);
  assert.equal(opened.push, false, 'opening must not rewrite a sheet that already has every local id');
  assert.equal(opened.records.find((row) => row.id === 'fin_100').amount, 26);
  assert.equal(opened.records.find((row) => row.id === 'fin_300').note, '地铁');
  assert.deepEqual(opened.records.find((row) => row.id === 'fin_300').tags, []);
  assert.equal(opened.records.find((row) => row.id === 'fin_200').amount, 48);
  assert.equal(phone[0].amount, 20, 'merge must not mutate the caller arrays');
  assert.equal(sheet[0].amount, 26);

  const localAfterDelete = opened.records.filter((row) => row.id !== 'fin_200');
  const deletedIds = ['fin_200'];
  const backup = planCloudSync({
    localRecords: localAfterDelete,
    sheetRecords: sheet,
    deletedIds,
    pullOk: true
  });

  assert.equal(backup.push, true, 'a phone deletion still on the sheet needs a merged write');
  assert.equal(backup.records.some((row) => row.id === 'fin_200'), false);
  assert.equal(backup.records.some((row) => row.id === 'fin_300'), true);
  assert.equal(backup.records.find((row) => row.id === 'fin_100').amount, 26);

  const payload = buildSheetPayload(backup.records, sheet, backup.idAliases);
  assert.equal(pushPreservesSheetRows(payload, sheet, backup.deletedIds), true);
  assert.deepEqual(payload.map((row) => row.id).sort(), ['fin_100', 'fin_300']);
  const edited = payload.find((row) => row.id === 'fin_100');
  assert.equal(edited.date, '2026-12-01');
  assert.equal(edited.amount, 26);
  assert.equal(edited.type, 'expense');
  assert.equal(edited.category, 'food');
  assert.equal(edited.note, '早餐');
  assert.deepEqual(edited.tags, []);
  assert.deepEqual(Object.keys(edited), ['id', 'date', 'amount', 'type', 'category', 'note', 'tags']);

  const appended = payload.find((row) => row.id === 'fin_300');
  assert.equal(appended.date, '2026-12-04');
  assert.equal(appended.amount, 15);
  assert.equal(appended.category, 'commute');
  assert.equal(appended.note, '地铁');
  assert.deepEqual(appended.tags, []);
});

test('pull failure keeps the local array and refuses to push', () => {
  const local = phone.map((row) => Object.assign({}, row));
  local.push(rec({ id: 'fin_400', date: '2026-12-05', amount: 9, category: 'hobby', note: '电影' }));
  const deletedIds = ['fin_200'];
  const offline = planCloudSync({
    localRecords: local,
    sheetRecords: [],
    deletedIds,
    pullOk: false
  });

  assert.equal(offline.push, false);
  assert.strictEqual(offline.records, local);
  assert.equal(offline.records.some((row) => row.id === 'fin_400'), true);
  assert.deepEqual(offline.deletedIds, ['fin_200']);
  assert.equal(sameRecordList(offline.records, local), true);
});

test('a deleted id is not resurrected from the sheet', () => {
  const plan = planCloudSync({
    localRecords: [phone[0]],
    sheetRecords: sheet,
    deletedIds: ['fin_200', 'fin_300'],
    pullOk: true
  });

  assert.deepEqual(plan.records.map((row) => row.id), ['fin_100']);
  assert.equal(plan.records[0].amount, 26);
  assert.equal(plan.push, true);
  const payload = buildSheetPayload(plan.records, sheet, plan.idAliases);
  assert.deepEqual(payload.map((row) => row.id), ['fin_100']);
  assert.equal(pushPreservesSheetRows(payload, sheet, plan.deletedIds), true);
  assert.equal(pushPreservesSheetRows(payload, sheet, []), false);
});

test('undo removes the tombstone so the sheet row can return', () => {
  const withoutTombstone = planCloudSync({
    localRecords: [phone[0]],
    sheetRecords: sheet,
    deletedIds: [],
    pullOk: true
  });
  assert.equal(withoutTombstone.records.some((row) => row.id === 'fin_200'), true);
});

test('blank sheet ids stay blank in the payload and do not duplicate on the next pull', () => {
  let n = 0;
  const createId = () => 'fin_blank_' + (++n);
  const blankSheet = [
    rec({ id: '', date: '2026-12-02', amount: 12, category: 'food', note: '咖啡' })
  ];
  const first = planCloudSync({
    localRecords: [],
    sheetRecords: blankSheet,
    deletedIds: [],
    pullOk: true,
    createId
  });

  assert.equal(first.records.length, 1);
  assert.equal(first.records[0].id, 'fin_blank_1');
  assert.equal(first.push, false);

  const payload = buildSheetPayload(first.records, blankSheet, first.idAliases);
  assert.equal(payload[0].id, '');
  assert.equal(payload[0].date, '2026-12-02');
  assert.equal(payload[0].amount, 12);
  assert.equal(payload[0].type, 'expense');
  assert.deepEqual(payload[0].tags, []);
  assert.equal(pushPreservesSheetRows(payload, blankSheet, []), true);

  const second = planCloudSync({
    localRecords: first.records,
    sheetRecords: blankSheet,
    deletedIds: [],
    pullOk: true,
    idAliases: first.idAliases,
    createId
  });
  assert.equal(second.records.length, 1);
  assert.equal(second.records[0].id, 'fin_blank_1');
  assert.equal(second.stats.added, 0);
  assert.equal(second.push, false);
});

test('payload refuses to drop a sheet row that merge forgot', () => {
  const payload = buildSheetPayload([phone[0]], sheet, {});
  assert.equal(pushPreservesSheetRows(payload, sheet, []), false);
});

test('income records stay on the phone and out of the sheet payload', () => {
  const income = {
    id: 'inc_1',
    type: 'income',
    date: '2026-12-01',
    amount: 1000,
    category: 'other',
    note: '工资',
    tags: []
  };
  const plan = planCloudSync({
    localRecords: [income, phone[1]],
    sheetRecords: [sheet[1]],
    deletedIds: [],
    pullOk: true
  });
  assert.strictEqual(plan.records[0], income);
  assert.equal(plan.push, false);
  const payload = buildSheetPayload(plan.records, [sheet[1]], plan.idAliases);
  assert.deepEqual(payload.map((row) => row.id), ['fin_200']);
});

test('unchanged rows keep their values and do not request a write', () => {
  const local = [rec({ id: 'fin_200', date: '2026-12-03', amount: 48, category: 'fitness', note: '羽毛球', tags: [] })];
  const remote = [rec({ id: 'fin_200', date: '2026-12-03', amount: 48, category: 'fitness', note: '羽毛球', tags: '[]' })];
  const plan = planCloudSync({
    localRecords: local,
    sheetRecords: remote,
    deletedIds: [],
    pullOk: true
  });
  assert.equal(plan.push, false);
  assert.strictEqual(plan.records[0], local[0]);
  assert.equal(plan.stats.updated, 0);
  assert.equal(plan.stats.added, 0);
});

test('successful push drops tombstones that were removed from the sheet', () => {
  const pruned = pruneTombstones(
    ['fin_200', 'fin_999'],
    [{ id: 'fin_100' }, { id: 'fin_300' }],
    ['fin_200']
  );
  assert.deepEqual(pruned, ['fin_999']);
});

test('index.html merges on open before sync and does not embed secrets', () => {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  assert.match(html, /sync-merge\.js/);
  assert.match(html, /planCloudSync/);
  assert.match(html, /lifeos_finance_deleted_ids/);
  assert.match(html, /pushPreservesSheetRows/);
  assert.match(html, /requestOpenMerge/);
  assert.match(html, /rememberDeletedId/);
  assert.match(html, /const headers = \['id', 'date', 'amount', 'type', 'category', 'note', 'tags'\]/);
  assert.doesNotMatch(html, /AIza[0-9A-Za-z_-]{20,}/);
  assert.doesNotMatch(html, /api[_-]?key\s*[:=]\s*['"][A-Za-z0-9_-]{16,}/i);
});

test('tags string [] and a custom category round-trip without coercion', () => {
  const remote = [rec({
    id: 'fin_900',
    date: '2026-11-20',
    amount: 88,
    category: 'travel',
    note: '机票',
    tags: []
  })];
  const plan = planCloudSync({
    localRecords: [],
    sheetRecords: remote,
    deletedIds: [],
    pullOk: true
  });
  const row = plan.records[0];
  assert.equal(row.category, 'travel');
  assert.equal(row.date, '2026-11-20');
  assert.equal(row.type, 'expense');
  const payload = buildSheetPayload(plan.records, remote, plan.idAliases);
  assert.equal(payload[0].category, 'travel');
  assert.deepEqual(payload[0].tags, []);
});
