/* Shared format selection, local evidence segmentation and candidate selection. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./wl-core.js'), require('./wl-mail.js'), require('./wl-document.js'));
  } else root.WLIngest = factory(root.WLCore, root.WLMail, root.WLDocument);
})(globalThis, function (C, M, D) {
  'use strict';
  const baseName = name => String(name || 'Eingabefeld').split(/[\\/]/).at(-1);
  const lineText = value => String(value ?? '').replace(/\r\n?/g, '\n').trim();
  const firstLine = input => lineText(input).split('\n').find(line => line.trim())?.trim() || '';
  const mailHeaders = /^(?:from|von|subject|betreff|sent|gesendet|to|received|message-id|content-type):\s/mig;
  const brand = /\b(?:DataMinr|(?:DataMinr )?Live Briefs?|First Alerts?)\b/i;
  const talkwalker = /Talkwalker Alerts|(?:News|Twitter|Blogs)\s*[-–]\s*\d+\s+(?:Neue Ergebnisse|new results)|===\s*(?:News|Twitter|Blogs)/i;
  const alertHeading = /^\s*(?:#{1,4}\s*)?(?:\*{1,2})?(?:(?:event|incident|meldung|alert|first alert|headline|title|titel|ereignis)(?:\s*(?:#|nr\.?)?\s*\d+)?|(?:OSINT\s+)?update(?:\s*(?:#\s*)?\d+)?|OSINT)\s*[:–—]\s+(.+?)\s*\*{0,2}\s*$/i;
  const alertEvidence = /(?:link to (?:the )?original source|originalquelle|original source|excerpt from|estimated event location|event date|original publication|headline)\s*:/i;
  const adminOnly = /^(?:(?:fyi|zur info(?:rmation)?|zur kenntnis(?:nahme)?|please see below|siehe unten|weitergeleitet|forwarded|leere weiterleitung|thanks|danke|viele grüße)[ .!,:;\n]*)+$/i;
  const genericHeader = /^(?:data\s*minr|live brief|first alert|alert|updates?|report|lagebild|reportkopf|briefing|dokumentkopf|notice|newsletter)(?:\s*(?:\|\s*)?(?:overview|übersicht|ausgabe|summary))?\s*$/i;
  const headingOnly = /^(?:#{1,6}\s+\S[^\n]*|\*{2}[^*\n]+\*{2})$/;
  const dateFields = ['event_date', 'eventDate', 'event_at', 'event_time', 'eventTime', 'incident_date', 'ereignisdatum'];
  const pubFields = ['published_at', 'publishedAt', 'published', 'publication_date', 'publicationDate', 'published_date', 'source_published_at', 'veröffentlichungsdatum'];

  function pick(object, names) {
    for (const name of names) {
      const value = object?.[name];
      const scalar = value && typeof value === 'object' ? value.value : value;
      if ((typeof scalar === 'string' && scalar.trim()) || typeof scalar === 'number') return String(scalar).trim();
    }
    return '';
  }

  function result(items, { notice = '', warnings = [], format = 'text' } = {}) {
    return { items, warnings, notice, format };
  }

  function documentRecords(text, filename, meta = {}, format = 'txt') {
    const parts = D.splitText(text, filename, format);
    return parts.map((part, index) => {
      const preamble = /^(?:preamble|document_preamble)$/.test(part.method);
      const heading = genericHeader.test(part.title) && lineText(part.text) === part.title;
      const isShortAlert = C.relevance(part.title, part.text).level !== 'review'
        && /\b(?:closed|gesperrt|seized|beschlagnahmt|sank|gesunken|warnung|warning|collision|kollision|rupture|outage|ausfall)\b/i.test(part.title);
      return C.normalizeInput({ ...meta, title: part.title, text: part.text, filename, type: meta.type || format,
        record_kind: preamble || heading || (headingOnly.test(lineText(part.text)) && !isShortAlert) ? 'document_context' : meta.record_kind,
        page: part.page, page_end: part.pageEnd, section: parts.length > 1 ? 'Abschnitt ' + (index + 1) + '/' + parts.length : null,
        extraction_method: part.method,
        report_date: part.reportDate ? part.reportDate + (part.reportTime ? ' ' + part.reportTime : '') : meta.report_date,
        report_basis: part.reportDate ? 'Datierter Eintragskopf' : meta.report_basis,
        warnings: [...(meta.warnings || []), ...part.warnings] });
    });
  }

  function alertParts(body, subject) {
    const rows = body.split('\n');
    const isBrief = brand.test(subject + '\n' + body);
    const hits = rows.flatMap((line, index) => {
      const heading = alertHeading.exec(line);
      if (heading) return [{ index, title: heading[1], update: /^\s*(?:[#*]+\s*)?(?:OSINT\s+)?update\b/i.test(line) }];
      const numbered = isBrief && /^\s*(?:\*{1,2})?\d{1,2}[.)]\s+(.+?)\s*\*{0,2}\s*$/.exec(line);
      if (numbered) return [{ index, title: numbered[1], update: false }];
      if (isBrief && /^#{2,3}\s+[^#]/.test(line) && !genericHeader.test(line.replace(/^#+\s*/, ''))) {
        return [{ index, title: line.replace(/^#+\s*/, ''), update: /^\s*#+\s*update\b/i.test(line) }];
      }
      return [];
    });
    if (!hits.length) {
      const blocks = body.split(/\n\s*\n+/).map(block => block.trim()).filter(Boolean);
      const hasLocalSource = block => /(?:link to (?:the )?original source|originalquelle)\s*:/i.test(block) && C.getUrls(block).length;
      if (blocks.length >= 2 && blocks.every(hasLocalSource)) {
        return blocks.map(block => ({ text: block, title: firstLine(block).slice(0, 180) }));
      }
      return [{ text: body, title: subject || firstLine(body), update: /\bupdate\b/i.test(subject) }];
    }
    const parts = [];
    const intro = rows.slice(0, hits[0].index).join('\n').trim();
    if (intro) {
      const hasEvidence = alertEvidence.test(intro) && !genericHeader.test(firstLine(intro));
      parts.push({ text: intro, title: hasEvidence ? subject || firstLine(intro) : 'Einleitung der Meldungsserie', context: !hasEvidence });
    }
    for (const [index, hit] of hits.entries()) {
      // Updates without a specific subject retain the immediately preceding headline.
      const prior = parts.filter(part => !part.context).at(-1);
      const text = rows.slice(hit.index, hits[index + 1]?.index ?? rows.length).join('\n');
      const urls = C.getUrls(text).map(C.normalizeUrl);
      const sharesLink = prior && C.getUrls(prior.text).map(C.normalizeUrl).some(url => urls.includes(url));
      const title = hit.update && sharesLink ? prior.title : hit.title;
      parts.push({ text, title, update: hit.update });
    }
    return parts;
  }

  function parseTalkwalker(text, filename, meta) {
    const pattern = /<(https?:\/\/[^>\s]+)>\s*([\s\S]*?)(\d{1,2}\.\d{1,2}\.(?:\d{4}|\d{2})\s+\d{1,2}:\d{2})\s*\|\s*([^|\n]+)\|\s*([^\n]+)/gi;
    const items = [...text.matchAll(pattern)].map((hit, index) => C.normalizeInput({
      ...meta, filename, type: 'talkwalker', aggregator: 'Talkwalker', title: firstLine(hit[2]).slice(0, 180),
      text: hit[2], original_text: hit[0], published_date: hit[3], publisher: hit[5].trim(),
      urls: [hit[1]], original_source_urls: [hit[1]],
      section: 'Talkwalker · ' + (index + 1), extraction_method: 'talkwalker_result', explicit_event: true
    }));
    return items.length ? items : null;
  }

  function parseMail(envelope, filename, type, inherited = {}) {
    const items = [];
    const metadata = { ...inherited, filename, type, transport: type, mail_sender: envelope.from || inherited.mail_sender,
      sent_raw: envelope.sent_raw || undefined, reported_at: envelope.sent_at || undefined,
      received_raw: envelope.received_raw || undefined, received_at: envelope.received_at || undefined,
      report_basis: type === 'outlook_msg' ? 'Outlook MAPI' : 'E-Mail-Header',
      message_id: envelope.message_id, warnings: [...(inherited.warnings || []), ...(envelope.warnings || [])] };
    const exclude = (title, text, reason, meta = metadata) => {
      items.push(C.normalizeInput({ ...meta, title, text, exclusion_reason: reason, extraction_method: 'mail_technical' }));
    };
    if (envelope.delivery_status || M.isFailureSubject(envelope.subject || '')) {
      exclude(envelope.subject || 'Zustellbericht', envelope.original_body || envelope.body || envelope.headers, 'mail_delivery_failure');
      return items;
    }
    if (envelope.headers) exclude('E-Mail-Header', envelope.headers, 'mail_headers');
    let forwardedBy = [...(inherited.forwarded_by || [])];
    for (const [index, part] of M.forwardedSections(envelope.body).entries()) {
      const from = part.headers.from || part.headers.von;
      const owned = Object.keys(part.headers).length > 0;
      if (from && (index || metadata.mail_sender) && metadata.mail_sender && from !== metadata.mail_sender) {
        forwardedBy = [...new Set([...forwardedBy, metadata.mail_sender])];
      }
      const subject = M.decodeWords(part.headers.subject || part.headers.betreff || (!owned ? envelope.subject : '') || '');
      const mailMeta = { ...metadata, forwarded_by: forwardedBy, mail_sender: from || metadata.mail_sender,
        sent_raw: owned ? part.headers.date || part.headers.sent || part.headers.gesendet || null : metadata.sent_raw,
        reported_at: owned ? null : metadata.reported_at,
        received_at: owned ? null : metadata.received_at, received_raw: owned ? null : metadata.received_raw,
        message_id: owned ? part.headers['message-id'] || null : metadata.message_id,
        section: 'Mailabschnitt ' + (index + 1) };
      if (part.headerText) exclude('Header der Weiterleitung', part.headerText, 'forwarded_mail_headers', mailMeta);
      if (M.isFailureSubject(subject)) {
        exclude(subject, part.body, 'mail_delivery_failure', mailMeta);
        continue;
      }
      const { text, excluded } = M.transportText(part.body);
      if (excluded) exclude('Technischer Mailinhalt', excluded, 'mail_transmission_or_footer', mailMeta);
      if (!text || adminOnly.test(text) || (!owned && /^(?:fw[d]?|wg|aw|re):/i.test(subject) && /^[^\n]{1,60}$/.test(text) && !C.getUrls(text).length)) {
        if (text || !items.length) exclude(subject || 'Leere Weiterleitung', text || subject, 'empty_or_administrative_forward', mailMeta);
        continue;
      }
      const talk = talkwalker.test(subject + '\n' + text) ? parseTalkwalker(text, filename, mailMeta) : null;
      if (talk) {
        items.push(...talk);
        continue;
      }
      const combined = subject + '\n' + text + '\n' + (mailMeta.mail_sender || '');
      const isAlert = brand.test(combined) || alertEvidence.test(text);
      const aggregator = /dataminr|first alert/i.test(combined) ? 'DataMinr / First Alert'
        : talkwalker.test(combined) ? 'Talkwalker' : null;
      const parts = alertParts(text, subject);
      for (const [j, event] of parts.entries()) {
        const original = event.text;
        const region = original.match(/^\s*(?:estimated event location|region|ort|location)\s*:\s*([^\n]+)/mi)?.[1]?.trim();
        items.push(C.normalizeInput({ ...mailMeta, aggregator, title: event.title || subject || firstLine(original),
          text: original, original_text: original, section: mailMeta.section + ' · Meldung ' + (j + 1),
          type: isAlert ? 'alert_mail' : type, record_kind: event.context ? 'document_context' : undefined,
          extraction_method: isAlert ? 'alert_section' : 'mail_section', region, is_update: event.update,
          explicit_event: isAlert && !event.context }));
      }
    }
    return items;
  }

  function sourceUrls(input) {
    const single = ['url', 'link', 'href', 'source_url', 'sourceUrl', 'article_url', 'articleUrl', 'canonical_url', 'canonicalUrl'];
    const values = single.map(key => input[key]);
    for (const key of ['urls', 'links', 'sources', 'source_urls']) {
      const raw = input[key];
      values.push(...(Array.isArray(raw) ? raw : [raw]));
    }
    return [...new Set(values.flatMap(value => {
      const raw = typeof value === 'object' ? pick(value, ['url', 'link', 'href', 'source_url']) : String(value || '').trim();
      const valid = C.validUrl(raw);
      return valid ? [valid] : /^(?:<https?:|https?:)/i.test(raw) ? C.getUrls(raw) : [];
    }))];
  }

  function structuredEvent(row, filename, format, meta, index) {
    if (row?.schema === C.SCHEMA && typeof row.title === 'string' && typeof row.id === 'string') return C.restoreRecord(row, meta);
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw Error('Eintrag ' + (index + 1) + ' enthält kein Meldungsobjekt.');
    const title = pick(row, ['title', 'headline', 'headline_de', 'title_de', 'name', 'event_title', 'eventTitle', 'überschrift', 'titel']);
    const body = pick(row, ['text', 'body', 'message', 'content', 'description', 'snippet', 'summary', 'summary_de', 'description_de', 'operator_summary', 'raw']);
    const urls = sourceUrls(row);
    if (!title && !body && !urls.length) return null;
    const publisher = pick(row, ['publisher', 'domain', 'outlet', 'source_name', 'source', 'quelle']);
    const sourceIdentifier = pick(row, ['id', 'event_id', 'source_id', 'guid', 'article_id']);
    const declaration = pick(row, ['original_url', 'original_source_url', 'article_url', 'articleUrl', 'canonical_url', 'canonicalUrl']);
    const kind = format === 'magic_paws_json' || format === 'voodoo_whiskers_json' ? format : null;
    const keep = ['severity', 'sev', 'p0', 'phase_zero', 'geopolitical', 'geo', 'places', 'flags', 'confidence', 'domain', 'safety', 'topic'];
    const record = C.normalizeInput({ ...meta, filename, title: title || firstLine(body).slice(0, 180) || publisher, text: body || title,
      type: format, section: 'Eintrag ' + (index + 1), explicit_event: true, extraction_method: 'structured_record',
      urls: declaration ? [...urls, declaration] : urls, original_source_urls: declaration ? [declaration] : [],
      publisher, aggregator: kind === 'magic_paws_json' ? 'Magic Paws' : kind === 'voodoo_whiskers_json' ? 'VoodooWhiskers' : null,
      role: row.role, language: pick(row, ['original_language', 'language', 'lang', 'sprache']), source_identifier: sourceIdentifier,
      event_date: pick(row, dateFields), published_date: pick(row, pubFields),
      updated_date: pick(row, ['updated_at', 'updatedAt', 'update_date', 'aktualisiert']),
      report_date: pick(row, ['report_date', 'reported_at', 'date', 'datetime', 'timestamp', 'time', 'ts', 'created_at', 'createdAt', 'datum']),
      vessel: pick(row, ['vessel', 'ship', 'ship_name', 'vessel_name', 'schiff']), imo: pick(row, ['imo', 'IMO']), mmsi: pick(row, ['mmsi', 'MMSI']),
      region: pick(row, ['region', 'area', 'country', 'location', 'port', 'place', 'sea']),
      vessel_type: pick(row, ['vessel_type', 'ship_type']), sanctions_status: pick(row, ['sanctions_status', 'sanction_status'])
    });
    record.source_metadata = Object.fromEntries(keep.filter(key => row[key] !== undefined).map(key => [key, row[key]]));
    const inputUrl = pick(row, ['url', 'link', 'href', 'source_url', 'original_url']);
    if (inputUrl && !C.validUrl(inputUrl) && !C.getUrls(inputUrl).length) record.review.push('Ungültiger Link im Quellenfeld.');
    return record;
  }

  function readJson(input, filename, meta, jsonl) {
    let data;
    try {
      const text = input.replace(/^\uFEFF/, '').trim();
      const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
      data = jsonl ? text.split('\n').filter(line => line.trim()).map(line => JSON.parse(line))
        : JSON.parse(fenced ? fenced[1] : text);
    } catch { throw Error('Ungültiges ' + (jsonl ? 'JSONL' : 'JSON') + ' in ' + filename + '.'); }
    const magic = /magic[\s_-]*paws/i.test(String(data?.schema || data?.source || ''));
    const voodoo = !magic && Array.isArray(data?.events) && ('exported_at' in data || 'filters' in data
      || /voodoo/i.test(String(data.schema || data.source || filename)));
    const format = magic ? 'magic_paws_json' : voodoo ? 'voodoo_whiskers_json' : jsonl ? 'jsonl' : 'json';
    const recognized = Array.isArray(data) || Array.isArray(data?.items) || Array.isArray(data?.events);
    const rows = Array.isArray(data) ? data : data?.items || data?.events || [data];
    if (!Array.isArray(rows) || rows.length > 5000) throw Error('JSON muss eine Meldungsliste mit höchstens 5.000 Einträgen enthalten.');
    const exported_at = pick(data, ['exported_at', 'generated_at', 'created_at']);
    const items = rows.filter(row => row != null).map((row, index) => structuredEvent(row, filename, format, { ...meta, exported_at }, index)).filter(Boolean);
    return result(items, { notice: items.length ? '' : (recognized ? 'JSON-Export enthält keine Meldungen.' : 'JSON enthält keine erkennbaren Meldungsdaten.'), format });
  }

  function csvRows(text, delimiter) {
    const rows = [];
    let field = '', fields = [], quoted = false;
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (char === '"' && (quoted || !field)) {
        if (quoted && text[i + 1] === '"') { field += '"'; i++; }
        else quoted = !quoted;
      } else if (char === delimiter && !quoted) {
        fields.push(field);
        field = '';
      } else if (char === '\n' && !quoted) {
        if (fields.length || field.trim()) rows.push([...fields, field]);
        field = '';
        fields = [];
      } else field += char;
    }
    if (quoted) throw Error('CSV enthält ein nicht geschlossenes Anführungszeichen.');
    if (fields.length || field.trim()) rows.push([...fields, field]);
    return rows;
  }

  function readCsv(text, filename, meta, explicit) {
    const header = text.split('\n', 1)[0].replace(/"[^"]*"/g, value => value.replace(/[,;\t]/g, ''));
    const delimiters = [';', '\t', ','];
    delimiters.sort((a, b) => header.split(b).length - header.split(a).length);
    const delimiter = delimiters[0];
    if (!header.includes(delimiter) && !explicit) return null;
    const rows = csvRows(text, delimiter);
    const keys = (rows[0] || []).map(key => key.trim().toLowerCase().replace(/[\s-]+/g, '_'));
    if (!keys.some(key => /^(?:title|titel|headline|überschrift|summary|description|text|url|link|snippet|source_url)$/.test(key))) {
      if (!explicit) return null;
      throw Error('CSV-Kopf benötigt mindestens eine Titel-, Text- oder Linkspalte.');
    }
    const items = rows.slice(1).map((cells, index) => structuredEvent(
      Object.fromEntries(keys.map((key, i) => [key, cells[i] || ''])), filename, 'csv', meta, index)).filter(Boolean);
    return result(items, { format: 'csv', notice: items.length ? '' : 'CSV enthält keine Meldungen.' });
  }

  function parseDailyReport(text, filename, meta) {
    const headers = [...text.matchAll(/^\*\*([^\n]+?)\*\*\s*$/gm)];
    if (!headers.length) return null;
    const items = headers.map((match, index) => {
      const raw = text.slice(match.index, headers[index + 1]?.index ?? text.length).trim();
      const source = raw.match(/^\s*(?:sources|quellen)\s*:\s*(.+)$/mi)?.[1] || '';
      return C.normalizeInput({ ...meta, filename, title: match[1], text: raw, type: 'daily_honkytonk',
        section: 'Meldung ' + (index + 1), analyst_entry: 'MOwlSINT Daily HonkyTonk',
        original_source_urls: C.getUrls(source), extraction_method: 'report_entry' });
    });
    return result(items, { format: 'daily_honkytonk' });
  }

  function parseText(input, name, meta = {}) {
    const filename = baseName(name);
    let text = lineText(input).replace(/^\uFEFF/, '');
    if (!text) return result([], { notice: 'Keine lesbaren Rohdaten.' });
    if (/\.jsonl$/i.test(filename)) return readJson(text, filename, meta, true);
    if (/\.json$/i.test(filename) || /^[\[{]\s*(?:[{"\[\]}]|-?\d|true|false|null)/.test(text) || /^```json\b/i.test(text)) {
      return readJson(text, filename, meta, false);
    }
    if (/\.eml$/i.test(filename)) {
      const mail = M.parseEml(text);
      return result(parseMail(mail, filename, 'eml_mail', meta), { format: 'eml_mail', warnings: mail.warnings });
    }
    if (/(?:=\r?\n|=[\da-f]{2}=[\da-f]{2}|\bhref=3D)/i.test(text)) text = M.quotedPrintable(text);
    if (/\.html?$/i.test(filename) || /^(?:<!doctype html|<html\b|<body\b)/i.test(text)) text = M.htmlToText(text);
    const mailLike = [...text.matchAll(mailHeaders)].length >= 2 || M.isFailureSubject(firstLine(text)) || M.isTechnicalLine(firstLine(text));
    if (mailLike && /^(?:from|subject|date|received|return-path|content-type):/i.test(text)) {
      const parsed = M.parseEml(text);
      if (parsed.headers) return result(parseMail(parsed, filename, 'mail_chain', meta), { format: 'mail_chain', warnings: parsed.warnings });
    }
    if (mailLike || brand.test(text.slice(0, 1000)) || alertEvidence.test(text)) {
      const envelope = { subject: /^subject:\s*([^\n]+)/mi.exec(text)?.[1] || firstLine(text),
        body: text, delivery_status: M.isFailureSubject(firstLine(text)) };
      return result(parseMail(envelope, filename, mailLike ? 'mail_chain' : 'alert_text', meta), { format: 'mail_chain' });
    }
    if (talkwalker.test(text) || /talkwalker/i.test(filename)) {
      const items = parseTalkwalker(text, filename, meta);
      if (items) return result(items, { format: 'talkwalker' });
    }
    if (/mowlsint daily honky.tonk report|executive lage core|evidence\/severity:/i.test(text)) {
      const daily = parseDailyReport(text, filename, meta);
      if (daily) return daily;
    }
    if (/\.(?:csv|tsv)$/i.test(filename) || /^[^\n]{1,200}[\t;,]/.test(text)) {
      const csv = readCsv(text, filename, meta, /\.(?:csv|tsv)$/i.test(filename));
      if (csv) return csv;
    }
    const format = /\.(?:md|markdown|docx)$/i.test(filename) || /^#{1,4}\s/.test(text) ? 'md' : 'txt';
    return result(documentRecords(text, filename, meta, format), { format });
  }

  function clip(value, maxChars) {
    const text = String(value || '').trim();
    if (text.length <= maxChars) return text;
    const slice = text.slice(0, maxChars - 1);
    const space = slice.lastIndexOf(' ');
    return (space > maxChars * 0.8 ? slice.slice(0, space) : slice) + '…';
  }

  const relevanceRank = { explicit_topic: 2, context: 1, review: 0 };
  function select(items, { mode = 'normal', maxBlocks = 60, maxChars = 900, fullText = false } = {}) {
    const { items: clustered, duplicates } = C.clusterRecords(items);
    const candidates = clustered.filter(item => item.record_kind === 'report_candidate' || !item.record_kind);
    const kept = candidates.filter(item => mode !== 'aggressive' || item.relevance?.level !== 'review'
      || Boolean(item.provenance?.original_source) || Boolean(item.event_date?.value));
    if (mode !== 'conservative') kept.sort((a, b) =>
      (relevanceRank[b.relevance?.level] || 0) - (relevanceRank[a.relevance?.level] || 0));
    const limit = Math.max(1, Math.min(5000, Math.trunc(Number(maxBlocks)) || 60));
    const charLimit = Math.max(40, Math.min(50000, Math.trunc(Number(maxChars)) || 900));
    const projected = kept.slice(0, limit).map(item => ({ ...item, excerpt: fullText ? item.text : clip(item.text, charLimit) }));
    const selectedIds = new Set(projected.map(item => item.id));
    return {
      items: projected, review: clustered.filter(item => !selectedIds.has(item.id)),
      stats: { input: items.length, candidates: candidates.length, returned: projected.length, duplicates,
        contexts: clustered.filter(item => item.record_kind === 'document_context').length,
        excluded: clustered.filter(item => item.record_kind === 'technical_exclusion').length,
        filtered: candidates.length - kept.length, limited: kept.length - projected.length, mode }
    };
  }

  return { parseText, parseMail, documentRecords, select, result };
});
