/* FluxPlay — controlador principal: estado, telas, listas, favoritos, guia, modais e navegação. */
(function () {
  'use strict';

  const M3U = window.FluxM3U;
  const EPG = window.FluxEPG;
  const Store = window.FluxStore;
  const GROUP_ALL = M3U.GROUP_ALL;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const AUTO_REFRESH_MS = 30 * 60 * 1000;
  const EPG_REFRESH_MS = 6 * 60 * 60 * 1000;
  const FETCH_TIMEOUT = 45000;
  const EPG_TIMEOUT = 60000;
  const PAGE_STEP = 48;
  const GUIDE_STEP = 30;
  const MAX_FILE_BYTES = 150 * 1024 * 1024;
  const VIEWS = ['live', 'movies', 'series', 'favorites', 'guide'];
  const PLACEHOLDERS = {
    live: 'Buscar canais ao vivo...',
    movies: 'Buscar filmes...',
    series: 'Buscar séries...',
    favorites: 'Buscar nos favoritos...',
    guide: 'Buscar canais no guia...'
  };
  const VIEW_TITLES = {
    live: 'Canais ao vivo',
    movies: 'Filmes',
    series: 'Séries',
    favorites: 'Favoritos',
    guide: 'Guia de TV'
  };

  /* ------------------------------------------------------------------ */
  /* Utilidades                                                          */
  /* ------------------------------------------------------------------ */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function icon(name, cls) {
    return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><use href="#i-' + name + '"></use></svg>';
  }

  const numFormatter = new Intl.NumberFormat('pt-BR');
  function fmtNum(n) { return numFormatter.format(Number(n) || 0); }
  function plural(n, one, many) { return fmtNum(n) + ' ' + (n === 1 ? one : many); }
  function norm(value) { return M3U.normalize(value == null ? '' : value).trim(); }
  function clamp(n, min, max) { return Math.min(max, Math.max(min, n)); }

  function typeLabel(type) {
    if (type === 'demo') return 'Demonstração';
    if (type === 'xtream') return 'Xtream Codes';
    if (type === 'file') return 'Arquivo local';
    return 'Link M3U';
  }

  function playlistSummary(lib) {
    const c = lib.counts;
    return plural(c.live, 'canal', 'canais') + ' · ' + plural(c.movies, 'filme', 'filmes') + ' · ' + plural(c.series, 'série', 'séries');
  }

  function playlistIcon(type) {
    if (type === 'demo') return 'sparkles';
    if (type === 'xtream') return 'server';
    if (type === 'file') return 'file';
    return 'link';
  }

  function todayStart(offset) {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + (offset || 0)).getTime();
  }

  /* ------------------------------------------------------------------ */
  /* Estado                                                              */
  /* ------------------------------------------------------------------ */

  const state = {
    playlists: [],
    activeId: null,
    library: null,
    favData: {},
    favorites: new Set(),
    view: 'live',
    group: GROUP_ALL,
    query: '',
    limits: { live: PAGE_STEP, movies: PAGE_STEP, series: PAGE_STEP, favLive: 24, favMovies: 24, favSeries: 24 },
    epg: null,
    epgStatus: 'none',
    epgError: '',
    epgFetchedAt: 0,
    epgSource: '',
    epgToken: 0,
    settings: Store.loadSettings(),
    guideDay: 0,
    guideFavOnly: false,
    guideLimit: GUIDE_STEP,
    currentPlaylist: null
  };

  const modalState = { open: false, lastFocus: null, hideTimer: null, kind: '', seriesId: '', season: null };
  let player = null;
  let searchTimer = null;
  let loaderTimer = null;
  let loaderVisible = false;
  let refreshSpinTimer = null;
  let lastGuideMinute = '';
  let modalHideToken = 0;
  let sentinelObserver = null;

  function activePlaylist() {
    for (let i = 0; i < state.playlists.length; i++) {
      if (state.playlists[i].id === state.activeId) return state.playlists[i];
    }
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* Loader, notificações e confirmação                                  */
  /* ------------------------------------------------------------------ */

  function setLoaderContent(title, text, sub) {
    const t = $('#loader-title'), x = $('#loader-text'), s = $('#loader-sub');
    if (title != null) t.textContent = title;
    if (text != null) { x.textContent = text; x.hidden = !text; }
    if (sub != null) { s.textContent = sub; s.hidden = !sub; }
  }

  function showLoader(title, text, sub) {
    const el = $('#loader');
    setLoaderContent(title || 'Carregando…', text || '', sub == null ? 'Listas grandes podem levar alguns segundos.' : sub);
    if (loaderTimer) { clearTimeout(loaderTimer); loaderTimer = null; }
    if (loaderVisible) { el.hidden = false; return; }
    loaderTimer = setTimeout(function () {
      loaderTimer = null;
      loaderVisible = true;
      el.hidden = false;
    }, 140);
  }

  function updateLoader(text, sub) {
    if (text != null) $('#loader-text').textContent = text;
    if (sub != null) $('#loader-sub').textContent = sub;
  }

  function hideLoader() {
    if (loaderTimer) { clearTimeout(loaderTimer); loaderTimer = null; }
    loaderVisible = false;
    $('#loader').hidden = true;
  }

  function toast(message, type) {
    const wrap = $('#toasts');
    if (!wrap) return;
    const kind = type || 'info';
    const el = document.createElement('div');
    el.className = 'toast ' + kind;
    el.innerHTML = icon(kind === 'success' ? 'check' : kind === 'error' ? 'alert' : 'info') + '<span>' + esc(message) + '</span>';
    wrap.appendChild(el);
    while (wrap.children.length > 4) wrap.removeChild(wrap.firstChild);
    setTimeout(function () {
      el.classList.add('out');
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 260);
    }, kind === 'error' ? 5600 : 3600);
  }

  function openConfirm(opts) {
    const o = opts || {};
    openModal(
      '<div class="confirm-modal">' +
        '<div class="confirm-icon">' + icon('trash') + '</div>' +
        '<h2>' + esc(o.title || 'Confirmar') + '</h2>' +
        '<p>' + esc(o.message || '') + '</p>' +
        '<div class="confirm-actions">' +
          '<button class="btn btn-ghost" type="button" data-action="close-modal" data-autofocus>' + esc(o.cancelLabel || 'Cancelar') + '</button>' +
          '<button class="btn ' + (o.danger === false ? 'btn-primary' : 'btn-danger') + '" type="button" data-action="confirm-yes">' + esc(o.confirmLabel || 'Confirmar') + '</button>' +
        '</div>' +
      '</div>',
      { label: o.title || 'Confirmar', size: 'small', kind: 'confirm', onConfirm: o.onConfirm }
    );
  }

  /* ------------------------------------------------------------------ */
  /* Cards e arte                                                        */
  /* ------------------------------------------------------------------ */

  function badgeHTML(kind) {
    if (kind === 'live') return '<span class="card-badge live">Ao vivo</span>';
    if (kind === 'movie') return '<span class="card-badge movie">Filme</span>';
    return '<span class="card-badge series">Série</span>';
  }

  function artHTML(item, opts) {
    const o = opts || {};
    const logo = item.logo || '';
    const mono = esc(M3U.monogram(item.name));
    const h = M3U.hue(item.name);
    let html = '<span class="card-art' + (logo ? ' has-logo' : '') + (o.className ? ' ' + o.className : '') + '" style="--h:' + h + '">';
    html += '<span class="art-watermark" aria-hidden="true">' + mono + '</span>';
    html += '<span class="art-fallback" aria-hidden="true">' + mono + '</span>';
    if (logo) {
      html += '<img class="card-logo" src="' + esc(logo) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-logo>';
    }
    if (o.badge) html += o.badge;
    if (o.play !== false) html += '<span class="card-play" aria-hidden="true">' + icon('play') + '</span>';
    html += '</span>';
    return html;
  }

  function favButtonHTML(id, name) {
    const active = state.favorites.has(id);
    return '<button class="fav-btn' + (active ? ' active' : '') + '" type="button" data-action="toggle-fav" data-id="' + esc(id) + '"' +
      ' data-fav-name="' + esc(name) + '" aria-pressed="' + (active ? 'true' : 'false') + '"' +
      ' aria-label="' + esc((active ? 'Remover ' : 'Adicionar ') + name + (active ? ' dos favoritos' : ' aos favoritos')) + '"' +
      ' title="' + (active ? 'Remover dos favoritos' : 'Adicionar aos favoritos') + '">' + icon('heart') + '</button>';
  }

  function logoMarkHTML(item, extraClass) {
    const logo = item.logo || '';
    const mono = esc(M3U.monogram(item.name));
    const h = M3U.hue(item.name);
    return '<span class="guide-logo' + (logo ? ' has-logo' : '') + (extraClass ? ' ' + extraClass : '') + '" style="--h:' + h + '">' +
      '<span class="gl-fallback" aria-hidden="true">' + mono + '</span>' +
      (logo ? '<img src="' + esc(logo) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-logo>' : '') +
      '</span>';
  }

  function nowLabel(item) {
    if (!state.epg || !item) return '';
    try {
      const pair = EPG.nowNext(state.epg, item);
      if (pair.current) return 'Agora: ' + pair.current.title;
      if (pair.next) return 'A seguir: ' + pair.next.title;
    } catch (_) { /* guia indisponível */ }
    return '';
  }

  function liveCardHTML(item) {
    const now = nowLabel(item);
    return '<div class="media-card-wrap">' +
      '<button class="media-card" type="button" data-action="play-live" data-id="' + esc(item.id) + '" aria-label="Assistir ' + esc(item.name) + ' ao vivo">' +
        artHTML(item, { badge: badgeHTML('live') }) +
        '<span class="card-body">' +
          '<span class="card-title">' + esc(item.name) + '</span>' +
          '<span class="card-meta">' + esc(item.group) + ' · Canal ' + esc(item.num) + '</span>' +
          '<span class="card-now" data-now-for="' + esc(item.id) + '"' + (now ? '' : ' hidden') + '>' + esc(now) + '</span>' +
        '</span>' +
      '</button>' +
      favButtonHTML(item.id, item.name) +
    '</div>';
  }

  function movieCardHTML(item) {
    return '<div class="media-card-wrap">' +
      '<button class="media-card" type="button" data-action="play-movie" data-id="' + esc(item.id) + '" aria-label="Assistir ao filme ' + esc(item.name) + '">' +
        artHTML(item, { badge: badgeHTML('movie') }) +
        '<span class="card-body">' +
          '<span class="card-title">' + esc(item.name) + '</span>' +
          '<span class="card-meta">' + esc(item.group) + '</span>' +
        '</span>' +
      '</button>' +
      favButtonHTML(item.id, item.name) +
    '</div>';
  }

  function seriesCardHTML(show) {
    const meta = plural(show.seasonCount, 'temporada', 'temporadas') + ' · ' + plural(show.count, 'episódio', 'episódios');
    return '<div class="media-card-wrap">' +
      '<button class="media-card" type="button" data-action="open-series" data-id="' + esc(show.id) + '" aria-label="Abrir a série ' + esc(show.name) + '">' +
        artHTML(show, { badge: badgeHTML('series') }) +
        '<span class="card-body">' +
          '<span class="card-title">' + esc(show.name) + '</span>' +
          '<span class="card-meta">' + esc(meta) + '</span>' +
        '</span>' +
      '</button>' +
      favButtonHTML(show.id, show.name) +
    '</div>';
  }

  function gridHTML(cards, kind) {
    return '<div class="media-grid ' + (kind === 'poster' ? 'poster-grid' : 'live-grid') + '">' + cards.join('') + '</div>';
  }

  function emptyStateHTML(opts) {
    const o = opts || {};
    let html = '<div class="empty-state">';
    html += '<div class="empty-icon">' + icon(o.icon || 'search') + '</div>';
    html += '<h3>' + esc(o.title || 'Nada encontrado') + '</h3>';
    html += '<p>' + (o.html || esc(o.text || '')) + '</p>';
    if (o.actions && o.actions.length) {
      html += '<div class="empty-actions">';
      o.actions.forEach(function (a) {
        html += '<button class="btn ' + (a.primary ? 'btn-primary' : 'btn-ghost') + '" type="button" data-action="' + esc(a.action) + '"' +
          (a.target ? ' data-target="' + esc(a.target) + '"' : '') + '>' + (a.icon ? icon(a.icon) : '') + esc(a.label) + '</button>';
      });
      html += '</div>';
    }
    html += '</div>';
    return html;
  }

  /* ------------------------------------------------------------------ */
  /* Favoritos e filtros                                                 */
  /* ------------------------------------------------------------------ */

  function persistFavorites() {
    if (!state.activeId) return;
    state.favData[state.activeId] = Array.from(state.favorites);
    Store.saveFavorites(state.favData);
  }

  function favoriteCount() {
    if (!state.library) return 0;
    let n = 0;
    state.favorites.forEach(function (id) { if (state.library.validIds.has(id)) n++; });
    return n;
  }

  function cleanFavorites() {
    if (!state.library) { state.favorites = new Set(); return; }
    const valid = state.library.validIds;
    let changed = false;
    state.favorites.forEach(function (id) {
      if (!valid.has(id)) { state.favorites.delete(id); changed = true; }
    });
    if (changed) persistFavorites();
  }

  function matchesQuery(item, q) {
    return !q || (item && typeof item.search === 'string' && item.search.indexOf(q) !== -1);
  }

  function queryNorm() { return norm(state.query); }

  function getLiveList() {
    if (!state.library) return [];
    const q = queryNorm(), g = state.group;
    return state.library.live.filter(function (it) {
      return (g === GROUP_ALL || it.group === g) && matchesQuery(it, q);
    });
  }

  function getMovieList() {
    if (!state.library) return [];
    const q = queryNorm(), g = state.group;
    return state.library.movies.filter(function (it) {
      return (g === GROUP_ALL || it.group === g) && matchesQuery(it, q);
    });
  }

  function getSeriesList() {
    if (!state.library) return [];
    const q = queryNorm(), g = state.group;
    return state.library.series.filter(function (it) {
      return (g === GROUP_ALL || it.group === g) && matchesQuery(it, q);
    });
  }

  function getFavoriteGroups() {
    const out = { live: [], movies: [], series: [] };
    if (!state.library) return out;
    const q = queryNorm();
    out.live = state.library.live.filter(function (it) { return state.favorites.has(it.id) && matchesQuery(it, q); });
    out.movies = state.library.movies.filter(function (it) { return state.favorites.has(it.id) && matchesQuery(it, q); });
    out.series = state.library.series.filter(function (it) { return state.favorites.has(it.id) && matchesQuery(it, q); });
    return out;
  }

  function groupStillValid() {
    if (!state.library || state.group === GROUP_ALL) return;
    if (state.view !== 'live' && state.view !== 'movies' && state.view !== 'series') return;
    if (state.library.groups[state.view].indexOf(state.group) === -1) state.group = GROUP_ALL;
  }

  function groupCounts(kind) {
    const counts = Object.create(null);
    if (!state.library) return counts;
    const list = kind === 'live' ? state.library.live : kind === 'movies' ? state.library.movies : state.library.series;
    for (let i = 0; i < list.length; i++) {
      const g = list[i].group || '';
      counts[g] = (counts[g] || 0) + 1;
    }
    return counts;
  }

  /* ------------------------------------------------------------------ */
  /* Estrutura: cabeçalho, navegação e conteúdo                          */
  /* ------------------------------------------------------------------ */

  function pageHeadHTML(opts) {
    return '<div class="page-head"><div>' +
      '<span class="eyebrow">' + icon(opts.iconName) + esc(opts.eyebrow) + '</span>' +
      '<h1>' + esc(opts.title) + '</h1>' +
      (opts.sub ? '<p class="page-sub">' + opts.sub + '</p>' : '') +
      '</div>' +
      (opts.actions ? '<div class="page-actions">' + opts.actions + '</div>' : '') +
      '</div>';
  }

  function renderChrome() {
    const pl = activePlaylist();
    const lib = state.library;
    if (!pl || !lib) return;
    const favCount = favoriteCount();
    const setCount = function (key, value) {
      $$('[data-count="' + key + '"]').forEach(function (el) { el.textContent = fmtNum(value); });
    };
    setCount('live', lib.counts.live);
    setCount('movies', lib.counts.movies);
    setCount('series', lib.counts.series);
    setCount('favorites', favCount);
    $$('.nav-item[data-view], .bnav-item[data-view]').forEach(function (btn) {
      const active = btn.getAttribute('data-view') === state.view;
      btn.classList.toggle('active', active);
      if (active) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
    });
    const spName = $('#side-playlist-name'), spMeta = $('#side-playlist-meta'), topName = $('#top-playlist-name');
    if (spName) spName.textContent = pl.name;
    if (spMeta) spMeta.textContent = playlistSummary(lib);
    if (topName) topName.textContent = pl.name;
    const search = $('#search-input');
    if (search) {
      search.placeholder = PLACEHOLDERS[state.view] || 'Buscar...';
      if (search.value !== state.query) {
        // Mantém o campo sincronizado quando a busca é limpa por código.
        if (document.activeElement !== search) search.value = state.query;
      }
    }
    const clearBtn = $('#search-clear');
    if (clearBtn) clearBtn.hidden = !state.query;
    document.title = VIEW_TITLES[state.view] + ' · ' + pl.name + ' — FluxPlay';
  }

  function renderView() {
    if (!state.library) return;
    groupStillValid();
    if (sentinelObserver) { sentinelObserver.disconnect(); sentinelObserver = null; }
    renderChrome();
    const header = $('#view-header'), body = $('#view-body');
    if (!header || !body) return;
    if (state.view === 'guide') {
      header.innerHTML = guideHeaderHTML();
      body.innerHTML = guideBodyHTML();
    } else if (state.view === 'favorites') {
      header.innerHTML = favoritesHeaderHTML();
      body.innerHTML = favoritesBodyHTML();
    } else {
      header.innerHTML = browseHeaderHTML(state.view);
      body.innerHTML = browseBodyHTML(state.view);
    }
    afterViewRender();
  }

  function scrollPageTop() {
    try { window.scrollTo({ top: 0, behavior: 'auto' }); } catch (_) { window.scrollTo(0, 0); }
  }

  function setView(view) {
    if (VIEWS.indexOf(view) === -1 || !state.library) return;
    const changed = state.view !== view;
    state.view = view;
    if (changed) {
      state.group = GROUP_ALL;
      state.query = '';
      const search = $('#search-input');
      if (search) search.value = '';
      if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
    }
    if (view === 'favorites') { state.limits.favLive = 24; state.limits.favMovies = 24; state.limits.favSeries = 24; }
    if (view === 'guide') state.guideLimit = GUIDE_STEP;
    renderView();
    if (changed) scrollPageTop();
    if (view === 'guide' && state.epgStatus === 'none' && !state.epg && !epgRequested()) {
      loadEpg(false);
    }
  }

  function renderBrowseHeaderSub(kind) {
    const lib = state.library, pl = activePlaylist(), c = lib.counts;
    const plName = '<strong>' + esc(pl.name) + '</strong>';
    if (kind === 'live') {
      return '<strong>' + plural(c.live, 'canal', 'canais') + '</strong> em ' + plural(lib.groups.live.length, 'categoria', 'categorias') +
        ' · lista ' + plName;
    }
    if (kind === 'movies') {
      return '<strong>' + plural(c.movies, 'filme', 'filmes') + '</strong> em ' + plural(lib.groups.movies.length, 'categoria', 'categorias') +
        ' · lista ' + plName;
    }
    return '<strong>' + plural(c.series, 'série', 'séries') + '</strong> com ' + plural(c.episodes, 'episódio', 'episódios') +
      ' em ' + plural(lib.groups.series.length, 'categoria', 'categorias') + ' · lista ' + plName;
  }

  function browseHeaderHTML(kind) {
    const meta = {
      live: { iconName: 'tv', eyebrow: 'Ao vivo' },
      movies: { iconName: 'film', eyebrow: 'Catálogo de filmes' },
      series: { iconName: 'layers', eyebrow: 'Catálogo de séries' }
    }[kind];
    let actions = '';
    if (kind === 'live') {
      actions += '<button class="btn btn-ghost btn-sm" type="button" data-action="go-view" data-target="guide">' + icon('calendar') + ' Guia de TV</button>';
    }
    actions += '<button class="btn btn-ghost btn-sm" type="button" data-action="refresh-list">' + icon('refresh') + ' Atualizar lista</button>';
    return pageHeadHTML({
      iconName: meta.iconName,
      eyebrow: meta.eyebrow,
      title: VIEW_TITLES[kind],
      sub: renderBrowseHeaderSub(kind),
      actions: actions
    });
  }

  function railHTML(kind, groups, total) {
    const counts = groupCounts(kind);
    let html = '<aside class="category-rail" aria-label="Categorias"><div class="rail-title">Categorias</div>';
    html += '<button class="cat-btn' + (state.group === GROUP_ALL ? ' active' : '') + '" type="button" data-action="set-group" data-group="' + GROUP_ALL + '" aria-pressed="' + (state.group === GROUP_ALL) + '">' +
      '<span class="cat-name">Todos</span><em>' + fmtNum(total) + '</em></button>';
    groups.forEach(function (g) {
      const active = state.group === g;
      html += '<button class="cat-btn' + (active ? ' active' : '') + '" type="button" data-action="set-group" data-group="' + esc(g) + '" title="' + esc(g) + '" aria-pressed="' + active + '">' +
        '<span class="cat-name">' + esc(g) + '</span><em>' + fmtNum(counts[g] || 0) + '</em></button>';
    });
    return html + '</aside>';
  }

  function resultsBarHTML(shownCount, filtered, total, nouns, limit) {
    const q = state.query.trim();
    let left = '<span><strong>' + plural(filtered, nouns[0], nouns[1]) + '</strong>';
    if (filtered !== total) left += ' de ' + fmtNum(total);
    if (q) {
      left += ' para <span class="query-chip">' + icon('search') + esc(q) + '</span>';
    } else if (state.group !== GROUP_ALL) {
      left += ' em <strong>' + esc(state.group) + '</strong>';
    }
    left += '</span>';
    let right = '';
    if (filtered > limit) {
      right = '<span>Exibindo os primeiros <strong>' + fmtNum(limit) + '</strong></span>';
    }
    return '<div class="results-bar">' + left + right + '</div>';
  }

  function loadMoreHTML(shown, total, key, nounPlural) {
    if (shown >= total) return '';
    return '<div class="load-more-wrap">' +
      '<span class="remaining">' + fmtNum(shown) + ' de ' + fmtNum(total) + ' ' + esc(nounPlural) + '</span>' +
      '<button class="btn btn-ghost" type="button" data-action="load-more" data-key="' + esc(key) + '">' + icon('chevron-down') + ' Carregar mais</button>' +
      '<div id="load-sentinel" aria-hidden="true"></div>' +
      '</div>';
  }

  function emptyLibraryHTML(kind) {
    if (kind === 'live') {
      return emptyStateHTML({
        icon: 'tv',
        title: 'Nenhum canal ao vivo nesta lista',
        text: 'A lista foi carregada, mas não encontramos canais ao vivo. Confira se o arquivo está completo ou adicione outra lista.',
        actions: [
          { label: 'Adicionar outra lista', action: 'open-add', icon: 'plus', primary: true },
          { label: 'Gerenciar listas', action: 'open-playlists', icon: 'list' }
        ]
      });
    }
    if (kind === 'movies') {
      return emptyStateHTML({
        icon: 'film',
        title: 'Nenhum filme nesta lista',
        text: 'Os filmes são identificados por categorias como "Filmes" ou "Movies" e por endereços terminados em .mp4, .mkv e similares.',
        actions: [
          { label: 'Ver canais ao vivo', action: 'go-view', target: 'live', icon: 'tv', primary: true },
          { label: 'Adicionar outra lista', action: 'open-add', icon: 'plus' }
        ]
      });
    }
    return emptyStateHTML({
      icon: 'layers',
      title: 'Nenhuma série nesta lista',
      text: 'As séries são reconhecidas por categorias como "Séries" e por nomes com padrão S01E01, 1x01 ou "Temporada 1 Episódio 1".',
      actions: [
        { label: 'Ver canais ao vivo', action: 'go-view', target: 'live', icon: 'tv', primary: true },
        { label: 'Adicionar outra lista', action: 'open-add', icon: 'plus' }
      ]
    });
  }

  function noResultsHTML(kind) {
    const titles = {
      live: ['Nenhum canal encontrado', 'canal', 'canais'],
      movies: ['Nenhum filme encontrado', 'filme', 'filmes'],
      series: ['Nenhuma série encontrada', 'série', 'séries']
    }[kind];
    return emptyStateHTML({
      icon: 'search',
      title: titles[0],
      text: 'Tente outro termo de busca ou escolha outra categoria para explorar a lista.',
      actions: [
        { label: 'Limpar filtros', action: 'clear-filters', icon: 'x', primary: true }
      ]
    });
  }

  function browseBodyHTML(kind) {
    const lib = state.library;
    const all = kind === 'live' ? lib.live : kind === 'movies' ? lib.movies : lib.series;
    const groups = lib.groups[kind];
    if (!all.length) return emptyLibraryHTML(kind);

    const filtered = kind === 'live' ? getLiveList() : kind === 'movies' ? getMovieList() : getSeriesList();
    const nouns = kind === 'live' ? ['canal', 'canais'] : kind === 'movies' ? ['filme', 'filmes'] : ['série', 'séries'];
    const q = state.query.trim();
    const showRail = !q && groups.length > 1;
    const limit = Math.min(state.limits[kind], filtered.length);

    let html = '<div class="browse-layout' + (showRail ? '' : ' no-rail') + '">';
    if (showRail) html += railHTML(kind, groups, all.length);
    html += '<div class="browse-main">';
    html += resultsBarHTML(Math.min(limit, filtered.length), filtered.length, all.length, nouns, limit);
    if (!filtered.length) {
      html += noResultsHTML(kind);
    } else {
      let cards;
      if (kind === 'live') cards = filtered.slice(0, limit).map(liveCardHTML);
      else if (kind === 'movies') cards = filtered.slice(0, limit).map(movieCardHTML);
      else cards = filtered.slice(0, limit).map(seriesCardHTML);
      html += gridHTML(cards, kind === 'live' ? 'live' : 'poster');
      html += loadMoreHTML(limit, filtered.length, kind, nouns[1]);
    }
    html += '</div></div>';
    return html;
  }

  /* ------------------------------------------------------------------ */
  /* Favoritos                                                           */
  /* ------------------------------------------------------------------ */

  function favoritesHeaderHTML() {
    const total = favoriteCount();
    let sub = 'Salve canais, filmes e séries no coração para encontrá-los rapidamente aqui.';
    if (total) {
      sub = '<strong>' + plural(total, 'item salvo', 'itens salvos') + '</strong> · use a busca para filtrar seus favoritos.';
    }
    return pageHeadHTML({
      iconName: 'heart',
      eyebrow: 'Sua seleção',
      title: 'Favoritos',
      sub: sub,
      actions: '<button class="btn btn-ghost btn-sm" type="button" data-action="go-view" data-target="live">' + icon('tv') + ' Explorar canais</button>'
    });
  }

  function favSectionHTML(title, items, kind, limitKey, nouns) {
    if (!items.length) return '';
    const limit = Math.min(state.limits[limitKey], items.length);
    let cards;
    if (kind === 'live') cards = items.slice(0, limit).map(liveCardHTML);
    else if (kind === 'movies') cards = items.slice(0, limit).map(movieCardHTML);
    else cards = items.slice(0, limit).map(seriesCardHTML);
    return '<section class="fav-section">' +
      '<div class="fav-section-head"><h2>' + esc(title) + '</h2><span class="count-pill">' + fmtNum(items.length) + '</span></div>' +
      gridHTML(cards, kind === 'live' ? 'live' : 'poster') +
      loadMoreHTML(limit, items.length, limitKey, nouns[1]) +
      '</section>';
  }

  function favoritesBodyHTML() {
    if (!favoriteCount()) {
      return emptyStateHTML({
        icon: 'heart',
        title: 'Nenhum favorito ainda',
        text: 'Toque no coração de canais, filmes e séries para montar sua seleção pessoal. Os favoritos ficam salvos neste dispositivo, separados por lista.',
        actions: [
          { label: 'Explorar canais', action: 'go-view', target: 'live', icon: 'tv', primary: true },
          { label: 'Ver filmes', action: 'go-view', target: 'movies', icon: 'film' },
          { label: 'Ver séries', action: 'go-view', target: 'series', icon: 'layers' }
        ]
      });
    }
    const groups = getFavoriteGroups();
    if (!groups.live.length && !groups.movies.length && !groups.series.length) {
      return emptyStateHTML({
        icon: 'search',
        title: 'Nenhum favorito encontrado',
        text: 'Nenhum item da sua seleção corresponde à busca atual.',
        actions: [{ label: 'Limpar busca', action: 'clear-filters', icon: 'x', primary: true }]
      });
    }
    let html = '';
    html += favSectionHTML('Canais', groups.live, 'live', 'favLive', ['canal', 'canais']);
    html += favSectionHTML('Filmes', groups.movies, 'movies', 'favMovies', ['filme', 'filmes']);
    html += favSectionHTML('Séries', groups.series, 'series', 'favSeries', ['série', 'séries']);
    return html;
  }

  /* ------------------------------------------------------------------ */
  /* Ações de visualização                                               */
  /* ------------------------------------------------------------------ */

  function loadMore(key, auto) {
    const step = key === 'favLive' || key === 'favMovies' || key === 'favSeries' ? 24 : PAGE_STEP;
    if (state.limits[key] == null) return;
    state.limits[key] += step;
    renderView();
    if (!auto) {
      requestAnimationFrame(function () {
        const btn = $('[data-action="load-more"][data-key="' + key + '"]');
        if (btn) btn.focus({ preventScroll: true });
      });
    }
  }

  function setGroup(group) {
    if (state.view !== 'live' && state.view !== 'movies' && state.view !== 'series') return;
    state.group = group || GROUP_ALL;
    state.limits[state.view] = PAGE_STEP;
    renderView();
  }

  function clearFilters() {
    state.query = '';
    state.group = GROUP_ALL;
    const search = $('#search-input');
    if (search) search.value = '';
    state.limits.live = PAGE_STEP;
    state.limits.movies = PAGE_STEP;
    state.limits.series = PAGE_STEP;
    state.limits.favLive = 24;
    state.limits.favMovies = 24;
    state.limits.favSeries = 24;
    renderView();
  }

  function toggleFavorite(id) {
    if (!state.library || !state.library.validIds.has(id)) return;
    const adding = !state.favorites.has(id);
    if (adding) state.favorites.add(id); else state.favorites.delete(id);
    persistFavorites();
    refreshFavUI(id);
    if (state.view === 'favorites') {
      renderView();
    } else {
      const count = favoriteCount();
      $$('[data-count="favorites"]').forEach(function (el) { el.textContent = fmtNum(count); });
    }
  }

  function refreshFavUI(id) {
    const active = state.favorites.has(id);
    $$('[data-action="toggle-fav"]').forEach(function (btn) {
      if (btn.getAttribute('data-id') !== id) return;
      const name = btn.getAttribute('data-fav-name') || 'item';
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.setAttribute('title', active ? 'Remover dos favoritos' : 'Adicionar aos favoritos');
      btn.setAttribute('aria-label', (active ? 'Remover ' : 'Adicionar ') + name + (active ? ' dos favoritos' : ' aos favoritos'));
    });
  }

  function afterViewRender() {
    if (state.view === 'guide') {
      afterGuideRender();
      return;
    }
    const sentinel = $('#load-sentinel');
    if (!sentinel || !('IntersectionObserver' in window)) return;
    let fired = false;
    sentinelObserver = new IntersectionObserver(function (entries) {
      if (fired) return;
      for (let i = 0; i < entries.length; i++) {
        if (!entries[i].isIntersecting) continue;
        const ae = document.activeElement;
        if (ae && ae.closest && ae.closest('#view-body')) return;
        if (modalState.open || (player && player.isOpen())) return;
        fired = true;
        if (sentinelObserver) { sentinelObserver.disconnect(); sentinelObserver = null; }
        const btn = sentinel.parentNode && sentinel.parentNode.querySelector('[data-action="load-more"]');
        if (btn) btn.click();
        return;
      }
    }, { rootMargin: '320px 0px' });
    sentinelObserver.observe(sentinel);
  }

  /* ------------------------------------------------------------------ */
  /* Guia de programação (EPG)                                           */
  /* ------------------------------------------------------------------ */

  let epgLoading = false;
  let lastGuideNowKey = '';

  function epgRequested() { return epgLoading; }

  function effectiveEpgUrl(pl, lib) {
    pl = pl || activePlaylist();
    lib = lib || state.library;
    if (!pl) return '';
    if (pl.type === 'demo') return 'demo';
    if (pl.epgUrl) return pl.epgUrl;
    if (pl.type === 'xtream' && pl.server && pl.username != null) {
      return M3U.xtreamUrls(pl.server, pl.username, pl.password).epg;
    }
    if (lib && lib.header && lib.header.epgUrls && lib.header.epgUrls.length) return lib.header.epgUrls[0];
    return '';
  }

  function epgAutoUrl(pl, lib) {
    pl = pl || activePlaylist();
    lib = lib || state.library;
    if (!pl) return '';
    if (pl.type === 'xtream' && pl.server && pl.username != null) {
      return M3U.xtreamUrls(pl.server, pl.username, pl.password).epg;
    }
    if (lib && lib.header && lib.header.epgUrls && lib.header.epgUrls.length) return lib.header.epgUrls[0];
    return '';
  }

  async function loadEpg(force) {
    const pl = activePlaylist();
    const lib = state.library;
    if (!pl || !lib) return;
    const token = ++state.epgToken;
    epgLoading = true;
    const url = effectiveEpgUrl(pl, lib);

    if (!url) {
      epgLoading = false;
      state.epg = null;
      state.epgStatus = 'none';
      state.epgError = '';
      state.epgFetchedAt = 0;
      state.epgSource = '';
      if (state.view === 'guide') renderView();
      return;
    }

    if (pl.type === 'demo') {
      state.epg = EPG.buildDemo(lib);
      state.epgStatus = 'ready';
      state.epgError = '';
      state.epgFetchedAt = Date.now();
      state.epgSource = 'demo';
      epgLoading = false;
      lastGuideNowKey = '';
      if (state.view === 'guide') renderView(); else refreshNowLabels();
      if (force) toast('Guia de demonstração atualizado.', 'success');
      return;
    }

    state.epgStatus = 'loading';
    state.epgError = '';
    state.epg = null;
    state.epgFetchedAt = 0;
    state.epgSource = url;
    lastGuideNowKey = '';
    if (state.view === 'guide') renderView();

    const cacheKey = 'epg:' + pl.id;
    let cached = null;
    try { cached = await Store.cacheGet(cacheKey); } catch (_) { cached = null; }
    if (token !== state.epgToken) return;

    let haveCache = false;
    let fetchedAt = 0;
    if (cached && typeof cached.data === 'string' && cached.url === url) {
      try {
        const parsed = EPG.parse(cached.data);
        if (token !== state.epgToken) return;
        state.epg = parsed;
        state.epgStatus = 'ready';
        state.epgFetchedAt = cached.fetchedAt || 0;
        fetchedAt = cached.fetchedAt || 0;
        haveCache = true;
        if (state.view === 'guide') renderView(); else refreshNowLabels();
      } catch (_) {
        haveCache = false;
      }
    }

    const stale = !haveCache || force || (Date.now() - fetchedAt > EPG_REFRESH_MS);
    if (haveCache && !stale) { epgLoading = false; return; }

    try {
      const res = await fetchEpgText(url);
      if (token !== state.epgToken) return;
      const parsed = EPG.parse(res.text);
      state.epg = parsed;
      state.epgStatus = 'ready';
      state.epgError = '';
      state.epgFetchedAt = res.fetchedAt;
      state.epgSource = url;
      lastGuideNowKey = '';
      Store.cacheSet(cacheKey, { data: res.text, fetchedAt: res.fetchedAt, url: url });
      epgLoading = false;
      if (state.view === 'guide') renderView(); else refreshNowLabels();
      if (force) toast('Guia de programação atualizado.', 'success');
    } catch (err) {
      if (token !== state.epgToken) return;
      epgLoading = false;
      if (haveCache) {
        toast('Não foi possível atualizar o guia agora. Exibindo a versão salva no cache.', 'info');
        if (state.view === 'guide') renderView();
      } else {
        state.epgStatus = 'error';
        state.epgError = (err && err.message) ? err.message : 'Falha ao carregar o guia de programação.';
        if (state.view === 'guide') renderView();
      }
    }
  }

  function refreshNowLabels() {
    if (!state.library) return;
    $$('[data-now-for]').forEach(function (el) {
      const id = el.getAttribute('data-now-for');
      const item = findLiveById(id);
      const label = item ? nowLabel(item) : '';
      if (el.textContent !== label) el.textContent = label;
      el.hidden = !label;
    });
  }

  function findLiveById(id) {
    if (!state.library) return null;
    const list = state.library.live;
    for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function cap(str) {
    const s = String(str || '');
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  }

  function formatLongDate(ts) {
    try {
      return new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(ts));
    } catch (_) { return EPG.formatDay(ts); }
  }

  function formatDateTime(ts) {
    return EPG.formatDay(ts) + ' às ' + EPG.formatTime(ts);
  }

  function guideDayInfo(offset) {
    const ts = todayStart(offset);
    let top;
    if (offset === 0) top = 'Hoje';
    else if (offset === 1) top = 'Amanhã';
    else top = cap(EPG.weekdayShort(ts));
    return { offset: offset, ts: ts, top: top, bottom: EPG.formatDay(ts) };
  }

  function guideChannels() {
    if (!state.library) return [];
    const q = queryNorm();
    return state.library.live.filter(function (ch) {
      if (state.guideFavOnly && !state.favorites.has(ch.id)) return false;
      return matchesQuery(ch, q);
    });
  }

  function guideHeaderHTML() {
    const day = guideDayInfo(state.guideDay);
    let sub = 'Programação da sua lista via XMLTV (EPG) — ' + esc(cap(formatLongDate(day.ts))) + '.';
    if (state.epgStatus === 'ready' && state.epg) {
      const total = guideChannels().length;
      sub = '<strong>' + esc(cap(formatLongDate(day.ts))) + '</strong> · ' + plural(total, 'canal listado', 'canais listados') + ' no guia.';
    }
    const actions = '<button class="btn btn-ghost btn-sm" type="button" data-action="reload-epg">' + icon('refresh') + ' Atualizar guia</button>' +
      '<button class="btn btn-ghost btn-sm" type="button" data-action="open-settings">' + icon('settings') + ' Configurar guia</button>';
    return pageHeadHTML({
      iconName: 'calendar',
      eyebrow: 'Programação',
      title: 'Guia de TV',
      sub: sub,
      actions: actions
    });
  }

  function guideToolbarHTML() {
    let html = '<div class="guide-toolbar"><div class="day-tabs" role="tablist" aria-label="Escolher o dia">';
    for (let i = 0; i < 7; i++) {
      const d = guideDayInfo(i);
      const active = i === state.guideDay;
      html += '<button class="day-tab' + (active ? ' active' : '') + '" type="button" role="tab" aria-selected="' + active + '" data-action="set-guide-day" data-day="' + i + '">' +
        '<small>' + esc(d.top) + '</small><strong>' + esc(d.bottom) + '</strong></button>';
    }
    html += '</div><div class="guide-tools">' +
      '<button class="toggle-chip" type="button" data-action="toggle-guide-fav" aria-pressed="' + (state.guideFavOnly ? 'true' : 'false') + '" title="Mostrar apenas os canais favoritos">' +
        icon('heart') + ' Só favoritos</button>' +
      '</div></div>';
    return html;
  }

  function guideSkeletonHTML() {
    let rows = '';
    for (let i = 0; i < 6; i++) rows += '<div class="skel-row"><span class="skel-a"></span><span class="skel-b"></span></div>';
    return '<div class="guide-toolbar"><div class="day-tabs">' +
      '<div class="day-tab active"><small>Hoje</small><strong>' + esc(EPG.formatDay(Date.now())) + '</strong></div>' +
      '<div class="day-tab"><small>Amanhã</small><strong>' + esc(EPG.formatDay(todayStart(1))) + '</strong></div>' +
      '</div></div>' +
      '<div class="guide-loading" aria-hidden="true">' + rows + '</div>' +
      '<div class="guide-loading-note"><span class="mini-spinner"></span> Carregando o guia de programação…</div>';
  }

  function guideRowHTML(ch, day) {
    const now = Date.now();
    const progs = EPG.programmesForDay(state.epg, ch, day.ts, day.ts + DAY_MS);
    let html = '<div class="guide-row">';
    html += '<button class="guide-channel" type="button" data-action="play-live" data-id="' + esc(ch.id) + '" data-queue="all" title="Assistir ' + esc(ch.name) + ' agora">' +
      logoMarkHTML(ch) +
      '<span class="guide-ch-text"><strong>' + esc(ch.name) + '</strong><small>' + esc(ch.group) + ' · Canal ' + esc(ch.num) + '</small></span>' +
      '</button>';
    html += '<div class="guide-programs" data-channel-id="' + esc(ch.id) + '">';
    if (!progs.length) {
      html += '<div class="guide-empty">Sem programação para este dia.</div>';
    } else {
      progs.forEach(function (p) {
        const isNow = now >= p.start && now < p.stop;
        const isPast = p.stop <= now;
        const cls = 'program' + (isNow ? ' now' : '') + (isPast ? ' past' : '');
        const titleAttr = p.title + ' · ' + EPG.formatTime(p.start) + '–' + EPG.formatTime(p.stop) + (p.desc ? ' — ' + p.desc : '');
        html += '<button class="' + cls + '" type="button" data-action="open-program" data-id="' + esc(ch.id) + '" data-start="' + p.start + '" title="' + esc(titleAttr) + '">' +
          '<span class="program-time">' + EPG.formatTime(p.start) + ' – ' + EPG.formatTime(p.stop) + '</span>' +
          '<span class="program-title">' + esc(p.title) + '</span>';
        if (isNow) {
          const pct = clamp(((now - p.start) / Math.max(1, p.stop - p.start)) * 100, 0, 100);
          html += '<span class="program-progress"><b style="width:' + pct.toFixed(1) + '%"></b></span>';
        }
        html += '</button>';
      });
    }
    html += '</div></div>';
    return html;
  }

  function guideBodyHTML() {
    if (!state.library) return '';
    if (state.epgStatus === 'loading') return guideSkeletonHTML();
    if (state.epgStatus === 'none') {
      return emptyStateHTML({
        icon: 'calendar',
        title: 'Guia de programação indisponível',
        text: 'Sua lista não trouxe um endereço de guia (EPG). Você pode informar um link XMLTV ou os dados de uma lista Xtream nas configurações.',
        actions: [
          { label: 'Configurar guia', action: 'open-settings', icon: 'settings', primary: true },
          { label: 'Voltar aos canais', action: 'go-view', target: 'live', icon: 'tv' }
        ]
      });
    }
    if (state.epgStatus === 'error') {
      return emptyStateHTML({
        icon: 'alert',
        title: 'Não foi possível carregar o guia',
        html: '<strong>' + esc(state.epgError || 'Falha ao carregar o guia de programação.') + '</strong><br>Confira se o endereço do guia está correto e se o servidor permite acesso pelo navegador (CORS).',
        actions: [
          { label: 'Tentar novamente', action: 'reload-epg', icon: 'refresh', primary: true },
          { label: 'Configurar guia', action: 'open-settings', icon: 'settings' }
        ]
      });
    }
    if (!state.epg) return emptyStateHTML({ icon: 'calendar', title: 'Guia de programação indisponível', text: 'Nenhum dado de programação foi carregado.' });

    const day = guideDayInfo(state.guideDay);
    let html = guideToolbarHTML();

    if (!state.library.live.length) {
      return html + emptyStateHTML({
        icon: 'tv',
        title: 'Nenhum canal ao vivo para exibir no guia',
        text: 'Adicione uma lista com canais ao vivo para usar o guia de programação.',
        actions: [{ label: 'Adicionar lista', action: 'open-add', icon: 'plus', primary: true }]
      });
    }
    if (!state.epg.count) {
      return html + emptyStateHTML({
        icon: 'calendar',
        title: 'O guia não possui programas',
        text: 'O arquivo XMLTV foi carregado, mas não contém programas. Verifique se o guia é compatível com a sua lista ou tente outro endereço.',
        actions: [
          { label: 'Tentar novamente', action: 'reload-epg', icon: 'refresh', primary: true },
          { label: 'Configurar guia', action: 'open-settings', icon: 'settings' }
        ]
      });
    }

    const channels = guideChannels();
    const matched = channels.filter(function (ch) { return EPG.programmesFor(state.epg, ch).length > 0; }).length;

    if (!channels.length) {
      let empty;
      if (queryNorm()) {
        empty = emptyStateHTML({
          icon: 'search',
          title: 'Nenhum canal encontrado no guia',
          text: 'Nenhum canal corresponde à busca atual.',
          actions: [{ label: 'Limpar busca', action: 'clear-filters', icon: 'x', primary: true }]
        });
      } else {
        empty = emptyStateHTML({
          icon: 'heart',
          title: 'Nenhum favorito no guia',
          text: 'Você ativou o filtro "Só favoritos", mas ainda não há canais favoritos nesta lista.',
          actions: [
            { label: 'Mostrar todos os canais', action: 'toggle-guide-fav', icon: 'tv', primary: true },
            { label: 'Explorar canais', action: 'go-view', target: 'live', icon: 'list' }
          ]
        });
      }
      return html + empty;
    }

    if (!matched) {
      return html + emptyStateHTML({
        icon: 'calendar',
        title: 'Nenhum canal desta lista foi encontrado no guia',
        text: 'O guia foi carregado, mas nenhum canal combina pelo tvg-id ou pelo nome. Confira se o arquivo XMLTV é do mesmo provedor da lista.',
        actions: [
          { label: 'Configurar guia', action: 'open-settings', icon: 'settings', primary: true },
          { label: 'Limpar filtros', action: 'clear-filters', icon: 'x' }
        ]
      });
    }

    const q = state.query.trim();
    let metaLeft = '<span><strong>' + plural(channels.length, 'canal', 'canais') + '</strong>';
    if (state.guideFavOnly) metaLeft += ' favoritos';
    if (q) metaLeft += ' para <span class="query-chip">' + icon('search') + esc(q) + '</span>';
    metaLeft += '</span>';
    let metaRight = '';
    if (state.epgFetchedAt) {
      const label = state.epgSource === 'demo' ? 'Guia de demonstração' : 'Guia atualizado em ' + formatDateTime(state.epgFetchedAt);
      metaRight = '<span class="epg-status"><span class="dot"></span>' + esc(label) + '</span>';
    }
    html += '<div class="guide-meta">' + metaLeft + metaRight + '</div>';

    const shown = channels.slice(0, Math.min(state.guideLimit, channels.length));
    html += '<div class="guide-list">';
    shown.forEach(function (ch) { html += guideRowHTML(ch, day); });
    html += '</div>';
    if (channels.length > shown.length) {
      html += '<div class="guide-more"><span>Exibindo ' + fmtNum(shown.length) + ' de ' + fmtNum(channels.length) + ' canais</span>' +
        '<button class="btn btn-ghost btn-sm" type="button" data-action="load-more-guide">' + icon('chevron-down') + ' Carregar mais canais</button></div>';
    }
    return html;
  }

  function guideNowKey() {
    if (!state.epg || state.epgStatus !== 'ready') return '';
    const day = guideDayInfo(state.guideDay);
    const now = Date.now();
    const chs = guideChannels();
    const parts = [];
    for (let i = 0; i < chs.length; i++) {
      const progs = EPG.programmesForDay(state.epg, chs[i], day.ts, day.ts + DAY_MS);
      for (let j = 0; j < progs.length; j++) {
        if (now >= progs[j].start && now < progs[j].stop) { parts.push(chs[i].id + ':' + j); break; }
      }
    }
    return day.offset + '|' + parts.join(',');
  }

  function afterGuideRender() {
    if (state.view !== 'guide' || state.epgStatus !== 'ready') return;
    lastGuideNowKey = guideNowKey();
    requestAnimationFrame(function () {
      if (modalState.open || (player && player.isOpen())) return;
      $$('.guide-programs').forEach(function (wrap) {
        const nowEl = wrap.querySelector('.program.now');
        if (!nowEl) return;
        const target = nowEl.offsetLeft - wrap.clientWidth / 2 + nowEl.offsetWidth / 2;
        wrap.scrollLeft = Math.max(0, target);
      });
    });
  }

  function setGuideDay(day) {
    state.guideDay = clamp(parseInt(day, 10) || 0, 0, 6);
    state.guideLimit = GUIDE_STEP;
    renderView();
    requestAnimationFrame(function () {
      const btn = $('.day-tab[data-day="' + state.guideDay + '"]');
      if (btn) btn.focus({ preventScroll: true });
    });
  }

  function toggleGuideFav() {
    state.guideFavOnly = !state.guideFavOnly;
    state.guideLimit = GUIDE_STEP;
    renderView();
    requestAnimationFrame(function () {
      const btn = $('[data-action="toggle-guide-fav"]');
      if (btn) btn.focus({ preventScroll: true });
    });
  }

  function loadMoreGuide() {
    state.guideLimit += GUIDE_STEP;
    renderView();
    requestAnimationFrame(function () {
      const btn = $('[data-action="load-more-guide"]');
      if (btn) btn.focus({ preventScroll: true });
      else {
        const rows = $$('.guide-row');
        if (rows.length) {
          const target = rows[Math.min(rows.length - 1, GUIDE_STEP - 1)];
          const chBtn = target && target.querySelector('.guide-channel');
          if (chBtn) chBtn.focus({ preventScroll: true });
        }
      }
    });
  }

  function tick() {
    if (!state.library) return;
    if (player && player.isOpen()) return;
    if (document.body.classList.contains('modal-open')) return;
    const now = new Date();
    const minuteKey = now.getFullYear() + '-' + now.getMonth() + '-' + now.getDate() + '-' + now.getHours() + '-' + now.getMinutes();
    if (minuteKey === lastTickMinute) return;
    lastTickMinute = minuteKey;
    if (state.view === 'guide' && state.epgStatus === 'ready' && state.epg) {
      const key = guideNowKey();
      if (key === lastGuideNowKey) return;
      const ae = document.activeElement;
      if (ae && ae.closest && ae.closest('#view-body')) return;
      const y = window.scrollY;
      renderView();
      window.scrollTo(0, y);
    } else {
      refreshNowLabels();
    }
  }
  let lastTickMinute = '';

  /* ------------------------------------------------------------------ */
  /* Download de listas e guias (com proxy opcional)                     */
  /* ------------------------------------------------------------------ */

  function makeError(code, message) {
    const err = new Error(message);
    err.code = code;
    return err;
  }

  function looksLikeHtml(text) {
    const head = text.slice(0, 800).toLowerCase();
    if (head.indexOf('#extm3u') !== -1 || head.indexOf('#extinf') !== -1) return false;
    return /^\s*<!doctype html|^\s*<html|<head[\s>]|<body[\s>]/.test(head);
  }

  function validatePlaylistText(text) {
    const t = String(text == null ? '' : text).replace(/^\uFEFF/, '').trim();
    if (!t) throw makeError('EMPTY', 'O servidor retornou um arquivo vazio.');
    if (looksLikeHtml(t)) {
      throw makeError('HTML', 'O servidor retornou uma página HTML em vez da lista M3U. Confira se o link é o endereço de download da lista ou baixe o arquivo e envie pela aba "Arquivo".');
    }
    if (!/#EXTM3U|#EXTINF/i.test(t)) {
      throw makeError('FORMAT', 'O conteúdo recebido não parece ser uma lista M3U. O arquivo precisa conter as marcações #EXTM3U e #EXTINF.');
    }
    return t;
  }

  function parseValidatedPlaylist(text) {
    const lib = M3U.parse(text);
    if (!lib.counts || lib.counts.total < 1) {
      throw makeError('EMPTY_LIST', 'A lista foi lida, mas nenhum canal, filme ou série foi encontrado. Verifique se o arquivo está completo.');
    }
    return lib;
  }

  function buildProxyUrl(template, targetUrl) {
    const tpl = String(template || '').trim();
    if (!tpl) return '';
    if (tpl.indexOf('{url}') !== -1) return tpl.replace(/\{url\}/g, encodeURIComponent(targetUrl));
    return tpl + encodeURIComponent(targetUrl);
  }

  async function fetchWithTimeout(url, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, timeoutMs || FETCH_TIMEOUT);
    try {
      const res = await fetch(url, { signal: controller.signal, cache: 'no-store', credentials: 'omit', redirect: 'follow' });
      if (!res.ok) {
        throw makeError('HTTP', 'O servidor respondeu com erro HTTP ' + res.status + (res.statusText ? ' (' + res.statusText + ')' : '') + '.');
      }
      const buffer = await res.arrayBuffer();
      return { buffer: buffer, url: res.url || url, contentType: res.headers.get('content-type') || '' };
    } catch (err) {
      if (err && err.code) throw err;
      if (err && err.name === 'AbortError') {
        throw makeError('TIMEOUT', 'O servidor demorou para responder e a conexão foi encerrada por tempo esgotado.');
      }
      throw makeError('NETWORK', 'Não foi possível conectar ao servidor. Verifique sua internet e o endereço informado. Se o endereço estiver correto, o servidor pode estar bloqueando o acesso pelo navegador (CORS) — tente o proxy nas opções avançadas ou envie o arquivo da lista.');
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchBufferSmart(url, timeoutMs) {
    const proxy = (state.settings.proxyUrl || '').trim();
    let proxyErr = null;
    if (proxy) {
      try {
        return await fetchWithTimeout(buildProxyUrl(proxy, url), timeoutMs);
      } catch (err) {
        proxyErr = err;
      }
    }
    try {
      return await fetchWithTimeout(url, timeoutMs);
    } catch (err) {
      if (proxyErr && err && err.code === 'NETWORK') {
        throw makeError('NETWORK', 'Não foi possível conectar nem pelo proxy configurado nem diretamente. Confira o endereço do proxy nas opções avançadas e se o servidor está no ar.');
      }
      throw err;
    }
  }

  function pickAttemptError(firstErr, lastErr) {
    const rank = { NETWORK: 1, TIMEOUT: 2, HTTP: 3, EMPTY: 4, HTML: 5, FORMAT: 6, EMPTY_LIST: 7 };
    const a = rank[firstErr && firstErr.code] || 0;
    const b = rank[lastErr && lastErr.code] || 0;
    if (lastErr && b > a) return lastErr;
    return firstErr || lastErr || makeError('UNKNOWN', 'Falha ao carregar a lista.');
  }

  async function fetchPlaylistRemote(pl) {
    const fetchedAt = Date.now();
    if (pl.type === 'xtream') {
      const urls = M3U.xtreamUrls(pl.server, pl.username, pl.password);
      const attempts = [urls.m3u8, urls.ts];
      let firstErr = null, lastErr = null;
      for (let i = 0; i < attempts.length; i++) {
        try {
          const res = await fetchBufferSmart(attempts[i], FETCH_TIMEOUT);
          const text = M3U.decodeBuffer(new Uint8Array(res.buffer));
          const raw = validatePlaylistText(text);
          const lib = parseValidatedPlaylist(raw);
          return { raw: raw, lib: lib, fetchedAt: fetchedAt, sourceUrl: res.url, variant: i === 0 ? 'm3u8' : 'ts' };
        } catch (err) {
          if (!firstErr) firstErr = err;
          lastErr = err;
        }
      }
      throw pickAttemptError(firstErr, lastErr);
    }
    const res = await fetchBufferSmart(pl.url, FETCH_TIMEOUT);
    const text = M3U.decodeBuffer(new Uint8Array(res.buffer));
    const raw = validatePlaylistText(text);
    const lib = parseValidatedPlaylist(raw);
    return { raw: raw, lib: lib, fetchedAt: fetchedAt, sourceUrl: res.url };
  }

  async function fetchEpgText(url) {
    const res = await fetchBufferSmart(url, EPG_TIMEOUT);
    let text;
    try {
      text = await EPG.decodeBuffer(res.buffer);
    } catch (err) {
      if (err && err.message) throw makeError('EPG_DECODE', err.message);
      throw makeError('EPG_DECODE', 'Não foi possível ler o arquivo do guia de programação.');
    }
    if (!text || !text.trim()) throw makeError('EPG_EMPTY', 'O arquivo do guia de programação está vazio.');
    return { text: text, fetchedAt: Date.now() };
  }

  /* ------------------------------------------------------------------ */
  /* Formulário de lista (onboarding e modal)                            */
  /* ------------------------------------------------------------------ */

  function playlistFormHTML(opts) {
    const o = opts || {};
    const context = o.context || 'onboarding';
    const proxy = state.settings.proxyUrl || '';
    const tabs = [
      { id: 'link', label: 'Link M3U', icon: 'link' },
      { id: 'xtream', label: 'Xtream Codes', icon: 'server' },
      { id: 'file', label: 'Arquivo', icon: 'upload' }
    ];
    const pre = context + '-';
    let html = '<form class="playlist-form" data-form="playlist" data-context="' + esc(context) + '" data-tab="link" novalidate>';
    html += '<div class="form-tabs" role="tablist" aria-label="Tipo de lista">';
    tabs.forEach(function (t, i) {
      html += '<button class="form-tab' + (i === 0 ? ' active' : '') + '" type="button" role="tab" id="' + pre + 'tab-' + t.id + '" aria-selected="' + (i === 0 ? 'true' : 'false') + '" aria-controls="' + pre + 'pane-' + t.id + '" data-action="set-form-tab" data-tab="' + t.id + '">' +
        icon(t.icon) + ' ' + esc(t.label) + '</button>';
    });
    html += '</div>';

    html += '<div class="field"><label for="' + pre + 'pl-name">Nome da lista <span class="label-optional">opcional</span></label>' +
      '<div class="input-wrap">' + icon('list') + '<input class="input" id="' + pre + 'pl-name" name="name" type="text" maxlength="60" autocomplete="off" placeholder="Ex.: Minha TV"></div></div>';

    // Link M3U
    html += '<div class="form-pane active" data-pane="link" role="tabpanel" id="' + pre + 'pane-link" aria-labelledby="' + pre + 'tab-link">' +
      '<div class="field"><label for="' + pre + 'url">Endereço da lista M3U</label>' +
      '<div class="input-wrap">' + icon('link') + '<input class="input" id="' + pre + 'url" name="url" type="text" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://exemplo.com/lista.m3u" data-autofocus></div>' +
      '<p class="hint">Aceita links terminados em .m3u, .m3u8 ou endereços gerados por painéis de IPTV.</p></div>' +
      '</div>';

    // Xtream Codes
    html += '<div class="form-pane" data-pane="xtream" role="tabpanel" id="' + pre + 'pane-xtream" aria-labelledby="' + pre + 'tab-xtream">' +
      '<div class="field"><label for="' + pre + 'server">Servidor (URL do painel)</label>' +
      '<div class="input-wrap">' + icon('server') + '<input class="input" id="' + pre + 'server" name="server" type="text" inputmode="url" autocomplete="off" spellcheck="false" placeholder="http://servidor.exemplo.com:8080"></div></div>' +
      '<div class="field-row">' +
        '<div class="field"><label for="' + pre + 'username">Usuário</label><input class="input" id="' + pre + 'username" name="username" type="text" autocomplete="off" spellcheck="false" placeholder="Seu usuário"></div>' +
        '<div class="field"><label for="' + pre + 'password">Senha</label><input class="input" id="' + pre + 'password" name="password" type="password" autocomplete="off" placeholder="Sua senha"></div>' +
      '</div>' +
      '<p class="hint">O app monta o endereço get.php?username=…&amp;password=…&amp;type=m3u_plus automaticamente. O guia XMLTV do painel também é detectado.</p>' +
      '</div>';

    // Arquivo
    html += '<div class="form-pane" data-pane="file" role="tabpanel" id="' + pre + 'pane-file" aria-labelledby="' + pre + 'tab-file">' +
      '<label class="dropzone" data-dropzone>' +
        '<input type="file" name="file" accept=".m3u,.m3u8,.txt,text/plain,audio/mpegurl,application/x-mpegurl,application/vnd.apple.mpegurl" aria-label="Escolher arquivo de lista M3U" data-file-input>' +
        '<span class="dropzone-icon">' + icon('upload') + '</span>' +
        '<strong data-file-label>Escolher arquivo M3U</strong>' +
        '<small data-file-sub>Arraste e solte aqui ou toque para procurar no dispositivo</small>' +
      '</label>' +
      '<p class="hint">O arquivo é lido e guardado somente neste navegador. Ideal para listas que o navegador não consegue baixar por CORS.</p>' +
      '</div>';

    // Opções avançadas (proxy)
    html += '<details class="form-advanced"' + (proxy ? ' open' : '') + '>' +
      '<summary>' + icon('globe') + ' Opções avançadas — proxy para CORS (opcional)</summary>' +
      '<div class="form-advanced-body">' +
        '<label class="field-label" for="' + pre + 'proxy">Modelo de proxy <span class="label-optional">use {url} no lugar do endereço</span></label>' +
        '<input class="input" id="' + pre + 'proxy" name="proxyUrl" type="text" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://meu-proxy.exemplo.com/?url={url}" value="' + esc(proxy) + '">' +
        '<p class="hint">Se o servidor da lista bloquear o navegador (CORS), o app tenta primeiro por este proxy. Ex.: <code>https://meu-proxy.dev/?url={url}</code>.</p>' +
      '</div>' +
    '</details>';

    html += '<div class="form-error" data-form-error role="alert" hidden></div>';
    html += '<div class="form-actions">' +
      '<button class="btn btn-primary" type="submit" data-submit>' + icon('zap') + ' Carregar canais</button>' +
      (o.hideDemo ? '' : '<button class="btn btn-ghost" type="button" data-action="load-demo">' + icon('play') + ' Ver demonstração</button>') +
      '</div>';
    html += '</form>';
    return html;
  }

  function setFormBusy(form, busy) {
    const btn = form.querySelector('button[type="submit"]');
    if (!btn) return;
    if (busy) {
      if (!btn.dataset.idleHtml) btn.dataset.idleHtml = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = icon('refresh', 'spin') + ' Carregando...';
    } else {
      btn.disabled = false;
      if (btn.dataset.idleHtml) btn.innerHTML = btn.dataset.idleHtml;
    }
  }

  function hideFormError(form) {
    if (!form) return;
    const box = form.querySelector('[data-form-error]');
    if (!box) return;
    box.hidden = true;
    box.innerHTML = '';
  }

  function showFormError(form, message, title) {
    if (!form) return;
    const box = form.querySelector('[data-form-error]');
    if (!box) return;
    box.innerHTML = icon('alert') + '<div><strong>' + esc(title || 'Não foi possível carregar a lista') + '</strong>' + esc(message) + '</div>';
    box.hidden = false;
  }

  function setFormTab(form, tab) {
    if (!form || ['link', 'xtream', 'file'].indexOf(tab) === -1) return;
    form.dataset.tab = tab;
    $$('.form-tab', form).forEach(function (btn) {
      const on = btn.getAttribute('data-tab') === tab;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $$('.form-pane', form).forEach(function (pane) {
      pane.classList.toggle('active', pane.getAttribute('data-pane') === tab);
    });
    hideFormError(form);
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
    return (n / (1024 * 1024)).toFixed(1).replace('.', ',') + ' MB';
  }

  function setFileDisplay(input) {
    if (!input) return;
    const drop = input.closest('.dropzone');
    if (!drop) return;
    const label = drop.querySelector('[data-file-label]');
    const sub = drop.querySelector('[data-file-sub]');
    const file = input.files && input.files[0];
    drop.classList.toggle('has-file', !!file);
    if (file) {
      label.textContent = file.name;
      sub.textContent = formatBytes(file.size) + ' · toque para trocar o arquivo';
    } else {
      label.textContent = 'Escolher arquivo M3U';
      sub.textContent = 'Arraste e solte aqui ou toque para procurar no dispositivo';
    }
    hideFormError(input.form);
  }

  /* ------------------------------------------------------------------ */
  /* Envio do formulário, demonstração e ativação de listas              */
  /* ------------------------------------------------------------------ */

  function parseHttpUrl(value) {
    let url = String(value == null ? '' : value).trim();
    if (!url) return null;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
      // Aceita domínio comum (exemplo.com), host com porta (meu-servidor:8080) e localhost.
      const bareHost = /^[a-z0-9.-]+\.[a-z]{2,}(:\d+)?([/?#]|$)/i.test(url) ||
        /^[a-z0-9.-]+:\d+([/?#]|$)/i.test(url) ||
        /^localhost([/?#]|$)/i.test(url);
      if (bareHost) url = 'http://' + url;
      else return null;
    }
    try {
      const u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      return u.href;
    } catch (_) {
      return null;
    }
  }

  function focusField(form, name) {
    const el = form && form.querySelector('[name="' + name + '"]');
    if (el) {
      try { el.focus({ preventScroll: true }); } catch (_) { el.focus(); }
    }
  }

  function syncProxyInputs(value) {
    $$('input[name="proxyUrl"]').forEach(function (input) {
      if (input.value !== value) input.value = value;
    });
  }

  function readFileBuffer(file) {
    if (file && typeof file.arrayBuffer === 'function') return file.arrayBuffer();
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = function () { reject(makeError('FILE_READ', 'Não foi possível ler o arquivo selecionado.')); };
      reader.readAsArrayBuffer(file);
    });
  }

  async function handlePlaylistSubmit(form) {
    if (!form || form.dataset.busy === '1') return;
    const tab = form.dataset.tab || 'link';
    const fd = new FormData(form);
    hideFormError(form);

    const proxyRaw = String(fd.get('proxyUrl') || '').trim();
    if (proxyRaw && !parseHttpUrl(proxyRaw)) {
      showFormError(form, 'O endereço do proxy deve começar com http:// ou https:// e usar {url} no lugar do endereço de destino. Ex.: https://meu-proxy.exemplo.com/?url={url}', 'Proxy inválido');
      return;
    }

    const typedName = String(fd.get('name') || '').trim().slice(0, 60);
    const plan = { name: typedName };

    if (tab === 'link') {
      const url = parseHttpUrl(fd.get('url'));
      if (!url) {
        showFormError(form, 'Informe o endereço completo da lista M3U, começando com http:// ou https://. Ex.: https://exemplo.com/lista.m3u', 'Endereço inválido');
        focusField(form, 'url');
        return;
      }
      plan.type = 'm3u';
      plan.url = url;
      if (!plan.name) {
        try { plan.name = new URL(url).host.replace(/^www\./, '') + ' — M3U'; } catch (_) { plan.name = 'Minha lista M3U'; }
      }
    } else if (tab === 'xtream') {
      const server = parseHttpUrl(fd.get('server'));
      if (!server) {
        showFormError(form, 'Informe o endereço do servidor Xtream, começando com http:// ou https://. Ex.: http://servidor.exemplo.com:8080', 'Servidor inválido');
        focusField(form, 'server');
        return;
      }
      const username = String(fd.get('username') || '').trim();
      const password = String(fd.get('password') || '');
      if (!username || !password) {
        showFormError(form, 'Preencha o usuário e a senha fornecidos pelo seu provedor Xtream Codes.', 'Dados incompletos');
        focusField(form, username ? 'password' : 'username');
        return;
      }
      plan.type = 'xtream';
      plan.server = server;
      plan.username = username;
      plan.password = password;
      if (!plan.name) {
        try { plan.name = new URL(server).host.replace(/^www\./, '') + ' — Xtream'; } catch (_) { plan.name = 'Minha lista Xtream'; }
      }
    } else {
      const input = form.querySelector('input[type="file"]');
      const file = input && input.files && input.files[0];
      if (!file) {
        showFormError(form, 'Escolha um arquivo de lista (.m3u, .m3u8 ou .txt) do seu dispositivo, ou arraste-o até a área de envio.', 'Nenhum arquivo selecionado');
        return;
      }
      if (file.size === 0) {
        showFormError(form, 'O arquivo selecionado está vazio.', 'Arquivo vazio');
        return;
      }
      if (file.size > MAX_FILE_BYTES) {
        showFormError(form, 'O arquivo tem ' + formatBytes(file.size) + ' e ultrapassa o limite de ' + formatBytes(MAX_FILE_BYTES) + '.', 'Arquivo muito grande');
        return;
      }
      plan.type = 'file';
      plan.fileName = file.name;
      plan.fileSize = file.size;
      plan._file = file;
      if (!plan.name) plan.name = file.name.replace(/\.[a-z0-9]{2,5}$/i, '').slice(0, 60) || 'Minha lista';
    }

    form.dataset.busy = '1';
    setFormBusy(form, true);
    const firstStep = tab === 'xtream' ? 'Conectando ao servidor Xtream…' : tab === 'file' ? 'Lendo o arquivo da lista…' : 'Baixando a lista M3U…';
    showLoader('Carregando sua lista', firstStep, 'Listas grandes podem levar alguns segundos.');

    try {
      let raw, lib, fetchedAt = Date.now();
      if (tab === 'file') {
        updateLoader('Processando canais, filmes e séries…', 'Quase lá — organizando categorias e episódios.');
        await new Promise(function (r) { setTimeout(r, 30); });
        const buffer = await readFileBuffer(plan._file);
        raw = validatePlaylistText(M3U.decodeBuffer(new Uint8Array(buffer)));
        lib = parseValidatedPlaylist(raw);
      } else {
        const fetchCfg = { type: plan.type, url: plan.url, server: plan.server, username: plan.username, password: plan.password };
        if (tab === 'xtream') updateLoader('Baixando canais do servidor Xtream…', 'Tentando primeiro a saída M3U8 e depois TS, se necessário.');
        const res = await fetchPlaylistRemote(fetchCfg);
        raw = res.raw;
        lib = res.lib;
        fetchedAt = res.fetchedAt;
      }
      updateLoader('Processando canais, filmes e séries…', 'Quase lá — organizando categorias e episódios.');
      await new Promise(function (r) { setTimeout(r, 20); });

      if (proxyRaw !== state.settings.proxyUrl) {
        state.settings.proxyUrl = proxyRaw;
        Store.saveSettings(state.settings);
        syncProxyInputs(proxyRaw);
      }

      const cfg = {
        id: Store.uid('pl'),
        name: plan.name.slice(0, 60),
        type: plan.type,
        createdAt: fetchedAt
      };
      if (plan.url) cfg.url = plan.url;
      if (plan.server) { cfg.server = plan.server; cfg.username = plan.username; cfg.password = plan.password; }
      if (plan.fileName) { cfg.fileName = plan.fileName; cfg.fileSize = plan.fileSize; }

      await Store.cacheSet('m3u:' + cfg.id, { data: raw, fetchedAt: fetchedAt, url: cfg.url || '' });

      state.playlists.push(cfg);
      state.activeId = cfg.id;
      Store.savePlaylists(state.playlists, state.activeId);

      form.dataset.busy = '';
      setFormBusy(form, false);
      applyActivePlaylist(cfg, lib, { fetchedAt: fetchedAt, source: tab });
      hideLoader();
      toast('Lista adicionada: ' + playlistSummary(lib) + '.', 'success');
    } catch (err) {
      hideLoader();
      form.dataset.busy = '';
      setFormBusy(form, false);
      showFormError(form, (err && err.message) ? err.message : 'Ocorreu um erro inesperado ao carregar a lista.');
    }
  }

  async function startDemo() {
    const existing = state.playlists.find(function (p) { return p.type === 'demo'; });
    if (existing) {
      if (state.activeId === existing.id && state.library) {
        closeModal();
        toast('Você já está usando a lista de demonstração.', 'info');
        return;
      }
      await activatePlaylist(existing.id, { toast: true });
      return;
    }
    closeModal({ restoreFocus: false, immediate: true });
    showLoader('Preparando a demonstração', 'Montando canais, filmes e séries de teste…', 'Streams públicos usados apenas para demonstrar o app.');
    try {
      const raw = M3U.getDemoM3U();
      const lib = M3U.parse(raw);
      await new Promise(function (r) { setTimeout(r, 240); });
      const cfg = { id: Store.uid('pl'), name: 'FluxPlay Demonstração', type: 'demo', createdAt: Date.now() };
      state.playlists.push(cfg);
      state.activeId = cfg.id;
      Store.savePlaylists(state.playlists, state.activeId);
      await Store.cacheSet('m3u:' + cfg.id, { data: raw, fetchedAt: Date.now() });
      applyActivePlaylist(cfg, lib, { fetchedAt: Date.now(), source: 'demo' });
      hideLoader();
      toast('Demonstração carregada! Explore os canais, o guia e os favoritos.', 'success');
    } catch (err) {
      console.error('FluxPlay: falha ao preparar a demonstração', err);
      hideLoader();
      toast('Não foi possível preparar a demonstração.', 'error');
    }
  }

  function applyActivePlaylist(pl, lib, opts) {
    const o = opts || {};
    state.currentPlaylist = pl;
    state.library = lib;
    const saved = state.favData[pl.id];
    state.favorites = new Set(Array.isArray(saved) ? saved : []);
    cleanFavorites();

    if (!o.keepView) {
      state.view = 'live';
      state.group = GROUP_ALL;
      state.query = '';
      state.guideDay = 0;
      state.guideFavOnly = false;
      state.guideLimit = GUIDE_STEP;
      state.limits = { live: PAGE_STEP, movies: PAGE_STEP, series: PAGE_STEP, favLive: 24, favMovies: 24, favSeries: 24 };
      const search = $('#search-input');
      if (search) search.value = '';
      if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
    }

    state.epg = null;
    state.epgStatus = 'none';
    state.epgError = '';
    state.epgFetchedAt = 0;
    state.epgSource = '';
    state.epgToken++;
    epgLoading = false;
    lastGuideNowKey = '';
    lastTickMinute = '';

    if (player && player.isOpen()) player.close();
    closeModal({ restoreFocus: false, immediate: true });
    const onboarding = $('#onboarding');
    if (onboarding) onboarding.hidden = true;
    const shell = $('#shell');
    if (shell) shell.hidden = false;
    document.body.classList.remove('kbd-nav');
    renderView();
    scrollPageTop();
    loadEpg(false);
  }

  async function activatePlaylist(id, opts) {
    const o = opts || {};
    const pl = state.playlists.find(function (p) { return p.id === id; });
    if (!pl) return false;
    const switching = state.activeId !== id || !state.library;
    showLoader(switching ? 'Abrindo lista' : 'Recarregando lista', 'Carregando "' + pl.name + '"…', switching ? 'Buscando os dados salvos neste dispositivo.' : '');
    try {
      let raw = null, lib = null, fetchedAt = Date.now();
      let cached = null;
      try { cached = await Store.cacheGet('m3u:' + pl.id); } catch (_) { cached = null; }
      if (cached && typeof cached.data === 'string') {
        try {
          lib = parseValidatedPlaylist(cached.data);
          raw = cached.data;
          fetchedAt = cached.fetchedAt || Date.now();
        } catch (_) { lib = null; raw = null; }
      }
      if (!lib) {
        if (pl.type === 'file') {
          throw makeError('NO_CACHE', 'O arquivo desta lista não está mais salvo no cache deste navegador. Remova a lista e adicione o arquivo novamente.');
        }
        if (pl.type === 'demo') {
          raw = M3U.getDemoM3U();
          lib = M3U.parse(raw);
          fetchedAt = Date.now();
          await Store.cacheSet('m3u:' + pl.id, { data: raw, fetchedAt: fetchedAt });
        } else {
          updateLoader('Baixando a lista "' + pl.name + '"…', 'A lista ainda não está no cache deste navegador.');
          const res = await fetchPlaylistRemote(pl);
          raw = res.raw;
          lib = res.lib;
          fetchedAt = res.fetchedAt;
          await Store.cacheSet('m3u:' + pl.id, { data: raw, fetchedAt: fetchedAt, url: pl.url || res.sourceUrl || '' });
        }
      }
      state.activeId = pl.id;
      Store.savePlaylists(state.playlists, state.activeId);
      applyActivePlaylist(pl, lib, { fetchedAt: fetchedAt, source: 'cache' });
      hideLoader();
      if (o.toast !== false) toast('Lista ativa: ' + pl.name + '.', 'success');
      if ((pl.type === 'm3u' || pl.type === 'xtream') && Date.now() - fetchedAt > AUTO_REFRESH_MS) {
        backgroundRefresh(pl);
      }
      return true;
    } catch (err) {
      hideLoader();
      toast('Não foi possível abrir a lista "' + pl.name + '": ' + ((err && err.message) ? err.message : 'erro desconhecido'), 'error');
      if (!state.library) showOnboarding();
      return false;
    }
  }

  async function backgroundRefresh(pl) {
    try {
      const res = await fetchPlaylistRemote(pl);
      const payload = { data: res.raw, fetchedAt: res.fetchedAt, url: pl.url || res.sourceUrl || '' };
      await Store.cacheSet('m3u:' + pl.id, payload);
      if (state.activeId !== pl.id) return;
      if (modalState.open || (player && player.isOpen()) || document.hidden) return;
      applyActivePlaylist(pl, res.lib, { fetchedAt: res.fetchedAt, keepView: true, silent: true });
      toast('A lista foi atualizada automaticamente em segundo plano.', 'info');
    } catch (_) { /* silencioso: mantém a versão salva em cache */ }
  }

  async function refreshActiveList() {
    const pl = activePlaylist();
    if (!pl || !state.library) return;
    if (pl.type === 'file') {
      toast('Listas de arquivo local não podem ser atualizadas pela internet. Para trocar o conteúdo, remova a lista e adicione o arquivo novamente.', 'info');
      return;
    }
    const btn = $('#btn-refresh');
    if (btn) btn.classList.add('spinning');
    if (pl.type === 'demo') {
      showLoader('Atualizando a demonstração', 'Recarregando canais e programação de teste…', '');
      await new Promise(function (r) { setTimeout(r, 240); });
      try {
        const lib = M3U.parse(M3U.getDemoM3U());
        applyActivePlaylist(pl, lib, { fetchedAt: Date.now(), keepView: true });
        hideLoader();
        toast('Demonstração atualizada.', 'success');
      } catch (_) {
        hideLoader();
        toast('Não foi possível atualizar a demonstração.', 'error');
      }
      if (btn) btn.classList.remove('spinning');
      return;
    }
    showLoader('Atualizando lista', 'Baixando a versão mais recente de "' + pl.name + '"…', 'Sua tela atual continua disponível se algo falhar.');
    try {
      const res = await fetchPlaylistRemote(pl);
      await Store.cacheSet('m3u:' + pl.id, { data: res.raw, fetchedAt: res.fetchedAt, url: pl.url || res.sourceUrl || '' });
      applyActivePlaylist(pl, res.lib, { fetchedAt: res.fetchedAt, keepView: true });
      hideLoader();
      toast('Lista atualizada: ' + playlistSummary(res.lib) + '.', 'success');
    } catch (err) {
      hideLoader();
      toast('Não foi possível atualizar a lista. ' + ((err && err.message) ? err.message : ''), 'error');
    } finally {
      if (btn) btn.classList.remove('spinning');
    }
  }

  async function removePlaylist(id, reopenKind) {
    const pl = state.playlists.find(function (p) { return p.id === id; });
    if (!pl) return;
    const wasActive = state.activeId === id;
    state.playlists = state.playlists.filter(function (p) { return p.id !== id; });
    if (state.favData[id]) delete state.favData[id];
    Store.saveFavorites(state.favData);
    Store.cacheDelete('m3u:' + id);
    Store.cacheDeletePrefix('epg:' + id);

    if (wasActive) {
      const nextId = state.playlists.length ? state.playlists[0].id : null;
      state.activeId = nextId;
      state.library = null;
      state.favorites = new Set();
      state.epg = null;
      state.epgStatus = 'none';
      state.epgToken++;
      epgLoading = false;
      Store.savePlaylists(state.playlists, state.activeId);
      closeModal({ restoreFocus: false, immediate: true });
      if (nextId) {
        toast('Lista "' + pl.name + '" removida. Abrindo "' + state.playlists[0].name + '"…', 'info');
        await activatePlaylist(nextId, { toast: true });
      } else {
        showOnboarding();
        toast('Lista removida. Adicione outra lista para continuar.', 'info');
      }
    } else {
      Store.savePlaylists(state.playlists, state.activeId);
      toast('Lista "' + pl.name + '" removida.', 'success');
      if (reopenKind === 'settings') openSettings();
      else if (reopenKind === 'playlists') openPlaylists();
    }
  }

  function showOnboarding() {
    state.library = null;
    state.currentPlaylist = null;
    state.activeId = null;
    state.epg = null;
    state.epgStatus = 'none';
    state.epgError = '';
    state.epgFetchedAt = 0;
    state.epgToken++;
    epgLoading = false;
    if (player && player.isOpen()) player.close();
    closeModal({ restoreFocus: false, immediate: true });
    if (sentinelObserver) { sentinelObserver.disconnect(); sentinelObserver = null; }
    const shell = $('#shell');
    if (shell) shell.hidden = true;
    const onboarding = $('#onboarding');
    if (onboarding) onboarding.hidden = false;
    const form = $('#onboarding-form');
    if (form) form.innerHTML = playlistFormHTML({ context: 'onboarding' });
    Store.savePlaylists(state.playlists, null);
    document.title = 'FluxPlay — Sua TV, seus canais';
    scrollPageTop();
  }

  /* ------------------------------------------------------------------ */
  /* Modais: gerenciador, listas, configurações                          */
  /* ------------------------------------------------------------------ */

  function focusableIn(root) {
    if (!root) return [];
    const selector = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return $$(selector, root).filter(function (el) {
      if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
      if (el.closest('[hidden]')) return false;
      return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    });
  }

  function openModal(html, opts) {
    const o = opts || {};
    const root = $('#modal-root');
    if (!root) return;
    if (modalState.hideTimer) { clearTimeout(modalState.hideTimer); modalState.hideTimer = null; }
    if (!modalState.open) {
      modalState.lastFocus = (document.activeElement && document.activeElement.focus) ? document.activeElement : null;
    }
    const token = ++modalHideToken;
    modalState.open = true;
    modalState.kind = o.kind || '';
    modalState.onConfirm = typeof o.onConfirm === 'function' ? o.onConfirm : null;
    modalState.seriesId = '';
    modalState.season = null;
    const cls = 'modal' + (o.size === 'wide' ? ' modal-wide' : o.size === 'small' ? ' modal-small' : '') + (o.modalClass ? ' ' + o.modalClass : '');
    root.innerHTML = '<div class="' + cls + '" role="dialog" aria-modal="true" aria-label="' + esc(o.label || 'Janela') + '" tabindex="-1">' + html + '</div>';
    root.hidden = false;
    document.body.classList.add('modal-open');
    root.classList.remove('open');
    void root.offsetWidth;
    root.classList.add('open');
    requestAnimationFrame(function () {
      if (!modalState.open || token !== modalHideToken) return;
      const modal = root.querySelector('.modal');
      if (!modal) return;
      const auto = modal.querySelector('[data-autofocus]');
      const target = (auto && !auto.disabled) ? auto : (focusableIn(modal)[0] || modal);
      try { target.focus({ preventScroll: true }); } catch (_) { try { target.focus(); } catch (__) { /* ignora */ } }
    });
  }

  function closeModal(opts) {
    const o = opts || {};
    const root = $('#modal-root');
    if (!root || !modalState.open) return;
    modalState.open = false;
    modalState.kind = '';
    modalState.onConfirm = null;
    modalState.seriesId = '';
    modalState.season = null;
    const restore = o.restoreFocus !== false;
    const lastFocus = modalState.lastFocus;
    modalState.lastFocus = null;
    if (o.immediate) {
      if (modalState.hideTimer) { clearTimeout(modalState.hideTimer); modalState.hideTimer = null; }
      root.hidden = true;
      root.classList.remove('open');
      root.innerHTML = '';
      document.body.classList.remove('modal-open');
      if (restore && lastFocus && document.contains(lastFocus)) {
        try { lastFocus.focus({ preventScroll: true }); } catch (_) { /* ignora */ }
      }
      return;
    }
    root.classList.remove('open');
    if (modalState.hideTimer) clearTimeout(modalState.hideTimer);
    modalState.hideTimer = setTimeout(function () {
      modalState.hideTimer = null;
      if (modalState.open) return;
      root.hidden = true;
      root.innerHTML = '';
      document.body.classList.remove('modal-open');
      if (restore && lastFocus && document.contains(lastFocus)) {
        try { lastFocus.focus({ preventScroll: true }); } catch (_) { /* ignora */ }
      }
    }, 190);
  }

  function closeBtnHTML() {
    return '<button class="modal-close" type="button" data-action="close-modal" aria-label="Fechar" title="Fechar (Esc)">' + icon('x') + '</button>';
  }

  function hostOf(value) {
    try {
      const s = String(value || '');
      return new URL(/^https?:\/\//i.test(s) ? s : 'http://' + s).host;
    } catch (_) { return String(value || ''); }
  }

  function shortUrl(u) {
    const s = String(u || '');
    if (s.length <= 70) return s;
    return s.slice(0, 40) + '…' + s.slice(-26);
  }

  function playlistsRowsHTML() {
    let html = '';
    state.playlists.forEach(function (pl) {
      const active = pl.id === state.activeId;
      let meta = typeLabel(pl.type);
      if (pl.type === 'demo') meta = 'Lista de demonstração integrada';
      else if (active && state.library) meta = playlistSummary(state.library);
      else if (pl.type === 'file') meta = (pl.fileName || 'Arquivo local') + (pl.fileSize ? ' · ' + formatBytes(pl.fileSize) : '');
      else if (pl.type === 'xtream') meta = typeLabel(pl.type) + ' · ' + hostOf(pl.server);
      else if (pl.url) meta = typeLabel(pl.type) + ' · ' + hostOf(pl.url);
      html += '<div class="playlist-row' + (active ? ' active' : '') + '">' +
        '<span class="pr-icon">' + icon(playlistIcon(pl.type)) + '</span>' +
        '<span class="pr-info"><strong>' + (active ? '<span class="tag-active">Ativa</span>' : '') + '<span class="pr-name">' + esc(pl.name) + '</span></strong><small>' + esc(meta) + '</small></span>' +
        '<span class="pr-actions">' +
          (active ? '' : '<button class="btn btn-ghost btn-sm" type="button" data-action="use-playlist" data-id="' + esc(pl.id) + '">Usar</button>') +
          '<button class="btn btn-danger btn-sm" type="button" data-action="remove-playlist" data-id="' + esc(pl.id) + '" title="Remover lista" aria-label="Remover lista ' + esc(pl.name) + '">' + icon('trash') + '</button>' +
        '</span>' +
      '</div>';
    });
    return html || '<p class="section-desc">Nenhuma lista configurada.</p>';
  }

  function openPlaylists() {
    if (!state.playlists.length) { openAddModal(); return; }
    openModal(
      closeBtnHTML() +
      '<div class="modal-head"><span class="eyebrow">' + icon('list') + ' Suas listas</span><h2>Listas de reprodução</h2>' +
      '<p>Escolha qual lista usar ou adicione uma nova. Os favoritos são salvos separadamente para cada lista.</p></div>' +
      '<div class="playlist-rows">' + playlistsRowsHTML() + '</div>' +
      '<div class="modal-actions-row"><button class="btn btn-primary" type="button" data-action="open-add">' + icon('plus') + ' Adicionar lista</button></div>',
      { label: 'Listas de reprodução', size: 'wide', kind: 'playlists' }
    );
  }

  function openAddModal() {
    openModal(
      closeBtnHTML() +
      '<div class="modal-head"><span class="eyebrow">' + icon('plus') + ' Nova lista</span><h2>Adicionar lista</h2>' +
      '<p>Conecte um link M3U, uma conta Xtream Codes ou envie um arquivo do seu dispositivo.</p></div>' +
      playlistFormHTML({ context: 'modal' }),
      { label: 'Adicionar lista', size: 'wide', kind: 'add' }
    );
  }

  function settingsModalHTML() {
    const pl = activePlaylist();
    const autoEpg = epgAutoUrl(pl, state.library);
    const currentEpg = pl.epgUrl || '';
    const isDemo = pl.type === 'demo';
    let html = closeBtnHTML();
    html += '<div class="modal-head"><span class="eyebrow">' + icon('settings') + ' Preferências</span><h2>Configurações</h2>' +
      '<p>Ajuste suas listas, o guia de programação e a reprodução. Tudo fica salvo somente neste dispositivo.</p></div>';

    // Listas
    html += '<div class="modal-section"><h3>' + icon('list') + ' Listas de reprodução</h3>' +
      '<p class="section-desc">Mantenha várias listas e alterne entre elas quando quiser.</p>' +
      '<div class="playlist-rows">' + playlistsRowsHTML() + '</div>' +
      '<div class="modal-actions-row"><button class="btn btn-ghost btn-sm" type="button" data-action="open-add">' + icon('plus') + ' Adicionar lista</button></div></div>';

    // EPG
    html += '<div class="modal-section"><h3>' + icon('calendar') + ' Guia de programação (EPG)</h3>';
    if (isDemo) {
      html += '<p class="section-desc">A lista de demonstração usa um guia fictício gerado automaticamente pelo app. Adicione sua própria lista para usar um XMLTV real.</p>';
    } else {
      html += '<p class="section-desc">Informe um link XMLTV (.xml ou .xml.gz) para usar um guia personalizado. ' +
        (autoEpg ? 'Endereço automático desta lista: <code>' + esc(shortUrl(autoEpg)) + '</code>' : 'Sua lista não trouxe um endereço automático de guia.') + '</p>';
    }
    html += '<form data-form="epg" novalidate>' +
      '<div class="field"><label for="settings-epg">Endereço do guia (XMLTV) <span class="label-optional">' + (isDemo ? 'indisponível na demonstração' : 'em branco = usar o automático') + '</span></label>' +
      '<div class="input-wrap">' + icon('link') + '<input class="input" id="settings-epg" name="epgUrl" type="text" inputmode="url" autocomplete="off" spellcheck="false" placeholder="' + esc(autoEpg || 'https://exemplo.com/guia.xml') + '" value="' + esc(currentEpg) + '"' + (isDemo ? ' disabled' : '') + '></div></div>' +
      '<div class="modal-actions-row">' +
        (isDemo ? '' : '<button class="btn btn-primary btn-sm" type="submit">' + icon('check') + ' Salvar e carregar guia</button>') +
        '<button class="btn btn-ghost btn-sm" type="button" data-action="reload-epg">' + icon('refresh') + ' Recarregar agora</button>' +
      '</div>' +
      '<div class="form-error" data-form-error role="alert" hidden style="margin-top:10px"></div>' +
      '</form></div>';

    // Reprodução
    html += '<div class="modal-section"><h3>' + icon('play') + ' Reprodução</h3>' +
      '<label class="check-row"><input type="checkbox" data-setting="autoFullscreen"' + (state.settings.autoFullscreen ? ' checked' : '') + '>' +
      '<span><strong>Abrir vídeos em tela cheia automaticamente</strong><small>Pede tela cheia do navegador ao iniciar canais, filmes ou episódios. Alguns celulares e navegadores podem ignorar o pedido.</small></span></label></div>';

    // Proxy
    html += '<div class="modal-section"><h3>' + icon('globe') + ' Proxy para CORS <span class="label-optional">(avançado)</span></h3>' +
      '<p class="section-desc">Se o navegador bloquear sua lista ou o guia por CORS, informe um proxy que aceite o endereço de destino no lugar de <code>{url}</code>. Ele é usado somente para baixar listas e guias, nunca para transmitir os vídeos.</p>' +
      '<form data-form="proxy" class="inline-form" novalidate>' +
        '<div class="input-wrap">' + icon('globe') + '<input class="input" id="settings-proxy" name="proxyUrl" type="text" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://meu-proxy.exemplo.com/?url={url}" value="' + esc(state.settings.proxyUrl) + '" aria-label="Endereço do proxy"></div>' +
        '<button class="btn btn-ghost btn-sm" type="submit">' + icon('check') + ' Salvar proxy</button>' +
        '<div class="form-error" data-form-error role="alert" hidden style="margin-top:10px"></div>' +
      '</form></div>';

    // Cache
    html += '<div class="modal-section"><h3>' + icon('folder') + ' Cache e dados</h3>' +
      '<p class="section-desc">Listas e guias ficam guardados neste navegador para abrir mais rápido. Limpar o cache não remove suas listas nem favoritos, mas listas de arquivo local precisarão ser adicionadas novamente.</p>' +
      '<button class="btn btn-danger btn-sm" type="button" data-action="clear-cache">' + icon('trash') + ' Limpar cache</button></div>';

    html += '<p class="modal-foot-note">FluxPlay é um player local e não fornece canais nem conteúdo. Use apenas listas que você tem direito de acessar.</p>';
    return html;
  }

  function openSettings() {
    if (!activePlaylist()) return;
    openModal(settingsModalHTML(), { label: 'Configurações', size: 'wide', kind: 'settings' });
  }

  function handleEpgSubmit(form) {
    const pl = activePlaylist();
    if (!pl) return;
    hideFormError(form);
    const fd = new FormData(form);
    const raw = String(fd.get('epgUrl') || '').trim();
    if (raw) {
      const parsed = parseHttpUrl(raw);
      if (!parsed) {
        showFormError(form, 'Informe um endereço XMLTV válido, começando com http:// ou https://. Deixe em branco para usar o endereço automático da lista.', 'Endereço do guia inválido');
        return;
      }
      pl.epgUrl = parsed;
    } else {
      delete pl.epgUrl;
    }
    Store.savePlaylists(state.playlists, state.activeId);
    const auto = epgAutoUrl(pl, state.library);
    if (pl.epgUrl) toast('Guia personalizado salvo. Carregando programação…', 'info');
    else if (auto) toast('Usando o guia automático da lista. Carregando programação…', 'info');
    else toast('Nenhum endereço de guia configurado para esta lista.', 'info');
    loadEpg(true);
  }

  function handleProxySubmit(form) {
    hideFormError(form);
    const fd = new FormData(form);
    const raw = String(fd.get('proxyUrl') || '').trim();
    if (raw && !parseHttpUrl(raw)) {
      showFormError(form, 'O endereço do proxy deve começar com http:// ou https:// e usar {url} no lugar do endereço de destino. Ex.: https://meu-proxy.exemplo.com/?url={url}', 'Proxy inválido');
      return;
    }
    state.settings.proxyUrl = raw;
    Store.saveSettings(state.settings);
    syncProxyInputs(raw);
    toast(raw ? 'Proxy salvo. Ele será usado ao baixar listas e guias.' : 'Proxy desativado.', 'success');
  }

  /* ------------------------------------------------------------------ */
  /* Modais: série, programa, atalhos e confirmações                     */
  /* ------------------------------------------------------------------ */

  function findSeries(id) {
    if (!state.library) return null;
    const list = state.library.series;
    for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function episodeCode(ep) {
    return 'T' + String(ep.season || 1).padStart(2, '0') + 'E' + String(ep.episode || 1).padStart(2, '0');
  }

  function seriesModalContentHTML(show, seasonNumber) {
    const first = show.episodes[0];
    const activeSeason = show.seasons.find(function (s) { return s.number === seasonNumber; }) || show.seasons[0] || { number: 1, episodes: [] };
    const favActive = state.favorites.has(show.id);
    let html = closeBtnHTML();
    html += '<div class="series-hero">' +
      artHTML(show, { play: false, className: 'series-poster' }) +
      '<div class="series-info">' +
        '<span class="eyebrow">' + icon('layers') + ' Série</span>' +
        '<h2>' + esc(show.name) + '</h2>' +
        '<p class="series-meta">' + plural(show.seasonCount, 'temporada', 'temporadas') + ' · ' + plural(show.count, 'episódio', 'episódios') + ' · ' + esc(show.group) + '</p>' +
        '<div class="series-actions">' +
          (first ? '<button class="btn btn-primary btn-sm" type="button" data-action="play-episode" data-show-id="' + esc(show.id) + '" data-id="' + esc(first.id) + '">' + icon('play') + ' Assistir ' + episodeCode(first) + '</button>' : '') +
          '<button class="btn btn-ghost btn-sm fav-state-btn' + (favActive ? ' active' : '') + '" type="button" data-action="toggle-fav" data-id="' + esc(show.id) + '" data-fav-name="' + esc(show.name) + '" aria-pressed="' + (favActive ? 'true' : 'false') + '" title="' + (favActive ? 'Remover dos favoritos' : 'Adicionar aos favoritos') + '">' + icon('heart') + ' Favorito</button>' +
        '</div>' +
      '</div>' +
    '</div>';
    html += '<div class="series-body">';
    if (show.seasons.length > 1) {
      html += '<div class="season-tabs" role="tablist" aria-label="Temporadas">';
      show.seasons.forEach(function (s) {
        const active = s.number === activeSeason.number;
        html += '<button class="season-tab' + (active ? ' active' : '') + '" type="button" role="tab" aria-selected="' + active + '" data-action="set-season" data-season="' + s.number + '">' +
          'Temporada ' + s.number + ' <span style="opacity:.65">· ' + s.episodes.length + '</span></button>';
      });
      html += '</div>';
    }
    html += '<div class="episodes-list">';
    if (!activeSeason.episodes.length) {
      html += '<p class="episodes-empty">Nenhum episódio encontrado nesta temporada.</p>';
    } else {
      activeSeason.episodes.forEach(function (ep) {
        html += '<button class="episode-row" type="button" data-action="play-episode" data-show-id="' + esc(show.id) + '" data-id="' + esc(ep.id) + '">' +
          '<span class="ep-num">' + String(ep.episode).padStart(2, '0') + '</span>' +
          '<span class="ep-text"><strong>' + esc(ep.episodeTitle || ('Episódio ' + ep.episode)) + '</strong>' +
          '<small>Temporada ' + ep.season + ' · Episódio ' + ep.episode + ' · ' + esc(episodeCode(ep)) + '</small></span>' +
          '<span class="ep-play" aria-hidden="true">' + icon('play') + '</span>' +
        '</button>';
      });
    }
    html += '</div></div>';
    return html;
  }

  function openSeries(id, opts) {
    const show = findSeries(id);
    if (!show) return;
    const o = opts || {};
    const season = o.season != null ? o.season : (show.seasons.length ? show.seasons[0].number : 1);
    modalState.seriesId = show.id;
    modalState.season = season;
    openModal(seriesModalContentHTML(show, season), { label: 'Série ' + show.name, modalClass: 'modal-series', kind: 'series' });
    if (modalState.open) {
      modalState.seriesId = show.id;
      modalState.season = season;
    }
  }

  function rerenderSeriesModal() {
    const show = findSeries(modalState.seriesId);
    const modal = $('#modal-root .modal');
    if (!show || !modal) return null;
    modal.innerHTML = seriesModalContentHTML(show, modalState.season);
    return modal;
  }

  function setSeason(number) {
    if (!modalState.seriesId) return;
    const show = findSeries(modalState.seriesId);
    if (!show) return;
    const n = parseInt(number, 10);
    if (!show.seasons.some(function (s) { return s.number === n; })) return;
    modalState.season = n;
    const modal = rerenderSeriesModal();
    if (!modal) return;
    const body = modal.querySelector('.series-body');
    if (body) body.scrollTop = 0;
    requestAnimationFrame(function () {
      const tab = modal.querySelector('.season-tab.active');
      if (tab) { try { tab.focus({ preventScroll: true }); } catch (_) { /* ignora */ } }
    });
  }

  function openProgram(channelId, start) {
    if (!state.epg || !state.library) return;
    const ch = findLiveById(channelId);
    if (!ch) return;
    const listId = EPG.resolveChannelId(state.epg, ch);
    const list = EPG.listById(state.epg, listId);
    const target = Number(start);
    let program = null;
    for (let i = 0; i < list.length; i++) {
      if (Math.abs(list[i].start - target) < 1000) { program = list[i]; break; }
    }
    if (!program) { toast('Programa não encontrado no guia.', 'error'); return; }
    const now = Date.now();
    const isNow = now >= program.start && now < program.stop;
    const isPast = program.stop <= now;
    const statusLabel = isNow ? 'No ar agora' : isPast ? 'Já encerrado' : 'Em breve';
    const html = closeBtnHTML() +
      '<div class="modal-head"><span class="eyebrow">' + icon('calendar') + ' Programação</span>' +
      '<div class="program-detail-top" style="margin-top:10px">' +
        '<span class="detail-time">' + icon('clock') + ' ' + EPG.formatTime(program.start) + ' – ' + EPG.formatTime(program.stop) + '</span>' +
        '<span class="detail-channel">' + icon('tv') + ' ' + esc(ch.name) + '</span>' +
        '<span class="detail-channel">' + esc(statusLabel) + '</span>' +
      '</div>' +
      '<h2 class="program-detail-title">' + esc(program.title) + '</h2>' +
      '<p class="program-detail-desc">' + esc(program.desc || 'Sem descrição disponível para este programa.') + '</p>' +
      (program.category ? '<span class="program-detail-cat">' + esc(program.category) + '</span>' : '') +
      '<div class="program-detail-actions">' +
        '<button class="btn btn-primary" type="button" data-action="play-live" data-id="' + esc(ch.id) + '" data-queue="all" data-autofocus>' + icon('play') + ' Assistir ' + esc(ch.name) + ' agora</button>' +
        '<button class="btn btn-ghost" type="button" data-action="close-modal">Fechar</button>' +
      '</div></div>';
    openModal(html, { label: 'Detalhes do programa', kind: 'program' });
  }

  function kbd(text) { return '<kbd>' + esc(text) + '</kbd>'; }
  function shortcutRow(keysHtml, label) {
    return '<div class="shortcut-row"><span>' + esc(label) + '</span><span class="shortcut-keys">' + keysHtml + '</span></div>';
  }

  function openShortcuts() {
    let html = closeBtnHTML();
    html += '<div class="modal-head"><span class="eyebrow">' + icon('keyboard') + ' Controle remoto e teclado</span><h2>Atalhos</h2>' +
      '<p>Navegue pelo app com o controle remoto da TV, o teclado ou o mouse.</p></div>';
    html += '<div class="shortcuts-grid">';
    html += '<div class="shortcut-section">Navegação pelo app</div>';
    html += shortcutRow(kbd('↑') + kbd('↓') + kbd('←') + kbd('→'), 'Mover entre canais, botões e categorias');
    html += shortcutRow(kbd('Enter') + kbd('Espaço'), 'Selecionar o item em foco');
    html += shortcutRow(kbd('Esc'), 'Fechar janelas ou limpar a busca');
    html += shortcutRow(kbd('/'), 'Ir para a busca');
    html += shortcutRow(kbd('Tab'), 'Avançar entre campos de formulários');
    html += shortcutRow(kbd('1') + kbd('2') + kbd('3') + kbd('4') + kbd('5'), 'Ir para Ao vivo, Filmes, Séries, Favoritos e Guia');
    html += '<div class="shortcut-section">Dentro do player</div>';
    html += shortcutRow(kbd('Espaço') + kbd('K'), 'Reproduzir ou pausar');
    html += shortcutRow(kbd('↑') + kbd('↓'), 'Trocar de canal (ao vivo) ou ajustar o volume (filmes e séries)');
    html += shortcutRow(kbd('←') + kbd('→'), 'Ajustar o volume (ao vivo) ou voltar / avançar 10s (filmes e séries)');
    html += shortcutRow(kbd('PgUp') + kbd('PgDn'), 'Canal anterior / próximo (ao vivo)');
    html += shortcutRow(kbd('M'), 'Silenciar ou ativar o som');
    html += shortcutRow(kbd('F'), 'Entrar ou sair da tela cheia');
    html += shortcutRow(kbd('Esc') + kbd('Backspace'), 'Fechar o player');
    html += '</div>';
    html += '<p class="modal-foot-note">No controle remoto, use as setas para navegar e o botão central (OK) para selecionar. O botão Voltar fecha o player e as janelas.</p>';
    openModal(html, { label: 'Atalhos do controle', size: 'wide', kind: 'shortcuts' });
  }

  function confirmRemovePlaylist(id) {
    const pl = state.playlists.find(function (p) { return p.id === id; });
    if (!pl) return;
    const kind = modalState.kind;
    const active = state.activeId === id;
    openConfirm({
      title: 'Remover lista?',
      message: 'A lista "' + pl.name + '"' + (active ? ', os favoritos dela e o cache' : ' e o cache') + ' serão removidos deste dispositivo. Essa ação não pode ser desfeita.',
      confirmLabel: 'Remover',
      onConfirm: function () { removePlaylist(id, kind); }
    });
  }

  function confirmClearCache() {
    openConfirm({
      title: 'Limpar cache?',
      message: 'As listas e os guias salvos neste navegador serão baixados novamente quando necessário. Suas listas configuradas e favoritos são mantidos, mas listas de arquivo local precisarão ser adicionadas de novo.',
      confirmLabel: 'Limpar cache',
      onConfirm: async function () {
        await Store.cacheClear();
        toast('Cache limpo.', 'success');
        openSettings();
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Reprodutor                                                          */
  /* ------------------------------------------------------------------ */

  function ensurePlayer() {
    if (player) return player;
    player = new FluxPlayer({
      prefs: { volume: state.settings.volume, muted: state.settings.muted },
      getSubtitle: function (item) {
        if (!item || !state.epg) return '';
        try {
          const pair = EPG.nowNext(state.epg, item);
          if (pair.current) return 'Agora: ' + pair.current.title;
        } catch (_) { /* sem guia */ }
        return '';
      },
      onPrefsChange: function (prefs) {
        state.settings.volume = prefs.volume;
        state.settings.muted = !!prefs.muted;
        Store.saveSettings(state.settings);
      }
    });
    return player;
  }

  function openPlayer(queue, index) {
    if (!queue || !queue.length) return;
    closeModal({ restoreFocus: false, immediate: true });
    ensurePlayer().open(queue, index, { autoFullscreen: !!state.settings.autoFullscreen });
  }

  function playLive(itemOrId, opts) {
    if (!state.library) return;
    const o = opts || {};
    const item = typeof itemOrId === 'string' ? findLiveById(itemOrId) : itemOrId;
    if (!item) { toast('Canal não encontrado na lista atual.', 'error'); return; }
    let queue;
    if (o.all) {
      queue = state.library.live.slice();
    } else if (state.view === 'favorites') {
      queue = state.library.live.filter(function (it) { return state.favorites.has(it.id); });
    } else {
      queue = getLiveList();
    }
    let index = queue.indexOf(item);
    if (index === -1) {
      queue = state.library.live.slice();
      index = queue.indexOf(item);
    }
    if (index === -1) { queue = [item]; index = 0; }
    // Garante que o item clicado seja reproduzido mesmo se a ordem tiver mudado.
    openPlayer(queue, index);
  }

  function findMovie(id) {
    if (!state.library) return null;
    const list = state.library.movies;
    for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function playMovie(itemOrId) {
    if (!state.library) return;
    const item = typeof itemOrId === 'string' ? findMovie(itemOrId) : itemOrId;
    if (!item) { toast('Filme não encontrado na lista atual.', 'error'); return; }
    let queue = state.view === 'favorites'
      ? state.library.movies.filter(function (m) { return state.favorites.has(m.id); })
      : getMovieList();
    queue = queue.slice();
    let index = queue.indexOf(item);
    if (index === -1) { queue = [item]; index = 0; }
    openPlayer(queue, index);
  }

  function episodeWrapper(show, ep) {
    return {
      id: ep.id,
      kind: 'episode',
      name: ep.name,
      url: ep.url,
      logo: ep.logo || show.logo || '',
      group: ep.group || show.group || '',
      playTitle: show.name,
      playSubtitle: 'Temporada ' + ep.season + ' · Episódio ' + ep.episode + ' — ' + (ep.episodeTitle || ('Episódio ' + ep.episode)),
      showId: show.id,
      season: ep.season,
      episode: ep.episode,
      episodeTitle: ep.episodeTitle
    };
  }

  function playEpisode(showId, epId) {
    const show = findSeries(showId);
    if (!show) { toast('Série não encontrada na lista atual.', 'error'); return; }
    const eps = show.episodes;
    if (!eps.length) return;
    let index = 0;
    for (let i = 0; i < eps.length; i++) {
      if (eps[i].id === epId) { index = i; break; }
    }
    const queue = eps.map(function (ep) { return episodeWrapper(show, ep); });
    openPlayer(queue, index);
  }

  /* ------------------------------------------------------------------ */
  /* Eventos delegados                                                   */
  /* ------------------------------------------------------------------ */

  function clearSearch(keepFocus) {
    state.query = '';
    const input = $('#search-input');
    if (input) {
      input.value = '';
      if (keepFocus) { try { input.focus({ preventScroll: true }); } catch (_) { input.focus(); } }
    }
    const clearBtn = $('#search-clear');
    if (clearBtn) clearBtn.hidden = true;
    if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
    if (!state.library) return;
    resetViewLimits();
    renderView();
  }

  function resetViewLimits() {
    state.limits.live = PAGE_STEP;
    state.limits.movies = PAGE_STEP;
    state.limits.series = PAGE_STEP;
    state.limits.favLive = 24;
    state.limits.favMovies = 24;
    state.limits.favSeries = 24;
    state.guideLimit = GUIDE_STEP;
  }

  function onSearchInput(event) {
    const input = event.target;
    state.query = input.value;
    const clearBtn = $('#search-clear');
    if (clearBtn) clearBtn.hidden = !state.query;
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(function () {
      searchTimer = null;
      if (!state.library) return;
      resetViewLimits();
      renderView();
    }, 170);
  }

  function onDocumentClick(event) {
    const target = event.target;
    if (!target || !target.closest) return;

    const viewBtn = target.closest('[data-view]');
    if (viewBtn) {
      event.preventDefault();
      if (!viewBtn.disabled) setView(viewBtn.getAttribute('data-view'));
      return;
    }

    const actionEl = target.closest('[data-action]');
    if (!actionEl || actionEl.disabled) return;
    const action = actionEl.getAttribute('data-action');

    switch (action) {
      case 'onboarding-top':
        event.preventDefault();
        scrollPageTop();
        break;
      case 'go-home':
        event.preventDefault();
        if (state.library) { setView('live'); scrollPageTop(); }
        break;
      case 'focus-add': {
        event.preventDefault();
        const setup = $('#setup-card');
        const input = $('#onboarding-form .form-pane.active input:not([type="file"])');
        if (setup && setup.scrollIntoView) setup.scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (input) { try { input.focus({ preventScroll: true }); } catch (_) { input.focus(); } }
        break;
      }
      case 'load-demo':
        event.preventDefault();
        startDemo();
        break;
      case 'set-form-tab': {
        event.preventDefault();
        const form = actionEl.closest('form');
        if (form) setFormTab(form, actionEl.getAttribute('data-tab'));
        break;
      }
      case 'open-add':
        event.preventDefault();
        openAddModal();
        break;
      case 'open-playlists':
        event.preventDefault();
        openPlaylists();
        break;
      case 'open-settings':
        event.preventDefault();
        openSettings();
        break;
      case 'open-shortcuts':
        event.preventDefault();
        openShortcuts();
        break;
      case 'close-modal':
        event.preventDefault();
        closeModal();
        break;
      case 'confirm-yes': {
        event.preventDefault();
        const fn = modalState.onConfirm;
        closeModal({ restoreFocus: false, immediate: true });
        if (typeof fn === 'function') fn();
        break;
      }
      case 'confirm-no':
        event.preventDefault();
        closeModal();
        break;
      case 'clear-search':
        event.preventDefault();
        clearSearch(true);
        break;
      case 'refresh-list':
        event.preventDefault();
        refreshActiveList();
        break;
      case 'set-group':
        event.preventDefault();
        setGroup(actionEl.getAttribute('data-group'));
        break;
      case 'clear-filters':
        event.preventDefault();
        clearFilters();
        break;
      case 'go-view':
        event.preventDefault();
        setView(actionEl.getAttribute('data-target'));
        scrollPageTop();
        break;
      case 'load-more':
        event.preventDefault();
        loadMore(actionEl.getAttribute('data-key'), false);
        break;
      case 'load-more-guide':
        event.preventDefault();
        loadMoreGuide();
        break;
      case 'toggle-fav':
        event.preventDefault();
        event.stopPropagation();
        toggleFavorite(actionEl.getAttribute('data-id'));
        break;
      case 'play-live':
        event.preventDefault();
        playLive(actionEl.getAttribute('data-id'), { all: actionEl.getAttribute('data-queue') === 'all' });
        break;
      case 'play-movie':
        event.preventDefault();
        playMovie(actionEl.getAttribute('data-id'));
        break;
      case 'open-series':
        event.preventDefault();
        openSeries(actionEl.getAttribute('data-id'));
        break;
      case 'set-season':
        event.preventDefault();
        setSeason(actionEl.getAttribute('data-season'));
        break;
      case 'play-episode':
        event.preventDefault();
        playEpisode(actionEl.getAttribute('data-show-id'), actionEl.getAttribute('data-id'));
        break;
      case 'set-guide-day':
        event.preventDefault();
        setGuideDay(actionEl.getAttribute('data-day'));
        break;
      case 'toggle-guide-fav':
        event.preventDefault();
        toggleGuideFav();
        break;
      case 'reload-epg':
        event.preventDefault();
        loadEpg(true);
        break;
      case 'open-program':
        event.preventDefault();
        openProgram(actionEl.getAttribute('data-id'), actionEl.getAttribute('data-start'));
        break;
      case 'use-playlist':
        event.preventDefault();
        activatePlaylist(actionEl.getAttribute('data-id'), { toast: true });
        break;
      case 'remove-playlist':
        event.preventDefault();
        confirmRemovePlaylist(actionEl.getAttribute('data-id'));
        break;
      case 'clear-cache':
        event.preventDefault();
        confirmClearCache();
        break;
      default:
        break;
    }
  }

  function onDocumentSubmit(event) {
    const form = event.target;
    if (!form || !form.getAttribute) return;
    const kind = form.getAttribute('data-form');
    if (!kind) return;
    event.preventDefault();
    if (kind === 'playlist') handlePlaylistSubmit(form);
    else if (kind === 'epg') handleEpgSubmit(form);
    else if (kind === 'proxy') handleProxySubmit(form);
  }

  function onDocumentInput(event) {
    const t = event.target;
    if (!t) return;
    if (t.id === 'search-input') onSearchInput(event);
  }

  function onDocumentChange(event) {
    const t = event.target;
    if (!t || !t.matches) return;
    if (t.matches('[data-file-input]')) { setFileDisplay(t); return; }
    if (t.matches('[data-setting="autoFullscreen"]')) {
      state.settings.autoFullscreen = !!t.checked;
      Store.saveSettings(state.settings);
      toast(state.settings.autoFullscreen ? 'Tela cheia automática ativada.' : 'Tela cheia automática desativada.', 'info');
    }
  }

  /* ------------------------------------------------------------------ */
  /* Navegação espacial (controle remoto / setas do teclado)             */
  /* ------------------------------------------------------------------ */

  function isTextInput(el) {
    if (!el || !el.tagName) return false;
    const tag = el.tagName;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') return !/^(button|checkbox|radio|range|file|submit|reset|image|color)$/i.test(el.type || 'text');
    return !!el.isContentEditable;
  }

  function isBackKey(key) {
    return key === 'Escape' || key === 'GoBack' || key === 'BrowserBack' || key === 'XF86Back';
  }

  function visibleFocusables() {
    const inModal = modalState.open;
    const scope = inModal ? $('#modal-root') : document;
    if (!scope) return [];
    const selector = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const nodes = $$(selector, scope);
    const out = [];
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (el.closest('[hidden]')) continue;
      if (el.closest('#loader, #toasts, #player')) continue;
      if (!inModal && el.closest('#modal-root')) continue;
      if (inModal && !el.closest('#modal-root .modal')) continue;
      if (!inModal && el.closest('#onboarding') && $('#onboarding').hidden) continue;
      if (!inModal && el.closest('#shell') && $('#shell').hidden) continue;
      if (el.getAttribute('aria-hidden') === 'true') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      out.push(el);
    }
    return out;
  }

  function focusSpatial(el) {
    if (!el) return;
    document.body.classList.add('kbd-nav');
    try { el.focus({ preventScroll: true }); } catch (_) {
      try { el.focus(); } catch (__) { return; }
    }
    try {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
    } catch (_) {
      try { el.scrollIntoView(); } catch (__) { /* ignora */ }
    }
  }

  function spatialMove(direction) {
    direction = ({ ArrowDown: 'down', ArrowUp: 'up', ArrowLeft: 'left', ArrowRight: 'right' })[direction] || direction;
    const items = visibleFocusables();
    if (!items.length) return false;
    const current = document.activeElement;
    if (!current || items.indexOf(current) === -1) {
      if (modalState.open) { focusSpatial(items[0]); return true; }
      const preferred = $('#view-body .media-card') || $('#view-body [data-action]') || $('#search-input') || items[0];
      focusSpatial(items.indexOf(preferred) !== -1 ? preferred : items[0]);
      return true;
    }
    const curRect = current.getBoundingClientRect();
    const cx = curRect.left + curRect.width / 2;
    const cy = curRect.top + curRect.height / 2;
    let best = null, bestScore = Infinity;
    for (let i = 0; i < items.length; i++) {
      const el = items[i];
      if (el === current) continue;
      const r = el.getBoundingClientRect();
      const ex = r.left + r.width / 2;
      const ey = r.top + r.height / 2;
      const dx = ex - cx, dy = ey - cy;
      let primary, secondary, overlap;
      if (direction === 'down') {
        if (dy <= 4) continue;
        primary = Math.max(0, r.top - curRect.bottom);
        secondary = Math.abs(dx);
        overlap = Math.min(curRect.right, r.right) - Math.max(curRect.left, r.left);
      } else if (direction === 'up') {
        if (dy >= -4) continue;
        primary = Math.max(0, curRect.top - r.bottom);
        secondary = Math.abs(dx);
        overlap = Math.min(curRect.right, r.right) - Math.max(curRect.left, r.left);
      } else if (direction === 'right') {
        if (dx <= 4) continue;
        primary = Math.max(0, r.left - curRect.right);
        secondary = Math.abs(dy);
        overlap = Math.min(curRect.bottom, r.bottom) - Math.max(curRect.top, r.top);
      } else {
        if (dx >= -4) continue;
        primary = Math.max(0, curRect.left - r.right);
        secondary = Math.abs(dy);
        overlap = Math.min(curRect.bottom, r.bottom) - Math.max(curRect.top, r.top);
      }
      primary += Math.sqrt(dx * dx + dy * dy) * 0.06;
      let score = primary + secondary * (overlap > 0 ? 0.55 : 2.4);
      if (overlap > 0) score -= Math.min(overlap, 60) * 0.15;
      if (score < bestScore) { bestScore = score; best = el; }
    }
    if (!best) return false;
    focusSpatial(best);
    return true;
  }

  function trapModalTab(event) {
    const root = $('#modal-root');
    const items = focusableIn(root);
    if (!items.length) { event.preventDefault(); return; }
    const active = document.activeElement;
    const idx = items.indexOf(active);
    if (event.shiftKey) {
      if (idx <= 0) { event.preventDefault(); items[items.length - 1].focus(); }
    } else if (idx === -1 || idx === items.length - 1) {
      event.preventDefault();
      items[0].focus();
    }
  }

  function onDocumentKeyDown(event) {
    if (event.defaultPrevented) return;
    if (player && player.isOpen()) {
      if (player.handleKey(event)) event.preventDefault();
      return;
    }
    const key = event.key;
    const target = event.target;

    if (modalState.open) {
      if (isBackKey(key)) {
        event.preventDefault();
        closeModal();
        return;
      }
      if (key === 'Tab') { trapModalTab(event); return; }
      if (key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight') {
        if (isTextInput(target) || (target && target.closest && target.closest('select'))) return;
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (spatialMove(key)) event.preventDefault();
      }
      return;
    }

    if (isTextInput(target)) {
      if (isBackKey(key) && target && target.id === 'search-input') {
        if (target.value) { event.preventDefault(); clearSearch(true); }
        else { event.preventDefault(); target.blur(); }
      }
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    if (key === '/') {
      const search = $('#search-input');
      if (search && state.library && search.offsetParent !== null) {
        event.preventDefault();
        search.focus();
        search.select();
      }
      return;
    }

    if (key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight') {
      if (spatialMove(key)) event.preventDefault();
      return;
    }

    if (/^[1-5]$/.test(key) && state.library) {
      const map = { '1': 'live', '2': 'movies', '3': 'series', '4': 'favorites', '5': 'guide' };
      const view = map[key];
      if (view) { event.preventDefault(); setView(view); scrollPageTop(); }
    }
  }

  function bindDropzoneEvents() {
    document.addEventListener('dragover', function (event) {
      const dz = event.target && event.target.closest && event.target.closest('[data-dropzone]');
      if (!dz) return;
      event.preventDefault();
      dz.classList.add('dragover');
    });
    document.addEventListener('dragleave', function (event) {
      const dz = event.target && event.target.closest && event.target.closest('[data-dropzone]');
      if (!dz) return;
      if (event.relatedTarget && dz.contains(event.relatedTarget)) return;
      dz.classList.remove('dragover');
    });
    document.addEventListener('drop', function (event) {
      const dz = event.target && event.target.closest && event.target.closest('[data-dropzone]');
      if (!dz) return;
      event.preventDefault();
      dz.classList.remove('dragover');
      const input = dz.querySelector('input[type="file"]');
      const files = event.dataTransfer && event.dataTransfer.files;
      if (!input || !files || !files.length) return;
      try { input.files = files; } catch (_) { /* alguns navegadores bloqueiam */ }
      const form = input.form;
      if (form) setFormTab(form, 'file');
      setFileDisplay(input);
    });
  }

  function bindEvents() {
    document.addEventListener('click', onDocumentClick);
    document.addEventListener('submit', onDocumentSubmit);
    document.addEventListener('input', onDocumentInput);
    document.addEventListener('change', onDocumentChange);
    document.addEventListener('keydown', onDocumentKeyDown);
    document.addEventListener('pointerdown', function () {
      document.body.classList.remove('kbd-nav');
    }, true);
    document.addEventListener('error', function (event) {
      const t = event.target;
      if (!t || t.tagName !== 'IMG' || !t.hasAttribute('data-logo')) return;
      const box = t.closest('.card-art, .guide-logo');
      if (box) box.classList.add('logo-failed');
    }, true);
    const modalRoot = $('#modal-root');
    if (modalRoot) {
      modalRoot.addEventListener('mousedown', function (event) {
        if (event.target === modalRoot) closeModal();
      });
    }
    bindDropzoneEvents();
  }

  /* ------------------------------------------------------------------ */
  /* Inicialização                                                       */
  /* ------------------------------------------------------------------ */

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator) || !/^https?:$/.test(window.location.protocol)) return;
    const register = function () {
      try {
        navigator.serviceWorker.register('./sw.js').catch(function () { /* offline é opcional */ });
      } catch (_) { /* ignora */ }
    };
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });
  }

  async function init() {
    bindEvents();
    ensurePlayer();

    const stored = Store.loadPlaylists();
    state.playlists = stored.playlists;
    state.activeId = stored.activeId;
    state.favData = Store.loadFavorites();
    state.settings = Store.loadSettings();

    const form = $('#onboarding-form');
    if (form) form.innerHTML = playlistFormHTML({ context: 'onboarding' });

    const onboarding = $('#onboarding');
    const shell = $('#shell');
    if (onboarding) { onboarding.hidden = false; onboarding.style.display = ''; }
    if (shell) shell.hidden = true;
    const hasActive = state.activeId && state.playlists.some(function (p) { return p.id === state.activeId; });
    if (hasActive) {
      // applyActivePlaylist mostra o shell quando os dados estão prontos.
      const ok = await activatePlaylist(state.activeId, { toast: false });
      if (!ok) {
        if (onboarding) onboarding.hidden = false;
        if (shell) shell.hidden = true;
      }
    } else {
      state.activeId = null;
      state.library = null;
      if (onboarding) onboarding.hidden = false;
      if (shell) shell.hidden = true;
      document.title = 'FluxPlay — Sua TV, seus canais';
    }

    if (tickTimer) clearInterval(tickTimer);
    tickTimer = setInterval(tick, 20000);
    registerServiceWorker();
  }

  let tickTimer = null;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
