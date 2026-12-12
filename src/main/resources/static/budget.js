'use strict';

const $ = id => document.getElementById(id);
const currency = new Intl.NumberFormat('ru-RU', {style: 'currency', currency: 'RUB'});
const monthFormat = new Intl.DateTimeFormat('ru-RU', {month: 'long', year: 'numeric'});
const money = amount => currency.format(amount);
const monthName = month => monthFormat.format(new Date(month + '-01T12:00:00')).replace(/\s*г\.$/u, '');
const groups = ['incomes', 'expenses', 'oneOffs'];
let months = [];
let shown = 0;
let overview;
let budgetVersion;
let openedMonth;
let paydayRevision = 0;
let calendarView = null;
const removedRows = [];
const draftKey = 'credit-tracker-budget-draft';
const autosaveKey = 'credit-tracker-budget-autosave';
let recoveryDraft = null;
let recoveryVersion = null;
let pendingAutosave = null;
let scenarioRevision = 0;
const now = new Date();
const currentMonth = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
const dayFormat = new Intl.DateTimeFormat('ru-RU', {day: 'numeric', month: 'long'});
const dayName = date => dayFormat.format(new Date(date + 'T12:00:00'));

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content) node.textContent = content;
  if (className) node.className = className;
  return node;
}

async function budgetApi(options, path = '') {
  return requestJson('/api/budget' + path, options);
}

function markEdited() {
  $('budget-status').textContent = 'Есть несохранённые изменения. Черновик сохраняется в этой вкладке.';
  $('budget-result').hidden = true;
  $('budget-tools').hidden = true;
  resetScenario();
  try {
    sessionStorage.setItem(autosaveKey, JSON.stringify({version: budgetVersion,
      incomes: [...$('incomes').children].map(rawEntry), expenses: [...$('expenses').children].map(rawEntry),
      oneOffs: [...$('oneOffs').children].map(rawEntry), reserve: $('budget-reserve').value,
      openingReserve: $('budget-opening-reserve').value}));
  } catch {}
}

function rawEntry(row) {
  return {id: row.dataset.entryId || null,
    ...Object.fromEntries([...row.querySelectorAll('input[name], select[name]')].map(input => [input.name, input.value]))};
}

function addEntry(group, entry = {}, focus = false) {
  const oneOff = group === 'oneOffs';
  const row = element('div', '', oneOff ? 'budget-entry budget-one-off' : 'budget-entry');
  row.dataset.entryId = entry.id ?? '';
  const nameLabel = element('label', 'Название');
  const name = element('input');
  name.name = 'name';
  name.required = true;
  name.maxLength = 80;
  name.placeholder = oneOff ? 'Например, премия' : group === 'incomes' ? 'Зарплата' : 'Например, аренда';
  name.value = entry.name ?? '';
  nameLabel.append(name);
  const amountLabel = element('label', oneOff ? 'Сумма, ₽' : 'В месяц, ₽');
  const amount = element('input');
  amount.name = 'amount';
  amount.inputMode = 'decimal';
  amount.required = true;
  amount.value = entry.amount ?? '';
  amountLabel.append(amount);
  const dayLabel = element('label', oneOff ? 'Дата' : 'День');
  const day = element('input');
  day.type = 'number';
  day.name = 'day';
  day.min = '1';
  day.max = '31';
  day.step = '1';
  day.placeholder = '—';
  day.value = entry.day ?? '';
  dayLabel.append(day);
  row.append(nameLabel, amountLabel, dayLabel);
  if (oneOff) {
    day.type = 'date';
    day.name = 'date';
    day.min = '1900-01-01';
    day.max = '2200-12-31';
    day.required = true;
    day.value = entry.date ?? '';
    const typeLabel = element('label', 'Тип');
    const direction = element('select');
    direction.name = 'direction';
    for (const [value, label] of [['INCOME', 'Доход'], ['EXPENSE', 'Расход']]) {
      const option = element('option', label);
      option.value = value;
      direction.append(option);
    }
    direction.value = entry.direction ?? 'INCOME';
    typeLabel.append(direction);
    row.append(typeLabel);
  }
  const remove = element('button', '×', 'button danger budget-remove');
  remove.type = 'button';
  remove.setAttribute('aria-label', oneOff ? 'Убрать операцию' : group === 'incomes' ? 'Убрать доход' : 'Убрать расход');
  remove.addEventListener('click', () => {
    const index = [...$(group).children].indexOf(row);
    removedRows.push({group, row, index});
    row.remove();
    $('budget-undo-remove').hidden = false;
    markEdited();
    $(oneOff ? 'add-one-off' : group === 'incomes' ? 'add-income' : 'add-expense').focus();
  });
  const duplicate = element('button', '⧉', 'button secondary budget-remove');
  duplicate.type = 'button';
  duplicate.setAttribute('aria-label', 'Скопировать строку');
  duplicate.title = 'Скопировать строку';
  duplicate.addEventListener('click', () => {
    if ($(group).children.length >= (oneOff ? 100 : 50)) {
      showError(new Error('В этом разделе достигнут предел количества строк.'));
      return;
    }
    const copy = addEntry(group, {...rawEntry(row), id: null}, true);
    row.after(copy);
    copy.querySelector('[name=name]').focus();
    markEdited();
  });
  const actions = element('div', '', 'budget-row-actions');
  actions.append(duplicate, remove);
  row.append(actions);
  if (!oneOff) {
    const period = element('div', '', 'budget-period');
    for (const [field, title] of [['fromMonth', 'С месяца'], ['untilMonth', 'По месяц включительно']]) {
      const label = element('label', title);
      const input = element('input');
      input.type = 'month';
      input.name = field;
      input.min = '1900-01';
      input.max = '2200-12';
      input.value = entry[field] ?? '';
      label.append(input);
      period.append(label);
    }
    row.append(period);
  }
  $(group).append(row);
  if (focus) name.focus();
  return row;
}

function clearRemovedRows() {
  removedRows.length = 0;
  $('budget-undo-remove').hidden = true;
}

$('budget-undo-remove').addEventListener('click', () => {
  const removed = removedRows.at(-1);
  if (!removed) return;
  const container = $(removed.group);
  const limit = removed.group === 'oneOffs' ? 100 : 50;
  if (container.children.length >= limit) {
    showError(new Error('Для восстановления освободи одну строку в этом разделе.'));
    return;
  }
  removedRows.pop();
  container.insertBefore(removed.row, container.children[removed.index] ?? null);
  $('budget-undo-remove').hidden = removedRows.length === 0;
  markEdited();
  removed.row.querySelector('[name=name]').focus();
});

function readEntries(group) {
  return [...$(group).children].map(row => {
    const name = row.querySelector('[name=name]').value.trim();
    const amount = row.querySelector('[name=amount]').value.trim().replace(',', '.');
    const id = row.dataset.entryId || null;
    if (!name || !/^\d+(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0 || Number(amount) > 1e9) {
      throw new Error('Укажи название и сумму от 0,01 до 1 млрд ₽ с точностью до копеек.');
    }
    if (group === 'oneOffs') {
      return {id, name, amount, date: row.querySelector('[name=date]').value, direction: row.querySelector('[name=direction]').value};
    }
    const day = row.querySelector('[name=day]').value;
    const fromMonth = row.querySelector('[name=fromMonth]').value || null;
    const untilMonth = row.querySelector('[name=untilMonth]').value || null;
    if (fromMonth && untilMonth && fromMonth > untilMonth) throw new Error('Начало периода должно быть не позже окончания.');
    return {id, name, amount, day: day ? Number(day) : null, fromMonth, untilMonth};
  });
}

function renderNextMonths() {
  for (const month of months.slice(shown, shown + 12)) {
    const detail = element('details', '', 'budget-month');
    detail.open = shown === 0 && month === months[0];
    const title = element('summary', monthName(month.month) + ' · ' + money(month.total));
    const summary = element('p', 'Плановые платежи: ' + money(month.minimum)
      + ' · Доплата: ' + money(month.total - month.minimum) + ' · Свободно: ' + money(month.remaining), 'subtle');
    if (overview.budget.reserve > 0) {
      summary.textContent += ' · Резерв: ' + money(month.reserveBalance);
      if (month.reserveUsed > 0) summary.textContent += ' · Из резерва: ' + money(month.reserveUsed);
    }
    const wrap = element('div', '', 'table-wrap');
    wrap.tabIndex = 0;
    wrap.setAttribute('role', 'region');
    wrap.setAttribute('aria-label', 'Платежи за ' + monthName(month.month));
    const table = element('table');
    const heading = table.createTHead().insertRow();
    for (const text of ['Долг', 'Платёж', 'Из них доплата', 'Проценты', 'Остаток долга']) {
      const th = element('th', text);
      th.scope = 'col';
      heading.append(th);
    }
    const body = table.createTBody();
    for (const payment of month.payments) {
      const row = body.insertRow();
      for (const value of [payment.name, money(payment.amount), money(payment.extra), money(payment.interest), money(payment.balance)]) {
        row.insertCell().textContent = value;
      }
    }
    wrap.append(table);
    detail.append(title, summary, wrap);
    $('budget-months').append(detail);
  }
  shown += 12;
  $('budget-more').hidden = shown >= months.length;
}

function renderPlan(plan) {
  $('total-income').textContent = money(plan.income);
  $('total-expenses').textContent = money(plan.expenses);
  $('total-available').textContent = money(plan.available);
  const status = $('plan-status');
  status.classList.toggle('error', Boolean(plan.shortfall) || plan.available < 0);
  if (plan.shortfall) {
    const {month, required, missing} = plan.shortfall;
    status.textContent = 'Месяц с дефицитом: ' + monthName(month) + '. Не хватит ' + money(missing)
      + '. На платежи нужно ' + money(required) + '. План показан до месяца с дефицитом.';
  } else if (plan.status === 'COMPLETE') {
    status.textContent = 'Погашение всех долгов: ' + monthName(plan.payoffMonth)
      + '. Проценты за весь план: ' + money(plan.interest) + '.';
  } else if (plan.status === 'NO_DEBTS') {
    status.textContent = plan.available < 0 ? 'Доходов не хватает на обязательные расходы.' : 'Активных долгов нет.';
  } else {
    status.textContent = 'Полный план не помещается в расчётный горизонт в 600 месяцев.';
  }
  months = plan.months;
  shown = 0;
  $('budget-months').replaceChildren();
  renderNextMonths();
  $('budget-result').hidden = false;
}

function tableInto(id, columns, rows) {
  const table = element('table');
  const head = table.createTHead().insertRow();
  for (const title of columns) {
    const cell = element('th', title);
    cell.scope = 'col';
    head.append(cell);
  }
  const body = table.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) {
      const cell = row.insertCell();
      if (typeof value === 'string') cell.textContent = value;
      else cell.append(value);
    }
  }
  $(id).replaceChildren(table);
  $(id).hidden = false;
}

function describeForecast(plan) {
  if (plan.payoffMonth) return monthName(plan.payoffMonth);
  if (plan.shortfall) return 'Дефицит ' + money(plan.shortfall.missing) + ' в месяце ' + monthName(plan.shortfall.month);
  return plan.status === 'NO_DEBTS' ? 'Долгов нет' : 'За пределами расчёта';
}

function renderOverview(result) {
  overview = result;
  budgetVersion = result.budget.version;
  for (const group of groups) {
    result.budget[group].forEach((entry, index) => { $(group).children[index].dataset.entryId = entry.id ?? ''; });
  }
  const strategies = [['Сначала дорогие', result.plan], ['Сначала маленькие', result.alternative]];
  tableInto('strategy-comparison', ['Стратегия', 'Погашение всех долгов', 'Всего процентов'],
    strategies.map(([name, plan]) => [name, describeForecast(plan), plan.payoffMonth ? money(plan.interest) : '—']));
  renderPlan(result[$('budget-strategy').value]);
  $('budget-tools').hidden = false;
  $('calendar-results').hidden = true;
  calendarView = null;
  $('calendar-filters').hidden = true;
  $('calendar-summary').hidden = true;
  $('calendar-message').textContent = '';
  resetPayday();
  resetReview();
  resetScenario();
}

function amountInput(id) {
  const amount = $(id).value.trim().replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(amount) || Number(amount) > 5e10) {
    throw new Error('Укажи сумму от 0 до 50 млрд ₽ с точностью до копеек.');
  }
  return amount;
}

function jsonPut(body) {
  return {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)};
}

function resetReview() {
  openedMonth = null;
  $('actual-form').hidden = true;
  $('actual-results').hidden = true;
  $('actual-message').textContent = '';
  $('actual-forecast').textContent = '';
}

function renderReview(review) {
  const {planned, actual, paid, baseline, adjusted} = review;
  openedMonth = review.month;
  $('actual-income').value = actual?.income ?? '';
  $('actual-expenses').value = actual?.expenses ?? '';
  $('actual-form').hidden = false;
  $('actual-message').textContent = monthName(review.month);
  const rows = [
    ['Доходы', planned.income, actual?.income],
    ['Расходы без долгов', planned.expenses, actual?.expenses],
    ['Платежи по долгам', planned.payments, paid],
    ['Остаток', planned.payments == null ? null : planned.income - planned.expenses - planned.payments,
      actual == null ? null : actual.income - actual.expenses - paid]
  ];
  const format = value => value == null ? '—' : money(value);
  tableInto('actual-results', ['Показатель', 'План', 'Факт', 'Разница'], rows.map(([name, plan, fact]) => [
    name, format(plan), format(fact), plan == null || fact == null ? '—' : money(fact - plan)
  ]));
  $('actual-forecast').textContent = adjusted
    ? 'По обычному бюджету: ' + describeForecast(baseline) + '. С учётом факта: ' + describeForecast(adjusted)
      + '. Расчёт предполагает, что введённые суммы — итог текущего месяца. Со следующего месяца действует обычный бюджет.'
    : '';
}

function setToolBusy(form, busy) {
  for (const control of form.elements) control.disabled = busy;
}

function resetPayday() {
  paydayRevision++;
  $('payday-message').textContent = '';
  $('payday-message').classList.remove('error');
  $('payday-totals').hidden = true;
  $('payday-results').hidden = true;
}

$('payday-balance').addEventListener('input', resetPayday);

function resetScenario() {
  scenarioRevision++;
  $('scenario-message').textContent = '';
  $('scenario-comparison').hidden = $('portfolio-scenario-months').hidden = $('portfolio-scenario-totals').hidden = true;
}

function signedAmount(id) {
  const value = $(id).value.trim().replace(',', '.');
  if (!/^[+-]?\d+(\.\d{1,2})?$/.test(value) || Math.abs(Number(value)) > 5e10) {
    throw new Error('Укажи изменение от −50 до 50 млрд ₽ с точностью до копеек.');
  }
  return value;
}
$('portfolio-scenario-from').value = currentMonth;
$('portfolio-scenario-from').min = currentMonth;
$('portfolio-scenario-form').addEventListener('input', resetScenario);
$('portfolio-scenario-form').addEventListener('submit', async event => {
  event.preventDefault();
  resetScenario();
  const revision = scenarioRevision;
  const form = event.currentTarget;
  setToolBusy(form, true);
  $('scenario-message').classList.remove('error');
  try {
    const result = await budgetApi({method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({
      incomeChange: signedAmount('portfolio-income-change'), expenseChange: signedAmount('portfolio-expense-change'),
      fromMonth: $('portfolio-scenario-from').value, untilMonth: $('portfolio-scenario-until').value || null,
      strategy: $('portfolio-scenario-strategy').value, version: budgetVersion
    })}, '/scenario');
    if (revision !== scenarioRevision) return;
    const rows = [['Сохранённый бюджет', result.baseline], ['Сценарий', result.scenario]];
    tableInto('scenario-comparison', ['Вариант', 'Погашение', 'Будущие проценты', 'Дефицит'], rows.map(([name, plan]) => [
      name, describeForecast(plan), plan.payoffMonth ? money(plan.interest) : '—',
      plan.shortfall ? monthName(plan.shortfall.month) + ' · ' + money(plan.shortfall.missing) : '—'
    ]));
    $('portfolio-interest-saved').textContent = result.interestSaved == null ? '—' : money(result.interestSaved);
    $('portfolio-months-saved').textContent = result.monthsSaved == null ? '—' : String(result.monthsSaved);
    $('portfolio-scenario-totals').hidden = false;
    tableInto('portfolio-scenario-months', ['Месяц', 'Платежи по долгам', 'Свободно после платежей', 'Резерв'],
      result.scenario.months.map(month => [monthName(month.month), money(month.total), money(month.remaining), money(month.reserveBalance)]));
    $('scenario-message').textContent = 'Сценарий рассчитан. Отрицательная экономия означает увеличение процентов или срока.';
  } catch (error) {
    if (revision !== scenarioRevision) return;
    $('scenario-message').classList.add('error'); $('scenario-message').textContent = error.message;
  } finally { setToolBusy(form, false); }
});

$('payday-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const message = $('payday-message');
  resetPayday();
  const revision = paydayRevision;
  setToolBusy(form, true);
  try {
    const query = new URLSearchParams({balance: amountInput('payday-balance')});
    const plan = await budgetApi(undefined, '/until-payday?' + query);
    if (revision !== paydayRevision) return;
    if (!plan.nextIncomeDate) {
      message.textContent = 'Добавь день регулярного дохода или дату будущего разового поступления.';
      return;
    }
    if (plan.incompleteDebtSchedule) {
      message.textContent = 'Дата поступления за пределами графика долгов. Укажи более близкое поступление.';
      return;
    }
    const summary = ['Следующее поступление — ' + dateWithYear(plan.nextIncomeDate) + '.'];
    if (plan.remaining < 0) summary.push('До этой даты не хватит ' + money(-plan.remaining) + '.');
    if (plan.undatedExpenses) {
      summary.push('Расходов без даты: ' + plan.undatedExpenses + '. Укажи их дни, чтобы рассчитать досрочную доплату.');
    } else {
      summary.push('Целевой резерв — ' + money(plan.reserve) + '.');
    }
    message.textContent = summary.join(' ');
    message.classList.toggle('error', plan.remaining < 0);
    $('payday-required').textContent = money(plan.required);
    $('payday-remaining').textContent = money(plan.remaining);
    $('payday-extra').textContent = plan.extra == null ? '—' : money(plan.extra);
    $('payday-totals').hidden = false;
    if (plan.obligations.length) {
      tableInto('payday-results', ['Дата', 'Операция', 'Сумма'], plan.obligations.map(item => [
        dayName(item.date), (item.kind === 'PAYMENT' ? 'Платёж · ' : 'Расход · ') + item.name, money(item.amount)
      ]));
    }
  } catch (error) {
    if (revision !== paydayRevision) return;
    message.classList.add('error');
    message.textContent = error.message;
  } finally {
    setToolBusy(form, false);
  }
});

function dateWithYear(date) {
  return new Intl.DateTimeFormat('ru-RU', {day: 'numeric', month: 'long', year: 'numeric'})
    .format(new Date(date + 'T12:00:00')).replace(/\s*г\.$/u, '');
}

$('calendar-month').value = $('actual-month').value = currentMonth;
$('calendar-month').min = currentMonth;
$('actual-month').max = currentMonth;
$('actual-month').min = '1900-01';
$('calendar-month').max = '2200-12';
$('budget-strategy').addEventListener('change', event => renderPlan(overview[event.target.value]));

async function loadCalendar(month, opening) {
  const form = $('calendar-form');
  const message = $('calendar-message');
  $('calendar-results').hidden = true;
  calendarView = null;
  $('calendar-filters').hidden = true;
  $('calendar-summary').hidden = true;
  message.classList.remove('error');
  message.textContent = 'Рассчитываем календарь…';
  setToolBusy(form, true);
  try {
    const query = new URLSearchParams({openingBalance: opening});
    const calendar = await budgetApi(undefined, '/calendar/' + month + '?' + query);
    const {rows, firstGap, undatedEntries, incompleteDebtSchedule, reserveGap, reserve, openingBalance} = calendar;
    const warnings = [];
    if (firstGap) warnings.push('К ' + dayName(firstGap.date) + ' не хватит ' + money(firstGap.missing) + '.');
    if (openingBalance < reserve) warnings.push('Остаток на начало месяца ниже резерва на ' + money(reserve - openingBalance) + '.');
    if (reserveGap) warnings.push('К ' + dayName(reserveGap.date) + ' до цели резерва будет не хватать ' + money(reserveGap.missing) + '.');
    if (undatedEntries) warnings.push('Строк без даты: ' + undatedEntries + '. Укажи день, чтобы учесть их в календаре.');
    if (incompleteDebtSchedule) warnings.push('Месяц за пределами расчёта обязательных платежей.');
    message.classList.toggle('error', Boolean(firstGap || reserveGap) || openingBalance < reserve);
    message.textContent = warnings.join(' ') || (rows.length ? 'По указанным датам денег хватает.' : 'На этот месяц событий нет.');
    calendarView = {month, opening, rows};
    $('calendar-filters').hidden = false;
    renderCalendarRows();
    return true;
  } catch (error) {
    message.classList.add('error');
    message.textContent = error.message;
    return false;
  } finally {
    setToolBusy(form, false);
  }
}

function visibleCalendarRows(rows, filter, today) {
  return rows.filter(({event, completed}) => {
    const pending = !completed && event.kind !== 'RECORDED_PAYMENT';
    if (filter === 'pending') return pending;
    if (filter === 'upcoming') return pending && event.date >= today;
    if (filter === 'past') return pending && event.date < today;
    return true;
  });
}

function renderCalendarRows() {
  if (!calendarView) return;
  const {month, opening, rows} = calendarView;
  const today = new Intl.DateTimeFormat('sv-SE').format(new Date());
  const visible = visibleCalendarRows(rows, $('calendar-filter').value, today);
  const pending = visibleCalendarRows(rows, 'pending', today);
  for (const [kind, id] of [['INCOME', 'calendar-pending-income'], ['EXPENSE', 'calendar-pending-expenses'], ['PAYMENT', 'calendar-pending-debts']]) {
    $(id).textContent = money(pending.filter(row => row.event.kind === kind)
      .reduce((sum, row) => sum + Number(row.remainingAmount ?? row.event.amount), 0));
  }
  $('calendar-past-count').textContent = visibleCalendarRows(rows, 'past', today).length;
  $('calendar-summary').hidden = false;
  $('calendar-count').textContent = 'Показано ' + visible.length + ' из ' + rows.length
    + '. Остатки рассчитаны по всем операциям месяца.';
  const kinds = {INCOME: 'Доход', EXPENSE: 'Расход', PAYMENT: 'Платёж по графику', RECORDED_PAYMENT: 'Записанный платёж'};
  if (!visible.length) {
    $('calendar-results').replaceChildren(element('p', 'По выбранному фильтру операций нет.', 'subtle'));
    $('calendar-results').hidden = false;
    return;
  }
  tableInto('calendar-results', ['Дата', 'Операция', 'План', 'Остаток по плану', 'Факт и статус'], visible.map(row => [
    calendarDateControl(month, opening, row.event), kinds[row.event.kind] + ' · ' + row.event.name,
    money(row.event.kind === 'INCOME' ? row.event.amount : -row.event.amount), money(row.balance),
    calendarMarkButton(month, opening, row)
  ]));
}

$('calendar-filter').addEventListener('change', renderCalendarRows);

function calendarMarkButton(month, opening, row) {
  const {event, completed, actualAmount, remainingAmount} = row;
  if (!event.entryId) return event.kind === 'RECORDED_PAYMENT' ? 'Оплачено' : 'По графику';
  const label = event.kind === 'INCOME' ? 'Получено' : 'Оплачено';
  const action = event.kind === 'INCOME' ? 'Отметить получение' : 'Отметить оплату';
  const button = element('button', completed ? label + ' ✓' : action, 'button secondary');
  button.type = 'button';
  button.dataset.eventKey = event.occurrenceMonth + '/' + event.entryId;
  button.setAttribute('aria-label', label + ' · ' + event.name + ' · ' + dayName(event.date));
  button.setAttribute('aria-pressed', String(completed));
  button.addEventListener('click', () => updateCalendarEntry(month, opening, event, jsonPut({completed: !completed})));
  const container = element('div', '', 'calendar-date');
  container.append(button, element('span', label + ' ' + money(actualAmount) + ' · осталось ' + money(remainingAmount), 'subtle'));
  const details = element('details');
  details.append(element('summary', 'Указать фактическую сумму'));
  const form = element('form', '', 'calendar-date-form');
  const amountLabel = element('label', 'Всего по операции, ₽');
  const input = element('input');
  input.id = 'actual-' + event.entryId + '-' + event.occurrenceMonth;
  input.inputMode = 'decimal';
  input.required = true;
  input.value = actualAmount;
  input.setAttribute('aria-label', 'Фактическая сумма · ' + event.name + ' · ' + event.occurrenceMonth);
  amountLabel.append(input);
  const save = element('button', 'Сохранить сумму', 'button secondary');
  save.type = 'submit';
  form.append(amountLabel, save);
  form.addEventListener('submit', submit => {
    submit.preventDefault();
    try {
      const amount = amountInput(input.id);
      if (Number(amount) > event.amount) throw new Error('Фактическая сумма должна быть не больше плана. Для отмены введи 0.');
      updateCalendarEntry(month, opening, event, jsonPut({amount}), '/amount', 'Фактическая сумма сохранена.');
    } catch (error) {
      $('calendar-message').classList.add('error');
      $('calendar-message').textContent = error.message;
    }
  });
  details.append(form);
  container.append(details);
  return container;
}

function calendarDateControl(month, opening, event) {
  if (!event.entryId) return dayName(event.date);
  const container = element('div', '', 'calendar-date');
  container.append(element('span', dayName(event.date)));
  if (event.date !== event.plannedDate) {
    container.append(element('span', 'План · ' + dateWithYear(event.plannedDate), 'subtle'));
  }
  const details = element('details');
  details.append(element('summary', 'Перенести'));
  const form = element('form', '', 'calendar-date-form');
  const label = element('label', 'Новая дата');
  const input = element('input');
  input.type = 'date';
  input.required = true;
  input.min = currentMonth + '-01';
  input.max = '2200-12-31';
  input.value = event.date;
  input.setAttribute('aria-label', 'Новая дата · ' + event.name + ' · ' + event.occurrenceMonth);
  label.append(input);
  const save = element('button', 'Сохранить дату', 'button secondary');
  save.type = 'submit';
  form.append(label, save);
  form.addEventListener('submit', submit => {
    submit.preventDefault();
    updateCalendarEntry(month, opening, event, jsonPut({date: input.value}), '/date',
      'Операция перенесена на ' + dateWithYear(input.value) + '.');
  });
  if (event.date !== event.plannedDate) {
    const reset = element('button', 'Вернуть плановую дату', 'button secondary');
    reset.type = 'button';
    reset.addEventListener('click', () => updateCalendarEntry(month, opening, event, {method: 'DELETE'}, '/date',
      'Операция возвращена на ' + dateWithYear(event.plannedDate) + '.'));
    form.append(reset);
  }
  details.append(form);
  container.append(details);
  return container;
}

async function updateCalendarEntry(month, opening, event, options, suffix = '', success = '') {
  const controls = $('calendar-results').querySelectorAll('button, input');
  for (const control of controls) control.disabled = true;
  setToolBusy($('calendar-form'), true);
  setBusy(true);
  try {
    await budgetApi(options, '/calendar/' + event.occurrenceMonth + '/entries/' + event.entryId + suffix);
    resetPayday();
    if (suffix) renderBudget(await budgetApi());
    const loaded = await loadCalendar(month, opening);
    if (loaded && success) $('calendar-message').textContent = success + ' ' + $('calendar-message').textContent;
    const updated = [...$('calendar-results').querySelectorAll('button')]
      .find(control => control.dataset.eventKey === event.occurrenceMonth + '/' + event.entryId);
    (updated ?? $('calendar-month')).focus();
  } catch (error) {
    $('calendar-message').classList.add('error');
    $('calendar-message').textContent = error.message;
  } finally {
    for (const control of controls) control.disabled = false;
    setToolBusy($('calendar-form'), false);
    setBusy(false);
  }
}

$('calendar-form').addEventListener('submit', event => {
  event.preventDefault();
  try {
    loadCalendar($('calendar-month').value, amountInput('calendar-opening'));
  } catch (error) {
    $('calendar-message').classList.add('error');
    $('calendar-message').textContent = error.message;
  }
});
$('calendar-form').addEventListener('input', () => {
  $('calendar-results').hidden = true;
  calendarView = null;
  $('calendar-filters').hidden = true;
  $('calendar-summary').hidden = true;
  $('calendar-message').textContent = '';
});

$('actual-month').addEventListener('input', resetReview);
$('actual-month-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  resetReview();
  setToolBusy(form, true);
  try {
    renderReview(await budgetApi(undefined, '/months/' + $('actual-month').value));
  } catch (error) {
    $('actual-message').textContent = error.message;
  } finally {
    setToolBusy(form, false);
  }
});

$('actual-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!openedMonth) return;
  const form = event.currentTarget;
  const picker = $('actual-month-form');
  setToolBusy(form, true);
  setToolBusy(picker, true);
  try {
    const body = {income: amountInput('actual-income'), expenses: amountInput('actual-expenses')};
    renderReview(await budgetApi(jsonPut(body), '/months/' + openedMonth));
    $('actual-message').textContent += ' · Факт сохранён';
  } catch (error) {
    $('actual-message').textContent = error.message;
  } finally {
    setToolBusy(form, false);
    setToolBusy(picker, false);
  }
});

function setBusy(busy) {
  for (const fieldset of $('budget-form').querySelectorAll('fieldset')) fieldset.disabled = busy;
  $('budget-save').disabled = busy;
  $('budget-reload').disabled = busy;
  $('budget-restore-draft').disabled = busy || recoveryVersion == null;
}

function rememberDraft(budget) {
  recoveryDraft = budget;
  recoveryVersion = null;
  try { sessionStorage.setItem(draftKey, JSON.stringify(budget)); } catch {}
  $('budget-recovery').hidden = false;
  $('budget-restore-draft').disabled = true;
  $('budget-comparison').hidden = true;
  $('budget-recovery-message').textContent = 'Твои правки сохранены в черновик этой вкладки. Загрузи актуальный бюджет, затем сравни его с черновиком.';
}

function compareDraft(saved) {
  recoveryVersion = saved.version;
  const describe = entries => entries.map(entry => entry.name + ' · ' + money(entry.amount)
    + (entry.date ? ' · ' + dateWithYear(entry.date) : entry.day ? ' · день ' + entry.day : '')
    + (entry.direction === 'EXPENSE' ? ' · расход' : '')
    + (entry.fromMonth ? ' · с ' + monthName(entry.fromMonth) : '')
    + (entry.untilMonth ? ' · по ' + monthName(entry.untilMonth) : '')).join('\n') || 'Нет строк';
  const rows = [['Доходы', describe(recoveryDraft.incomes), describe(saved.incomes)],
    ['Расходы', describe(recoveryDraft.expenses), describe(saved.expenses)],
    ['Разовые операции', describe(recoveryDraft.oneOffs), describe(saved.oneOffs)],
    ['Целевой резерв', money(recoveryDraft.reserve), money(saved.reserve)],
    ['Стартовый резерв', money(recoveryDraft.openingReserve), money(saved.openingReserve)]];
  tableInto('budget-comparison', ['Раздел', 'Мой черновик', 'Актуальная версия'], rows);
  $('budget-recovery').hidden = false;
  $('budget-restore-draft').disabled = false;
}

function clearDraft() {
  recoveryDraft = null;
  recoveryVersion = null;
  try { sessionStorage.removeItem(draftKey); } catch {}
  try { sessionStorage.removeItem(autosaveKey); } catch {}
  $('budget-recovery').hidden = true;
  $('budget-autosave').hidden = true;
  pendingAutosave = null;
}

function validDraft(value) {
  return value && Number.isInteger(value.version) && value.version >= 0
    && groups.every(group => Array.isArray(value[group]) && value[group].length <= (group === 'oneOffs' ? 100 : 50)
      && value[group].every(entry => entry && typeof entry.name === 'string'));
}

$('budget-autosave-restore').addEventListener('click', () => {
  if (!pendingAutosave) return;
  renderBudget({...overview, budget: pendingAutosave});
  markEdited();
  $('budget-autosave').hidden = true;
});
$('budget-autosave-discard').addEventListener('click', () => {
  try { sessionStorage.removeItem(autosaveKey); } catch {}
  pendingAutosave = null;
  $('budget-autosave').hidden = true;
});

$('budget-reload').addEventListener('click', async () => {
  setBusy(true);
  try {
    const result = await budgetApi();
    renderBudget(result);
    compareDraft(result.budget);
    $('budget-error').hidden = true;
    $('budget-recovery-message').textContent = 'Актуальная версия загружена. Сравни её со своим черновиком. Кнопка ниже откроет строки черновика в форме для проверки и сохранения.';
  } catch (error) {
    showError(error);
  } finally {
    setBusy(false);
  }
});

$('budget-restore-draft').addEventListener('click', () => {
  if (!recoveryDraft || recoveryVersion == null) return;
  renderBudget({...overview, budget: {...recoveryDraft, version: recoveryVersion}});
  markEdited();
  $('budget-recovery-message').textContent = 'Черновик открыт в форме. Сверь его с актуальной версией в таблице, внеси нужные правки и сохрани бюджет.';
  $('budget-form').querySelector('input').focus();
});

function showError(error) {
  $('budget-error').textContent = error.message;
  $('budget-error').hidden = false;
}

for (const [id, group, limit] of [['add-income', 'incomes', 50], ['add-expense', 'expenses', 50], ['add-one-off', 'oneOffs', 100]]) {
  $(id).addEventListener('click', () => {
    if ($(group).children.length >= limit) {
      showError(new Error('В этом списке может быть до ' + limit + ' строк.'));
      return;
    }
    addEntry(group, {}, true);
    markEdited();
  });
}
$('budget-form').addEventListener('input', markEdited);
$('budget-more').addEventListener('click', renderNextMonths);
$('budget-form').addEventListener('submit', async event => {
  event.preventDefault();
  $('budget-error').hidden = true;
  setBusy(true);
  let submitted;
  try {
    const budget = {
      version: budgetVersion,
      incomes: readEntries('incomes'), expenses: readEntries('expenses'), oneOffs: readEntries('oneOffs'),
      reserve: amountInput('budget-reserve'), openingReserve: amountInput('budget-opening-reserve')
    };
    submitted = budget;
    renderOverview(await budgetApi(jsonPut(budget)));
    clearRemovedRows();
    clearDraft();
    $('budget-status').textContent = 'Бюджет сохранён.';
  } catch (error) {
    if (error.status === 409 && submitted) rememberDraft(submitted);
    showError(error);
  } finally {
    setBusy(false);
  }
});

function renderBudget(result) {
  clearRemovedRows();
  const {budget} = result;
  for (const group of groups) {
    $(group).replaceChildren();
    for (const entry of budget[group]) addEntry(group, entry);
  }
  $('budget-reserve').value = budget.reserve;
  $('budget-opening-reserve').value = budget.openingReserve;
  $('budget-form').hidden = false;
  renderOverview(result);
}

async function loadBudget() {
  try {
    const result = await budgetApi();
    renderBudget(result);
    try {
      const stored = JSON.parse(sessionStorage.getItem(draftKey));
      if (validDraft(stored)) {
        recoveryDraft = stored;
        compareDraft(result.budget);
        $('budget-recovery-message').textContent = 'В этой вкладке есть черновик после конфликта сохранения. Сравни его с актуальной версией и при необходимости верни в форму.';
      }
    } catch {}
    try {
      const stored = JSON.parse(sessionStorage.getItem(autosaveKey));
      if (validDraft(stored)) {
        pendingAutosave = stored;
        $('budget-autosave').hidden = false;
      }
    } catch {}
  } catch (error) {
    showError(error);
  } finally {
    $('budget-loading').hidden = true;
  }
  const date = new URLSearchParams(location.search).get('date');
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const month = date.slice(0, 7);
    const input = $('calendar-month');
    input.value = month;
    if (!input.checkValidity()) { input.value = currentMonth; return; }
    if (await loadCalendar(month, $('calendar-opening').value)) {
      const {rows} = calendarView;
      const index = rows.findIndex(({event, completed}) => event.date === date && event.kind === 'INCOME' && !completed);
      const results = $('calendar-results');
      const row = results.querySelectorAll('tbody tr')[index];
      if (row) {
        row.tabIndex = -1;
        row.focus();
      } else {
        results.focus();
      }
    }
  }
}

loadBudget();
