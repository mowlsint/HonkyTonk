/* URL provenance, local relevance signals and conservative duplicate matching. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WLEvidence = factory();
})(globalThis, function () {
  'use strict';

  const socialDomains = ['x.com', 'twitter.com', 't.me', 'telegram.me', 'facebook.com', 'instagram.com',
    'linkedin.com', 'reddit.com', 'bsky.app', 'youtube.com', 'youtu.be', 'tiktok.com'];
  const aggregatorDomains = ['dataminr.com', 'talkwalker.com', 'news.google.com', 'feedly.com', 'firstalert.com'];
  const knownAuthorities = ['imo.org', 'emsa.europa.eu', 'ukmto.org', 'mscio.eu', 'bsh.de'];
  const belongsTo = (host, domain) => host === domain || host.endsWith('.' + domain);
  const domainOf = input => { try { return new URL(input).hostname.toLowerCase(); } catch { return ''; } };
  const dedupeValues = values => [...new Set(values.filter(Boolean))];

  function validUrl(input) {
    const raw = typeof input === 'string' ? input.trim() : '';
    if (!raw || /[<>"\s\\\u0000-\u001f]/u.test(raw) || !/^https?:\/\//i.test(raw)) return '';
    try {
      const url = new URL(raw);
      return url.hostname && !url.username && !url.password ? raw : '';
    } catch { return ''; }
  }

  function normalizeUrl(input) {
    const valid = validUrl(input);
    if (!valid) return '';
    const url = new URL(valid);
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:utm_.+|fbclid|gclid|dclid|mc_cid|mc_eid|igshid|msclkid|twclid|_hsenc|_hsmi)$/i.test(key)) url.searchParams.delete(key);
    }
    return url.href;
  }

  function typeForDomain(host) {
    if (!host) return 'unknown';
    if (socialDomains.some(domain => belongsTo(host, domain))) return 'social_media';
    if (aggregatorDomains.some(domain => belongsTo(host, domain))) return 'aggregator';
    if (/\.(?:gov|mil)(?:\.[a-z]{2})?$/i.test(host)
        || knownAuthorities.some(domain => belongsTo(host, domain))) return 'authority_domain';
    return 'web_source';
  }

  function unwrapKnownLink(input) {
    const url = new URL(input);
    const host = url.hostname.toLowerCase();
    const isSafeLink = belongsTo(host, 'safelinks.protection.outlook.com');
    const isGoogleRedirect = belongsTo(host, 'google.com') && url.pathname === '/url';
    if (!isSafeLink && !isGoogleRedirect) return '';
    return validUrl(url.searchParams.get('url') || (isGoogleRedirect ? url.searchParams.get('q') : ''));
  }

  function getUrls(input) {
    const results = [];
    for (const match of String(input ?? '').matchAll(/https?:\/\/[^\s<>"']+/gi)) {
      let token = match[0].replace(/[.,;]+$/, '');
      if (!/^https?:\/\/\[[\da-f:.]+\]$/i.test(token)) token = token.replace(/\]$/, '');
      while (token.endsWith(')') && (token.match(/\)/g) || []).length > (token.match(/\(/g) || []).length) {
        token = token.slice(0, -1);
      }
      const url = validUrl(token);
      if (url) results.push(url);
      if (results.length >= 100) break;
    }
    return dedupeValues(results);
  }

  function provenance(src, text) {
    const provided = Array.isArray(src.urls) ? src.urls : src.urls ? [src.urls] : [];
    const declaredUrls = Array.isArray(src.original_source_urls) ? src.original_source_urls : [];
    const originals = dedupeValues([...provided.map(validUrl), ...declaredUrls.map(validUrl), ...getUrls(text)]);
    const labeled = text.split('\n').flatMap((line, index, lines) => {
      if (!/^\s*(?:[-*]\s*)?(?:link to (?:the )?original source|original(?: source| (?:link|url))|originalquelle|quelllink)\s*:/i.test(line)) return [];
      const links = getUrls(line);
      return links.length ? links : getUrls(lines[index + 1]);
    });
    const parsedLinks = originals.map(raw => {
      const destination = unwrapKnownLink(raw);
      const url = destination || raw;
      const domain = domainOf(url);
      return { raw, url, normalized_url: normalizeUrl(url), domain, type: typeForDomain(domain),
        redirect: destination ? domainOf(raw) : null };
    });
    const eligible = parsedLinks.filter(link => link.type !== 'aggregator'
      && !/(?:^|\/)(?:unsubscribe|opt-?out|manage-preferences)(?:\/|[?#]|$)/i.test(new URL(link.url).pathname)
      && !belongsTo(link.domain, 'safelinks.protection.outlook.com'));
    const direct = (Array.isArray(src.original_source_urls) ? src.original_source_urls : []).map(normalizeUrl);
    const declared = [...direct, ...labeled.map(raw => normalizeUrl(unwrapKnownLink(raw) || raw))];
    const byKey = new Map(eligible.map(link => [link.normalized_url, link]));
    const assigned = [...byKey.values()].filter(link => declared.includes(link.normalized_url));
    const original = assigned.length === 1 ? assigned[0] : assigned.length === 0 && byKey.size === 1 ? [...byKey.values()][0] : null;
    const uncertain = assigned.length > 1 || (!original && byKey.size > 1);
    const identifiers = src.source_identifier ? [String(src.source_identifier)] : [];
    return {
      original_source: original ? { ...original, name: src.publisher || original.domain, assignment: assigned.length ? 'explicit' : 'single_link' } : null,
      original_source_candidates: uncertain ? (assigned.length ? assigned : [...byKey.values()]) : [],
      source_assignment: uncertain ? 'ambiguous' : original ? 'assigned' : 'unknown',
      asserted_publisher: src.publisher || null,
      secondary_sources: parsedLinks.filter(link => link.type !== 'aggregator' && !uncertain && link.normalized_url !== original?.normalized_url),
      aggregators: dedupeValues([src.aggregator, ...parsedLinks.filter(link => link.type === 'aggregator').map(link => link.domain)]),
      forwarded_by: dedupeValues(src.forwarded_by || []),
      mail_sender: src.mail_sender || null,
      transport: src.transport || null,
      analyst_entry: src.analyst_entry || null,
      source_identifiers: identifiers,
      links: parsedLinks,
      original_urls: originals
    };
  }

  function relevance(title, text, { region = '', vessel = '', imo = '', mmsi = '' } = {}) {
    const excerpt = (title + '\n' + text).replace(/https?:\/\/\S+/gi, ' ');
    const maritime = /\b(?:ships?|vessels?|tankers?|bulk carriers?|port|ports|harbour|harbor|hafen|häfen|schiff(?:e|en)?|shipping|offshore|coast guard|küstenwache|maritime[nsr]?|seeschifffahrt|ankern|baltic sea|north sea|ostsee|nordsee)\b/i.test(excerpt);
    const cues = [
      ['GNSS / Navigation', /\b(?:gnss|navtex|navwarn|ecd[iy]s|seefahrtswarnung|gps (?:jamming|spoofing|interference|störung))\b/i],
      ['Häfen / Logistik', /\b(?:port (?:closure|security|strike|congestion)|harbou?r (?:closed|closure)|hafensperrung|hafen.{0,30}(?:geschlossen|gesperrt)|containerterminal|shipyard|reederei|schiffsverkehr)\b/i],
      ['Energie / Offshore', /\b(?:offshore|subsea|wind ?farms?|windparks?|unterseekabel|unterwasserinfrastruktur|lng tanker)\b/i],
      ['Schiffsverkehr / Schattenflotte', /(?<![\p{L}\d_])(?:shadow fleet|schattenflotte|ship[- ]to[- ]ship|ais (?:gap|outage|signal|transponder|data|störung)|sts (?:transfer|operation|umlagerung))(?![\p{L}\d_])/iu],
      ['Maritime Sicherheit', /\b(?:warship|kriegsschiff|frigate|fregatte|corvette|korvette|coast guard|küstenwache|piracy|piraterie|ukmto|sabotage an (?:kabel|leitung))\b/i]
    ];
    const topics = cues.filter(([, pattern]) => pattern.test(excerpt)).map(([topic]) => topic);
    if (maritime && /\b(?:navy|drone|drohne|sanctions|sanktionen|sabotage|hybrid|detained|seized|festgenommen|beschlagnahmt)\b/i.test(excerpt)) {
      topics.push('Maritime Sicherheit');
    }
    if (maritime && /(?<![\p{L}\d_])(?:AIS|STS)(?![\p{L}\d_])/u.test(excerpt)) topics.push('Schiffsverkehr / Schattenflotte');
    if (maritime && (/\b(?:ransomware|cyberattack|cyberangriff|ics breach)\b/i.test(excerpt)
      || (/(?<![\p{L}\d_])(?:IT|OT)(?![\p{L}\d_])/u.test(excerpt) && /\b(?:netzwerk|network|system|sicherheitsvorfall|security incident|ausfall|outage)\b/i.test(excerpt)))) {
      topics.push('Cyber / Hafen');
    }
    const signals = dedupeValues([...topics, maritime && 'maritime_context', (vessel || imo || mmsi) && 'vessel_identifier', region && 'declared_region']);
    return { topics: dedupeValues(topics), signals, level: topics.length ? 'explicit_topic' : signals.length ? 'context' : 'review' };
  }

  const words = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\d]+/gu, ' ').trim();
  const contentKey = value => words(String(value ?? '').replace(/https?:\/\/\S+/gi, ' '));
  const linksOf = record => record.provenance?.original_source?.normalized_url || '';
  const domainIdentity = record => record.provenance?.original_source?.domain || words(record.provenance?.asserted_publisher);
  const identifiers = record => {
    const original = (record.title || '') + '\n' + (record.text || '');
    const from = (label, length) => [...original.matchAll(new RegExp('\\b' + label + '\\s*[:#]?\\s*(\\d{' + length + '})\\b', 'gi'))].map(m => m[1]);
    return {
      imo: dedupeValues([record.entities?.imo, ...from('IMO', 7)]),
      mmsi: dedupeValues([record.entities?.mmsi, ...from('MMSI', 9)]),
      vessel: words(record.entities?.vessel),
      region: words(record.entities?.region)
    };
  };
  const intersect = (a, b) => a.some(value => b.includes(value));

  function entityConflict(a, b) {
    for (const key of ['imo', 'mmsi']) {
      if (a[key].length && b[key].length && !intersect(a[key], b[key])) return true;
    }
    if (a.vessel && b.vessel && a.vessel !== b.vessel
      && !intersect(a.imo, b.imo) && !intersect(a.mmsi, b.mmsi)) return true;
    return Boolean(a.region && b.region && a.region !== b.region);
  }

  const evaluated = record => ({
    record, title: words(record.title), text: contentKey(record.text), utc: record.event_date?.timestamp || '',
    day: record.event_date?.value || '', source: linksOf(record), domain: domainIdentity(record), ids: identifiers(record),
    updated: record.update_date?.timestamp || record.update_date?.value || '',
    published: record.publication_date?.timestamp || record.publication_date?.value || ''
  });

  function conflict(a, b) {
    return Boolean((a.day && b.day && a.day !== b.day) || (a.utc && b.utc && a.utc !== b.utc) || entityConflict(a.ids, b.ids));
  }

  function duplicateKind(a, b) {
    if (a.record.record_kind !== b.record.record_kind || conflict(a, b)) return '';
    if (a.updated !== b.updated && (a.updated || b.updated)) return '';
    const exact = a.record.title === b.record.title && a.record.text === b.record.text;
    if (a.domain && b.domain && a.domain !== b.domain) {
      return a.text.length >= 100 && a.text === b.text && (a.title === b.title || (a.day && a.day === b.day))
        ? 'syndication_duplicate' : '';
    }
    if (a.published && b.published && a.published !== b.published) return '';
    if (a.source && b.source && a.source !== b.source) return '';
    if (a.record.record_kind === 'technical_exclusion' && a.record.original_text !== b.record.original_text) return '';
    const sameDelivery = a.record.original_message_id && a.record.original_message_id === b.record.original_message_id;
    if (exact) {
      if (sameDelivery || a.record.id === b.record.id || a.record.source_file === b.record.source_file) return 'exact_duplicate';
      return 'multiple_delivery';
    }
    if (a.source && a.source === b.source && a.title === b.title && a.text.length >= 65 && a.text === b.text) return 'multiple_delivery';
    return '';
  }

  function wordsOverlap(a, b) {
    const wa = [...new Set(a.split(' ').filter(x => x.length > 3))];
    const wb = [...new Set(b.split(' ').filter(x => x.length > 3))];
    const shared = wa.filter(x => wb.includes(x)).length;
    return shared >= 2 && shared / Math.max(wa.length, wb.length) >= 0.6;
  }

  function eventRelation(a, b) {
    if (conflict(a, b)) return '';
    const sharedId = intersect(a.ids.imo, b.ids.imo) || intersect(a.ids.mmsi, b.ids.mmsi);
    const sharedName = a.ids.vessel && a.ids.vessel === b.ids.vessel && a.ids.region && a.ids.region === b.ids.region;
    const supportedTitle = a.title && a.title === b.title || wordsOverlap(a.title, b.title);
    const sharedOriginal = a.source && a.source === b.source;
    const explicitUpdate = a.updated || b.updated || a.record.is_update || b.record.is_update;
    const sharedEntry = a.domain && a.domain === b.domain
      && intersect(a.record.provenance?.source_identifiers || [], b.record.provenance?.source_identifiers || []);
    const sameEvent = a.day && a.day === b.day && (sharedId || sharedName || sharedOriginal || sharedEntry) && supportedTitle;
    const sameArticleUpdate = (sharedOriginal || sharedEntry) && explicitUpdate && supportedTitle;
    if (!sameEvent && !sameArticleUpdate) return '';
    if (a.domain && b.domain && a.domain !== b.domain) return 'independent_confirmation_candidate';
    return explicitUpdate || (a.published && b.published && a.published !== b.published && sharedOriginal) ? 'event_update' : '';
  }

  function duplicateOrigin(record, kind) {
    return { kind, id: record.id, filename: record.source_file, page: record.source_page, section: record.source_section,
      report_date: record.report_date?.value || null, event_date: record.event_date, publication_date: record.publication_date,
      urls: record.original_urls || record.urls || [], provenance: record.provenance || null,
      original_title: record.original_title, original_text: record.original_text, edit_history: record.edit_history || [] };
  }

  function clusterRecords(records) {
    const copies = [], result = [], byText = new Map(), byAnchor = new Map();
    const addTo = (map, key, node) => {
      if (!key) return;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(node);
    };
    for (const record of records) {
      const node = evaluated({ ...record, review: [...(record.review || [])],
        duplicate_sources: [...(record.duplicate_sources || [])], event_links: [...(record.event_links || [])] });
      const duplicateKey = node.text || contentKey(node.title);
      const comparable = byText.get(duplicateKey) || [];
      let match;
      for (const peer of comparable) {
        const kind = duplicateKind(peer, node);
        if (kind) { match = { peer, kind }; break; }
      }
      if (match) {
        const origin = duplicateOrigin(node.record, match.kind);
        match.peer.record.duplicate_sources.push(origin, ...node.record.duplicate_sources);
        match.peer.record.review.push('Zusätzliche Übermittlung im Dublettenbestand erhalten.');
        copies.push(origin);
        continue;
      }
      if (record.record_kind === 'report_candidate') {
        const keys = dedupeValues([node.source, ...(node.day ? [
          ...node.ids.imo.map(imo => node.day + ':imo:' + imo),
          ...node.ids.mmsi.map(mmsi => node.day + ':mmsi:' + mmsi),
          node.ids.vessel && node.ids.region && node.day + ':ship:' + node.ids.vessel + ':' + node.ids.region
        ] : []), ...(record.provenance?.source_identifiers || []).map(id => (node.domain || node.source) + ':source:' + id)]);
        const peers = new Set(keys.flatMap(key => byAnchor.get(key) || []));
        for (const peer of peers) {
          const type = eventRelation(peer, node);
          if (!type || peer.record.id === record.id) continue;
          if (!node.record.event_links.some(link => link.id === peer.record.id && link.type === type)) {
            node.record.event_links.push({ id: peer.record.id, type, status: 'heuristic_review' });
          }
          if (!peer.record.event_links.some(link => link.id === record.id && link.type === type)) {
            peer.record.event_links.push({ id: record.id, type, status: 'heuristic_review' });
          }
        }
        for (const key of keys) addTo(byAnchor, key, node);
      }
      addTo(byText, duplicateKey, node);
      result.push(node.record);
    }
    return { items: result, duplicates: copies.length, copies };
  }

  return { validUrl, normalizeUrl, getUrls, domainOf, provenance, relevance, clusterRecords };
});
