const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { planCloudSync, buildSheetPayload, pushPreservesSheetRows } = require('../sync-merge.js');

const rootDir = path.join(__dirname, '..');
const rootHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
const jaHtml = fs.readFileSync(path.join(rootDir, 'ja/index.html'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'ja/manifest.webmanifest'), 'utf8'));

function extractFunction(source, name) {
  const match = source.match(new RegExp(`function ${name}\\([^)]*\\) \\{\\n[\\s\\S]*?\\n    \\}`));
  if (!match) throw new Error(`${name} was not found`);
  return match[0];
}

function loadPredicates(html, names) {
  const source = names.map((name) => extractFunction(html, name)).join('\n');
  return new Function(`${source}\nreturn { ${names.join(', ')} };`)();
}

function categoryLabel(html, id) {
  const match = html.match(new RegExp(`id: '${id}',\\s*label: '([^']+)'`));
  assert.ok(match, `missing category ${id}`);
  return match[1];
}

test('the Chinese app keeps its original storage keys and does not opt into the Japanese tag', () => {
  assert.match(rootHtml, /RECORDS:\s*'lifeos_finance_records'/);
  assert.match(rootHtml, /CONFIG:\s*'lifeos_finance_config'/);
  assert.match(rootHtml, /DELETED_IDS:\s*'lifeos_finance_deleted_ids'/);
  assert.match(rootHtml, /SHEET_ID_ALIASES:\s*'lifeos_finance_sheet_id_aliases'/);
  assert.match(rootHtml, /今日已消费/);
  assert.match(rootHtml, /临时支出/);
  assert.match(rootHtml, /计入本期支出，不计入今日和日均/);
  assert.match(rootHtml, /function regularRemaining\(budget, fixedTotal, variableSpent\) \{/);
  assert.match(rootHtml, /const dailyPool = regularRemaining\(totalBudget, fixedTotal, variableSpent\);/);
  assert.match(rootHtml, /lang="zh-CN"/);
  assert.match(rootHtml, /src="sync-merge\.js\?v=3"/);
  assert.doesNotMatch(rootHtml, /spendpulse_ja_/);
  assert.doesNotMatch(rootHtml, /SPENDPULSE_ONE_OFF_TAG/);
  assert.doesNotMatch(rootHtml, /rel="manifest"/);
  assert.doesNotMatch(rootHtml, /serviceWorker/);
  assert.doesNotMatch(rootHtml, /SpendPulse_JA_/);
});

test('the Japanese app uses its own storage, sheet tabs, and one-off tag', () => {
  assert.match(jaHtml, /lang="ja"/);
  assert.match(jaHtml, /今日の支出/);
  assert.match(jaHtml, /今期の残り/);
  assert.match(jaHtml, /今期の支出/);
  assert.match(jaHtml, /一日あたり使える額/);
  assert.match(jaHtml, /臨時出費/);
  assert.match(jaHtml, /今期の支出と一日あたりに含む。今日には含まない/);
  assert.doesNotMatch(jaHtml, /今日と一日あたりには含まない/);
  assert.match(jaHtml, /食費/);
  assert.match(jaHtml, /RECORDS:\s*'spendpulse_ja_records'/);
  assert.match(jaHtml, /CONFIG:\s*'spendpulse_ja_config'/);
  assert.match(jaHtml, /DELETED_IDS:\s*'spendpulse_ja_deleted_ids'/);
  assert.match(jaHtml, /SHEET_ID_ALIASES:\s*'spendpulse_ja_sheet_id_aliases'/);
  assert.match(jaHtml, /const SHEET_RECORDS = 'SpendPulse_Records'/);
  assert.match(jaHtml, /const SHEET_CONFIG\s+= 'SpendPulse_Config'/);
  assert.match(jaHtml, /const ONE_OFF_TAG = '临时支出'/);
  assert.match(jaHtml, /src="\.\.\/sync-merge\.js\?v=3"/);
  assert.doesNotMatch(jaHtml, /中国語/);
  assert.doesNotMatch(jaHtml, /lifeos_finance_/);
  assert.doesNotMatch(jaHtml, /SpendPulse_JA_/);
  assert.doesNotMatch(jaHtml, /SPENDPULSE_ONE_OFF_TAG/);
  assert.doesNotMatch(jaHtml, /serviceWorker/);
});

test('the Japanese manifest is a separate home-screen app scoped to /ja/', () => {
  assert.equal(manifest.id, 'spendpulse-ja');
  assert.equal(manifest.lang, 'ja');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.display, 'standalone');
  assert.match(manifest.short_name, /家計簿/);
  assert.match(jaHtml, /href="manifest\.webmanifest"/);
  assert.match(jaHtml, /apple-mobile-web-app-title" content="家計簿"/);
});

test('a Japanese record and a Chinese record share one sheet format', () => {
  const cn = loadPredicates(rootHtml, ['isTemporaryExpense']);
  const ja = loadPredicates(jaHtml, ['isOneOffTag', 'isTemporaryExpense']);

  assert.equal(categoryLabel(rootHtml, 'food'), '餐饮补剂');
  assert.equal(categoryLabel(jaHtml, 'food'), '食費');
  assert.equal(categoryLabel(rootHtml, 'fitness'), '运动健康');
  assert.equal(categoryLabel(jaHtml, 'fitness'), '健康');

  const jaRecord = {
    id: 'fin_ja_1',
    date: '2026-12-17',
    amount: 1200,
    type: 'expense',
    category: 'food',
    note: '昼食',
    tags: [],
    oneOff: true,
    phoneDirty: true
  };
  const sheetFromJa = buildSheetPayload([jaRecord], [], {});
  assert.equal(sheetFromJa.length, 1);
  assert.equal(sheetFromJa[0].category, 'food');
  assert.equal(sheetFromJa[0].type, 'expense');
  assert.equal(sheetFromJa[0].note, '昼食');
  assert.deepEqual(sheetFromJa[0].tags, ['临时支出']);
  assert.equal(sheetFromJa[0].oneOff, undefined);
  assert.equal(JSON.stringify(sheetFromJa[0].tags).includes('臨時出費'), false);

  const chineseRead = planCloudSync({
    localRecords: [],
    sheetRecords: sheetFromJa,
    deletedIds: [],
    pullOk: true
  });
  const fromJa = chineseRead.records[0];
  assert.equal(fromJa.category, 'food');
  assert.equal(fromJa.oneOff, true);
  assert.equal(cn.isTemporaryExpense(sheetFromJa[0]), true);
  assert.equal(cn.isTemporaryExpense(fromJa), true);
  assert.equal(ja.isTemporaryExpense(fromJa), true);

  const cnRecord = {
    id: 'fin_cn_1',
    date: '2026-12-17',
    amount: 800,
    type: 'expense',
    category: 'fitness',
    note: 'ジム',
    tags: ['临时支出'],
    oneOff: true,
    phoneDirty: true
  };
  const sheetFromCn = buildSheetPayload([cnRecord], [], {});
  assert.equal(sheetFromCn[0].category, 'fitness');
  assert.deepEqual(sheetFromCn[0].tags, ['临时支出']);

  const japaneseRead = planCloudSync({
    localRecords: [],
    sheetRecords: sheetFromCn,
    deletedIds: [],
    pullOk: true
  });
  const fromCn = japaneseRead.records[0];
  assert.equal(fromCn.category, 'fitness');
  assert.equal(fromCn.type, 'expense');
  assert.equal(ja.isTemporaryExpense(sheetFromCn[0]), true);
  assert.equal(ja.isTemporaryExpense(fromCn), true);
  assert.equal(cn.isTemporaryExpense(fromCn), true);
  assert.equal(categoryLabel(jaHtml, fromCn.category), '健康');
  assert.equal(categoryLabel(rootHtml, fromJa.category), '餐饮补剂');

  const aliasSheet = [{
    id: 'fin_alias',
    date: '2026-12-16',
    amount: 50,
    type: 'expense',
    category: 'hobby',
    note: '映画',
    tags: ['臨時出費']
  }];
  assert.equal(cn.isTemporaryExpense(aliasSheet[0]), false);
  assert.equal(ja.isTemporaryExpense(aliasSheet[0]), true);
  const aliasRead = planCloudSync({
    localRecords: [],
    sheetRecords: aliasSheet,
    deletedIds: [],
    pullOk: true
  });
  assert.equal(aliasRead.records[0].oneOff, true);
  assert.equal(aliasRead.records[0].category, 'hobby');
  assert.deepEqual(aliasRead.records[0].tags, []);
  assert.equal(aliasRead.push, true);
  assert.equal(cn.isTemporaryExpense(aliasRead.records[0]), true);
  const rewritten = buildSheetPayload(aliasRead.records, aliasSheet, aliasRead.idAliases);
  assert.deepEqual(rewritten[0].tags, ['临时支出']);
  assert.equal(rewritten[0].category, 'hobby');

  const together = planCloudSync({
    localRecords: [jaRecord],
    sheetRecords: sheetFromCn,
    deletedIds: [],
    pullOk: true
  });
  assert.deepEqual(together.records.map((row) => row.id).sort(), ['fin_cn_1', 'fin_ja_1']);
  const combined = buildSheetPayload(together.records, sheetFromCn, together.idAliases);
  assert.equal(pushPreservesSheetRows(combined, sheetFromCn, together.deletedIds), true);
  assert.equal(combined.find((row) => row.id === 'fin_cn_1').category, 'fitness');
  assert.deepEqual(combined.find((row) => row.id === 'fin_cn_1').tags, ['临时支出']);
  assert.equal(combined.find((row) => row.id === 'fin_ja_1').category, 'food');
  assert.deepEqual(combined.find((row) => row.id === 'fin_ja_1').tags, ['临时支出']);
  assert.equal(combined.find((row) => row.id === 'fin_ja_1').amount, 1200);
  assert.equal(combined.find((row) => row.id === 'fin_cn_1').amount, 800);
});
