const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const jaHtml = fs.readFileSync(path.join(__dirname, '../ja/index.html'), 'utf8');
const cnHtml = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');

function extractFunction(source, name) {
  const match = source.match(new RegExp(`function ${name}\\([^)]*\\) \\{\\n[\\s\\S]*?\\n    \\}`));
  if (!match) throw new Error(`${name} was not found`);
  return match[0];
}

function loadSpendApi(html) {
  return new Function(
    `${extractFunction(html, 'isTemporaryExpense')}\n${extractFunction(html, 'isOneOffTag')}\n${extractFunction(html, 'sumTodayExpenses')}\n${extractFunction(html, 'cycleSpendTotals')}\n${extractFunction(html, 'regularRemaining')}\nreturn { isTemporaryExpense, sumTodayExpenses, cycleSpendTotals, regularRemaining };`
  )();
}

const ja = loadSpendApi(jaHtml);

function dailyAllowance(remaining, remainingDays) {
  return remainingDays > 0 ? Math.floor(remaining / remainingDays) : 0;
}

test('Japanese daily allowance uses the same remaining amount as 今期の残り', () => {
  const today = '2026-11-20';
  const records = [
    { date: '2026-11-18', amount: 4200, type: 'expense', category: 'food' },
    { date: '2026-11-19', amount: 1800, type: 'expense', category: 'commute' },
    { date: today, amount: 950, type: 'expense', category: 'hobby' },
    { date: '2026-11-17', amount: 12000, type: 'expense', category: 'other', oneOff: true },
    { date: today, amount: 3500, type: 'expense', category: 'food', tags: ['临时支出'] },
    { date: '2026-11-16', amount: 8000, type: 'income' }
  ];

  const todayStats = ja.sumTodayExpenses(records, today);
  assert.equal(todayStats.total, 950);
  assert.equal(todayStats.count, 1);

  const totals = ja.cycleSpendTotals(records, '2026-11-16', '2026-12-15');
  assert.equal(totals.variableSpent, 4200 + 1800 + 950);
  assert.equal(totals.oneOffSpent, 12000 + 3500);
  assert.equal(totals.catTotals.food, 4200);
  assert.equal(totals.catTotals.hobby, 950);
  assert.equal(totals.catTotals.other, undefined);

  const budget = 80000;
  const fixed = 15000;
  const remaining = ja.regularRemaining(budget, fixed, totals.variableSpent, totals.oneOffSpent);
  assert.equal(remaining, budget - fixed - totals.variableSpent - totals.oneOffSpent);
  assert.equal(remaining, 80000 - 15000 - 6950 - 15500);
  assert.equal(dailyAllowance(remaining, 12), Math.floor(42550 / 12));
  assert.equal(dailyAllowance(remaining, 12), 3545);
});

test('Japanese overspend and warning colors follow total usage including one-off', () => {
  const budget = 50000;
  const fixed = 10000;
  const variableSpent = 8000;
  const oneOffSpent = 34000;
  const remaining = ja.regularRemaining(budget, fixed, variableSpent, oneOffSpent);
  const totalSpent = fixed + variableSpent + oneOffSpent;
  const usageRatio = (totalSpent / budget) * 100;

  assert.equal(remaining, -2000);
  assert.equal(remaining < 0, true);
  assert.equal(usageRatio >= 80, true);

  const stillPositive = ja.regularRemaining(50000, 10000, 8000, 23000);
  assert.equal(stillPositive, 9000);
  assert.equal(((10000 + 8000 + 23000) / 50000) * 100 >= 80, true);
  assert.equal(dailyAllowance(stillPositive, 10), 900);
});

test('Japanese future-cycle planned daily amount also subtracts one-off spending', () => {
  const remaining = ja.regularRemaining(62000, 14000, 0, 9000);
  assert.equal(remaining, 39000);
  assert.equal(dailyAllowance(remaining, 31), Math.floor(39000 / 31));
  assert.equal(Math.max(0, dailyAllowance(remaining, 31)), 1258);
});

test('Japanese today total still excludes one-off spending', () => {
  const today = '2026-11-22';
  const stats = ja.sumTodayExpenses([
    { date: today, amount: 640, type: 'expense' },
    { date: today, amount: 2100, type: 'expense', oneOff: true },
    { date: today, amount: 90, type: 'expense', tags: ['臨時出費'] }
  ], today);
  assert.deepEqual(stats, { total: 640, count: 1 });
});

test('the Chinese daily pool still ignores one-off spending', () => {
  assert.match(cnHtml, /function regularRemaining\(budget, fixedTotal, variableSpent\) \{/);
  assert.match(cnHtml, /const dailyPool = regularRemaining\(totalBudget, fixedTotal, variableSpent\);/);
  assert.match(cnHtml, /else if \(regularRatio >= 80\)/);
  assert.match(cnHtml, /计入本期支出，不计入今日和日均/);
  assert.doesNotMatch(cnHtml, /regularRemaining\(totalBudget, fixedTotal, variableSpent, oneOffSpent\)/);

  const cn = new Function(
    `${extractFunction(cnHtml, 'isTemporaryExpense')}\n${extractFunction(cnHtml, 'sumTodayExpenses')}\n${extractFunction(cnHtml, 'cycleSpendTotals')}\n${extractFunction(cnHtml, 'regularRemaining')}\nreturn { cycleSpendTotals, regularRemaining };`
  )();
  const totals = cn.cycleSpendTotals([
    { date: '2026-11-20', amount: 3000, type: 'expense' },
    { date: '2026-11-20', amount: 7000, type: 'expense', oneOff: true }
  ], '2026-11-16', '2026-12-15');
  const dailyPool = cn.regularRemaining(40000, 5000, totals.variableSpent);
  const monthRemaining = 40000 - 5000 - totals.variableSpent - totals.oneOffSpent;
  assert.equal(dailyPool, 32000);
  assert.equal(monthRemaining, 25000);
  assert.equal(dailyPool - monthRemaining, 7000);
});

test('Japanese UI copy no longer says one-off spending is left out of the daily allowance', () => {
  assert.match(jaHtml, /今期の支出と一日あたりに含む。今日には含まない/);
  assert.doesNotMatch(jaHtml, /今日と一日あたりには含まない/);
  assert.match(jaHtml, /const dailyPool = regularRemaining\(totalBudget, fixedTotal, variableSpent, oneOffSpent\);/);
  assert.match(jaHtml, /else if \(usageRatio >= 80\)/);
  assert.doesNotMatch(jaHtml, /regularRatio/);
});
