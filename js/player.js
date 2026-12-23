/* FluxPlay — reprodutor de vídeo com HLS.js, zapping, qualidade, EPG e atalhos de controle remoto. */
(function (global) {
  'use strict';

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function formatClock(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const total = Math.floor(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
    return m + ':' + String(s).padStart(2, '0');
  }

  function setIcon(button, name) {
    if (!button) return;
    const use = button.querySelector('use');
    if (use) use.setAttribute('href', '#i-' + name);
  }

  class FluxPlayer {
    constructor(options) {
      options = options || {};
      this.onGetSubtitle = options.getSubtitle || null;
      this.onPrefsChange = options.onPrefsChange || null;
      this.onClose = options.onClose || null;
      const prefs = options.prefs || {};
      this.prefs = {
        volume: Number.isFinite(+prefs.volume) ? clamp(+prefs.volume, 0, 1) : 0.9,
        muted: !!prefs.muted
      };

      this.el = document.getElementById('player');
      this.video = document.getElementById('video');
      this.stage = document.getElementById('player-stage');
      this.titleEl = document.getElementById('player-title');
      this.subtitleEl = document.getElementById('player-sub');
      this.badgeEl = document.getElementById('player-badge');
      this.spinner = document.getElementById('player-spinner');
      this.bigPlay = document.getElementById('player-big-play');
      this.errorBox = document.getElementById('player-error');
      this.errorText = document.getElementById('player-error-text');
      this.zapEl = document.getElementById('player-zap');
      this.livePill = document.getElementById('player-live-pill');
      this.seekWrap = document.getElementById('player-seek-wrap');
      this.seek = document.getElementById('seek');
      this.timeCur = document.getElementById('time-cur');
      this.timeDur = document.getElementById('time-dur');
      this.btnPlay = document.getElementById('btn-play');
      this.btnBack = document.getElementById('btn-back');
      this.btnPrev = document.getElementById('btn-prev');
      this.btnNext = document.getElementById('btn-next');
      this.btnMute = document.getElementById('btn-mute');
      this.vol = document.getElementById('vol');
      this.btnFullscreen = document.getElementById('btn-fullscreen');
      this.btnPip = document.getElementById('btn-pip');
      this.btnRetry = document.getElementById('btn-retry');
      this.btnErrorBack = document.getElementById('btn-error-back');
      this.qualityWrap = document.getElementById('player-quality-wrap');
      this.qualitySelect = document.getElementById('player-quality');

      this.queue = [];
      this.index = 0;
      this.currentItem = null;
      this.isLive = false;
      this.opts = {};
      this.hls = null;
      this.levels = [];
      this.session = 0;
      this.lastFocus = null;
      this.errorShown = false;
      this.loading = false;
      this.networkRetries = 0;
      this.mediaRetries = 0;
      this.hideTimer = null;
      this.retryTimer = null;
      this.loadTimer = null;
      this.zapTimer = null;
      this.subTimer = null;
      this.applyingPrefs = false;
      this.pipSupported = !!(document.pictureInPictureEnabled && typeof this.video.requestPictureInPicture === 'function');

      this._bind();
      this._syncVolumeUI();
      if (!this.pipSupported) this.btnPip.hidden = true;
    }

    _bind() {
      const self = this;

      this.btnBack.addEventListener('click', function () { self.close(); });
      if (this.btnErrorBack) this.btnErrorBack.addEventListener('click', function () { self.close(); });
      this.btnRetry.addEventListener('click', function () { self.retry(); });
      this.btnPlay.addEventListener('click', function () { self.togglePlay(); });
      this.btnPrev.addEventListener('click', function () { self.zap(-1); });
      this.btnNext.addEventListener('click', function () { self.zap(1); });
      this.btnMute.addEventListener('click', function () { self.toggleMute(); });
      this.btnFullscreen.addEventListener('click', function () { self.toggleFullscreen(); });
      this.btnPip.addEventListener('click', function () { self.togglePip(); });

      this.bigPlay.addEventListener('click', function (event) {
        event.stopPropagation();
        if (self.video.ended) {
          try { self.video.currentTime = 0; } catch (_) { /* ignora */ }
        }
        self.bigPlay.hidden = true;
        self._tryPlay();
      });

      this.vol.addEventListener('input', function () {
        self._setVolume(parseFloat(self.vol.value), true);
      });

      this.seek.addEventListener('input', function () {
        const duration = self.video.duration;
        if (!self.isLive && Number.isFinite(duration) && duration > 0) {
          const pct = parseFloat(self.seek.value);
          try { self.video.currentTime = (pct / 100) * duration; } catch (_) { /* ignora */ }
          self._updateProgress();
        }
      });

      this.qualitySelect.addEventListener('change', function () {
        if (!self.hls) return;
        const level = parseInt(self.qualitySelect.value, 10);
        try {
          self.hls.currentLevel = level;
          if (level === -1) self.hls.nextLoadLevel = -1;
        } catch (_) { /* ignora */ }
      });

      this.stage.addEventListener('click', function (event) {
        if (event.target && event.target.closest && event.target.closest('button')) return;
        self.togglePlay();
      });

      this.el.addEventListener('pointermove', function () {
        if (self.el.hidden) return;
        self._showControls();
      });
      this.el.addEventListener('pointerdown', function () {
        if (self.el.hidden) return;
        self._showControls();
      });

      this.video.addEventListener('play', function () {
        self._updatePlayIcon();
        self.bigPlay.hidden = true;
      });
      this.video.addEventListener('pause', function () {
        self._updatePlayIcon();
        if (!self.video.ended) self._showControls();
        self._clearTimer('hide');
      });
      this.video.addEventListener('playing', function () {
        self.loading = false;
        self._clearTimer('loadTimer');
        self.spinner.hidden = true;
        self._updatePlayIcon();
        self._scheduleControlsHide();
      });
      this.video.addEventListener('waiting', function () {
        if (!self.errorShown && !self.video.paused) self._showLoading();
      });
      this.video.addEventListener('canplay', function () {
        self.spinner.hidden = true;
        self._clearTimer('loadTimer');
      });
      this.video.addEventListener('timeupdate', function () { self._updateProgress(); });
      this.video.addEventListener('durationchange', function () { self._updateProgress(); });
      this.video.addEventListener('loadedmetadata', function () { self._updateProgress(); });
      this.video.addEventListener('volumechange', function () {
        self._syncVolumeUI();
        if (!self.applyingPrefs) self._persistPrefs();
      });
      this.video.addEventListener('ended', function () {
        if (self.isLive) {
          try { self.video.currentTime = 0; } catch (_) { /* ignora */ }
          self._tryPlay();
          return;
        }
        self._updatePlayIcon();
        self.bigPlay.hidden = false;
        setIcon(self.bigPlay, 'refresh');
        self._showControls();
        self._clearTimer('hide');
      });
      this.video.addEventListener('error', function () {
        if (self.hls || self.errorShown || self.loading) return;
        self._onVideoError();
      });

      document.addEventListener('fullscreenchange', function () { self._syncFullscreenUI(); });
      document.addEventListener('webkitfullscreenchange', function () { self._syncFullscreenUI(); });
      this.video.addEventListener('enterpictureinpicture', function () { self._syncPipUI(true); });
      this.video.addEventListener('leavepictureinpicture', function () { self._syncPipUI(false); });
    }

    isOpen() {
      return !this.el.hidden;
    }

    open(items, index, options) {
      if (!items || !items.length) return;
      options = options || {};
      this.lastFocus = document.activeElement && document.activeElement.focus ? document.activeElement : null;
      this.queue = items.slice();
      this.index = clamp(index || 0, 0, this.queue.length - 1);
      this.opts = options;
      this.session++;
      this.el.hidden = false;
      document.body.classList.add('player-open');
      this.el.classList.add('controls-visible');
      try { this.el.focus({ preventScroll: true }); } catch (_) { /* ignora */ }
      requestAnimationFrame(() => { if (!this.el.hidden) this.el.classList.add('open'); });
      if (options.autoFullscreen) this._requestFullscreen();
      this._loadCurrent();
    }

    close() {
      if (this.el.hidden) return;
      this.session++;
      this._clearAllTimers();
      this._stopMedia();
      if (this.spinner) this.spinner.hidden = true;
      this.errorBox.hidden = true;
      this.bigPlay.hidden = true;
      this.zapEl.hidden = true;
      this.el.classList.remove('open', 'controls-visible', 'has-error', 'is-live');
      const wasFull = this._isFullscreen();
      this.el.hidden = true;
      document.body.classList.remove('player-open');
      if (document.pictureInPictureElement === this.video) {
        try { document.exitPictureInPicture(); } catch (_) { /* ignora */ }
      }
      if (wasFull) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (exit) { try { const p = exit.call(document); if (p && p.catch) p.catch(function () {}); } catch (_) { /* ignora */ } }
      }
      const focusEl = this.lastFocus;
      this.lastFocus = null;
      if (focusEl && document.contains(focusEl)) {
        try { focusEl.focus({ preventScroll: true }); } catch (_) { /* ignora */ }
      }
      if (typeof this.onClose === 'function') this.onClose();
    }

    retry() {
      if (!this.isOpen() || !this.queue.length) return;
      this.session++;
      this._clearErrorUI();
      this._loadCurrent();
    }

    _clearTimer(name) {
      if (name === 'hide') { if (this.hideTimer) { clearTimeout(this.hideTimer); this.hideTimer = null; } return; }
      if (name === 'retry') { if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; } return; }
      if (name === 'loadTimer') { if (this.loadTimer) { clearTimeout(this.loadTimer); this.loadTimer = null; } return; }
      if (name === 'zap') { if (this.zapTimer) { clearTimeout(this.zapTimer); this.zapTimer = null; } return; }
      if (name === 'sub') { if (this.subTimer) { clearInterval(this.subTimer); this.subTimer = null; } return; }
    }

    _setTimer(name, fn, ms) {
      this._clearTimer(name);
      if (name === 'sub') this.subTimer = setInterval(fn, ms);
      else {
        const id = setTimeout(fn, ms);
        if (name === 'hide') this.hideTimer = id;
        else if (name === 'retry') this.retryTimer = id;
        else if (name === 'loadTimer') this.loadTimer = id;
        else if (name === 'zap') this.zapTimer = id;
      }
    }

    _clearAllTimers() {
      ['hide', 'retry', 'loadTimer', 'zap', 'sub'].forEach((n) => this._clearTimer(n));
    }

    _stopMedia() {
      this._clearTimer('retry');
      this._clearTimer('loadTimer');
      if (this.hls) {
        const hls = this.hls;
        this.hls = null;
        try { hls.destroy(); } catch (_) { /* ignora */ }
      }
      try { this.video.pause(); } catch (_) { /* ignora */ }
      try {
        this.video.removeAttribute('src');
        this.video.load();
      } catch (_) { /* ignora */ }
      this.video.loop = false;
      this.levels = [];
    }

    _clearErrorUI() {
      this.errorShown = false;
      this.errorBox.hidden = true;
      this.el.classList.remove('has-error');
    }

    _loadCurrent() {
      const token = this.session;
      const item = this.queue[this.index];
      if (!item) return;
      this.currentItem = item;
      this.isLive = item.kind === 'live';
      this.loading = true;
      this.errorShown = false;
      this.networkRetries = 0;
      this.mediaRetries = 0;
      this.levels = [];

      this._stopMedia();
      this.errorBox.hidden = true;
      this.el.classList.remove('has-error');
      this.el.classList.toggle('is-live', this.isLive);

      const title = item.playTitle || item.name || 'Sem título';
      this.titleEl.textContent = title;
      this.badgeEl.textContent = this.isLive ? 'AO VIVO' : (item.kind === 'episode' ? 'SÉRIE' : 'FILME');
      this.badgeEl.classList.toggle('is-vod', !this.isLive);
      this._updateSubtitle();
      this._clearTimer('sub');
      if (this.isLive) this._setTimer('sub', () => this._updateSubtitle(), 60000);

      const canZap = this.isLive && this.queue.length > 1;
      this.btnPrev.hidden = !canZap;
      this.btnNext.hidden = !canZap;
      this.btnPrev.setAttribute('aria-label', 'Canal anterior');
      this.btnNext.setAttribute('aria-label', 'Próximo canal');

      this.livePill.hidden = !this.isLive;
      this.seekWrap.hidden = this.isLive;
      this.seek.value = 0;
      this.seek.style.setProperty('--fill', '0%');
      this.timeCur.textContent = '0:00';
      this.timeDur.textContent = '0:00';

      this.qualityWrap.hidden = true;
      this.qualitySelect.innerHTML = '';
      this.btnPip.hidden = !this.pipSupported;
      this.bigPlay.hidden = true;
      setIcon(this.bigPlay, 'play');
      this.spinner.hidden = true;
      this.zapEl.hidden = true;

      this.applyingPrefs = true;
      this.video.volume = this.prefs.volume;
      this.video.muted = this.prefs.muted;
      this.applyingPrefs = false;
      this._syncVolumeUI();
      this._updatePlayIcon();
      this.el.classList.add('controls-visible');
      this._clearTimer('hide');

      if (!item.url) {
        this._showError('Este item não possui um endereço de vídeo.');
        return;
      }
      if (global.location.protocol === 'https:' && /^http:\/\//i.test(item.url)) {
        this._showError('Este canal usa um endereço HTTP sem criptografia. Como o app está em HTTPS, o navegador bloqueia a reprodução. Acesse o app por HTTP/localhost ou use uma lista com HTTPS.');
        return;
      }

      this._showLoading();
      this._setTimer('loadTimer', () => {
        if (token !== this.session || this.errorShown) return;
        if (this.video.readyState >= 2 && !this.video.paused) return;
        this._showError(this.isLive
          ? 'O canal demorou para responder. Ele pode estar fora do ar, sobrecarregado ou bloquear a reprodução no navegador (CORS).'
          : 'O vídeo demorou para carregar. Verifique sua conexão e tente novamente.');
      }, 30000);

      const url = String(item.url).trim();
      const cleanUrl = url.split('#')[0];
      const isHls = /\.m3u8(\?|$)/i.test(cleanUrl) || /[?&](output|format)=m3u8/i.test(cleanUrl) || /(\.ism\/.*\.m3u8|\/hls\/)/i.test(cleanUrl);
      if (isHls) this._loadHls(url, token);
      else this._loadDirect(url, token);
    }

    _loadHls(url, token) {
      const Hls = global.Hls;
      if (Hls && Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          backBufferLength: 90,
          maxBufferLength: 30,
          maxMaxBufferLength: 60,
          startLevel: -1,
          manifestLoadingTimeOut: 12000,
          manifestLoadingMaxRetry: 1,
          levelLoadingTimeOut: 14000,
          levelLoadingMaxRetry: 2,
          fragLoadingTimeOut: 25000,
          fragLoadingMaxRetry: 2
        });
        this.hls = hls;
        hls.on(Hls.Events.MEDIA_ATTACHED, () => {
          if (token !== this.session) return;
          try { hls.loadSource(url); } catch (_) { /* ignora */ }
        });
        hls.on(Hls.Events.MANIFEST_PARSED, (event, data) => {
          if (token !== this.session) return;
          this.loading = false;
          this._clearTimer('loadTimer');
          this._populateQuality((data && data.levels) || []);
          this.video.loop = this.isLive;
          this._tryPlay();
        });
        hls.on(Hls.Events.ERROR, (event, data) => {
          if (token !== this.session) return;
          this._onHlsError(data, url, token);
        });
        hls.attachMedia(this.video);
      } else if (this.video.canPlayType('application/vnd.apple.mpegurl')) {
        this.loading = false;
        this.video.loop = this.isLive;
        this.video.src = url;
        this.video.load();
        this._tryPlay();
      } else {
        this._showError('Seu navegador não oferece suporte a transmissões HLS (.m3u8). Use uma versão atualizada do Chrome, Edge, Firefox ou Safari.');
      }
    }

    _loadDirect(url, token) {
      this.loading = false;
      this.video.loop = false;
      this.video.src = url;
      this.video.load();
      this._tryPlay();
    }

    _tryPlay() {
      const token = this.session;
      let promise;
      try { promise = this.video.play(); } catch (err) {
        this._handlePlayRejection(err, token);
        return;
      }
      if (promise && typeof promise.catch === 'function') {
        promise.catch((err) => this._handlePlayRejection(err, token));
      }
    }

    _handlePlayRejection(err, token) {
      if (token !== this.session) return;
      const name = err && err.name;
      if (name === 'AbortError') return;
      if (name === 'NotAllowedError') {
        this.loading = false;
        this.spinner.hidden = true;
        this._clearTimer('loadTimer');
        this.bigPlay.hidden = false;
        setIcon(this.bigPlay, 'play');
        this._showControls();
        return;
      }
      if (!this.errorShown) {
        this._showError('Não foi possível iniciar a reprodução. O formato pode não ser compatível com este navegador ou o canal pode estar indisponível.');
      }
    }

    _populateQuality(levels) {
      this.levels = levels || [];
      if (!this.levels.length) {
        this.qualityWrap.hidden = true;
        this.qualitySelect.innerHTML = '';
        return;
      }
      const parts = ['<option value="-1">Automática</option>'];
      this.levels.forEach(function (level, index) {
        let label;
        if (level.height) label = level.height + 'p';
        else if (level.bitrate) label = Math.round(level.bitrate / 1000) + ' kbps';
        else label = 'Nível ' + (index + 1);
        if (level.frameRate && level.height) label += ' · ' + Math.round(level.frameRate) + ' fps';
        parts.push('<option value="' + index + '">' + label + '</option>');
      });
      this.qualitySelect.innerHTML = parts.join('');
      this.qualitySelect.value = '-1';
      this.qualityWrap.hidden = false;
    }

    _onHlsError(data, url, token) {
      if (!data || !data.fatal || token !== this.session) return;
      const Hls = global.Hls;
      const details = String(data.details || '');
      const type = data.type;
      if (type === Hls.ErrorTypes.MEDIA_ERROR) {
        if (this.mediaRetries < 1 && this.hls) {
          this.mediaRetries++;
          this._showLoading();
          try { this.hls.recoverMediaError(); } catch (_) { /* ignora */ }
          return;
        }
        this._showError('Não foi possível decodificar este vídeo. O codec ou contêiner pode não ser compatível com o navegador.');
        return;
      }
      if (type === Hls.ErrorTypes.NETWORK_ERROR) {
        const isManifest = /manifest|levelLoad|levelEmpty|levelParsing/i.test(details);
        const maxRetries = isManifest ? 1 : 2;
        if (this.networkRetries < maxRetries && this.hls) {
          this.networkRetries++;
          this._showLoading();
          this._setTimer('retry', () => {
            if (token !== this.session || !this.hls) return;
            try {
              if (isManifest) this.hls.loadSource(url);
              else this.hls.startLoad();
            } catch (_) { /* ignora */ }
          }, 900 * this.networkRetries);
          return;
        }
        let message = 'Não foi possível carregar o canal. Verifique sua conexão e tente novamente.';
        if (/manifest|levelLoad|levelEmpty|levelParsing/i.test(details)) {
          message = 'O canal não respondeu. Ele pode estar fora do ar, expirado ou bloquear a reprodução no navegador (CORS).';
        } else if (/fragLoad|fragParsing/i.test(details)) {
          message = 'A transmissão foi interrompida. O servidor do canal pode estar lento ou indisponível no momento.';
        } else if (/keyLoad|keySystem/i.test(details)) {
          message = 'Este conteúdo exige uma chave de acesso ou DRM que o navegador não conseguiu carregar.';
        }
        this._showError(message);
        return;
      }
      this._showError('Não foi possível reproduzir este conteúdo neste navegador.');
    }

    _onVideoError() {
      const err = this.video.error;
      let message = 'Não foi possível reproduzir este vídeo.';
      if (err) {
        if (err.code === 2) message = 'Falha de rede ao carregar o vídeo. Verifique sua conexão ou tente novamente.';
        else if (err.code === 3) message = 'Não foi possível decodificar o vídeo. O codec pode não ser compatível com este navegador.';
        else if (err.code === 4) message = 'O formato deste vídeo não é compatível com o navegador (pode ser MKV, AVI ou um codec não suportado).';
      }
      this._showError(message);
    }

    _showLoading() {
      if (this.errorShown) return;
      this.spinner.hidden = false;
      this.bigPlay.hidden = true;
      this.el.classList.add('controls-visible');
      this._clearTimer('hide');
    }

    _showError(message) {
      if (this.errorShown) return;
      this.errorShown = true;
      this.loading = false;
      this._clearTimer('loadTimer');
      this._clearTimer('retry');
      this._clearTimer('hide');
      this.spinner.hidden = true;
      this.bigPlay.hidden = true;
      this.errorText.textContent = message;
      this.errorBox.hidden = false;
      this.el.classList.add('has-error', 'controls-visible');
      this._stopMedia();
      this._updatePlayIcon();
    }

    _showZap() {
      const item = this.currentItem;
      if (!item) return;
      let text = item.playTitle || item.name || '';
      if (item.kind === 'live' && item.num != null) text = 'Canal ' + item.num + ' · ' + text;
      this.zapEl.textContent = text;
      this.zapEl.hidden = false;
      this.zapEl.classList.remove('show');
      // Força um reflow para reiniciar a animação.
      void this.zapEl.offsetWidth;
      this.zapEl.classList.add('show');
      this._clearTimer('zap');
      this._setTimer('zap', () => { this.zapEl.hidden = true; }, 2400);
    }

    zap(delta) {
      if (!this.isOpen() || !this.isLive || this.queue.length < 2) return;
      const n = this.queue.length;
      const next = (this.index + delta + n) % n;
      if (next === this.index) return;
      this.index = next;
      this.session++;
      this._loadCurrent();
      this._showZap();
    }

    _updateSubtitle() {
      const item = this.currentItem;
      if (!item) return;
      let extra = '';
      if (this.isLive && typeof this.onGetSubtitle === 'function') {
        try { extra = this.onGetSubtitle(item) || ''; } catch (_) { extra = ''; }
      }
      const base = item.playSubtitle || item.group || '';
      const parts = [];
      if (base) parts.push(base);
      if (extra) parts.push(extra);
      this.subtitleEl.textContent = parts.join(' · ') || ' ';
    }

    _updatePlayIcon() {
      const ended = this.video.ended && !this.isLive;
      let icon = 'play';
      let label = 'Reproduzir';
      if (ended) {
        icon = 'refresh';
        label = 'Reproduzir novamente';
      } else if (!this.video.paused) {
        icon = 'pause';
        label = 'Pausar';
      }
      setIcon(this.btnPlay, icon);
      this.btnPlay.setAttribute('aria-label', label);
      this.btnPlay.setAttribute('title', label + ' (Espaço)');
    }

    togglePlay() {
      if (!this.isOpen() || this.errorShown) return;
      this._showControls();
      if (this.video.paused || this.video.ended) {
        if (this.video.ended) {
          try { this.video.currentTime = 0; } catch (_) { /* ignora */ }
        }
        this.bigPlay.hidden = true;
        this._tryPlay();
      } else {
        this.video.pause();
      }
    }

    _seekBy(seconds) {
      if (this.isLive) return;
      const duration = this.video.duration;
      if (!Number.isFinite(duration) || duration <= 0) return;
      try { this.video.currentTime = clamp((this.video.currentTime || 0) + seconds, 0, Math.max(0, duration - 0.25)); } catch (_) { /* ignora */ }
      this._updateProgress();
      this._showControls();
    }

    _updateProgress() {
      if (this.isLive || !this.seek) return;
      const duration = this.video.duration;
      const current = this.video.currentTime || 0;
      this.timeCur.textContent = formatClock(current);
      if (Number.isFinite(duration) && duration > 0) {
        const pct = clamp((current / duration) * 100, 0, 100);
        this.seek.value = String(pct);
        this.seek.style.setProperty('--fill', pct + '%');
        this.seek.disabled = false;
        this.timeDur.textContent = formatClock(duration);
      } else {
        this.seek.value = '0';
        this.seek.style.setProperty('--fill', '0%');
        this.timeDur.textContent = '0:00';
        this.seek.disabled = true;
      }
    }

    _setVolume(value, fromUser) {
      const v = clamp(Number.isFinite(value) ? value : 0, 0, 1);
      this.video.volume = v;
      if (fromUser) {
        if (v > 0 && this.video.muted) this.video.muted = false;
        this.prefs.volume = v;
        this.prefs.muted = this.video.muted;
        this._persistPrefs();
      }
      this._syncVolumeUI();
      this._showControls();
    }

    _changeVolumeBy(delta) {
      this._setVolume(clamp((this.video.volume || 0) + delta, 0, 1), true);
      if (this.video.muted && delta > 0) {
        this.video.muted = false;
        this._syncVolumeUI();
        this._persistPrefs();
      }
    }

    toggleMute() {
      this.video.muted = !this.video.muted;
      if (!this.video.muted && this.video.volume === 0) this.video.volume = 0.5;
      this.prefs.muted = this.video.muted;
      this.prefs.volume = this.video.volume;
      this._syncVolumeUI();
      this._persistPrefs();
      this._showControls();
    }

    _syncVolumeUI() {
      const volume = this.video.muted ? 0 : (this.video.volume || 0);
      this.vol.value = String(volume);
      this.vol.style.setProperty('--fill', Math.round(volume * 100) + '%');
      let icon = 'volume-2';
      if (this.video.muted || volume === 0) icon = 'volume-x';
      else if (volume < 0.5) icon = 'volume-1';
      else if (volume < 0.85) icon = 'volume-2';
      setIcon(this.btnMute, icon);
      const label = this.video.muted || volume === 0 ? 'Ativar som' : 'Silenciar';
      this.btnMute.setAttribute('aria-label', label);
      this.btnMute.setAttribute('title', label + ' (M)');
    }

    _persistPrefs() {
      this.prefs.volume = this.video.volume;
      this.prefs.muted = this.video.muted;
      if (typeof this.onPrefsChange === 'function') {
        this.onPrefsChange({ volume: this.video.volume, muted: this.video.muted });
      }
    }

    _showControls() {
      if (!this.isOpen()) return;
      this.el.classList.add('controls-visible');
      this._scheduleControlsHide();
    }

    _scheduleControlsHide() {
      this._clearTimer('hide');
      if (!this.isOpen() || this.video.paused || this.errorShown) return;
      this._setTimer('hide', () => {
        if (!this.isOpen() || this.video.paused || this.errorShown) return;
        const active = document.activeElement;
        if (active && active !== this.video && active !== this.el && this.el.contains(active) &&
            active.closest && active.closest('.player-top, .player-bottom')) {
          this._scheduleControlsHide();
          return;
        }
        this.el.classList.remove('controls-visible');
      }, 3600);
    }

    _isFullscreen() {
      return document.fullscreenElement === this.el || document.webkitFullscreenElement === this.el;
    }

    _requestFullscreen() {
      if (this._isFullscreen()) return Promise.resolve();
      const request = this.el.requestFullscreen || this.el.webkitRequestFullscreen;
      if (request) {
        try {
          const result = request.call(this.el);
          if (result && typeof result.catch === 'function') return result.catch(function () {});
          return Promise.resolve();
        } catch (_) { /* ignora */ }
      }
      if (this.video.webkitEnterFullscreen) {
        try { this.video.webkitEnterFullscreen(); } catch (_) { /* ignora */ }
      }
      return Promise.resolve();
    }

    toggleFullscreen() {
      if (this._isFullscreen()) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (exit) {
          try { const p = exit.call(document); if (p && p.catch) p.catch(function () {}); } catch (_) { /* ignora */ }
        }
      } else {
        this._requestFullscreen();
      }
      this._showControls();
    }

    _syncFullscreenUI() {
      const full = this._isFullscreen();
      setIcon(this.btnFullscreen, full ? 'minimize' : 'maximize');
      const label = full ? 'Sair da tela cheia' : 'Tela cheia';
      this.btnFullscreen.setAttribute('aria-label', label);
      this.btnFullscreen.setAttribute('title', label + ' (F)');
    }

    _syncPipUI(active) {
      setIcon(this.btnPip, active ? 'pip-off' : 'pip');
      const label = active ? 'Sair do Picture-in-picture' : 'Picture-in-picture';
      this.btnPip.setAttribute('aria-label', label);
      this.btnPip.setAttribute('title', label);
    }

    togglePip() {
      if (!this.pipSupported) return;
      const self = this;
      try {
        if (document.pictureInPictureElement) {
          const p = document.exitPictureInPicture();
          if (p && p.catch) p.catch(function () {});
        } else {
          const p = this.video.requestPictureInPicture();
          if (p && p.catch) p.catch(function () { self._syncPipUI(false); });
        }
      } catch (_) { /* ignora */ }
    }

    handleKey(event) {
      if (!this.isOpen()) return false;
      const key = event.key;
      const target = event.target;
      const isField = target && target.closest && target.closest('input, select, textarea');
      const isButton = target && target.closest && target.closest('button');
      const isBack = key === 'Escape' || key === 'Backspace' || key === 'GoBack' || key === 'BrowserBack' || key === 'XF86Back';

      if (isField) {
        if (isBack) { this.close(); return true; }
        return false;
      }
      if (isBack) { this.close(); return true; }
      if (isButton && (key === ' ' || key === 'Spacebar' || key === 'Enter')) return false;

      switch (key) {
        case ' ':
        case 'Spacebar':
        case 'k':
        case 'K':
        case 'Enter':
          this.togglePlay();
          return true;
        case 'm':
        case 'M':
          this.toggleMute();
          return true;
        case 'f':
        case 'F':
          this.toggleFullscreen();
          return true;
        case 'ArrowUp':
          if (this.isLive) this.zap(-1); else this._changeVolumeBy(0.05);
          return true;
        case 'ArrowDown':
          if (this.isLive) this.zap(1); else this._changeVolumeBy(-0.05);
          return true;
        case 'ArrowLeft':
          if (this.isLive) this._changeVolumeBy(-0.05); else this._seekBy(-10);
          return true;
        case 'ArrowRight':
          if (this.isLive) this._changeVolumeBy(0.05); else this._seekBy(10);
          return true;
        case 'PageUp':
        case 'ChannelUp':
        case 'MediaTrackPrevious':
          if (!this.isLive) return false;
          this.zap(-1);
          return true;
        case 'PageDown':
        case 'ChannelDown':
        case 'MediaTrackNext':
          if (!this.isLive) return false;
          this.zap(1);
          return true;
        default:
          return false;
      }
    }
  }

  global.FluxPlayer = FluxPlayer;
})(window);
