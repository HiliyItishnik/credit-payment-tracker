'use strict';
const $ = (id) => document.getElementById(id);
const currencyFormat = new Intl.NumberFormat('ru-RU', {style: 'currency', currency: 'RUB', maximumFractionDigits: 2});
const dayFormat = new Intl.DateTimeFormat('ru-RU', {day: 'numeric', month: 'short', year: 'numeric'});
const money = value => currencyFormat.format(value);
const date = value => value ? dayFormat.format(new Date(value + 'T12:00:00')) : '—';
const todayInput = () => new Intl.DateTimeFormat('sv-SE').format(new Date());
const state = {id: null, loan: null, loans: [], forecast: null, forecastError: null, generation: 0, busy: false, tab: 'schedule', attempt: null, forecastQuery: ''};
let upcomingBalance = '';
let upcomingRequest = 0;
const debtNames = {LOAN: 'Кредит', CREDIT_CARD: 'Кредитная карта', MICROLOAN: 'Микрозайм'};
const fieldNames = {name: 'Название', principal: 'Сумма долга', annualRate: 'Годовая ставка', monthlyPayment: 'Плановый платёж', firstPaymentDate: 'Дата первого платежа', amount: 'Сумма платежа', paidOn: 'Дата оплаты', requestId: 'Идентификатор запроса', debtType: 'Тип долга', creditLimit: 'Кредитный лимит', dailyRate: 'Дневная ставка', interestStartDate: 'Начало начисления процентов'};

async function api(path, options = {}) {
  try {
    return await requestJson('/api/loans' + path, {headers: {'Content-Type': 'application/json'}, ...options});
  } catch (error) {
    if (error.errors) error.message += ' Поля: ' + Object.keys(error.errors).map(key => fieldNames[key] || key).join(', ') + '.';
    throw error;
  }
}

function showError(id, error) { $(id).textContent = error.message; $(id).hidden = false; }
function clearError(id) { $(id).hidden = true; $(id).textContent = ''; }
function setBusy(busy) {
  state.busy = busy;
  document.querySelectorAll('.mutating, .loan-nav, .open-create, .loan-filter, #fill-example').forEach(el => { el.disabled = busy; });
  $('forecast-submit').disabled = busy || Boolean(state.forecastError);
}
function decimal(value, allowZero = false, fraction = 2) {
  const normalized = value.trim().replace(',', '.');
  const pattern = new RegExp('^\\d+(?:\\.\\d{1,' + fraction + '})?$');
  if (!pattern.test(normalized) || !Number.isFinite(Number(normalized)) || Number(normalized) > 1000000000 || (!allowZero && Number(normalized) <= 0)) {
    throw new Error('Введи сумму ' + (allowZero ? 'от 0' : 'больше 0') + ', не больше ' + fraction + ' знаков после запятой.');
  }
  // Equivalent amounts must retain the same request ID when retrying a payment.
  const [integer, decimals = ''] = normalized.split('.');
  return integer.replace(/^0+(?=\d)/, '') + '.' + decimals.padEnd(fraction, '0');
}

async function refresh(preferredId = state.id) {
  // A saved mutation makes the previous form stale even if reloading the list fails.
  $('workspace').hidden = true; $('empty').hidden = true; $('loading').hidden = false;
  upcomingRequest++;
  $('upcoming-summary').hidden = true;
  $('upcoming-payday').textContent = '';
  $('upcoming-calendar').hidden = true;
  $('upcoming-message').hidden = false;
  $('upcoming-message').textContent = 'Обнови сводку кнопкой «Рассчитать до поступления».';
  state.loans = await api('');
  await Promise.all([refreshDebtOverview(), refreshUpcomingPayments()]);
  const loans = renderLoanNavigation();
  if (!loans.length) {
    state.id = null; state.loan = null; state.forecast = null; state.forecastError = null;
    $('loading').hidden = true; $('empty').hidden = state.loans.length !== 0; $('workspace').hidden = true;
    return;
  }
  const id = loans.some(loan => loan.id === preferredId) ? preferredId : loans[0].id;
  await loadLoan(id);
}

function renderPaymentsDue(prefix, payments, total) {
  $(prefix + '-total').textContent = money(total);
  $(prefix + '-empty').hidden = payments.length > 0;
  $(prefix + '-list').replaceChildren(...payments.map(payment => {
    const row = document.createElement('li');
    const loan = document.createElement('button');
    loan.type = 'button';
    loan.className = 'upcoming-loan';
    loan.textContent = payment.name;
    loan.addEventListener('click', async () => {
      if (state.busy) return;
      await selectLoan(payment.loanId);
      if (!$('workspace').hidden) $('record-payment-title').focus();
    });
    const details = document.createElement('span');
    details.textContent = date(payment.date) + ' · ' + money(payment.amount);
    row.append(loan, details);
    return row;
  }));
}

async function refreshUpcomingPayments() {
  const generation = ++upcomingRequest;
  $('upcoming-message').textContent = 'Загружаем платежи…';
  $('upcoming-message').hidden = false;
  $('upcoming-payday').textContent = '';
  $('upcoming-calendar').hidden = true;
  try {
    const query = upcomingBalance ? '?' + new URLSearchParams({balance: upcomingBalance}) : '';
    const summary = await requestJson('/api/budget/upcoming-payments' + query);
    if (generation !== upcomingRequest) return;
    renderPaymentsDue('overdue', summary.overdue, summary.overdueTotal);
    renderPaymentsDue('upcoming', summary.upcoming, summary.upcomingTotal);
    $('upcoming-through').textContent = 'По ' + date(summary.through) + ' включительно';
    $('upcoming-summary').hidden = false;
    $('upcoming-message').hidden = true;
    const calendar = $('upcoming-calendar');
    calendar.hidden = !summary.nextIncomeDate;
    if (summary.nextIncomeDate) {
      calendar.href = '/budget.html?' + new URLSearchParams({date: summary.nextIncomeDate}) + '#calendar-title';
    }
    let message;
    if (!summary.nextIncomeDate) {
      message = 'В бюджете нет ближайшего поступления с датой.';
    } else if (summary.incompleteDebtSchedule) {
      message = 'Поступление ' + date(summary.nextIncomeDate) + ' за пределами расчёта.';
    } else if (summary.shortfall == null) {
      message = 'Следующее поступление ' + date(summary.nextIncomeDate) + '. Укажи текущий остаток для расчёта дефицита.';
    } else {
      message = 'До поступления ' + date(summary.nextIncomeDate) + (summary.shortfall > 0
        ? ' не хватает ' + money(summary.shortfall) + '.'
        : ' дефицита по учтённым платежам и расходам нет.');
      if (summary.undatedExpenses) message += ' Расходы без даты не учтены.';
    }
    $('upcoming-payday').textContent = message;
  } catch (error) {
    if (generation !== upcomingRequest) return;
    $('upcoming-message').textContent = 'Не удалось обновить ближайшие платежи. ' + error.message;
    $('upcoming-payday').textContent = '';
  }
}

$('upcoming-balance-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (state.busy) return;
  const balance = $('upcoming-balance').value.trim().replace(',', '.');
  if (balance && (!/^\d+(?:\.\d{1,2})?$/.test(balance) || Number(balance) > 5e10)) {
    $('upcoming-payday').textContent = 'Укажи сумму от 0 до 50 млрд ₽ с точностью до копеек.';
    return;
  }
  upcomingBalance = balance;
  await refreshUpcomingPayments();
});

function filteredLoans(loans, search, status, type, sort) {
  const query = search.trim().toLocaleLowerCase('ru-RU');
  const filtered = loans.filter(loan => loan.name.toLocaleLowerCase('ru-RU').includes(query)
    && (status === 'all' || (status === 'paid' ? Number(loan.balance) === 0 : Number(loan.balance) > 0))
    && (type === 'all' || loan.debtType === type));
  if (sort === 'name') filtered.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  if (sort === 'balance-desc') filtered.sort((a, b) => Number(b.balance) - Number(a.balance));
  if (sort === 'balance-asc') filtered.sort((a, b) => Number(a.balance) - Number(b.balance));
  return filtered;
}

function renderLoanNavigation() {
  const loans = filteredLoans(state.loans, $('loan-search').value, $('loan-filter-status').value,
    $('loan-filter-type').value, $('loan-sort').value);
  const nav = $('loan-list');
  nav.replaceChildren();
  for (const loan of loans) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'loan-nav'; button.dataset.id = loan.id;
    const name = document.createElement('strong'); name.textContent = loan.name;
    const balance = document.createElement('small'); balance.textContent = Number(loan.balance) === 0 ? 'Погашен ✓' : money(loan.balance);
    const type = document.createElement('small'); type.textContent = debtNames[loan.debtType] || debtNames.LOAN;
    button.append(name, type, balance); button.disabled = state.busy;
    button.classList.toggle('active', loan.id === state.id);
    if (loan.id === state.id) button.setAttribute('aria-current', 'true');
    button.addEventListener('click', () => selectLoan(loan.id));
    nav.append(button);
  }
  const selected = loans.some(loan => loan.id === state.id);
  $('workspace').hidden = !selected || !state.loan;
  $('loan-filter-message').textContent = !loans.length && state.loans.length ? 'По фильтрам долгов нет.'
    : !selected && loans.length ? 'Выбери долг в списке.' : '';
  $('loan-filter-count').textContent = loans.length + ' из ' + state.loans.length;
  return loans;
}

for (const id of ['loan-search', 'loan-filter-status', 'loan-filter-type', 'loan-sort']) {
  $(id).addEventListener(id === 'loan-search' ? 'input' : 'change', renderLoanNavigation);
}

async function refreshDebtOverview() {
  const section = $('debt-overview');
  section.hidden = true;
  try {
    const overview = await requestJson('/api/budget/debt-overview');
    $('overview-balance').textContent = money(overview.balance);
    $('overview-due').textContent = money(overview.due);
    const format = new Intl.DateTimeFormat('ru-RU', {month: 'short', year: 'numeric'});
    const rows = overview.principalPaid.map(({month, amount}) => {
      const cell = document.createElement('div');
      const label = document.createElement('dt');
      label.textContent = format.format(new Date(month + '-01T12:00:00'));
      const value = document.createElement('dd');
      value.textContent = money(amount);
      cell.append(label, value);
      return cell;
    });
    $('overview-principal').replaceChildren(...rows);
    section.hidden = false;
  } catch {
    // The debt list remains available if the aggregate is temporarily unavailable.
  }
}

async function loadLoan(id) {
  const generation = ++state.generation;
  state.id = id;
  $('workspace').hidden = true; $('empty').hidden = true; $('loading').hidden = false;
  let forecastError = null;
  const [loan, forecast] = await Promise.all([api('/' + id), api('/' + id + '/forecast').catch(error => {
    if (error.status !== 422) throw error;
    forecastError = error;
    return null;
  })]);
  if (generation !== state.generation) return;
  state.loan = loan; state.forecast = forecast;
  state.forecastError = forecastError;
  state.forecastQuery = '';
  $('extra-monthly').value = '0'; $('one-time-extra').value = '0';
  ['global-error', 'payment-error', 'forecast-error', 'history-error'].forEach(clearError);
  document.querySelectorAll('.loan-nav').forEach(button => {
    button.classList.toggle('active', button.dataset.id === id);
    if (button.dataset.id === id) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  });
  render(); $('loading').hidden = true; $('workspace').hidden = false; $('loan-filter-message').textContent = '';
}

async function selectLoan(id) {
  if (state.busy) return;
  setBusy(true);
  try { await loadLoan(id); } catch (error) { showError('global-error', error); $('loading').hidden = true; }
  finally { setBusy(false); }
}

function render() {
  const loan = state.loan;
  $('loan-name').textContent = loan.name;
  $('loan-notes').textContent = loan.notes || '';
  $('loan-notes').hidden = !loan.notes;
  $('history-csv').href = '/api/loans/' + loan.id + '/history.csv';
  $('schedule-csv').href = '/api/loans/' + loan.id + '/schedule.csv';
  const microloan = loan.debtType === 'MICROLOAN';
  const rate = Number(microloan ? loan.dailyRate : loan.annualRate).toLocaleString('ru-RU', {maximumFractionDigits: 4});
  $('loan-terms').textContent = (debtNames[loan.debtType] || debtNames.LOAN) + ' · ' + rate + (microloan ? '% в день' : '% годовых') + ' · плановый платёж ' + money(loan.monthlyPayment);
  $('loan-status').textContent = loan.paidOff ? 'Погашен ✓' : 'Активный долг';
  $('card-info').hidden = loan.debtType !== 'CREDIT_CARD';
  $('card-info').textContent = loan.debtType === 'CREDIT_CARD' ? 'Лимит: ' + money(loan.creditLimit) + ' · Свободно: ' + money(loan.availableCredit) : '';
  $('debt-model-note').textContent = microloan
    ? 'Проценты по дневной ставке за дни между расчётными датами. Первый период — от ' + date(loan.interestStartDate) + '. После первого платежа график ежемесячный; штрафы и лимиты начислений не моделируются.'
    : loan.debtType === 'CREDIT_CARD' ? 'Прогноз погашения текущего долга фиксированным платежом. Новые покупки, льготный период и банковский минимальный платёж не моделируются.'
    : 'Постоянная годовая ставка и фиксированный ежемесячный платёж.';
  $('balance').textContent = money(loan.balance);
  $('principal-paid').textContent = money(loan.principalPaid);
  $('interest-paid').textContent = money(loan.interestPaid);
  ['balance', 'principal-paid', 'interest-paid'].forEach(id => $(id).classList.toggle('long-number', $(id).textContent.length > 14));
  const percent = Math.min(100, Number(loan.principalPaid) / Number(loan.principal) * 100);
  $('progress').style.width = percent + '%';
  $('progress-text').textContent = 'Погашено ' + percent.toLocaleString('ru-RU', {maximumFractionDigits: 1}) + '%';
  const baseline = state.forecast?.baseline;
  $('schedule-csv').hidden = !baseline;
  $('months-left').textContent = baseline ? baseline.months + (microloan ? ' плат.' : ' мес.') : '—';
  $('payoff-date').textContent = baseline ? (loan.paidOff ? 'Закрыт ' : 'По графику — ') + date(baseline.payoffDate) : 'Нет графика';
  $('payment-form').hidden = loan.paidOff; $('paid-off-message').hidden = !loan.paidOff;
  $('payment-period').textContent = loan.paidOff ? 'Цель достигнута' : 'Расчётная дата: ' + date(loan.nextPaymentDate);
  $('payment-amount').value = Math.max(Number(loan.suggestedPayment), Number(loan.nextInterest)).toFixed(2);
  $('payment-hint').textContent = 'Проценты за период: ' + money(loan.nextInterest) + '. Полное погашение на расчётную дату: ' + money(loan.maximumPayment) + '.';
  $('history-count').textContent = loan.payments.length;
  $('undo-payment').hidden = loan.payments.length === 0;
  renderTable('history-table', loan.payments, true);
  if (!baseline) {
    const message = state.forecastError.message;
    $('future-interest').textContent = 'График недоступен';
    $('schedule-table').textContent = message;
    $('chart').textContent = message;
    $('scenario-legend').hidden = true;
    $('interest-saved').textContent = $('months-saved').textContent = $('scenario-date').textContent = '—';
    $('scenario-table').textContent = message;
    showError('forecast-error', state.forecastError);
    return;
  }
  $('future-interest').textContent = 'Будущие проценты: ' + money(baseline.totalInterest);
  renderTable('schedule-table', baseline.rows, false);
  renderForecast();
}

function renderTable(id, rows, history) {
  const container = $(id); container.replaceChildren();
  if (!rows.length) {
    const empty = document.createElement('p'); empty.className = 'table-empty';
    empty.textContent = history ? 'Пока нет платежей. Запиши первый — здесь появится история.' : 'Будущих платежей нет. Кредит погашен!';
    container.append(empty); return;
  }
  const wrap = document.createElement('div'); wrap.className = 'table-wrap'; wrap.tabIndex = 0;
  wrap.setAttribute('role', 'region'); wrap.setAttribute('aria-label', history ? 'История платежей' : 'График платежей');
  const table = document.createElement('table');
  const head = table.createTHead().insertRow();
  const dateColumns = history ? ['По графику', 'Дата оплаты'] : ['Расчётная дата'];
  const columns = ['№', ...dateColumns, 'Платёж', 'Проценты', 'Основной долг', 'Остаток'];
  if (history) columns.push('Действие');
  columns.forEach(label => {
    const th = document.createElement('th'); th.scope = 'col'; th.textContent = label; head.append(th);
  });
  const body = table.createTBody();
  rows.forEach(row => {
    const tr = body.insertRow();
    const dates = history ? [date(row.date), date(row.paidOn)] : [date(row.date)];
    [row.number, ...dates, money(history ? row.amount : row.payment), money(row.interest), money(row.principal), money(row.balance)]
      .forEach(value => { tr.insertCell().textContent = value; });
    if (history) {
      tr.cells[2].title = 'Запись создана: ' + new Date(row.recordedAt).toLocaleString('ru-RU');
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'edit-payment mutating';
      edit.textContent = 'Исправить';
      edit.setAttribute('aria-label', 'Исправить платёж №' + row.number);
      edit.addEventListener('click', () => openCorrection(row));
      tr.insertCell().append(edit);
    }
  });
  wrap.append(table); container.append(wrap);
}

function renderForecast() {
  $('scenario-csv').href = '/api/loans/' + state.id + '/schedule.csv' + (state.forecastQuery ? '?' + state.forecastQuery : '');
  const forecast = state.forecast;
  $('interest-saved').textContent = money(forecast.interestSaved);
  $('months-saved').textContent = forecast.monthsSaved + (state.loan.debtType === 'MICROLOAN' ? ' плат.' : ' мес.');
  $('scenario-date').textContent = date(forecast.scenario.payoffDate);
  renderTable('scenario-table', forecast.scenario.rows, false);
  renderChart();
}

function renderChart() {
  const container = $('chart'); container.replaceChildren();
  const {baseline, scenario} = state.forecast;
  const hasScenario = Number(state.forecast.interestSaved) > 0 || state.forecast.monthsSaved > 0 ||
    JSON.stringify(baseline.rows) !== JSON.stringify(scenario.rows);
  $('scenario-legend').hidden = !hasScenario;
  if (!baseline.months) {
    const p = document.createElement('p'); p.className = 'subtle'; p.textContent = 'Остаток — 0 ₽. Можно выдохнуть.'; container.append(p); return;
  }
  const ns = 'http://www.w3.org/2000/svg';
  const element = (name, attrs, text) => {
    const el = document.createElementNS(ns, name);
    Object.entries(attrs).forEach(([key, value]) => el.setAttribute(key, value));
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const svg = element('svg', {viewBox: '0 0 600 220', role: 'img', 'aria-label': 'Снижение остатка долга от текущей суммы до нуля. Точные значения доступны в таблицах.'});
  const maxBalance = Number(state.loan.balance), left = 73, right = 580, top = 14, bottom = 184;
  for (let i = 0; i <= 3; i++) {
    const y = top + (bottom - top) * i / 3;
    svg.append(element('line', {x1: left, x2: right, y1: y, y2: y, stroke: '#e8ecdf', 'stroke-dasharray': '3 5'}));
    const value = maxBalance * (3 - i) / 3;
    const label = new Intl.NumberFormat('ru-RU', {notation: 'compact', maximumFractionDigits: 1}).format(value);
    svg.append(element('text', {x: left - 12, y: y + 4, 'text-anchor': 'end', fill: '#8c9884', 'font-size': 10}, label));
  }
  const points = rows => [[left, top], ...rows.map((row, i) => [left + (right - left) * (i + 1) / baseline.months, bottom - Number(row.balance) / maxBalance * (bottom - top)])];
  const basePoints = points(baseline.rows);
  svg.append(element('polygon', {points: [...basePoints, [right, bottom], [left, bottom]].map(p => p.join(',')).join(' '), fill: '#f1f6e8'}));
  svg.append(element('polyline', {points: basePoints.map(p => p.join(',')).join(' '), fill: 'none', stroke: '#4c7348', 'stroke-width': 2.5, 'stroke-linejoin': 'round'}));
  if (hasScenario) svg.append(element('polyline', {points: points(scenario.rows).map(p => p.join(',')).join(' '), fill: 'none', stroke: '#d98b54', 'stroke-width': 2.5, 'stroke-linejoin': 'round'}));
  svg.append(element('text', {x: left, y: 211, fill: '#8c9884', 'font-size': 10}, 'Сейчас'));
  svg.append(element('text', {x: right, y: 211, 'text-anchor': 'end', fill: '#8c9884', 'font-size': 10}, baseline.months + (state.loan.debtType === 'MICROLOAN' ? ' плат.' : ' мес.')));
  container.append(svg);
}

function activateTab(name) {
  state.tab = name;
  document.querySelectorAll('[role=tab]').forEach(button => {
    const selected = button.dataset.tab === name;
    button.setAttribute('aria-selected', selected); button.tabIndex = selected ? 0 : -1;
    $('panel-' + button.dataset.tab).hidden = !selected;
  });
}
document.querySelectorAll('[role=tab]').forEach((button, index, tabs) => {
  button.addEventListener('click', () => activateTab(button.dataset.tab));
  button.addEventListener('keydown', event => {
    const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
    if (next >= 0) { event.preventDefault(); activateTab(tabs[next].dataset.tab); tabs[next].focus(); }
  });
});

document.querySelectorAll('.open-create').forEach(button => button.addEventListener('click', () => {
  clearError('create-error'); updateDebtForm(); $('create-dialog').showModal(); $('new-name').focus();
}));
function updateDebtForm() {
  const type = $('new-type').value || 'LOAN';
  const card = type === 'CREDIT_CARD', micro = type === 'MICROLOAN';
  $('new-limit-field').hidden = !card; $('new-limit').required = card; $('new-limit').disabled = !card;
  $('new-start-field').hidden = !micro; $('new-start').required = micro; $('new-start').disabled = !micro;
  $('new-principal-label').textContent = card ? 'Текущий основной долг по карте, ₽' : 'Начальная сумма долга, ₽';
  $('new-rate-label').textContent = micro ? 'Дневная ставка, %' : 'Годовая ставка, %';
  $('new-payment-label').textContent = micro ? 'Плановый платёж, ₽' : 'Платёж в месяц, ₽';
  $('new-date-label').textContent = micro ? 'Дата первого платежа / возврата' : 'Дата первого платежа';
  $('new-type-hint').textContent = micro
    ? 'Введи дневную ставку из договора. Для погашения одним платежом укажи сумму долга с процентами. Если долг останется, прогноз продолжится ежемесячно. Штрафы и ограничения начислений не учитываются.'
    : card ? 'Укажи текущий основной долг без начисленных процентов и платёж, который планируешь вносить каждый месяц. Расчёт без новых покупок и льготного периода.'
    : 'Фиксированный ежемесячный платёж и постоянная годовая ставка.';
}
$('new-type').addEventListener('change', updateDebtForm);
$('close-dialog').addEventListener('click', () => { if (!state.busy) $('create-dialog').close(); });
$('create-dialog').addEventListener('cancel', event => { if (state.busy) event.preventDefault(); });
$('fill-example').addEventListener('click', () => {
  const type = $('new-type').value || 'LOAN';
  const micro = type === 'MICROLOAN', card = type === 'CREDIT_CARD';
  $('new-name').value = micro ? 'Микрозайм' : card ? 'Моя кредитная карта' : 'Кредит на ремонт';
  $('new-principal').value = micro ? '10000' : card ? '50000' : '300000';
  $('new-rate').value = micro ? '0.8' : card ? '36' : '18';
  $('new-monthly').value = micro ? '12400' : card ? '5000' : '15000';
  $('new-limit').value = '100000';
  const today = new Date();
  const inputDate = value => value.getFullYear() + '-' + String(value.getMonth() + 1).padStart(2, '0') + '-' + String(value.getDate()).padStart(2, '0');
  $('new-start').value = inputDate(today);
  if (micro) {
    const due = new Date(today); due.setDate(due.getDate() + 30); $('new-date').value = inputDate(due);
    updateDebtForm(); return;
  }
  const next = new Date(); next.setDate(1); next.setMonth(next.getMonth() + 1);
  $('new-date').value = next.getFullYear() + '-' + String(next.getMonth() + 1).padStart(2, '0') + '-01';
});

$('create-form').addEventListener('submit', async event => {
  event.preventDefault(); if (state.busy) return; clearError('create-error'); setBusy(true);
  try {
    const type = $('new-type').value || 'LOAN';
    const body = {debtType: type, name: $('new-name').value.trim(), principal: decimal($('new-principal').value), monthlyPayment: decimal($('new-monthly').value), firstPaymentDate: $('new-date').value};
    if (type === 'MICROLOAN') {
      body.dailyRate = decimal($('new-rate').value, true, 4); body.interestStartDate = $('new-start').value;
    } else body.annualRate = decimal($('new-rate').value, true, 4);
    if (type === 'CREDIT_CARD') body.creditLimit = decimal($('new-limit').value);
    const loan = await api('', {method: 'POST', body: JSON.stringify(body)});
    $('create-dialog').close(); $('create-form').reset(); updateDebtForm(); activateTab('schedule');
    try { await refresh(loan.id); } catch (error) { showError('global-error', new Error('Долг добавлен. ' + error.message)); $('loading').hidden = true; }
  } catch (error) { showError('create-error', error); }
  finally { setBusy(false); }
});

$('payment-date').max = todayInput();
$('payment-form').addEventListener('submit', async event => {
  event.preventDefault(); if (state.busy) return; clearError('payment-error'); setBusy(true);
  try {
    const id = state.id, amount = decimal($('payment-amount').value);
    const paidOn = $('payment-date').value || null;
    // Retain a request ID after a network error, so a retry cannot add the same payment twice.
    if (!state.attempt || state.attempt.id !== id || state.attempt.amount !== amount || state.attempt.paidOn !== paidOn) {
      state.attempt = {id, amount, paidOn, requestId: crypto.randomUUID()};
    }
    await api('/' + id + '/payments', {method: 'POST', body: JSON.stringify({requestId: state.attempt.requestId, amount, paidOn})});
    state.attempt = null;
    $('payment-date').value = '';
    try { await refresh(id); } catch (error) { showError('global-error', new Error('Платёж сохранён. ' + error.message)); $('loading').hidden = true; }
  } catch (error) { showError('payment-error', error); }
  finally { setBusy(false); }
});

$('forecast-form').addEventListener('submit', async event => {
  event.preventDefault(); if (state.busy || state.forecastError) return; clearError('forecast-error'); setBusy(true);
  try {
    const params = new URLSearchParams({extraMonthly: decimal($('extra-monthly').value, true), oneTimeExtra: decimal($('one-time-extra').value, true)});
    const generation = state.generation;
    const forecast = await api('/' + state.id + '/forecast?' + params);
    if (generation === state.generation) { state.forecast = forecast; state.forecastQuery = params.toString(); renderForecast(); }
  } catch (error) { showError('forecast-error', error); }
  finally { setBusy(false); }
});

$('undo-payment').addEventListener('click', async () => {
  if (state.busy || !state.loan.payments.length) return;
  const last = state.loan.payments.at(-1), id = state.id;
  if (!confirm('Отменить последний платёж ' + money(last.amount) + ' за ' + date(last.date) + '? Остаток долга будет восстановлен.')) return;
  setBusy(true); clearError('history-error');
  try {
    await api('/' + id + '/payments/' + last.id, {method: 'DELETE'});
    state.attempt = null;
    try { await refresh(id); } catch (error) { showError('global-error', new Error('Платёж отменён. ' + error.message)); $('loading').hidden = true; }
  } catch (error) { showError('history-error', error); }
  finally { setBusy(false); }
});

let pendingDeletion = null;
$('delete-loan').addEventListener('click', () => {
  if (state.busy || !state.loan) return;
  pendingDeletion = {id: state.id, name: state.loan.name};
  $('delete-description').textContent = 'Переместить «' + pendingDeletion.name + '» в корзину? Долг и платежи можно будет восстановить.';
  clearError('delete-error');
  $('delete-dialog').showModal();
});
$('delete-cancel').addEventListener('click', () => $('delete-dialog').close());
$('delete-dialog').addEventListener('close', () => { pendingDeletion = null; });
$('delete-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (state.busy || !pendingDeletion) return;
  const {id} = pendingDeletion;
  clearError('global-error'); setBusy(true);
  try {
    await api('/' + id, {method: 'DELETE'});
    $('delete-dialog').close();
    if (state.attempt?.id === id) state.attempt = null;
    try { await refresh(); }
    catch (error) { showError('global-error', new Error('Долг удалён. ' + error.message)); $('loading').hidden = true; }
  } catch (error) { showError($('delete-dialog').open ? 'delete-error' : 'global-error', error); }
  finally { setBusy(false); }
});

let editingLoanId;
let editingVersion;
$('edit-loan').addEventListener('click', () => {
  editingLoanId = state.id;
  editingVersion = state.loan.version;
  $('edit-name').value = state.loan.name;
  $('edit-notes').value = state.loan.notes || '';
  clearError('edit-error');
  $('edit-dialog').showModal();
});
$('close-edit').addEventListener('click', () => $('edit-dialog').close());
$('edit-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (state.busy) return;
  setBusy(true); clearError('edit-error');
  try {
    await api('/' + editingLoanId + '/details', {method: 'PUT', body: JSON.stringify({
      name: $('edit-name').value.trim(), notes: $('edit-notes').value.trim(), version: editingVersion
    })});
    $('edit-dialog').close();
    await refresh(editingLoanId);
  } catch (error) { showError($('edit-dialog').open ? 'edit-error' : 'global-error', error); }
  finally { setBusy(false); }
});

$('open-trash').addEventListener('click', async () => {
  $('trash-dialog').showModal();
  $('trash-list').replaceChildren();
  clearError('trash-error'); setBusy(true);
  try {
    const records = await api('/trash');
    if (!records.length) $('trash-list').textContent = 'Корзина пуста.';
    for (const loan of records) {
      const row = document.createElement('div'); row.className = 'trash-row';
      const title = document.createElement('p'); title.textContent = loan.name + ' · ' + money(loan.balance);
      const restore = document.createElement('button'); restore.type = 'button';
      restore.className = 'button secondary mutating'; restore.textContent = 'Восстановить';
      restore.setAttribute('aria-label', 'Восстановить · ' + loan.name);
      restore.addEventListener('click', async () => {
        if (state.busy) return;
        setBusy(true);
        try {
          await api('/' + loan.id + '/restore', {method: 'POST'});
          $('trash-dialog').close();
          $('loan-search').value = ''; $('loan-filter-status').value = $('loan-filter-type').value = 'all';
          await refresh(loan.id);
        } catch (error) { showError($('trash-dialog').open ? 'trash-error' : 'global-error', error); }
        finally { setBusy(false); }
      });
      row.append(title, restore); $('trash-list').append(row);
    }
  } catch (error) { showError('trash-error', error); }
  finally { setBusy(false); }
});
$('close-trash').addEventListener('click', () => $('trash-dialog').close());

async function start() {
  setBusy(true);
  try { await refresh(); } catch (error) { showError('global-error', error); $('loading').hidden = true; }
  finally { setBusy(false); }
}
start();
