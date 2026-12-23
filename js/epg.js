/* FluxPlay — leitor de guia de programação XMLTV (EPG). */
(function (global) {
  'use strict';

  const DAY_MS = 24 * 60 * 60 * 1000;
  const timeFormatter = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const dateFormatter = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' });
  const weekdayFormatter = new Intl.DateTimeFormat('pt-BR', { weekday: 'short' });

  function normalize(value) {
    return window.FluxM3U.normalize(value);
  }

  function clean(value, max) {
    const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    return max && s.length > max ? s.slice(0, max - 1) + '…' : s;
  }

  function firstText(parent, tag) {
    const nodes = parent.getElementsByTagName(tag);
    if (!nodes || !nodes.length) return '';
    return nodes[0].textContent || '';
  }

  function parseXmltvTime(value) {
    const raw = String(value == null ? '' : value).trim();
    if (!raw) return NaN;
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\s*([+-])(\d{2}):?(\d{2}))?$/.exec(raw);
    if (m) {
      const y = +m[1], mo = +m[2] - 1, d = +m[3], h = +m[4], mi = +m[5], s = +(m[6] || 0);
      if (m[7]) {
        const offset = (m[7] === '-' ? -1 : 1) * (parseInt(m[8], 10) * 60 + parseInt(m[9], 10));
        return Date.UTC(y, mo, d, h, mi, s) - offset * 60000;
      }
      return new Date(y, mo, d, h, mi, s).getTime();
    }
    const fallback = Date.parse(raw);
    return Number.isFinite(fallback) ? fallback : NaN;
  }

  function parse(xmlText) {
    if (!xmlText || typeof xmlText !== 'string') {
      throw new Error('O guia de programação está vazio.');
    }
    const doc = new DOMParser().parseFromString(xmlText.replace(/^\uFEFF/, ''), 'text/xml');
    const errors = doc.getElementsByTagName('parsererror');
    if (errors && errors.length) {
      throw new Error('O arquivo do guia (EPG) não é um XML válido.');
    }
    const root = doc.documentElement;
    if (!root) throw new Error('O arquivo do guia (EPG) não é um XML válido.');

    const channels = {};
    const programmes = {};
    const byName = {};

    const channelNodes = doc.getElementsByTagName('channel');
    for (let i = 0; i < channelNodes.length; i++) {
      const node = channelNodes[i];
      const id = clean(node.getAttribute('id'), 200);
      if (!id) continue;
      const displayNodes = node.getElementsByTagName('display-name');
      let name = '';
      for (let j = 0; j < displayNodes.length; j++) {
        const candidate = clean(displayNodes[j].textContent, 200);
        if (candidate) {
          if (!name) name = candidate;
          const key = normalize(candidate);
          if (key && byName[key] === undefined) byName[key] = id;
        }
      }
      if (!name) name = id;
      const iconNodes = node.getElementsByTagName('icon');
      let icon = '';
      for (let k = 0; k < iconNodes.length; k++) {
        const src = clean(iconNodes[k].getAttribute('src'), 1000);
        if (src) { icon = src; break; }
      }
      channels[id] = { id: id, name: name, icon: icon };
      const idKey = normalize(id);
      if (idKey && byName[idKey] === undefined) byName[idKey] = id;
    }

    const progNodes = doc.getElementsByTagName('programme');
    let count = 0;
    for (let i = 0; i < progNodes.length; i++) {
      const node = progNodes[i];
      const channelId = clean(node.getAttribute('channel'), 200);
      if (!channelId) continue;
      const start = parseXmltvTime(node.getAttribute('start'));
      let stop = parseXmltvTime(node.getAttribute('stop'));
      if (!Number.isFinite(start)) continue;
      if (!Number.isFinite(stop) || stop <= start) stop = start + 30 * 60000;
      const title = clean(firstText(node, 'title'), 220) || 'Programação';
      const desc = clean(firstText(node, 'desc'), 700);
      const category = clean(firstText(node, 'category'), 80);
      const epNode = node.getElementsByTagName('episode-num')[0];
      const episode = epNode ? clean(epNode.textContent, 40) : '';
      if (!programmes[channelId]) programmes[channelId] = [];
      programmes[channelId].push({
        start: start,
        stop: stop,
        title: title,
        desc: desc,
        category: category,
        episode: episode
      });
      count++;
    }

    Object.keys(programmes).forEach(function (id) {
      programmes[id].sort(function (a, b) { return a.start - b.start; });
    });

    return { channels: channels, programmes: programmes, byName: byName, count: count };
  }

  function resolveChannelId(epg, channel) {
    if (!epg || !channel) return '';
    if (channel.tvgId) {
      if (epg.programmes[channel.tvgId] && epg.programmes[channel.tvgId].length) return channel.tvgId;
      if (epg.channels[channel.tvgId]) {
        const byIdKey = epg.byName[normalize(channel.tvgId)];
        if (byIdKey && epg.programmes[byIdKey] && epg.programmes[byIdKey].length) return byIdKey;
      }
    }
    const name = String(channel.name || '');
    const variants = [name];
    const stripped = name.replace(/\b(fhd|uhd|hd|sd|4k|8k|hdr|hevc|h265)\b/gi, ' ').replace(/\s+/g, ' ').trim();
    if (stripped && stripped !== name) variants.push(stripped);
    const noSuffix = name.replace(/\s*[-–|:]\s*(hd|fhd|sd|4k)\s*$/i, '').trim();
    if (noSuffix && noSuffix !== name) variants.push(noSuffix);
    for (let i = 0; i < variants.length; i++) {
      const id = epg.byName[normalize(variants[i])];
      if (id && epg.programmes[id] && epg.programmes[id].length) return id;
    }
    return '';
  }

  function listById(epg, channelId) {
    if (!epg || !channelId) return [];
    return epg.programmes[channelId] || [];
  }

  function programmesFor(epg, channel) {
    return listById(epg, resolveChannelId(epg, channel));
  }

  function nowNextFromList(list, now) {
    const at = now == null ? Date.now() : now;
    if (!list || !list.length) return { current: null, next: null };
    let lo = 0, hi = list.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const p = list[mid];
      if (p.stop <= at) lo = mid + 1;
      else if (p.start > at) hi = mid - 1;
      else return { current: p, next: list[mid + 1] || null };
    }
    const candidate = list[lo];
    if (candidate && candidate.start > at) return { current: null, next: candidate };
    const previous = list[lo - 1];
    if (previous && previous.stop > at) return { current: previous, next: list[lo] || null };
    return { current: null, next: null };
  }

  function nowNext(epg, channel, now) {
    return nowNextFromList(programmesFor(epg, channel), now);
  }

  function programmesForDayById(epg, channelId, dayStart, dayEnd) {
    const list = listById(epg, channelId);
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.stop > dayStart && p.start < dayEnd) out.push(p);
    }
    return out;
  }

  function programmesForDay(epg, channel, dayStart, dayEnd) {
    return programmesForDayById(epg, resolveChannelId(epg, channel), dayStart, dayEnd);
  }

  function findProgramme(epg, channel, start) {
    const list = programmesFor(epg, channel);
    for (let i = 0; i < list.length; i++) {
      if (Math.abs(list[i].start - start) < 1000) return list[i];
    }
    return null;
  }

  function formatTime(ts) {
    return timeFormatter.format(new Date(ts));
  }

  function formatDay(ts) {
    return dateFormatter.format(new Date(ts));
  }

  function weekdayShort(ts) {
    return weekdayFormatter.format(new Date(ts)).replace(/\.$/, '');
  }

  async function decodeBuffer(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
      if (typeof DecompressionStream === 'undefined') {
        throw new Error('Seu navegador não consegue descompactar guias .gz. Use um guia .xml ou atualize o navegador.');
      }
      const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
      const text = await new Response(stream).text();
      return text;
    }
    return window.FluxM3U.decodeBuffer(bytes);
  }

  /* ------------------------------------------------------------------ */
  /* Guia de demonstração                                                */
  /* ------------------------------------------------------------------ */

  const DEMO_TITLES = {
    'demo.showcase': ['Vitrine FluxPlay', 'Bastidores do Streaming', 'Documentário: A Web Aberta', 'Especial de Tecnologia', 'Sessão Pipoca', 'Mundo dos Streams', 'Entrevista da Semana', 'Clipes em Alta'],
    'demo.bb': ['Animação em Foco', 'Curta: Big Buck Bunny', 'Making Of da Animação', 'Sessão Família', 'Clipes Clássicos', 'Aventuras na Floresta', 'Histórias da Animação'],
    'demo.tech': ['Mundo Dev', 'Como Funciona a Transmissão', 'Laboratório de Redes', 'Notícias de Tecnologia', 'Dicas de Streaming', 'Papos sobre Código', 'Explorando o Protocolo HLS'],
    'demo.tos': ['Cinema Livre', 'Making Of: Tears of Steel', 'Festival de Curtas', 'Efeitos Especiais', 'Sessão Aventura', 'Cinema Aberto', 'Curtas em Destaque'],
    'demo.pts': ['Testes de Transmissão', 'Laboratório de Vídeo', 'Bits & Bytes', 'Ajustes de Qualidade', 'Explorando Protocolos', 'Oficina de Streaming', 'Sinais e Formatos']
  };

  function buildDemo(library) {
    const channels = {};
    const programmes = {};
    const byName = {};
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const blockMs = 2 * 60 * 60 * 1000;
    const list = (library && library.live ? library.live : []).filter(function (ch) {
      return ch.tvgId && DEMO_TITLES[ch.tvgId];
    });
    let count = 0;
    list.forEach(function (ch) {
      const titles = DEMO_TITLES[ch.tvgId];
      channels[ch.tvgId] = { id: ch.tvgId, name: ch.name, icon: ch.logo || '' };
      const key = normalize(ch.name);
      if (byName[key] === undefined) byName[key] = ch.tvgId;
      const byIdKey = normalize(ch.tvgId);
      if (byName[byIdKey] === undefined) byName[byIdKey] = ch.tvgId;
      const arr = [];
      for (let d = -1; d <= 8; d++) {
        for (let b = 0; b < 12; b++) {
          const start = today + d * DAY_MS + b * blockMs;
          const title = titles[((b + d + 31) % titles.length + titles.length) % titles.length];
          arr.push({
            start: start,
            stop: start + blockMs,
            title: title,
            desc: 'Programação de demonstração do FluxPlay. Este é um bloco fictício criado apenas para mostrar como o guia funciona com a sua lista real.',
            category: 'Demonstração',
            episode: ''
          });
          count++;
        }
      }
      programmes[ch.tvgId] = arr;
    });
    return { channels: channels, programmes: programmes, byName: byName, count: count };
  }

  global.FluxEPG = {
    parse: parse,
    parseXmltvTime: parseXmltvTime,
    resolveChannelId: resolveChannelId,
    listById: listById,
    programmesFor: programmesFor,
    programmesForDay: programmesForDay,
    programmesForDayById: programmesForDayById,
    nowNext: nowNext,
    nowNextFromList: nowNextFromList,
    findProgramme: findProgramme,
    formatTime: formatTime,
    formatDay: formatDay,
    weekdayShort: weekdayShort,
    decodeBuffer: decodeBuffer,
    buildDemo: buildDemo
  };
})(window);
