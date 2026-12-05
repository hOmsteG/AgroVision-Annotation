'use strict';

const payoutStatus = { pending: 'Ожидает обработки', processing: 'В обработке', paid: 'Выплачена', rejected: 'Отклонена' };
const rubles = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 0 });
const payoutDate = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short' });
const payoutMethod = method => method === 'sbp' ? 'СБП' : 'Банковская карта';

function setupPayoutRequest(model) {
  const form = $('payoutRequestForm');
  const fields = form.elements;
  const submit = form.querySelector('button');
  const error = $('payoutRequestError');
  const requestKey = crypto.randomUUID();
  fields.amount.min = model.minimum;
  fields.amount.max = model.available;
  submit.disabled = model.available < model.minimum;

  fields.method.onchange = () => {
    const phone = fields.method.value === 'sbp';
    fields.destination.value = '';
    fields.destination.inputMode = phone ? 'tel' : 'numeric';
    fields.destination.placeholder = phone ? '+7 900 000-00-00' : '0000 0000 0000 0000';
    $('payoutDestinationLabel').textContent = phone ? 'Номер телефона' : 'Номер карты';
    $('payoutBank').hidden = fields.bank.disabled = !phone;
  };
  fields.amount.oninput = () => {
    const amount = fields.amount.valueAsNumber;
    $('payoutRubles').textContent = rubles.format(Number.isFinite(amount) && amount >= 0 ? amount * model.rate : 0);
  };
  form.onsubmit = async event => {
    event.preventDefault();
    submit.disabled = true;
    error.hidden = true;
    try {
      const payload = Object.fromEntries(new FormData(form));
      payload.amount = fields.amount.valueAsNumber;
      payload.requestKey = requestKey;
      await send('/api/payouts', 'POST', payload);
      form.reset();
      await go('payouts');
      notice('Заявка отправлена. Семена зарезервированы.');
    } catch (problem) {
      error.textContent = problem.message;
      error.hidden = false;
    } finally { submit.disabled = false; }
  };
}

async function readPayoutReceipt(file, maxBytes) {
  if (!file) return undefined;
  if (file.size > maxBytes) throw new Error('Чек должен быть не больше 4 МБ.');
  const types = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' };
  const type = types[file.name.split('.').pop().toLowerCase()];
  if (!type) throw new Error('Выбери чек в формате PDF, PNG или JPEG.');
  const encoded = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Не удалось прочитать чек.'));
    reader.readAsDataURL(file);
  });
  return { type, data: encoded.split(',')[1] };
}

function openPayoutDialog(item, model, details) {
  const dialog = $('payoutDialog');
  const form = $('payoutActionForm');
  const content = $('payoutPaymentDetails');
  const error = $('payoutActionError');
  const attach = !details;
  form.reset();
  $('payoutDialogTitle').textContent = attach ? `Чек по заявке №${item.id}` : `Выплата по заявке №${item.id}`;
  $('payoutReceiptHint').textContent = `${attach ? '' : 'По желанию. '}PDF, PNG или JPEG до 4 МБ`;
  $('payoutReasonLabel').hidden = attach;
  form.elements.receipt.required = attach;
  error.hidden = true;
  const rows = [['К выплате', rubles.format(item.rubles)]];
  if (details) {
    rows.push(['ФИО получателя', details.recipient], [details.method === 'sbp' ? 'Телефон' : 'Номер карты', details.number]);
    if (details.bank) rows.push(['Банк получателя', details.bank]);
  }
  content.replaceChildren(...rows.flatMap(([key, value]) => [node('dt', key), node('dd', value)]));
  const submitters = [...form.querySelectorAll('button[type=submit]')];
  for (const control of submitters) control.hidden = attach !== (control.value === 'attach');

  form.onsubmit = async event => {
    event.preventDefault();
    const action = event.submitter.value;
    if (action === 'paid' && !confirm(`Подтвердить, что ${rubles.format(item.rubles)} уже переведены? Семена будут списаны.`)) return;
    if (action === 'release' && !confirm('Вернуть заявку в очередь? Это можно сделать, пока перевод ещё не выполнен.')) return;
    if (action === 'rejected' && !confirm('Отклонить заявку и снять резерв семян?')) return;
    const controls = [...form.querySelectorAll('button')];
    controls.forEach(control => { control.disabled = true; });
    dialog.dataset.saving = '1';
    error.hidden = true;
    try {
      const receipt = ['paid', 'attach'].includes(action) ? await readPayoutReceipt(form.elements.receipt.files[0], model.maxReceiptBytes) : undefined;
      await send(`/api/payouts/${item.id}`, 'PATCH', { action, reason: action === 'rejected' ? form.elements.reason.value : undefined, receipt });
      dialog.close();
      await go('payouts');
      notice({ paid: 'Выплата подтверждена.', attach: 'Чек прикреплён.', rejected: 'Заявка отклонена.', release: 'Заявка возвращена в очередь.' }[action]);
    } catch (problem) {
      error.textContent = problem.message;
      error.hidden = false;
    } finally {
      delete dialog.dataset.saving;
      controls.forEach(control => { control.disabled = false; });
    }
  };
  dialog.showModal();
}

function payoutHistory(model, admin) {
  const section = node('section', '', 'payout-history');
  section.append(node('h2', admin ? 'Заявки на выплату' : 'Мои заявки'));
  const list = node('div', '', 'table');
  for (const item of model.items) {
    const actions = [node('span', payoutStatus[item.status], `tag payout-${item.status}`)];
    if (item.receiptExtension) actions.push(button('Скачать чек', async () => {
      download(await send(`/api/payouts/${item.id}/receipt`, 'GET', undefined, true), `agrovision-receipt-${item.id}.${item.receiptExtension}`);
    }));
    if (admin && item.status === 'pending') actions.push(button('Взять в работу', () => managePayout(item, model, true), true));
    if (admin && item.canProcess) actions.push(button('Продолжить', () => managePayout(item, model), true));
    if (admin && item.status === 'paid' && !item.receiptExtension) actions.push(button('Прикрепить чек', () => openPayoutDialog(item, model)));
    const description = [item.owner, payoutMethod(item.method) + ' •••• ' + item.lastDigits, payoutDate.format(item.created)].filter(Boolean).join(' · ');
    const row = tile(`№${item.id} · ${rubles.format(item.rubles)}`, description, actions);
    if (item.reason) row.firstElementChild.append(node('p', item.reason, 'muted'));
    list.append(row);
  }
  if (!model.items.length) list.append(node('p', 'Заявок пока нет.', 'muted'));
  section.append(list);
  return section;
}

async function managePayout(item, model, claim = false) {
  const observer = token;
  if (claim) {
    await send(`/api/payouts/${item.id}`, 'PATCH', { action: 'claim' });
    if (token !== observer || tab !== 'payouts') return;
    await go('payouts');
  }
  const details = await send(`/api/payouts/${item.id}`);
  if (token === observer && tab === 'payouts') openPayoutDialog(item, model, details);
}

function showPayouts(model, admin) {
  if (admin) {
    pane('Выплаты');
    $('main').append(payoutHistory(model, true));
    return;
  }
  pane('Вывод средств', `1 семя = ${rubles.format(model.rate)}. Минимальная выплата — ${rubles.format(model.minimum)}.`);
  showBalance(model.balance);
  const totals = node('div', '', 'payout-balances');
  for (const [name, amount] of [['Баланс', model.balance], ['В заявках', model.reserved], ['Доступно', model.available]]) {
    const item = node('div');
    item.append(node('small', name), node('strong', formatSeeds.format(amount) + ' 🌱'));
    totals.append(item);
  }
  const columns = node('div', '', 'payout-columns');
  columns.append($('payoutRequestTemplate').content.cloneNode(true), payoutHistory(model, false));
  $('main').append(totals, columns);
  setupPayoutRequest(model);
}

document.getElementById('closePayoutDialog').onclick = () => document.getElementById('payoutDialog').close();
document.getElementById('payoutDialog').addEventListener('cancel', event => {
  if (event.currentTarget.dataset.saving) event.preventDefault();
});
document.getElementById('payoutDialog').addEventListener('close', () => {
  document.getElementById('payoutPaymentDetails').replaceChildren();
  document.getElementById('payoutActionForm').reset();
});
