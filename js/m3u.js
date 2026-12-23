/* FluxPlay — leitor de listas M3U/M3U8, organizador de canais e catálogo demo. */
(function (global) {
  'use strict';

  const GROUP_ALL = '__all__';

  const RE_SERIES_GROUP = /(^|[^a-z])(series?|seriados?|novelas?|doramas?|animes?|animacoes?|sitcoms?)([^a-z]|$)/;
  const RE_MOVIE_GROUP = /(^|[^a-z])(filmes?|movies?|peliculas?|cinema|vod|lancamentos?)([^a-z]|$)/;
  const RE_LIVE_GROUP = /(^|[^a-z])(canais?|tv|ao vivo|live|esportes?|noticias?|infantis?|abertos?|fechados?|24h|24 horas|documentarios?)([^a-z]|$)/;
  const RE_VOD_EXT = /\.(mp4|mkv|avi|mov|webm|m4v|wmv|flv|mpg|mpeg|ogv)$/i;

  const EPISODE_PATTERNS = [
    {
      re: /^(.*?)[\s._\-–—]*[sS](\d{1,2})[\s._\-]*[eE][pP]?(\d{1,3})(?=$|[\s._\-–—:(\[])(.*)$/,
      season: 2, episode: 3, rest: 4
    },
    {
      re: /^(.*?)[\s._\-–—]+(\d{1,2})\s?[xX]\s?(\d{1,2})(?=$|[\s._\-–—:(\[])(.*)$/,
      season: 2, episode: 3, rest: 4
    },
    {
      re: /^(.*?)[\s._\-–—]+(?:temporada|season|temp\.?)[\s._\-]*(\d{1,2})[\s._\-]*(?:epis[oó]dio|ep\.?|e)[\s._\-]*(\d{1,3})(?=$|[\s._\-–—:(\[])(.*)$/i,
      season: 2, episode: 3, rest: 4
    },
    {
      re: /^(.*?)[\s._\-–—]+(?:epis[oó]dio|ep\.?)[\s._\-]*(\d{1,3})(?=$|[\s._\-–—:(\[])(.*)$/i,
      season: -1, episode: 2, rest: 3
    }
  ];

  function normalize(value) {
    return String(value == null ? '' : value)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  function hash(str) {
    const s = String(str == null ? '' : str);
    let h = 2166136261 >>> 0;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function decodeEntities(value) {
    const named = {
      amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
      ordf: 'ª', ordm: 'º', hellip: '…', ndash: '–', mdash: '—',
      lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•'
    };
    return String(value == null ? '' : value).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, function (match, code) {
      if (code.charAt(0) === '#') {
        const isHex = code.charAt(1).toLowerCase() === 'x';
        const num = parseInt(code.slice(isHex ? 2 : 1), isHex ? 16 : 10);
        if (Number.isFinite(num) && num > 0 && num <= 0x10ffff) {
          try { return String.fromCodePoint(num); } catch (_) { return match; }
        }
        return match;
      }
      const found = named[code.toLowerCase()];
      return found === undefined ? match : found;
    });
  }

  function cleanText(value) {
    return decodeEntities(String(value == null ? '' : value).replace(/<[^>]*>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
  }

  function cleanGroup(value) {
    return cleanText(value).replace(/^[\s|•·\-–—]+|[\s|•·\-–—]+$/g, '').trim();
  }

  function cleanShowName(value) {
    return cleanText(value)
      .replace(/^[\s\-–—:|•·]+|[\s\-–—:|•·]+$/g, '')
      .replace(/\s*[-–—:|]\s*$/, '')
      .trim();
  }

  function cleanUrl(url) {
    return String(url == null ? '' : url).trim();
  }

  function safeLogo(value) {
    const v = cleanUrl(value).replace(/^['"]|['"]$/g, '');
    if (!v || v === '-' || v.toLowerCase() === 'null') return '';
    if (/^(https?:)?\/\//i.test(v) || /^data:image\//i.test(v)) {
      return v.startsWith('//') ? 'https:' + v : v;
    }
    return '';
  }

  function isPlayableUrl(url) {
    return /^(https?|rtmp|rtsp|mms|udp|rtp|file|blob):/i.test(url) || /^[a-z0-9.-]+\.[a-z]{2,}(:\d+)?\//i.test(url);
  }

  function decodeBuffer(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (!bytes.length) return '';
    try {
      if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
        return new TextDecoder('utf-8').decode(bytes.subarray(3));
      }
      if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
        return new TextDecoder('utf-16le').decode(bytes.subarray(2));
      }
      if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
        return new TextDecoder('utf-16be').decode(bytes.subarray(2));
      }
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch (_) {
        return new TextDecoder('windows-1252').decode(bytes);
      }
    } catch (_) {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }

  function findCommaOutsideQuotes(str) {
    let quote = '';
    for (let i = 0; i < str.length; i++) {
      const ch = str.charAt(i);
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ',') {
        return i;
      }
    }
    return -1;
  }

  function parseAttributes(str) {
    const attrs = {};
    const re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s,]+))/g;
    let m;
    while ((m = re.exec(str))) {
      attrs[m[1].toLowerCase()] = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : m[4]);
    }
    return attrs;
  }

  function parseExtinf(line) {
    let body = line.replace(/^#EXTINF:\s*/i, '');
    const comma = findCommaOutsideQuotes(body);
    let attrPart = body;
    let rawName = '';
    if (comma >= 0) {
      attrPart = body.slice(0, comma);
      rawName = body.slice(comma + 1);
    }
    attrPart = attrPart.replace(/^\s*-?\d+(?:\.\d+)?\s*/, '');
    const attrs = parseAttributes(attrPart);
    const name = cleanText(rawName) || cleanText(attrs['tvg-name']) || cleanText(attrs['title']) || '';
    return { attrs, name };
  }

  function deriveNameFromUrl(url) {
    try {
      const clean = String(url).split('?')[0].split('#')[0];
      const parts = clean.split('/').filter(Boolean);
      let last = parts.length ? parts[parts.length - 1] : '';
      last = decodeURIComponent(last).replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_\-.]+/g, ' ').trim();
      if (last && !/^(get|play|live|index|stream|watch)$/i.test(last)) return last;
      return new URL(url).hostname.replace(/^www\./, '');
    } catch (_) {
      return 'Canal sem nome';
    }
  }

  function parseEpisode(name) {
    const raw = String(name || '').trim();
    if (!raw) return null;
    for (let i = 0; i < EPISODE_PATTERNS.length; i++) {
      const p = EPISODE_PATTERNS[i];
      const m = p.re.exec(raw);
      if (!m) continue;
      const showName = cleanShowName(m[1]);
      const season = p.season === -1 ? 1 : parseInt(m[p.season], 10);
      const episode = parseInt(m[p.episode], 10);
      const episodeTitle = cleanShowName(m[p.rest] || '');
      if (!Number.isFinite(episode)) continue;
      if (!showName && !episodeTitle) continue;
      return {
        showName: showName || 'Série sem título',
        season: Number.isFinite(season) && season > 0 ? season : 1,
        episode: episode > 0 ? episode : 1,
        episodeTitle: episodeTitle || null
      };
    }
    return null;
  }

  function detectKind(name, group, url) {
    const g = normalize(group);
    const clean = url.split('?')[0].split('#')[0].toLowerCase();
    const groupSeries = RE_SERIES_GROUP.test(g);
    const groupMovie = RE_MOVIE_GROUP.test(g);
    const groupLive = RE_LIVE_GROUP.test(g);
    const vodExt = RE_VOD_EXT.test(clean);
    if (groupSeries) return 'series';
    if (groupMovie) return 'movie';
    if (vodExt && !groupLive) return 'movie';
    return 'live';
  }

  function parse(text) {
    const source = String(text == null ? '' : text).replace(/^\uFEFF/, '');
    const lines = source.split(/\r\n|\r|\n/);
    const header = { epgUrls: [], attrs: {} };
    const rawEntries = [];
    let pending = null;
    let groupCarry = '';

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      if (/^#EXTM3U/i.test(line)) {
        const attrs = parseAttributes(line.replace(/^#EXTM3U\s*/i, ''));
        if (!Object.keys(header.attrs).length) header.attrs = attrs;
        const candidates = [];
        if (attrs['url-tvg']) candidates.push(attrs['url-tvg']);
        if (attrs['x-tvg-url']) candidates.push(attrs['x-tvg-url']);
        for (const c of candidates) {
          String(c).split(/[\s,]+/).forEach(function (u) {
            const clean = u.trim().replace(/^['"]|['"]$/g, '');
            if (/^https?:\/\//i.test(clean) && header.epgUrls.indexOf(clean) === -1) header.epgUrls.push(clean);
          });
        }
        continue;
      }

      if (/^#EXTINF/i.test(line)) {
        const info = parseExtinf(line);
        pending = { name: info.name, attrs: info.attrs, groupCarry: groupCarry, order: rawEntries.length };
        continue;
      }

      if (/^#EXTGRP:/i.test(line)) {
        const g = cleanGroup(line.replace(/^#EXTGRP:\s*/i, ''));
        if (g) {
          groupCarry = g;
          if (pending && !pending.attrs['group-title'] && !pending.attrs.group) pending.groupCarry = g;
        }
        continue;
      }

      if (line.charAt(0) === '#') continue;

      if (pending) {
        if (isPlayableUrl(line)) {
          rawEntries.push({
            name: pending.name || deriveNameFromUrl(line),
            url: line,
            attrs: pending.attrs,
            group: cleanGroup(pending.attrs['group-title'] || pending.attrs.group || pending.groupCarry || '')
          });
        }
        pending = null;
      } else if (isPlayableUrl(line)) {
        rawEntries.push({
          name: deriveNameFromUrl(line),
          url: line,
          attrs: {},
          group: ''
        });
      }
    }

    const live = [];
    const movies = [];
    const seriesMap = new Map();
    const liveGroups = [];
    const movieGroups = [];
    const seriesGroups = [];
    let autoLiveNum = 0;

    function addGroup(list, group) {
      if (list.indexOf(group) === -1) list.push(group);
    }

    for (let idx = 0; idx < rawEntries.length; idx++) {
      const entry = rawEntries[idx];
      const name = cleanText(entry.name) || deriveNameFromUrl(entry.url);
      const url = cleanUrl(entry.url);
      const logo = safeLogo(entry.attrs['tvg-logo'] || entry.attrs.logo || entry.attrs['logo_plus'] || entry.attrs['tvg-logo-small']);
      const tvgId = cleanText(entry.attrs['tvg-id'] || entry.attrs['epg-id'] || entry.attrs['tvg-channels'] || '');
      const kind = detectKind(name, entry.group, url);
      const ep = parseEpisode(name);

      if (kind === 'series' || ep) {
        const info = ep || { showName: cleanShowName(name) || 'Série sem título', season: 1, episode: null, episodeTitle: null };
        const showName = info.showName || 'Série sem título';
        const showKey = hash(normalize(showName));
        const showId = 's' + showKey;
        let show = seriesMap.get(showId);
        if (!show) {
          show = {
            id: showId, name: showName, logo: '', group: '', kind: 'series',
            episodes: [], seasons: [], count: 0, seasonCount: 0, search: '', _autoEp: 0, _order: seriesMap.size
          };
          seriesMap.set(showId, show);
        }
        if (!show.logo && logo) show.logo = logo;
        const group = entry.group || 'Séries';
        if (!show.group) {
          show.group = group;
          addGroup(seriesGroups, group);
        }
        let epNum = info.episode;
        if (epNum == null) {
          show._autoEp += 1;
          epNum = show._autoEp;
        }
        const epTitle = info.episodeTitle || ('Episódio ' + epNum);
        const episode = {
          id: 'i' + hash('episode|' + showKey + '|' + info.season + '|' + epNum + '|' + name + '|' + url),
          name: name,
          url: url,
          logo: logo,
          group: group,
          tvgId: tvgId,
          kind: 'episode',
          showId: showId,
          showName: showName,
          season: info.season,
          episode: epNum,
          episodeTitle: epTitle,
          _order: idx
        };
        show.episodes.push(episode);
        continue;
      }

      if (kind === 'movie') {
        const group = entry.group || 'Filmes';
        addGroup(movieGroups, group);
        const item = {
          id: 'i' + hash('movie|' + name + '|' + url),
          name: name, url: url, logo: logo, group: group, tvgId: tvgId,
          kind: 'movie', search: normalize(name + ' ' + group), _order: idx
        };
        movies.push(item);
        continue;
      }

      autoLiveNum += 1;
      const group = entry.group || 'Geral';
      addGroup(liveGroups, group);
      const attrNum = parseInt(entry.attrs['tvg-chno'] || entry.attrs['channel-number'] || entry.attrs['tvg-num'] || '', 10);
      const item = {
        id: 'i' + hash('live|' + name + '|' + url),
        name: name, url: url, logo: logo, group: group, tvgId: tvgId,
        kind: 'live', num: Number.isFinite(attrNum) && attrNum > 0 ? attrNum : autoLiveNum,
        search: normalize(name + ' ' + group + ' ' + (Number.isFinite(attrNum) ? attrNum : '')), _order: idx
      };
      live.push(item);
    }

    const series = Array.from(seriesMap.values());
    let episodeCount = 0;
    for (const show of series) {
      show.episodes.sort(function (a, b) {
        return a.season - b.season || a.episode - b.episode || a._order - b._order;
      });
      const seasons = [];
      const bySeason = new Map();
      for (const ep of show.episodes) {
        let bucket = bySeason.get(ep.season);
        if (!bucket) {
          bucket = { number: ep.season, label: 'Temporada ' + ep.season, episodes: [] };
          bySeason.set(ep.season, bucket);
          seasons.push(bucket);
        }
        bucket.episodes.push(ep);
      }
      show.seasons = seasons.sort(function (a, b) { return a.number - b.number; });
      show.count = show.episodes.length;
      show.seasonCount = show.seasons.length;
      show.search = normalize([show.name, show.group].concat(show.episodes.map(function (e) { return e.episodeTitle; })).join(' '));
      episodeCount += show.count;
    }
    series.sort(function (a, b) {
      return a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base', numeric: true });
    });
    // Ordem dos grupos de séries segue a primeira aparição dos programas na lista.
    const orderedSeriesGroups = [];
    series.slice().sort(function (a, b) { return a._order - b._order; }).forEach(function (s) {
      if (s.group && orderedSeriesGroups.indexOf(s.group) === -1) orderedSeriesGroups.push(s.group);
    });

    const validIds = new Set();
    live.forEach(function (i) { validIds.add(i.id); });
    movies.forEach(function (i) { validIds.add(i.id); });
    series.forEach(function (s) {
      validIds.add(s.id);
      s.episodes.forEach(function (e) { validIds.add(e.id); });
    });

    return {
      header: header,
      live: live,
      movies: movies,
      series: series,
      groups: { live: liveGroups, movies: movieGroups, series: orderedSeriesGroups },
      validIds: validIds,
      counts: {
        live: live.length,
        movies: movies.length,
        series: series.length,
        episodes: episodeCount,
        total: live.length + movies.length + episodeCount
      }
    };
  }

  function xtreamUrls(server, username, password) {
    let base = String(server || '').trim();
    if (!/^https?:\/\//i.test(base)) base = 'http://' + base;
    base = base.replace(/\/+$/, '');
    const u = encodeURIComponent(String(username || ''));
    const p = encodeURIComponent(String(password || ''));
    return {
      base: base,
      m3u8: base + '/get.php?username=' + u + '&password=' + p + '&type=m3u_plus&output=m3u8',
      ts: base + '/get.php?username=' + u + '&password=' + p + '&type=m3u_plus&output=ts',
      epg: base + '/xmltv.php?username=' + u + '&password=' + p
    };
  }

  function monogram(name) {
    const cleaned = String(name || '')
      .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
      .replace(/\b(fhd|uhd|hd|sd|4k|8k|hdr|hevc|tv|canal|canais)\b/gi, ' ')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .trim();
    const words = cleaned.split(/\s+/).filter(Boolean);
    if (!words.length) {
      const fallback = String(name || '?').replace(/[^\p{L}\p{N}]/gu, '');
      return (fallback.slice(0, 2) || '?').toUpperCase();
    }
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (words[0].charAt(0) + words[1].charAt(0)).toUpperCase();
  }

  function hue(name) {
    return parseInt(hash(normalize(name)), 36) % 360;
  }

  /* ------------------------------------------------------------------ */
  /* Lista de demonstração (streams públicos de teste, sem conteúdo IPTV) */
  /* ------------------------------------------------------------------ */

  function demoLogo(label, c1, c2) {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180">' +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0" stop-color="' + c1 + '"/><stop offset="1" stop-color="' + c2 + '"/></linearGradient></defs>' +
      '<rect x="28" y="26" width="264" height="128" rx="34" fill="url(#g)"/>' +
      '<circle cx="160" cy="76" r="34" fill="rgba(255,255,255,.18)"/>' +
      '<text x="160" y="85" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="34" fill="#ffffff">' + label + '</text>' +
      '<text x="160" y="136" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="700" font-size="12" fill="#ffffff" opacity="0.8" letter-spacing="3">FLUXPLAY</text>' +
      '</svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  function getDemoM3U() {
    const L = {
      showcase: demoLogo('FP', '#ff5f3d', '#ffb224'),
      mux: demoLogo('MX', '#18b6a4', '#1e5eff'),
      apple: demoLogo('BP', '#8b5cf6', '#ec4899'),
      tos: demoLogo('US', '#f59e0b', '#ef4444'),
      lab: demoLogo('LB', '#22c55e', '#06b6d4'),
      sintel: demoLogo('SN', '#6366f1', '#0ea5e9'),
      bunny: demoLogo('BB', '#f97316', '#facc15'),
      star: demoLogo('ST', '#ec4899', '#8b5cf6'),
      action: demoLogo('A3', '#ef4444', '#f97316')
    };
    const lines = [
      '#EXTM3U',
      '# --- Canais ao vivo (demonstração) ---',
      '#EXTINF:-1 tvg-id="demo.showcase" tvg-chno="1" tvg-logo="' + L.showcase + '" group-title="Destaques",FluxPlay Showcase',
      'https://stream.mux.com/v69RSHhFelSm4701snP22dYz2jICy4E4FUyk02rW4gxRM.m3u8',
      '#EXTINF:-1 tvg-id="demo.bb" tvg-chno="2" tvg-logo="' + L.mux + '" group-title="Entretenimento",Mux Cinema',
      'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
      '#EXTINF:-1 tvg-id="demo.tech" tvg-chno="3" tvg-logo="' + L.apple + '" group-title="Tecnologia",BipBop Tech',
      'https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_ts/master.m3u8',
      '#EXTINF:-1 tvg-id="demo.tos" tvg-chno="4" tvg-logo="' + L.tos + '" group-title="Entretenimento",Unified Cinema',
      'https://demo.unified-streaming.com/k8s/features/stable/video/tears-of-steel/tears-of-steel.ism/.m3u8',
      '#EXTINF:-1 tvg-id="demo.pts" tvg-chno="5" tvg-logo="' + L.lab + '" group-title="Tecnologia",Mux Lab',
      'https://test-streams.mux.dev/pts_shift/master.m3u8',
      '# --- Filmes (demonstração) ---',
      '#EXTINF:-1 tvg-logo="' + L.sintel + '" group-title="Animação",Sintel',
      'https://media.w3.org/2010/05/sintel/trailer.mp4',
      '#EXTINF:-1 tvg-logo="' + L.bunny + '" group-title="Animação",Big Buck Bunny',
      'https://media.w3.org/2010/05/bunny/trailer.mp4',
      '#EXTINF:-1 tvg-logo="' + L.bunny + '" group-title="Animação",Big Buck Bunny — Clipe',
      'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/720/Big_Buck_Bunny_720_10s_2MB.mp4',
      '#EXTINF:-1 tvg-logo="' + L.sintel + '" group-title="Aventura",Sintel — Trailer Estendido',
      'https://download.blender.org/durian/trailer/sintel_trailer-480p.mp4',
      '#EXTINF:-1 tvg-logo="' + L.action + '" group-title="Ação",Movie 300',
      'https://media.w3.org/2010/05/video/movie_300.mp4',
      '# --- Séries (demonstração) ---',
      '#EXTINF:-1 tvg-logo="' + L.bunny + '" group-title="Séries | Documentário",Bastidores do Streaming S01E01 — O Início',
      'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/720/Big_Buck_Bunny_720_10s_1MB.mp4',
      '#EXTINF:-1 tvg-logo="' + L.bunny + '" group-title="Séries | Documentário",Bastidores do Streaming S01E02 — A Produção',
      'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/720/Big_Buck_Bunny_720_10s_2MB.mp4',
      '#EXTINF:-1 tvg-logo="' + L.bunny + '" group-title="Séries | Documentário",Bastidores do Streaming S01E03 — A Estreia',
      'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/720/Big_Buck_Bunny_720_10s_5MB.mp4',
      '#EXTINF:-1 tvg-logo="' + L.sintel + '" group-title="Séries | Aventura",Sintel: A Lenda S01E01 — A Busca',
      'https://test-videos.co.uk/vids/sintel/mp4/h264/720/Sintel_720_10s_1MB.mp4',
      '#EXTINF:-1 tvg-logo="' + L.sintel + '" group-title="Séries | Aventura",Sintel: A Lenda S01E02 — O Voo',
      'https://media.w3.org/2010/05/sintel/trailer.mp4',
      '#EXTINF:-1 tvg-logo="' + L.sintel + '" group-title="Séries | Aventura",Sintel: A Lenda S01E03 — O Confronto',
      'https://download.blender.org/durian/trailer/sintel_trailer-480p.mp4'
    ];
    return lines.join('\n');
  }

  global.FluxM3U = {
    GROUP_ALL: GROUP_ALL,
    normalize: normalize,
    hash: hash,
    decodeEntities: decodeEntities,
    cleanText: cleanText,
    cleanGroup: cleanGroup,
    safeLogo: safeLogo,
    decodeBuffer: decodeBuffer,
    parseExtinf: parseExtinf,
    parseEpisode: parseEpisode,
    detectKind: detectKind,
    parse: parse,
    xtreamUrls: xtreamUrls,
    monogram: monogram,
    hue: hue,
    getDemoM3U: getDemoM3U
  };
})(window);
