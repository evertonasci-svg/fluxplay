/* FluxPlay — persistência local (configurações em localStorage, cache grande em IndexedDB). */
(function (global) {
  'use strict';

  const KEYS = {
    playlists: 'fluxplay:playlists:v1',
    favorites: 'fluxplay:favorites:v1',
    settings: 'fluxplay:settings:v1'
  };

  const DEFAULT_SETTINGS = {
    proxyUrl: '',
    autoFullscreen: false,
    volume: 0.9,
    muted: false
  };

  function readJSON(key, fallback) {
    try {
      const raw = global.localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed == null ? fallback : parsed;
    } catch (_) {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try {
      global.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (_) {
      return false;
    }
  }

  function loadPlaylists() {
    const data = readJSON(KEYS.playlists, { playlists: [], activeId: null });
    const playlists = Array.isArray(data.playlists) ? data.playlists.filter(function (p) {
      return p && typeof p.id === 'string' && typeof p.type === 'string' && typeof p.name === 'string';
    }) : [];
    let activeId = typeof data.activeId === 'string' ? data.activeId : null;
    if (!playlists.some(function (p) { return p.id === activeId; })) activeId = playlists.length ? playlists[0].id : null;
    return { playlists: playlists, activeId: activeId };
  }

  function savePlaylists(playlists, activeId) {
    return writeJSON(KEYS.playlists, { playlists: playlists, activeId: activeId });
  }

  function loadFavorites() {
    const data = readJSON(KEYS.favorites, {});
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  }

  function saveFavorites(data) {
    return writeJSON(KEYS.favorites, data || {});
  }

  function loadSettings() {
    const data = readJSON(KEYS.settings, {});
    const out = Object.assign({}, DEFAULT_SETTINGS, data && typeof data === 'object' ? data : {});
    out.volume = Number.isFinite(+out.volume) ? Math.min(1, Math.max(0, +out.volume)) : DEFAULT_SETTINGS.volume;
    out.muted = !!out.muted;
    out.autoFullscreen = !!out.autoFullscreen;
    out.proxyUrl = typeof out.proxyUrl === 'string' ? out.proxyUrl.trim() : '';
    return out;
  }

  function saveSettings(settings) {
    return writeJSON(KEYS.settings, Object.assign({}, DEFAULT_SETTINGS, settings || {}));
  }

  function uid(prefix) {
    return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  /* ----------------------------- IndexedDB ----------------------------- */

  const DB_NAME = 'fluxplay-db';
  const DB_VERSION = 1;
  const STORE_NAME = 'cache';
  const memoryFallback = new Map();
  let dbPromise = null;
  let idbDisabled = !('indexedDB' in global);

  function openDb() {
    if (idbDisabled) return Promise.reject(new Error('IndexedDB indisponível'));
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      let request;
      try {
        request = global.indexedDB.open(DB_NAME, DB_VERSION);
      } catch (err) {
        reject(err);
        return;
      }
      request.onupgradeneeded = function () {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error || new Error('Falha ao abrir o cache')); };
      request.onblocked = function () { reject(new Error('Cache bloqueado por outra aba')); };
    });
    dbPromise.catch(function () {
      dbPromise = null;
      idbDisabled = true;
    });
    return dbPromise;
  }

  function cacheGet(key) {
    if (idbDisabled) return Promise.resolve(memoryFallback.has(key) ? memoryFallback.get(key) : null);
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = function () { resolve(req.result === undefined ? null : req.result); };
        req.onerror = function () { reject(req.error || new Error('Falha ao ler o cache')); };
      });
    }).catch(function () {
      return memoryFallback.has(key) ? memoryFallback.get(key) : null;
    });
  }

  function cacheSet(key, value) {
    if (idbDisabled) { memoryFallback.set(key, value); return Promise.resolve(true); }
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(value, key);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { reject(tx.error || new Error('Falha ao gravar no cache')); };
        tx.onabort = function () { reject(tx.error || new Error('Falha ao gravar no cache')); };
      });
    }).catch(function () {
      memoryFallback.set(key, value);
      return false;
    });
  }

  function cacheDelete(key) {
    if (idbDisabled) { memoryFallback.delete(key); return Promise.resolve(true); }
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(key);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { reject(tx.error || new Error('Falha ao apagar do cache')); };
      });
    }).catch(function () { memoryFallback.delete(key); return false; });
  }

  function cacheDeletePrefix(prefix) {
    if (idbDisabled) {
      Array.from(memoryFallback.keys()).forEach(function (k) { if (k.indexOf(prefix) === 0) memoryFallback.delete(k); });
      return Promise.resolve(true);
    }
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.openCursor();
        req.onsuccess = function () {
          const cursor = req.result;
          if (!cursor) return;
          if (String(cursor.key).indexOf(prefix) === 0) cursor.delete();
          cursor.continue();
        };
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { reject(tx.error || new Error('Falha ao limpar o cache')); };
      });
    }).catch(function () { return false; });
  }

  function cacheClear() {
    memoryFallback.clear();
    if (idbDisabled) return Promise.resolve(true);
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { reject(tx.error || new Error('Falha ao limpar o cache')); };
      });
    }).catch(function () { return false; });
  }

  global.FluxStore = {
    KEYS: KEYS,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    loadPlaylists: loadPlaylists,
    savePlaylists: savePlaylists,
    loadFavorites: loadFavorites,
    saveFavorites: saveFavorites,
    loadSettings: loadSettings,
    saveSettings: saveSettings,
    uid: uid,
    cacheGet: cacheGet,
    cacheSet: cacheSet,
    cacheDelete: cacheDelete,
    cacheDeletePrefix: cacheDeletePrefix,
    cacheClear: cacheClear
  };
})(window);
