'use strict';
const $ = id => document.getElementById(id);
const money = value => value == null ? '—' : new Intl.NumberFormat('ru-RU', {style: 'currency', currency: 'RUB'}).format(value);
const day = value => new Intl.DateTimeFormat('ru-RU', {day: 'numeric', month: 'short', year: 'numeric'}).format(new Date(value + 'T12:00:00'));
const monthName = value => new Intl.DateTimeFormat('ru-RU', {month: 'short'}).format(new Date(value + '-01T12:00:00'));
const now = new Date();
const iso = value => new Intl.DateTimeFormat('sv-SE').format(value);
$('journal-from').value = iso(new Date(now.getFullYear(), now.getMonth() - 11, 1));
$('journal-to').value = iso(now);
$('annual-year').value = now.getFullYear();
let page = 0;
let query = null;
let total = 0;
let journalRevision = 0;
let annualRevision = 0;

function message(id, text, error = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', error);
}
function table(id, headers, rows) {
  const node = document.createElement('table');
  const head = node.createTHead().insertRow();
  for (const title of headers) {
    const cell = document.createElement('th'); cell.scope = 'col'; cell.textContent = title; head.append(cell);
  }
  const body = node.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) row.insertCell().textContent = value;
  }
  $(id).replaceChildren(node); $(id).hidden = false;
}
function setJournalBusy(busy) {
  for (const control of $('journal-form').elements) control.disabled = busy;
  $('journal-previous').disabled = busy || page === 0;
  $('journal-next').disabled = busy || (page + 1) * 50 >= total;
}
async function loadPayments(selectedPage) {
  const revision = ++journalRevision;
  setJournalBusy(true);
  $('journal-table').hidden = $('journal-pages').hidden = $('journal-csv').hidden = true;
  message('journal-message', 'Загружаем платежи…');
  try {
    const params = new URLSearchParams(query); params.set('page', selectedPage); params.set('size', '50');
    const result = await requestJson('/api/reports/payments?' + params);
    if (revision !== journalRevision) return;
    page = result.page; total = result.total;
    table('journal-table', ['Дата оплаты', 'Долг', 'По графику', 'Платёж', 'Основной долг', 'Проценты', 'Остаток'],
      result.rows.map(row => [day(row.paidOn), row.loanName, day(row.dueDate), money(row.amount), money(row.principal), money(row.interest), money(row.balance)]));
    message('journal-message', total ? 'Платежи за выбранный период.' : 'В выбранном периоде платежей нет.');
    $('journal-count').textContent = total ? (page * 50 + 1) + '–' + (page * 50 + result.rows.length) + ' из ' + total : '0';
    $('journal-pages').hidden = total <= 50;
    $('journal-csv').href = '/api/reports/payments.csv?' + query;
    $('journal-csv').hidden = total === 0;
  } catch (error) { if (revision === journalRevision) message('journal-message', error.message, true); }
  finally { setJournalBusy(false); }
}
$('journal-form').addEventListener('submit', event => {
  event.preventDefault();
  query = new URLSearchParams({from: $('journal-from').value, to: $('journal-to').value});
  if ($('journal-loan').value) query.set('loanId', $('journal-loan').value);
  loadPayments(0);
});
$('journal-form').addEventListener('input', () => {
  journalRevision++;
  $('journal-table').hidden = $('journal-pages').hidden = $('journal-csv').hidden = true;
  message('journal-message', 'Нажми «Показать платежи», чтобы применить фильтры.');
});
$('journal-previous').addEventListener('click', () => loadPayments(page - 1));
$('journal-next').addEventListener('click', () => loadPayments(page + 1));

async function loadYear() {
  const revision = ++annualRevision;
  for (const control of $('annual-form').elements) control.disabled = true;
  $('annual-table').hidden = $('annual-totals').hidden = true; $('annual-chart').replaceChildren();
  message('annual-message', 'Рассчитываем итоги…');
  try {
    const rows = await requestJson('/api/reports/months/' + $('annual-year').value);
    if (revision !== annualRevision) return;
    for (const [field, id] of [['payments', 'annual-paid'], ['principal', 'annual-principal'], ['interest', 'annual-interest']]) {
      $(id).textContent = money(rows.reduce((sum, row) => sum + Number(row[field]), 0));
    }
    $('annual-totals').hidden = false;
    const maximum = Math.max(1, ...rows.map(row => Number(row.payments)));
    for (const row of rows) {
      const item = document.createElement('div'); item.className = 'annual-bar-row';
      const label = document.createElement('span'); label.textContent = monthName(row.month);
      const bar = document.createElement('div'); bar.className = 'annual-bar';
      bar.setAttribute('role', 'img'); bar.setAttribute('aria-label', label.textContent + ' · основной долг ' + money(row.principal) + ' · проценты ' + money(row.interest));
      for (const field of ['principal', 'interest']) {
        const part = document.createElement('span'); part.className = 'annual-' + field;
        part.style.width = Number(row[field]) / maximum * 100 + '%'; bar.append(part);
      }
      item.append(label, bar); $('annual-chart').append(item);
    }
    table('annual-table', ['Месяц', 'Доходы, факт', 'Расходы, факт', 'Платежи по долгам', 'Основной долг', 'Проценты', 'Остаток'],
      rows.map(row => [monthName(row.month), money(row.income), money(row.expenses), money(row.payments), money(row.principal), money(row.interest), money(row.remaining)]));
    message('annual-message', 'Итоги за ' + $('annual-year').value + ' год.');
  } catch (error) { if (revision === annualRevision) message('annual-message', error.message, true); }
  finally { for (const control of $('annual-form').elements) control.disabled = false; }
}
$('annual-form').addEventListener('submit', event => { event.preventDefault(); loadYear(); });
$('annual-year').addEventListener('input', () => {
  annualRevision++;
  $('annual-table').hidden = $('annual-totals').hidden = true; $('annual-chart').replaceChildren();
  message('annual-message', 'Нажми «Показать итоги», чтобы применить год.');
});

async function startReports() {
  try {
    const loans = await requestJson('/api/loans');
    for (const loan of loans) {
      const option = document.createElement('option'); option.value = loan.id; option.textContent = loan.name;
      $('journal-loan').append(option);
    }
  } catch (error) { message('journal-message', error.message, true); }
  query = new URLSearchParams({from: $('journal-from').value, to: $('journal-to').value});
  await Promise.all([loadPayments(0), loadYear()]);
}
startReports();
