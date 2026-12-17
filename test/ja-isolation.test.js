const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('node:child_process');

const rootDir = path.join(__dirname, '..');
const rootHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
const jaHtml = fs.readFileSync(path.join(rootDir, 'ja/index.html'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'ja/manifest.webmanifest'), 'utf8'));

test('the Chinese app keeps its original storage keys and does not opt into the Japanese tag', () => {
  assert.match(rootHtml, /RECORDS:\s*'lifeos_finance_records'/);
  assert.match(rootHtml, /CONFIG:\s*'lifeos_finance_config'/);
  assert.match(rootHtml, /DELETED_IDS:\s*'lifeos_finance_deleted_ids'/);
  assert.match(rootHtml, /SHEET_ID_ALIASES:\s*'lifeos_finance_sheet_id_aliases'/);
  assert.match(rootHtml, /今日已消费/);
  assert.match(rootHtml, /临时支出/);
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
  assert.match(jaHtml, /食費/);
  assert.match(jaHtml, /RECORDS:\s*'spendpulse_ja_records'/);
  assert.match(jaHtml, /CONFIG:\s*'spendpulse_ja_config'/);
  assert.match(jaHtml, /DELETED_IDS:\s*'spendpulse_ja_deleted_ids'/);
  assert.match(jaHtml, /SHEET_ID_ALIASES:\s*'spendpulse_ja_sheet_id_aliases'/);
  assert.match(jaHtml, /SpendPulse_JA_Records/);
  assert.match(jaHtml, /SpendPulse_JA_Config/);
  assert.match(jaHtml, /window\.SPENDPULSE_ONE_OFF_TAG = '臨時出費'/);
  assert.match(jaHtml, /src="\.\.\/sync-merge\.js\?v=3"/);
  assert.doesNotMatch(jaHtml, /lifeos_finance_/);
  assert.doesNotMatch(jaHtml, /serviceWorker/);
  const tagScript = jaHtml.indexOf("window.SPENDPULSE_ONE_OFF_TAG = '臨時出費'");
  const syncScript = jaHtml.indexOf('src="../sync-merge.js?v=3"');
  assert.ok(tagScript !== -1 && syncScript !== -1 && tagScript < syncScript);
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

test('the default sync tag stays 临时支出, and the Japanese tag is opt-in', () => {
  const probe = `
    const { planCloudSync, buildSheetPayload } = require('./sync-merge.js');
    const row = { id: 'fin_1', date: '2026-12-16', amount: 100, type: 'expense', category: 'other', note: '', tags: [] };
    const marked = Object.assign({}, row, { oneOff: true, phoneDirty: true });
    const plan = planCloudSync({
      localRecords: [marked],
      sheetRecords: [row],
      deletedIds: [],
      pullOk: true
    });
    const payload = buildSheetPayload(plan.records, [row], {});
    const expectTag = (globalThis.SPENDPULSE_ONE_OFF_TAG || '临时支出');
    const adopted = planCloudSync({
      localRecords: [row],
      sheetRecords: [Object.assign({}, row, { tags: [expectTag] })],
      deletedIds: [],
      pullOk: true
    });
    process.stdout.write(JSON.stringify({
      tag: payload[0].tags[payload[0].tags.length - 1],
      adopted: adopted.records[0].oneOff === true
    }));
  `;
  function run(tag) {
    const env = Object.assign({}, process.env);
    if (tag) env.SPENDPULSE_ONE_OFF_TAG = tag;
    else delete env.SPENDPULSE_ONE_OFF_TAG;
    const wrapped = tag
      ? `globalThis.SPENDPULSE_ONE_OFF_TAG = process.env.SPENDPULSE_ONE_OFF_TAG;\n${probe}`
      : probe;
    const result = spawnSync(process.execPath, ['-e', wrapped], { cwd: rootDir, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  const chinese = run('');
  assert.equal(chinese.tag, '临时支出');
  assert.equal(chinese.adopted, true);
  const japanese = run('臨時出費');
  assert.equal(japanese.tag, '臨時出費');
  assert.equal(japanese.adopted, true);
});
