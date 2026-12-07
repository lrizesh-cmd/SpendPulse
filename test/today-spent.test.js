const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const match = html.match(/function sumTodayExpenses\(records, todayStr\) \{\n[\s\S]*?\n    \}/);
if (!match) {
  throw new Error('sumTodayExpenses was not found in index.html');
}
const sumTodayExpenses = new Function(`return (${match[0]});`)();

test('today total counts local-date expenses and skips income', () => {
  const today = '2026-12-07';
  const stats = sumTodayExpenses([
    { date: today, amount: 1200, type: 'expense' },
    { date: today, amount: 480, type: 'expense' },
    { date: `${today}T15:04:00`, amount: 80.5, type: 'expense' },
    { date: today, amount: 50, type: 'expense' },
    { date: today, amount: 5000, type: 'income' },
    { date: '2026-12-06', amount: 300, type: 'expense' },
    { date: '2026-12-08', amount: 999, type: 'expense' },
    { date: today, amount: 10 },
    { date: today, amount: 'nope', type: 'expense' },
    null
  ], today);

  assert.equal(stats.count, 6);
  assert.equal(stats.total, 1200 + 480 + 80.5 + 50 + 10);
});

test('editing an amount or date changes only that record contribution', () => {
  const today = '2026-12-07';
  const before = sumTodayExpenses([
    { id: 'a', date: today, amount: 200, type: 'expense' },
    { id: 'b', date: today, amount: 80, type: 'expense' }
  ], today);
  assert.deepEqual(before, { total: 280, count: 2 });

  const editedAmount = sumTodayExpenses([
    { id: 'a', date: today, amount: 350, type: 'expense' },
    { id: 'b', date: today, amount: 80, type: 'expense' }
  ], today);
  assert.deepEqual(editedAmount, { total: 430, count: 2 });

  const movedOffToday = sumTodayExpenses([
    { id: 'a', date: today, amount: 350, type: 'expense' },
    { id: 'b', date: '2026-12-06', amount: 80, type: 'expense' }
  ], today);
  assert.deepEqual(movedOffToday, { total: 350, count: 1 });
});

test('negative expense amounts reduce the total, matching the cycle sum', () => {
  const stats = sumTodayExpenses([
    { date: '2026-12-07', amount: 100, type: 'expense' },
    { date: '2026-12-07', amount: -40, type: 'expense' }
  ], '2026-12-07');
  assert.deepEqual(stats, { total: 60, count: 2 });
});

test('empty input does not throw', () => {
  assert.deepEqual(sumTodayExpenses(null, '2026-12-07'), { total: 0, count: 0 });
  assert.deepEqual(sumTodayExpenses([], '2026-12-07'), { total: 0, count: 0 });
});

test('main view keeps the today label and the stored record shape', () => {
  assert.match(html, /今日已消费/);
  assert.match(html, /id="todaySpentText"/);
  assert.match(html, /id="todaySpentCount"/);
  assert.match(html, /const headers = \['id', 'date', 'amount', 'type', 'category', 'note', 'tags'\]/);
  assert.match(
    html,
    /const newRecord = \{\s*id: 'fin_' \+ Date\.now\(\),\s*date: dateStr,\s*amount: Math\.round\(amount \* 100\) \/ 100,\s*type: 'expense',\s*category: state\.selectedCategory,\s*note: noteInput\.value\.trim\(\),\s*tags: \[\]\s*\}/
  );
});
