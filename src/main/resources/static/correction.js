'use strict';

const correctionDialog = $('correction-dialog');
let correction = null;

function openCorrection(payment) {
  if (state.busy) return;
  const loan = state.loan;
  correction = {
    loanId: loan.id,
    path: '/' + loan.id + '/payments/' + payment.id,
    historyRevision: loan.historyRevision,
    body: null
  };
  $('correction-title').textContent = 'Исправить платёж №' + payment.number;
  $('correction-period').textContent = loan.name + ' · по графику ' + date(payment.date);
  $('correction-amount').value = Number(payment.amount).toFixed(2);
  $('correction-date').max = todayInput();
  $('correction-date').value = payment.paidOn;
  resetCorrection();
  correctionDialog.showModal();
  $('correction-amount').focus();
  $('correction-amount').select();
}

function resetCorrection() {
  correction.body = null;
  clearError('correction-error');
  $('correction-preview').hidden = true;
  $('correction-future').open = false;
  $('save-correction').hidden = true;
  $('preview-correction').hidden = false;
}

function setCorrectionBusy(busy) {
  for (const control of $('correction-form').elements) control.disabled = busy;
  $('close-correction').disabled = busy;
  correctionDialog.setAttribute('aria-busy', String(busy));
}

function compareValues(cell, before, after) {
  if (before === after) {
    cell.textContent = after;
    return;
  }
  const oldValue = document.createElement('s');
  oldValue.textContent = before;
  const newValue = document.createElement('strong');
  newValue.textContent = after;
  cell.replaceChildren(oldValue, newValue);
}

function comparisonTable(id, dateHeading, rows) {
  const table = document.createElement('table');
  const head = table.createTHead().insertRow();
  const labels = ['№', dateHeading, 'Платёж', 'Проценты', 'Основной долг', 'Остаток'];
  for (const label of labels) {
    const column = document.createElement('th');
    column.scope = 'col';
    column.textContent = label;
    head.append(column);
  }
  const body = table.createTBody();
  for (const {number, beforeDate, afterDate, before, after} of rows) {
    const row = body.insertRow();
    row.insertCell().textContent = number;
    compareValues(row.insertCell(), date(beforeDate), date(afterDate));
    for (const key of ['amount', 'interest', 'principal', 'balance']) {
      compareValues(row.insertCell(), before ? money(before[key]) : '—', after ? money(after[key]) : '—');
    }
    labels.forEach((label, index) => { row.cells[index].dataset.label = label; });
  }
  $(id).replaceChildren(table);
  $(id).scrollTop = 0;
}

function compareSchedules(previous, updated) {
  const rows = [];
  for (let i = 0; i < Math.max(previous.length, updated.length); i++) {
    const before = previous[i];
    const after = updated[i];
    rows.push({
      number: (before ?? after).number,
      beforeDate: before?.date,
      afterDate: after?.date,
      before: before && {...before, amount: before.payment},
      after: after && {...after, amount: after.payment}
    });
  }
  comparisonTable('correction-schedule', 'По графику', rows);
}

function renderCorrection({changes, previousBalance, balance, previousForecast: baseline, forecast, forecastError}) {
  compareValues($('correction-balance'), money(previousBalance), money(balance));
  compareValues($('correction-interest'), baseline ? money(baseline.totalInterest) : '—',
    forecast ? money(forecast.totalInterest) : '—');
  compareValues($('correction-payoff'), date(baseline?.payoffDate), date(forecast?.payoffDate));
  $('correction-warning').hidden = !forecastError;
  $('correction-warning').textContent = forecastError ? 'Новый график недоступен. ' + forecastError : '';

  const dateOnly = changes[0].before.amount === changes[0].after.amount;
  $('correction-explanation').textContent = dateOnly
    ? 'Изменится только дата оплаты. Остаток и график сохранятся.'
    : 'Прежние значения зачёркнуты. Суммы следующих внесённых платежей сохранятся.';
  const affected = dateOnly ? changes.slice(0, 1) : changes;
  comparisonTable('correction-history', 'Дата оплаты', affected.map(({before, after, paidOn}) => ({
    number: before.number, beforeDate: before.paidOn, afterDate: paidOn, before, after
  })));
  $('correction-future').hidden = dateOnly || !forecast;
  if (!$('correction-future').hidden) compareSchedules(baseline?.rows ?? [], forecast.rows);
  $('correction-preview').hidden = false;
  $('preview-correction').hidden = true;
  $('save-correction').hidden = false;
}

$('close-correction').addEventListener('click', () => correctionDialog.close());
$('cancel-correction').addEventListener('click', () => correctionDialog.close());
correctionDialog.addEventListener('cancel', event => {
  if (correctionDialog.getAttribute('aria-busy') === 'true') event.preventDefault();
});
$('correction-form').addEventListener('input', resetCorrection);
$('correction-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (correction.body || $('preview-correction').disabled) return;
  clearError('correction-error');
  try {
    const body = JSON.stringify({
      amount: decimal($('correction-amount').value),
      paidOn: $('correction-date').value,
      historyRevision: correction.historyRevision
    });
    setCorrectionBusy(true);
    $('preview-correction').textContent = 'Пересчитываем…';
    const preview = await api(correction.path + '/preview', {method: 'POST', body});
    renderCorrection(preview);
    correction.body = body;
    $('correction-preview').scrollIntoView({block: 'nearest'});
  } catch (error) {
    showError('correction-error', error);
  } finally {
    setCorrectionBusy(false);
    $('preview-correction').textContent = 'Показать изменения';
  }
});

$('save-correction').addEventListener('click', async () => {
  if (state.busy || !correction.body) return;
  setBusy(true);
  setCorrectionBusy(true);
  $('save-correction').textContent = 'Сохраняем…';
  try {
    await api(correction.path, {method: 'PUT', body: correction.body});
    correctionDialog.close();
    try {
      await refresh(correction.loanId);
    } catch (error) {
      showError('global-error', new Error('Платёж исправлен. ' + error.message));
      $('loading').hidden = true;
    }
  } catch (error) {
    resetCorrection();
    showError('correction-error', error);
  } finally {
    $('save-correction').textContent = 'Сохранить изменения';
    setCorrectionBusy(false);
    setBusy(false);
  }
});
