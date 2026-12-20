'use strict';

function createArchive(main, request, reportError) {
  const labels = { train: 'Обучение', validation: 'Проверка', test: 'Независимый тест' };
  const size = 30;
  let page = 0, selected = -1, total = 0, items = [], disposed = false;
  let pageRequest, pairRequest, thumbnails, galleryUrls = [], pairUrls = [];
  let filters = { q: '', role: '', collection: '' };
  let pageLoading = false;

  const make = (tag, text = '', className = '') => {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    return element;
  };
  const act = (action) => void Promise.resolve().then(action).catch(error => {
    if (!disposed && error.name !== 'AbortError') reportError(error.message, true);
  });
  const control = (text, action, title = text) => {
    const element = make('button', text);
    element.type = 'button';
    element.title = title;
    element.setAttribute('aria-label', title);
    element.onclick = () => act(action);
    return element;
  };
  const release = urls => urls.splice(0).forEach(url => URL.revokeObjectURL(url));
  const getImage = (scene, kind, signal) => request(`/api/training-archive/${scene.id}/${kind}`, 'GET', undefined, true, false, signal);

  main.classList.add('archive-page');
  const statistics = make('p', '', 'muted archive-statistics');
  const form = make('form', '', 'archive-search');
  const search = make('input');
  search.type = 'search';
  search.placeholder = 'Найти снимок или набор';
  search.setAttribute('aria-label', 'Поиск снимков');
  const role = make('select');
  role.setAttribute('aria-label', 'Роль снимка');
  role.append(new Option('Все роли', ''), ...Object.entries(labels).map(([value, label]) => new Option(label, value)));
  const collection = make('select');
  collection.setAttribute('aria-label', 'Набор снимков');
  collection.append(new Option('Все наборы', ''));
  const apply = make('button', 'Найти', 'primary');
  apply.type = 'submit';
  form.append(search, collection, role, apply);

  const workspace = make('div', '', 'archive-workspace');
  const sidebar = make('aside', '', 'archive-sidebar');
  const gallery = make('div', '', 'archive-gallery');
  const pages = make('div', '', 'archive-pages');
  const pageBack = control('‹', () => loadPage(page - 1), 'Предыдущая страница');
  const pageNext = control('›', () => loadPage(page + 1), 'Следующая страница');
  const pageLabel = make('span');
  pages.append(pageBack, pageLabel, pageNext);
  sidebar.append(gallery, pages);

  const viewer = make('section', '', 'archive-viewer');
  viewer.setAttribute('aria-label', 'Просмотр снимка');
  const viewerHeader = make('div', '', 'archive-viewer-header');
  const identity = make('div', '', 'archive-identity');
  const title = make('h2', 'Выберите снимок');
  const detail = make('p', '', 'muted');
  identity.append(title, detail);
  const viewerNav = make('div', '', 'archive-viewer-nav');
  const previous = control('←', () => move(-1), 'Предыдущий снимок');
  const position = make('span');
  const next = control('→', () => move(1), 'Следующий снимок');
  viewerNav.append(previous, position, next);
  viewerHeader.append(identity, viewerNav);
  const toolbar = make('div', '', 'archive-viewer-tools');
  const modes = make('div', '', 'archive-modes');
  const modeButtons = new Map();
  const strip = make('div', '', 'archive-compare');
  const panels = ['original', 'annotated'].map((kind, index) => {
    const figure = make('figure');
    const label = index ? 'С разметкой' : 'Оригинал';
    const frame = make('div', '', 'archive-image-frame');
    const image = make('img');
    image.alt = label;
    image.hidden = true;
    frame.append(image);
    figure.append(make('figcaption', label), frame);
    strip.append(figure);
    return { kind, figure, frame, image };
  });
  function setMode(mode) {
    for (const [value, element] of modeButtons) element.setAttribute('aria-pressed', String(value === mode));
    for (const panel of panels) panel.figure.hidden = mode !== 'both' && panel.kind !== mode;
    strip.classList.toggle('single', mode !== 'both');
  }
  for (const [mode, label] of [['both', 'Рядом'], ['original', 'Оригинал'], ['annotated', 'Разметка']]) {
    const element = control(label, () => setMode(mode));
    modeButtons.set(mode, element);
    modes.append(element);
  }
  setMode('both');

  const zoom = make('select');
  zoom.setAttribute('aria-label', 'Масштаб снимков');
  for (const value of [100, 150, 200, 300, 400]) zoom.append(new Option(`${value}%`, String(value)));
  function resetScroll() {
    for (const { frame } of panels) { frame.scrollLeft = 0; frame.scrollTop = 0; }
  }
  zoom.onchange = () => {
    strip.style.setProperty('--archive-zoom', String(Number(zoom.value) / 100));
    if (zoom.value === '100') resetScroll();
  };
  for (const panel of panels) panel.frame.onscroll = () => {
    const other = panels.find(item => item !== panel).frame;
    if (other.clientWidth) {
      other.scrollLeft = panel.frame.scrollLeft;
      other.scrollTop = panel.frame.scrollTop;
    }
  };

  const expanded = make('dialog', '', 'archive-expanded');
  expanded.setAttribute('aria-label', 'Увеличенный просмотр снимка');
  const expand = control('⛶', () => {
    if (expanded.open) expanded.close();
    else {
      expanded.append(viewer);
      expand.textContent = '×';
      expand.title = 'Закрыть увеличенный просмотр';
      expand.setAttribute('aria-label', expand.title);
      expanded.showModal();
    }
  }, 'Развернуть снимки');
  expanded.addEventListener('close', () => {
    if (disposed) return;
    workspace.append(viewer);
    expand.textContent = '⛶';
    expand.title = 'Развернуть снимки';
    expand.setAttribute('aria-label', expand.title);
    expand.focus();
  });
  toolbar.append(modes, zoom, expand);
  const progress = make('p', '', 'archive-preview-status muted');
  progress.setAttribute('role', 'status');
  viewer.append(viewerHeader, toolbar, strip, progress);
  workspace.append(sidebar, viewer);
  main.append(statistics, form, workspace, expanded);

  function updateControls() {
    pageBack.disabled = pageLoading || page === 0;
    pageNext.disabled = pageLoading || (page + 1) * size >= total;
    pageLabel.textContent = total ? `${page + 1} / ${Math.ceil(total / size)}` : '0 / 0';
    const index = page * size + selected;
    previous.disabled = pageLoading || selected < 0 || index === 0;
    next.disabled = pageLoading || selected < 0 || index + 1 >= total;
    position.textContent = selected < 0 ? '—' : `${index + 1} / ${total}`;
  }

  function clearPair() {
    pairRequest?.abort();
    for (const { image } of panels) { image.hidden = true; image.removeAttribute('src'); }
    release(pairUrls);
  }

  async function select(index, scroll = true) {
    if (disposed || !items[index]) return;
    clearPair();
    selected = index;
    const scene = items[index];
    title.textContent = scene.name;
    detail.textContent = [scene.collection, scene.date, (scene.roles ?? ['train']).map(r => labels[r]).join(', '),
      scene.runs.join(', ')].filter(Boolean).join(' · ');
    for (const [at, card] of [...gallery.children].entries()) card.setAttribute('aria-pressed', String(at === index));
    if (scroll) gallery.children[index]?.scrollIntoView({ block: 'nearest' });
    updateControls();
    resetScroll();
    progress.textContent = 'Загрузка снимков…';
    const controller = pairRequest = new AbortController();
    try {
      const images = await Promise.all(panels.map(panel => getImage(scene, panel.kind, controller.signal)));
      if (disposed || controller.signal.aborted) return;
      for (const [at, panel] of panels.entries()) {
        const url = URL.createObjectURL(images[at]);
        pairUrls.push(url);
        panel.image.src = url;
        panel.image.hidden = false;
      }
      progress.textContent = '';
    } catch (error) {
      if (!disposed && !controller.signal.aborted) progress.textContent = error.message;
    }
  }

  function renderGallery(signal) {
    const observer = thumbnails = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        const card = entry.target;
        const image = card.querySelector('img');
        const scene = items[Number(card.dataset.index)];
        if (!scene || signal.aborted) continue;
        void getImage(scene, 'thumbnail', signal).then(blob => {
          if (disposed || signal.aborted) return;
          const url = URL.createObjectURL(blob);
          galleryUrls.push(url);
          image.src = url;
        }).catch(() => {});
      }
    }, { root: gallery, rootMargin: '160px' });
    for (const [index, scene] of items.entries()) {
      const card = control('', () => select(index), scene.name);
      card.className = 'archive-card';
      card.dataset.index = String(index);
      const image = make('img');
      image.alt = '';
      const label = make('strong', scene.name);
      label.title = scene.name;
      const caption = make('small', (scene.roles ?? ['train']).map(r => labels[r]).join(', '));
      card.append(image, label, caption);
      gallery.append(card);
      observer.observe(card);
    }
  }

  async function loadPage(target, preferred = 0) {
    if (disposed || target < 0) return;
    pageRequest?.abort();
    thumbnails?.disconnect();
    clearPair();
    release(galleryUrls);
    gallery.replaceChildren(make('p', 'Загрузка…', 'muted'));
    items = [];
    selected = -1;
    title.textContent = 'Загрузка снимков…';
    detail.textContent = '';
    progress.textContent = '';
    pageLoading = true;
    updateControls();
    const controller = pageRequest = new AbortController();
    try {
      const params = new URLSearchParams({ ...filters, page: String(target) });
      const data = await request('/api/training-archive?' + params, 'GET', undefined, false, false, controller.signal);
      if (disposed || controller.signal.aborted) return;
      if (data.counts) {
        const c = data.counts;
        statistics.textContent = `Снимков ${c.scenes} · Обучение ${c.train} · Проверка ${c.validation} · Тест ${c.test}`;
        if (Number.isInteger(c.grids)) statistics.textContent += ` · Уникальных сеток ${c.grids} (${c.training_grids} в обучении)`;
      }
      if (data.collections) {
        collection.replaceChildren(new Option('Все наборы', ''), ...data.collections.map(name => new Option(name, name)));
        collection.value = filters.collection;
      }
      page = target;
      total = data.total;
      items = data.items;
      gallery.replaceChildren();
      gallery.scrollTop = 0;
      if (!items.length) {
        title.textContent = 'Снимки не найдены';
        gallery.append(make('p', 'Нет результатов.', 'muted'));
        return;
      }
      renderGallery(controller.signal);
      await select(Math.min(preferred, items.length - 1), preferred > 0);
    } catch (error) {
      if (!disposed && !controller.signal.aborted) {
        gallery.replaceChildren(make('p', error.message, 'error'));
        title.textContent = 'Не удалось открыть архив';
        throw error;
      }
    } finally {
      if (!disposed && pageRequest === controller) { pageLoading = false; updateControls(); }
    }
  }

  async function move(direction) {
    if (pageLoading || selected < 0) return;
    const index = selected + direction;
    if (items[index]) await select(index);
    else if (index < 0 && page > 0) await loadPage(page - 1, size - 1);
    else if (index >= items.length && (page + 1) * size < total) await loadPage(page + 1);
  }

  function applyFilters() {
    filters = { q: search.value, role: role.value, collection: collection.value };
    return loadPage(0);
  }
  form.onsubmit = event => { event.preventDefault(); act(applyFilters); };
  role.onchange = collection.onchange = () => act(applyFilters);
  const keydown = event => {
    if (event.altKey || event.ctrlKey || event.metaKey || ['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName)) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      act(() => move(event.key === 'ArrowLeft' ? -1 : 1));
    }
  };
  main.addEventListener('keydown', keydown);
  act(() => loadPage(0));
  return { dispose() {
    disposed = true;
    pageRequest?.abort();
    thumbnails?.disconnect();
    clearPair();
    release(galleryUrls);
    if (expanded.open) expanded.close();
    main.removeEventListener('keydown', keydown);
    main.classList.remove('archive-page');
  } };
}
