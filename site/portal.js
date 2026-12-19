'use strict';

const $ = id => document.getElementById(id);
const roleNames = { admin: 'Администратор', reviewer: 'Проверяющий', annotator: 'Разметчик' };
const stateNames = { available: 'Доступна', working: 'В работе', submitted: 'На проверке', returned: 'На доработку', accepted: 'Принята' };
const adminGroupFilters = {
  all: ['Все', 'Групп пока нет.'],
  submitted: ['На проверке', 'Групп на проверке пока нет.'],
  accepted: ['Принятые', 'Принятых групп пока нет.'],
  returned: ['На доработке', 'Групп на доработке пока нет.'],
  working: ['В работе', 'Групп в работе пока нет.'],
  available: ['Свободные', 'Свободных групп пока нет.']
};
const apiBase = window.AGRO_API;
const sessionKey = 'agrovision-annotation/session/' + apiBase;
const formatSeeds = new Intl.NumberFormat('ru-RU');
let token = '', user, tab = '', editor, noticeTimer, notices = [], navigation = 0, activeGroupLimit = 5;
const configured = typeof apiBase === 'string' && (apiBase === '' && ['localhost', '127.0.0.1'].includes(location.hostname) ||
  apiBase.startsWith('https://'));

function node(tag, text = '', className = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function notice(message, error = false) {
  const feedback = $('status');
  $('statusText').textContent = message;
  feedback.classList.toggle('error', error);
  feedback.hidden = !message;
  clearTimeout(noticeTimer);
  if (message) noticeTimer = setTimeout(() => notice(''), error ? 8000 : 4500);
}

async function send(path, method = 'GET', data, raw = false, keepalive = false) {
  if (!configured) throw new Error('Сервер сайта ещё не подключён.');
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (data !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(apiBase + path, { method, headers, keepalive, body: data === undefined ? undefined : JSON.stringify(data) });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw Object.assign(new Error(payload.error || 'Сервер вернул ошибку ' + response.status + '.'), { status: response.status });
  }
  if (path === '/api/groups' && method === 'GET') {
    const limit = Number(response.headers.get('X-Active-Group-Limit'));
    if (Number.isInteger(limit) && limit > 0) activeGroupLimit = limit;
  }
  return raw ? response.blob() : response.json();
}

function button(label, action, primary = false) {
  const value = node('button', label, primary ? 'primary' : '');
  value.type = 'button';
  value.onclick = async () => {
    if (value.disabled) return;
    value.disabled = true;
    try { await action(); }
    catch (error) { notice(error.message, true); }
    finally { value.disabled = false; }
  };
  return value;
}

function showNav() {
  const annotate = user.role === 'annotator';
  const needsTraining = annotate && !user.trained;
  const nav = $('nav');
  nav.querySelector('[data-tab=accounts]').hidden = user.role !== 'admin';
  nav.querySelector('[data-tab=archive]').hidden = user.role !== 'admin';
  const payoutsTab = nav.querySelector('[data-tab=payouts]');
  payoutsTab.hidden = !annotate && user.role !== 'admin';
  payoutsTab.textContent = annotate ? 'Вывод средств' : 'Выплаты';
  nav.querySelector('[data-tab=training]').hidden = !needsTraining;
  nav.querySelector('[data-tab=work]').hidden = !annotate || needsTraining;
  const quick = nav.querySelector('[data-tab=quick]');
  quick.hidden = user.role === 'admin';
  quick.disabled = needsTraining;
  $('notificationsButton').hidden = Boolean(user.change_password);
}

function markTab(page) {
  tab = page;
  for (const item of $('nav').querySelectorAll('button')) {
    if (item.dataset.tab === page) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  if (page === 'notifications') $('notificationsButton').setAttribute('aria-current', 'page');
  else $('notificationsButton').removeAttribute('aria-current');
}

function setUser(account) {
  user = account;
  $('loginPage').hidden = Boolean(user);
  $('changePage').hidden = !user?.change_password;
  $('workspace').hidden = !user || Boolean(user.change_password);
  $('profile').hidden = !user;
  if (!user) {
    if ($('payoutDialog').open) $('payoutDialog').close();
    return;
  }
  $('profileName').textContent = user.name;
  $('profileRole').textContent = roleNames[user.role];
  showBalance(user.balance);
  showNav();
  if (!user.change_password) void go(user.role === 'annotator' && !user.trained ? 'training' : 'groups');
}

function showBalance(balance) {
  const profile = $('profileBalance');
  profile.hidden = !Number.isInteger(balance);
  if (profile.hidden) return;
  const total = formatSeeds.format(balance);
  $('profileSeedCount').textContent = total;
  profile.setAttribute('aria-label', `Баланс семян: ${total}`);
  profile.title = `Баланс семян: ${total}`;
}

function setToken(value) {
  token = value;
  try {
    if (value) sessionStorage.setItem(sessionKey, value);
    else sessionStorage.removeItem(sessionKey);
  } catch (_) {}
}

async function restoreSession() {
  try { token = sessionStorage.getItem(sessionKey) || ''; } catch (_) { return; }
  if (!token) return;
  const submit = $('loginForm').querySelector('button');
  submit.disabled = true;
  try {
    setUser(await send('/api/session'));
  } catch (error) {
    if (error.status === 401) setToken('');
    else {
      token = '';
      $('loginStatus').textContent = 'Не удалось восстановить вход. Обнови страницу или войди снова.';
    }
  } finally { submit.disabled = false; }
}

async function updateNotices() {
  if (!token || !user || user.change_password) return;
  const observer = token;
  const { items: result, unread: count, balance } = await send('/api/notifications?summary=1');
  if (token !== observer) return;
  showBalance(balance);
  const incoming = notices[0]?.id !== result[0]?.id;
  notices = result;
  $('unread').textContent = count;
  $('unread').hidden = !count;
  $('notificationsButton').setAttribute('aria-label', count ? `Уведомления. Непрочитанных ${count}` : 'Уведомления');
  if (tab === 'notifications') showNotifications();
  if (incoming && ['groups', 'work'].includes(tab) && !editor) {
    const context = navigation;
    const groups = await send('/api/groups');
    if (context === navigation && !editor) showGroups(groups);
  }
}

function pane(title, description = '') {
  const section = document.createDocumentFragment();
  section.append(node('h1', title));
  if (description) section.append(node('p', description, 'muted'));
  $('main').replaceChildren(section);
  $('main').classList.remove('tool');
}

function tile(title, description, actions) {
  const row = node('article', '', 'tile');
  const copy = node('div');
  copy.append(node('h2', title));
  if (description) copy.append(node('p', description, 'muted'));
  const box = node('div', '', 'actions');
  box.append(...actions);
  row.append(copy, box);
  return row;
}

function showGroups(groups) {
  const annotate = user.role === 'annotator';
  const admin = user.role === 'admin';
  const work = annotate && tab === 'work';
  const active = annotate ? groups.filter(item => item.status !== 'available') : [];
  const atLimit = active.length >= activeGroupLimit;
  const title = work ? 'В работе' : annotate || admin ? 'Группы снимков' : 'Очередь проверки';
  const description = annotate ? `Занято ${active.length} из ${activeGroupLimit} мест. Группы на проверке учитываются.` :
    admin ? '' : 'Открой работу, проверь снимки и реши, принять группу или вернуть на доработку.';
  pane(title, description);
  if (annotate && !user.trained) {
    $('main').append(tile('Сначала пройди обучение', 'После итогового задания откроется очередь групп.', [button('К обучению', () => go('training'), true)]));
    return;
  }
  if (annotate && !work && active.length) {
    $('main').append(tile('Твои группы', atLimit ? 'Чтобы взять новую группу, дождись приёмки одной из текущих.' : '',
      [button('Перейти в «В работе»', () => go('work'))]));
  }
  const rows = node('div', '', 'table');
  const groupRows = [];
  const listed = annotate ? (work ? active :
    groups.filter(item => item.status === 'available').sort((first, second) => Number(second.practice) - Number(first.practice))) : groups;
  for (const group of listed) {
    const status = node('span', stateNames[group.status], 'tag ' + group.status);
    const actions = [status];
    if (user.role === 'admin' && ['returned', 'accepted'].includes(group.status)) {
      actions.push(button('Посмотреть', () => openGroupView(group.id)));
      if (group.canEditFeedback) actions.push(button('Править пометки', () => openGroupView(group.id, true)));
    }
    if (group.status === 'accepted' && !group.practice) {
      actions.push(button('Выгрузить JSON', async () => download(await send('/api/exports/' + group.id, 'GET', undefined, true), 'agrovision_review_' + group.id + '.json')));
    } else if (group.status !== 'accepted' && (group.status !== 'submitted' || !annotate)) {
      if (group.status === 'available' && annotate) {
        const claim = button('Взять группу', async () => {
          if (!confirm(`Взять «${group.name}»?`)) return;
          await send('/api/groups/' + group.id + '/claim', 'POST');
          await openEditor(group.id);
        }, true);
        claim.disabled = atLimit;
        actions.push(claim);
      } else if (group.status === 'submitted' || annotate) {
        actions.push(button(group.status === 'submitted' ? 'Проверить' : 'Открыть', () => openEditor(group.id), true));
      }
    }
    if (user.role === 'admin' && ['working', 'returned'].includes(group.status)) {
      actions.push(button('Освободить', () => confirmTypedAction({
        title: 'Освободить «' + group.name + '»', label: 'Имя разметчика', expected: group.owner,
        hint: `Введи имя «${group.owner}». Текущая разметка останется в истории. Новый разметчик начнёт заново.`,
        command: 'Освободить группу', targetTab: 'groups', success: 'Группа освобождена.',
        apply: name => send('/api/groups/' + group.id + '/release', 'POST', { name })
      })));
    }
    const message = [group.range, `${group.size} снимков`, group.sensors?.join(' / '), group.owner].filter(Boolean).join(' · ');
    const row = tile(group.name, message, actions);
    if (group.annotationFocus) row.firstElementChild.append(node('p', group.annotationFocus, 'muted'));
    if (group.note) row.firstElementChild.append(node('p', group.note, 'muted'));
    rows.append(row);
    groupRows.push({ row, status: group.status });
  }
  if (!rows.children.length && !admin) {
    if (work) rows.append(tile('Нет групп в работе', 'Выбери свободную группу во вкладке «Группы».', [button('К группам', () => go('groups'))]));
    else rows.append(node('p', annotate ? 'Свободных групп пока нет.' : 'Пока нет групп для проверки.', 'muted'));
  }
  if (admin) {
    const key = `agrovision-admin-group-status-${user.id}`;
    const filters = node('div', '', 'group-filters');
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', 'Статус группы');
    rows.id = 'adminGroupRows';
    const empty = node('p', '', 'muted groups-empty');
    empty.setAttribute('role', 'status');
    const counters = { all: groupRows.length };
    for (const { status } of groupRows) counters[status] = (counters[status] || 0) + 1;
    const apply = filter => {
      for (const choice of filters.children) {
        choice.setAttribute('aria-pressed', String(choice.dataset.status === filter));
      }
      for (const { row, status } of groupRows) row.hidden = filter !== 'all' && status !== filter;
      rows.hidden = !counters[filter];
      empty.textContent = adminGroupFilters[filter][1];
      empty.hidden = Boolean(counters[filter]);
      try { localStorage.setItem(key, filter); } catch (_) {}
    };
    for (const [filter, [label]] of Object.entries(adminGroupFilters)) {
      const choice = button(label, () => apply(filter));
      choice.dataset.status = filter;
      choice.setAttribute('aria-controls', rows.id);
      choice.append(node('span', String(counters[filter] || 0), 'group-filter-count'));
      filters.append(choice);
    }
    let selected = 'all';
    try {
      const saved = localStorage.getItem(key);
      if (Object.hasOwn(adminGroupFilters, saved)) selected = saved;
    } catch (_) {}
    apply(selected);
    $('main').append(filters, rows, empty);
  } else $('main').append(rows);
}

function download(file, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function envelope(mainTitle, framePath, actions) {
  $('main').classList.add('tool');
  const frame = document.createElement('iframe');
  frame.title = mainTitle;
  frame.src = framePath;
  if (actions) {
    const toolbar = node('div', '', 'tool-bar');
    toolbar.append(node('h1', mainTitle), ...actions);
    $('main').replaceChildren(toolbar, frame);
  } else $('main').replaceChildren(frame);
  return frame;
}

async function openGroupView(id, editFeedback = false) {
  const context = navigation;
  const info = await send('/api/groups/' + id);
  if (context !== navigation) return;
  if (!info.readOnly) throw new Error('Статус группы изменился. Обнови список.');
  if (editFeedback && !info.canEditFeedback) throw new Error('Группа закрыта для правки пометок.');
  const actions = [node('span', stateNames[info.status], 'tag ' + info.status), button('К списку', () => go('groups'))];
  const project = { catalog: info.catalog, annotations: info.annotations, readOnly: !editFeedback,
    feedbackOnly: editFeedback,
    image: async path => URL.createObjectURL(await send(path, 'GET', undefined, true)) };
  let dirty = false;
  const comments = new Map();
  if (editFeedback) {
    const note = document.createElement('textarea');
    note.value = info.note;
    note.maxLength = 1000;
    note.placeholder = 'Общее замечание к группе';
    note.setAttribute('aria-label', 'Общее замечание к группе');
    project.save = note.oninput = () => { dirty = true; };
    project.setComment = (id, value) => { comments.set(id, value); dirty = true; };
    actions.push(note, button('Сохранить пометки', async () => {
      const snapshot = project.collect?.();
      if (!snapshot) throw new Error('Дождись открытия снимков.');
      const images = new Map(snapshot.images.map(({ id, review_marks, review_mark_widths, review_mark_kinds, review_text_notes }) =>
        [id, { id, review_marks, review_mark_widths, review_mark_kinds, review_text_notes }]));
      for (const [id, comment] of comments) images.set(id, { ...images.get(id), id, comment });
      await send('/api/groups/' + id + '/feedback', 'PATCH', {
        revision: info.revision, images: [...images.values()], note: note.value
      });
      dirty = false;
      await go('groups');
      notice('Пометки сохранены.');
    }, true));
  } else if (info.note) actions.push(node('small', info.note));
  window.agroEditor = project;
  editor = {
    leave() { if (dirty && !confirm('Закрыть правку пометок без сохранения?')) throw new Error('Пометки ещё не сохранены.'); },
    changed: () => dirty
  };
  envelope(info.name + (editFeedback ? ' · Правка пометок' : ' · Только просмотр'), 'editor/index.html', actions);
}

async function openEditor(id) {
  const info = await send('/api/groups/' + id);
  if (!info.writable) { await go('groups'); return; }
  const returnTab = info.review ? 'groups' : 'work';
  markTab(returnTab);
  const status = node('small', 'Открытие снимков…');
  const workTime = info.review ? null : trackWorkTime(data => send('/api/groups/' + id + '/time', 'POST', data, false, true));
  let pending = null, timer, saving, ending = false;
  const project = { catalog: info.catalog, annotations: info.annotations, review: info.review,
    sceneTime: info.sceneTime, trackScene: workTime?.select, minimumCoverage: info.minimumCoverage,
    rework: info.rework, acceptedIds: info.acceptedIds,
    image: async path => URL.createObjectURL(await send(path, 'GET', undefined, true)),
    feedback: new Map((info.annotations?.images || []).map(item => [item.id, item])),
    save(annotations) {
      if (ending) return;
      pending = structuredClone(annotations);
      status.textContent = 'Есть изменения';
      clearTimeout(timer);
      timer = setTimeout(() => { void flush().catch(() => {}); }, 650);
    },
  };
  function flush() {
    clearTimeout(timer);
    if (saving) return saving;
    saving = (async () => {
      while (pending) {
        const annotations = pending;
        pending = null;
        try {
          const saved = await send('/api/groups/' + id + '/draft', 'PUT', { revision: info.revision, annotations });
          info.revision = saved.revision;
          status.textContent = 'Сохранено на сайте';
        } catch (error) {
          pending ??= annotations;
          status.textContent = 'Изменения не сохранены';
          notice(error.message, true);
          throw error;
        }
      }
    })().finally(() => { saving = null; });
    return saving;
  }
  async function finish(verdict) {
    const annotations = project.collect();
    const isReturn = verdict === 'returned';
    if (isReturn && !reviewNote.value.trim()) {
      reviewNote.focus();
      throw new Error('Напиши, что нужно исправить во всей группе.');
    }
    if (!confirm(isReturn ? 'Вернуть группу разметчику?' : verdict ? 'Принять всю группу?' : 'Отправить группу на проверку?')) return;
    ending = true;
    frame.inert = true;
    const actions = [...$('main').querySelectorAll('.tool-bar button')];
    actions.forEach(item => { item.disabled = true; });
    try {
      await flush();
      await workTime?.flush().catch(() => {});
      await send('/api/groups/' + id + (verdict ? '/review' : '/submit'), 'PUT',
        { revision: info.revision, annotations, verdict, note: reviewNote.value });
      workTime?.stop();
      editor = null;
      await go(returnTab);
      notice(verdict ? `Группа ${stateNames[verdict].toLowerCase()}.` : 'Группа отправлена на проверку.');
    } finally {
      ending = false;
      frame.inert = false;
      actions.forEach(item => { item.disabled = false; });
    }
  }
  const actions = [status, button('К списку', () => go(returnTab))];
  const reviewNote = document.createElement('textarea');
  reviewNote.maxLength = 1000;
  reviewNote.placeholder = 'Общее замечание к группе';
  reviewNote.setAttribute('aria-label', 'Общее замечание к группе');
  if (info.review) actions.push(reviewNote, button('Вернуть', () => finish('returned')), button('Принять группу', () => finish('accepted'), true));
  else actions.push(button('Отправить на проверку', () => finish(), true));
  window.agroEditor = project;
  const frame = envelope(info.name + (info.review ? ' · Проверка' : info.status === 'returned' ? ' · На доработку' : ''), 'editor/index.html', actions);
  frame.addEventListener('load', () => {
    status.textContent = 'Изменения сохраняются автоматически';
    workTime?.watch(frame.contentDocument);
  }, { once: true });
  editor = { async leave() {
    if (ending) throw new Error('Дождись отправки группы.');
    project.collect?.();
    await flush();
    await workTime?.flush().catch(() => {});
    workTime?.stop();
  },
    changed: () => ending || Boolean(pending || saving || frame.contentWindow?.annotationHasPendingWork?.()) };
}

function showTraining() {
  window.agroTrainingPrefix = 'web-course/' + user.id + '/';
  window.agroCheckLesson = (id, entry) => send('/api/training/' + id, 'POST', { entry });
  window.agroFinishCourse = user.trained ? undefined : async snapshot => {
    user = await send('/api/training', 'POST', snapshot);
    showNav();
    await go('groups');
    notice('Обучение зачтено. Можно брать группу.');
  };
  envelope('Обучение разметчиков', 'training/index.html');
}

async function showQuick(context) {
  const responses = await send('/api/quick');
  if (context !== navigation) return;
  let queue = Promise.resolve();
  const unsaved = new Map();
  async function flush(report) {
    if (!unsaved.size) return;
    const answers = [...unsaved.values()];
    try {
      await send('/api/quick', 'PUT', { schema: 'agrovision-quick-labels-v1', package_id: responses.catalog.id, pack: 5, answers });
      for (const answer of answers) if (unsaved.get(answer.id) === answer) unsaved.delete(answer.id);
      report('Ответы записаны на сайте.');
    } catch (error) { report(error.message); throw error; }
  }
  window.agroQuick = { ...responses,
    image: async path => URL.createObjectURL(await send(path, 'GET', undefined, true)),
    save(data, report) {
      data.answers.forEach(answer => unsaved.set(answer.id, answer));
      queue = queue.catch(() => {}).then(() => flush(report));
      void queue.catch(() => {});
    },
  };
  const frame = envelope('Быстрые вопросы', 'quick/index.html');
  editor = { async leave() { await queue.catch(() => {}); await flush(message => notice(message)); },
    changed: () => Boolean(unsaved.size || frame.contentWindow?.annotationHasPendingWork?.()) };
}

function showNotifications() {
  pane('Уведомления');
  const labels = { submitted: 'Поступила на проверку', accepted: 'Принята', returned: 'Возвращена на доработку', released: 'Освобождена администратором' };
  const rows = node('div', '', 'table');
  for (const item of notices) {
    rows.append(tile(`${item.group} · ${labels[item.kind]}`, new Date(item.created).toLocaleString('ru-RU'),
      item.seen ? [] : [node('span', 'Новое', 'tag')]));
  }
  if (!rows.children.length) rows.append(node('p', 'Новых событий пока нет.', 'muted'));
  else $('main').append(button('Отметить прочитанными', async () => { await send('/api/notifications', 'POST'); await updateNotices(); }));
  $('main').append(rows);
}

function showTemporary(temporary) {
  if (!temporary) return;
  $('oneTimePassword').value = temporary;
  setTemporaryVisibility(false);
  $('secretDialog').showModal();
}

function setTemporaryVisibility(visible) {
  $('oneTimePassword').type = visible ? 'text' : 'password';
  const toggle = $('toggleTemporaryPassword');
  toggle.classList.toggle('is-visible', visible);
  toggle.title = visible ? 'Скрыть пароль' : 'Показать пароль';
  toggle.setAttribute('aria-label', toggle.title);
}

function confirmTypedAction({ title, label, expected, hint, command, targetTab, success, apply }) {
  const dialog = $('confirmActionDialog');
  const form = $('confirmActionForm');
  const feedback = $('confirmActionStatus');
  const submit = form.querySelector('[type=submit]');
  form.reset();
  feedback.hidden = true;
  submit.disabled = false;
  $('confirmActionTitle').textContent = title;
  $('confirmActionLabel').textContent = label;
  $('confirmActionHint').textContent = hint;
  submit.textContent = command;
  form.onsubmit = async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const value = form.elements.confirmation.value;
      if (value !== expected) throw new Error('Введённый текст не совпадает. Проверь его и попробуй ещё раз.');
      await apply(value);
      dialog.close();
      await go(targetTab);
      notice(success);
    } catch (error) {
      feedback.textContent = error.message;
      feedback.hidden = false;
    } finally { submit.disabled = false; }
  };
  dialog.showModal();
}

function editBalance(account, operation, title) {
  const dialog = $('balanceDialog');
  const form = $('balanceForm');
  const amount = $('balanceAmount');
  const error = $('balanceError');
  const submit = form.querySelector('button.primary');
  $('balanceTitle').textContent = title;
  $('balanceCurrent').textContent = `${account.name} · Сейчас ${formatSeeds.format(account.balance)} семян`;
  amount.min = operation === 'set' ? '0' : '1';
  amount.value = operation === 'set' ? account.balance : '';
  error.hidden = true;
  form.onsubmit = async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      await send('/api/accounts/' + account.id + '/balance', 'PATCH', { operation, amount: amount.valueAsNumber });
      dialog.close();
      await go('accounts');
      notice('Баланс обновлён.');
    } catch (problem) {
      error.textContent = problem.message;
      error.hidden = false;
    } finally { submit.disabled = false; }
  };
  dialog.showModal();
}

function showAccounts(accounts) {
  pane('Аккаунты');
  const heading = node('div', '', 'account-heading');
  const add = button('+', () => {
    $('newAccount').reset();
    $('newAccountError').hidden = true;
    $('newAccountDialog').showModal();
  }, true);
  add.classList.add('account-add');
  add.setAttribute('aria-label', 'Новый аккаунт');
  add.title = 'Новый аккаунт';
  const list = node('section', '', 'account-list');
  list.id = 'accountList';
  list.setAttribute('aria-label', 'Список аккаунтов');
  heading.append($('main').firstElementChild, add);
  $('main').append(heading, list);
  for (const account of accounts) {
    const row = node('article', '', 'account-card');
    const identity = node('div', '', 'account-identity');
    const login = node('h2', account.login);
    login.id = 'account-login-' + account.id;
    row.setAttribute('aria-labelledby', login.id);
    identity.append(login);
    if (account.role === 'annotator') {
      identity.append(node('small', account.trained ? 'Курс пройден' : 'Курс ещё не пройден'));
    }
    row.append(identity);
    const name = node('input');
    name.value = account.name;
    name.maxLength = 120;
    const role = node('select');
    for (const [code, title] of Object.entries(roleNames)) role.add(new Option(title, code));
    role.value = account.role;
    const active = node('input');
    active.type = 'checkbox';
    active.checked = account.active;
    role.disabled = active.disabled = account.id === user.id;
    for (const [title, control, field] of [['Имя', name, 'name'], ['Роль', role, 'role'], ['Активен', active, 'active']]) {
      const label = node('label', title, 'account-' + field);
      label.append(control);
      row.append(label);
    }
    const actions = node('div', '', 'account-actions');
    const save = button('Сохранить', async () => {
      await send('/api/accounts/' + account.id, 'PATCH', { name: name.value, role: role.value, active: active.checked });
      await go('accounts');
      notice('Настройки аккаунта сохранены.');
    });
    actions.append(save);
    if (account.id !== user.id) {
      actions.append(button('Сбросить пароль', async () => {
        if (!confirm(`Сбросить пароль для ${account.login}?`)) return;
        showTemporary((await send('/api/accounts/' + account.id, 'PATCH', { reset: true })).temporary);
      }));
      const remove = button('Удалить', () => confirmTypedAction({
        title: 'Удалить аккаунт', label: 'Логин аккаунта', expected: account.login,
        hint: `Для подтверждения введи логин «${account.login}».`, command: 'Удалить аккаунт',
        targetTab: 'accounts', success: 'Аккаунт удалён.',
        apply: login => send('/api/accounts/' + account.id, 'DELETE', { login })
      }));
      remove.classList.add('danger');
      actions.append(remove);
    }
    if (Number.isInteger(account.balance)) {
      const wallet = node('div', '', 'account-balance');
      const balance = node('span', `🌱 ${formatSeeds.format(account.balance)}`, 'seed-balance');
      balance.title = 'Баланс в семенах';
      const adjustment = node('div', '', 'account-adjustment');
      for (const [icon, operation, label] of [['+', 'add', 'Добавить семена'], ['−', 'subtract', 'Вычесть семена'], ['✎', 'set', 'Изменить баланс']]) {
        const control = button(icon, () => editBalance(account, operation, label));
        control.title = label;
        control.setAttribute('aria-label', label);
        adjustment.append(control);
      }
      wallet.append(balance, adjustment);
      row.append(wallet);
    }
    row.append(actions);
    list.append(row);
  }
}

async function showArchive(context) {
  pane('Архив обучения');
  const search = node('input');
  search.type = 'search';
  search.placeholder = 'Снимок, набор или обучение';
  search.setAttribute('aria-label', search.placeholder);
  const form = node('form', '', 'archive-search');
  const role = node('select');
  role.setAttribute('aria-label', 'Роль снимка');
  for (const [value, name] of [['', 'Все снимки'], ['train', 'Обучение'], ['validation', 'Проверка'], ['test', 'Независимый тест']]) {
    role.append(new Option(name, value));
  }
  role.onchange = () => void list(0).catch(error => notice(error.message, true));
  form.append(search, role, button('Найти', () => list(0)));
  form.onsubmit = event => { event.preventDefault(); void list(0).catch(error => notice(error.message, true)); };
  const contents = node('section');
  const statistics = node('p', '', 'muted');
  $('main').append(statistics, form, contents);
  let revision = 0;
  let selected = null;
  let openRevision = 0;
  async function list(page) {
    const current = ++revision;
    ++openRevision;
    selected?.close();
    const params = new URLSearchParams({ page: String(page), q: search.value, role: role.value });
    const data = await send('/api/training-archive?' + params);
    if (navigation !== context || revision !== current) return;
    if (data.counts) {
      const c = data.counts;
      statistics.textContent = `Снимков ${c.scenes} · Обучение ${c.train} · Проверка ${c.validation} · Тест ${c.test}`;
      if (Number.isInteger(c.grids)) statistics.textContent += ` · Уникальных сеток ${c.grids} (${c.training_grids} в обучении)`;
    }
    contents.replaceChildren();
    if (!data.total) { contents.append(node('p', 'Снимки не найдены.', 'muted')); return; }
    for (const scene of data.items) {
      const roleNames = { train: 'Обучение', validation: 'Проверка', test: 'Независимый тест' };
      const detail = [scene.collection, scene.date, (scene.roles ?? ['train']).map(r => roleNames[r]).join(', '),
        scene.runs.join(', ')].filter(Boolean).join(' · ');
      contents.append(tile(scene.name, detail, [button('Сравнить', () => compare(scene))]));
    }
    const actions = node('div', '', 'actions archive-pages');
    const back = button('Назад', () => list(page - 1));
    const next = button('Дальше', () => list(page + 1));
    back.disabled = page === 0;
    next.disabled = (page + 1) * 30 >= data.total;
    actions.append(back, node('span', 'Страница ' + (page + 1) + ' из ' + Math.ceil(data.total / 30) + ' · ' + data.total + ' записей'), next);
    contents.append(actions);
  }
  async function compare(scene) {
    selected?.close();
    const current = ++openRevision;
    const versions = [['original', 'Исходный снимок'], ['annotated', 'С разметкой']];
    const images = await Promise.all(versions.map(([kind]) => send('/api/training-archive/' + scene.id + '/' + kind, 'GET', undefined, true)));
    if (navigation !== context || current !== openRevision) return;
    const dialog = node('dialog', '', 'archive-dialog');
    selected = dialog;
    const title = node('h2', scene.name);
    title.id = 'archive-image-title';
    dialog.setAttribute('aria-labelledby', title.id);
    const strip = node('div', '', 'archive-compare');
    const urls = images.map(image => URL.createObjectURL(image));
    for (const [i, [, label]] of versions.entries()) {
      const figure = node('figure');
      const picture = node('img');
      picture.alt = label;
      picture.src = urls[i];
      figure.append(node('figcaption', label), picture);
      strip.append(figure);
    }
    dialog.append(title, strip, button('Закрыть', () => dialog.close()));
    dialog.addEventListener('close', () => {
      for (const url of urls) URL.revokeObjectURL(url);
      dialog.remove();
      if (selected === dialog) selected = null;
    }, { once: true });
    $('main').append(dialog);
    dialog.showModal();
  }
  await list(0);
}

async function go(page) {
  try {
    $('main').querySelector('.archive-dialog[open]')?.close();
    if (editor) await editor.leave();
    editor = null;
    window.agroEditor = window.agroQuick = null;
    const context = ++navigation;
    markTab(page);
    notice('');
    if (page === 'training') showTraining();
    if (page === 'archive' && user.role === 'admin') await showArchive(context);
    if (page === 'quick') { pane('Быстрые вопросы', 'Открываем банк вопросов…'); await showQuick(context); }
    if (page === 'payouts') {
      const data = await send('/api/payouts');
      if (navigation === context) showPayouts(data, user.role === 'admin');
    }
    if (['groups', 'work', 'accounts'].includes(page)) {
      const accounts = page === 'accounts';
      const data = await send(accounts ? '/api/accounts' : '/api/groups');
      if (navigation === context) (accounts ? showAccounts : showGroups)(data);
    }
    await updateNotices();
  } catch (error) { notice(error.message, true); }
}

$('loginForm').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button');
  submit.disabled = true;
  try {
    const session = await send('/api/login', 'POST', Object.fromEntries(new FormData(form)));
    setToken(session.token);
    form.reset();
    $('loginStatus').textContent = '';
    setUser(session.user);
  } catch (error) { $('loginStatus').textContent = error instanceof TypeError ? 'Не удалось связаться с сервером. Проверь подключение.' : error.message; }
  finally { submit.disabled = !configured; }
};

$('changeForm').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const { password, confirmation } = Object.fromEntries(new FormData(form));
  try {
    if (password !== confirmation) throw new Error('Пароли различаются.');
    setUser(await send('/api/password', 'POST', { password }));
    form.reset();
  } catch (error) { $('changeStatus').textContent = error.message; }
};

$('logout').onclick = async () => {
  try {
    if (editor) await editor.leave();
    await send('/api/logout', 'POST').catch(error => {
      if (error.status !== 401) throw error;
    });
    ++navigation;
    setToken('');
    notices = [];
    $('unread').hidden = true;
    $('notificationsButton').setAttribute('aria-label', 'Уведомления');
    editor = window.agroEditor = window.agroQuick = null;
    $('main').replaceChildren();
    setUser(null);
  } catch (error) { notice(error.message, true); }
};

$('nav').onclick = event => { if (event.target.closest('button')) void go(event.target.closest('button').dataset.tab); };
$('notificationsButton').onclick = () => go('notifications');
$('dismissStatus').onclick = () => notice('');
$('newAccount').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = $('createAccount'), cancel = $('cancelNewAccount'), feedback = $('newAccountError');
  if (submit.disabled) return;
  submit.disabled = cancel.disabled = true;
  feedback.hidden = true;
  try {
    const { temporary } = await send('/api/accounts', 'POST', Object.fromEntries(new FormData(form)));
    $('newAccountDialog').close();
    showTemporary(temporary);
    await go('accounts');
  } catch (error) {
    feedback.textContent = error.message;
    feedback.hidden = false;
  } finally { submit.disabled = cancel.disabled = false; }
};
$('cancelNewAccount').onclick = () => $('newAccountDialog').close();
$('newAccountDialog').addEventListener('cancel', event => { if ($('createAccount').disabled) event.preventDefault(); });
$('toggleTemporaryPassword').onclick = () => setTemporaryVisibility($('oneTimePassword').type === 'password');
$('secretDialog').addEventListener('close', () => {
  $('oneTimePassword').value = '';
  setTemporaryVisibility(false);
});
$('cancelAction').onclick = () => $('confirmActionDialog').close();
$('cancelBalance').onclick = () => $('balanceDialog').close();
window.addEventListener('beforeunload', event => { if (editor?.changed()) { event.preventDefault(); event.returnValue = ''; } });
setInterval(() => void updateNotices().catch(() => {}), 25000);
if (!configured) {
  $('loginStatus').textContent = 'Сервер аккаунтов и снимков ещё не подключён.';
  $('loginForm').querySelector('button').disabled = true;
} else void restoreSession();
