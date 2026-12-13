/* MOwlSINT White Lightning — deterministic text distiller. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./wl-dates.js'), require('./wl-evidence.js'));
  else root.WLCore = factory(root.WLDates, root.WLEvidence);
})(globalThis, function (dates, evidence) {
  'use strict';
  const VERSION = '1.0.0';
  const SCHEMA = 'mowlsint.white_lightning.event.v1';
  const BUNDLE_SCHEMA = 'mowlsint.white_lightning.bundle.v1';
  const UNKNOWN = { event_date: '[EREIGNISDATUM NICHT ERMITTELT]', report_date: '[MELDEDATUM NICHT ERMITTELT]', published_date: '[VEROEFFENTLICHUNGSDATUM NICHT ERMITTELT]' };
  const { dateObj, detectEventDate, detectPublished, detectUpdated, parseDate } = dates;
  const { getUrls, provenance, relevance, clusterRecords } = evidence;

  function detectLanguage(input) {
    const text = String(input ?? '').toLowerCase();
    const de = (text.match(/\b(?:der|die|das|und|wurde|wurden|schiff|hafen|behörden|polizei|mit|für|am|im)\b/g) || []).length;
    const en = (text.match(/\b(?:the|and|was|were|ship|vessel|port|authorities|with|from|that|this)\b/g) || []).length;
    if (Math.max(de, en) < 2) return 'unbestimmt';
    return Math.abs(de - en) < 2 ? 'gemischt' : de > en ? 'de' : 'en';
  }

  function hash(input, seed = 2166136261) {
    let value = seed;
    const text = String(input);
    for (let i = 0; i < text.length; i++) {
      value = Math.imul(value ^ text.charCodeAt(i), 16777619);
    }
    return (value >>> 0).toString(16).padStart(8, '0');
  }

  const trimmed = value => String(value ?? '').replace(/\r\n?/g, '\n').trim();
  const technicalLine = /^\s*(?:ACHTUNG!!\s*Diese E-Mail erreicht Sie von einem Absender außerhalb|This email originated from outside|External sender warning|CAUTION:\s*external email|Diese E-Mail kann vertrauliche Informationen|This e-mail and any attachments are confidential|Click here to unsubscribe|Abmelden vom Newsletter|_{15,}$)/i;
  const serverLine = /^\s*(?:x-[\w-]+\s*:|(?:received|dkim-signature|authentication-results|return-path|content-transfer-encoding|diagnostic-code|remote-mta|reporting-mta|final-recipient|original-recipient|message-id)\s*:)/i;

  function cleanText(source) {
    const lines = trimmed(source).replace(/\u0000|[\u200b\ufeff]/g, '').split('\n');
    const keep = [];
    let dropped = 0;
    for (const line of lines) {
      if (technicalLine.test(line) || serverLine.test(line)) dropped++;
      else keep.push(line.trimEnd());
    }
    return { text: keep.join('\n').replace(/\n{4,}/g, '\n\n\n').trim(), removed_lines: dropped };
  }

  function recordType(src, title, text) {
    if (src.record_kind === 'technical_exclusion' || src.exclusion_reason) return 'technical_exclusion';
    if (src.record_kind === 'document_context' || /^(?:document_preamble|preamble|scan_needed)$/.test(src.extraction_method || src.type || '')) {
      return 'document_context';
    }
    if (!text || (/^(?:#{1,6}\s+)?(?:inhalt(?:sverzeichnis)?|contents|table of contents|impressum|disclaimer|methodik|methodology|how to use|hinweise zur (?:verwendung|nutzung)|(?:technische )?anleitung)\b/i.test(title)
      && !src.explicit_event)) return 'document_context';
    return 'report_candidate';
  }

  function normalizeInput(src) {
    const original_title = String(src.original_title ?? src.title ?? '');
    const original_text = String(src.original_text ?? src.text ?? '');
    const title = trimmed(src.title).replace(/\n/g, ' ').slice(0, 500) || '[OHNE ÜBERSCHRIFT]';
    const cleaning = cleanText(src.text ?? original_text);
    const text = cleaning.text;
    const record_kind = recordType(src, title, text);
    const source = provenance(src, text);
    const entities = {
      vessel: String(src.vessel || ''), imo: String(src.imo || ''), mmsi: String(src.mmsi || ''),
      region: String(src.region || ''), vessel_type: String(src.vessel_type || ''), sanctions_status: String(src.sanctions_status || '')
    };
    const topical = record_kind === 'report_candidate' ? relevance(title, text, entities) : { topics: [], signals: [], level: 'excluded' };
    const eventArgs = { basis: src.event_basis || 'Explizites Ereignisfeld' };
    const sent_date = parseDate(src.sent_raw || src.reported_at, { basis: src.report_basis || 'Versanddatum' });
    const report_date = src.report_date
      ? parseDate(src.report_date, { basis: src.report_basis || 'Quell-/Meldungsdatum' })
      : sent_date;
    const received_date = parseDate(src.received_raw || src.received_at, { basis: 'Empfangsdatum' });
    const event_date = src.event_date
      ? parseDate(src.event_date, eventArgs)
      : record_kind === 'report_candidate' ? detectEventDate(title, text) : dateObj();
    const publication_date = src.published_date
      ? parseDate(src.published_date, { basis: src.published_basis || 'Publikationsfeld der Quelle' })
      : detectPublished(text, src.filename);
    if (src.published_review) publication_date.review_required = true;
    if (src.published_evidence) publication_date.evidence = src.published_evidence;
    const update_date = src.updated_date ? parseDate(src.updated_date, { basis: 'Aktualisierungsfeld der Quelle' }) : detectUpdated(text);
    const identity = JSON.stringify([src.filename || '', src.page || '', src.section || '', original_title, original_text,
      src.message_id || '', src.source_identifier || '', event_date.value, source.original_urls, update_date.raw]);
    const technical_quality = {
      text_available: Boolean(text), link_available: Boolean(source.original_source),
      date_review_required: event_date.review_required, excluded: record_kind === 'technical_exclusion',
      charset_fallback: Boolean(src.charset_fallback)
    };

    return {
      schema: SCHEMA, id: 'wl_' + hash(identity) + hash(identity, 0x85ebca6b), title, text, original_title, original_text,
      original_language: ['de', 'en', 'gemischt', 'unbestimmt'].includes(src.language)
        ? src.language : detectLanguage(title + '\n' + text),
      source_name: source.original_source?.name || source.asserted_publisher || (!src.mail_sender && !src.aggregator ? src.source_name : null) || null,
      source_file: src.filename || null, source_type: src.type || 'text', record_kind, source_page: src.page || null,
      source_page_end: src.page_end || null, source_section: src.section || null, extraction_method: src.extraction_method || null,
      parent_file: src.parent_file || null, urls: [...new Set(source.links.map(link => link.url))], original_urls: source.original_urls,
      event_date, report_date, publication_date, update_date, sent_date, received_date,
      import_date: parseDate(src.imported_at, { basis: 'Lokaler Importzeitpunkt' }),
      export_date: parseDate(src.exported_at, { basis: 'Exportmetadatum' }),
      reported_at: sent_date.timestamp, received_at: received_date.timestamp, entities,
      is_update: Boolean(src.is_update || update_date.value),
      source_quality: {
        source_type: source.original_source?.type || 'unknown', provenance: source.source_assignment,
        technical_quality, verification: 'unverified', assessment_method: 'local_heuristic'
      },
      provenance: source, relevance: topical, topics: topical.topics,
      translation_de: { title: null, text: null, status: 'pending', method: null, reviewed: false },
      review: [...(src.warnings || []), ...(cleaning.removed_lines ? ['Technische Zeilen im Originalbestand erhalten.'] : []),
        ...(source.source_assignment === 'ambiguous' ? ['Mehrere mögliche Originalquellen: Zuordnung prüfen.'] : []),
        ...(text ? [] : ['Kein auslesbarer Nachrichtentext'])],
      exclusion_reason: src.exclusion_reason || (record_kind === 'document_context' ? 'document_context' : null),
      policy: 'local_only_review_before_reuse', original_message_id: src.message_id || null,
      original_hash: hash(identity), edit_history: [], status: 'ungeprüfter Rohdatenhinweis'
    };
  }

  function restoreRecord(record, meta = {}) {
    const copy = { ...record };
    for (const key of ['event_date', 'report_date', 'publication_date', 'update_date', 'sent_date', 'received_date', 'import_date', 'export_date']) {
      const field = record[key];
      if (!field?.value) continue;
      const verified = parseDate(field.value);
      copy[key] = verified.value ? { ...field, value: verified.value } : dateObj(null, 'invalid', field.basis, field.evidence, {
        raw: field.raw || field.value, review_required: true, candidates: field.candidates || []
      });
    }
    if (!copy.export_date?.value && meta.exported_at) copy.export_date = parseDate(meta.exported_at, { basis: 'Exportmetadatum' });
    if (meta.imported_at) copy.import_date = parseDate(meta.imported_at, { basis: 'Lokaler Importzeitpunkt' });
    return {
      ...copy,
      original_title: copy.original_title ?? copy.title, original_text: copy.original_text ?? copy.text,
      review: Array.isArray(copy.review) ? copy.review : [], topics: Array.isArray(copy.topics) ? copy.topics : [],
      original_urls: Array.isArray(copy.original_urls) ? copy.original_urls : copy.urls || [],
      urls: (Array.isArray(copy.urls) ? copy.urls : []).filter(evidence.validUrl),
      edit_history: Array.isArray(copy.edit_history) ? copy.edit_history : []
    };
  }

  function makeBundle(items, generated_at) {
    return { schema: BUNDLE_SCHEMA, core_version: VERSION, generated_at: generated_at || null, ai_used: false, items };
  }
  function dateLabel(d,kind){return d&&d.value?d.value:UNKNOWN[kind]||'[DATUM NICHT ERMITTELT]';}
  function languageGroup(item){return item?.original_language==='de'?'de':item?.original_language==='en'?'en':'other';}
  function groupedItems(items){const buckets={de:[],en:[],other:[]};for(const x of items||[])buckets[languageGroup(x)].push(x);return buckets;}
  function asText(items,opts={}){
    const showContent=opts.includeContent!==false;
    const groups=groupedItems(items);
    const lines=['MOwlSINT WHITE LIGHTNING — TEXTDESTILLAT',
      'Kein Lagebild · keine Faktenprüfung · keine automatische Übersetzung',
      'Originaltexte bleiben erhalten. Ergänzte Übersetzungen sind mit der ursprünglichen Meldungs-ID verknüpft.',
      'Datumsplatzhalter dürfen nicht stillschweigend ersetzt werden.',''];
    function appendItem(x,translated=false){
      const tr=x.translation_de||{};
      const title=translated?(tr.title?.trim()||'[DEUTSCHE ÜBERSCHRIFT NICHT VORHANDEN]'):x.title;
      lines.push(`=== ${translated?'DEUTSCHE FASSUNG':'ORIGINALMELDUNG'} · ${x.id} ===`,title,
        `Ereignisdatum: ${dateLabel(x.event_date,'event_date')}${x.event_date?.review_required?' [PRÜFEN]':''}`,
        `Meldedatum: ${dateLabel(x.report_date,'report_date')}`,
        `Veröffentlichungsdatum: ${dateLabel(x.publication_date,'published_date')}${x.publication_date?.review_required?' [PRÜFEN]':''}`,
        `Meldungszeitpunkt (UTC): ${x.reported_at||'[NICHT ERMITTELT]'}`,
        `Eingangszeitpunkt (UTC): ${x.received_at||'[NICHT ERMITTELT]'}`,
        `Quelle: ${x.source_name||'[NICHT ERMITTELT]'}`,
        `Fundstelle: ${x.source_file||'[MANUELL]'}${x.source_page?' · Seite '+x.source_page+(x.source_page_end&&x.source_page_end!==x.source_page?'–'+x.source_page_end:''):''}${x.source_section?' · '+x.source_section:''}${x.parent_file?' · Anhang zu '+x.parent_file:''}`,
        `Originalsprache: ${x.original_language||'unbestimmt'}`,
        `Themen: ${(x.topics||[]).join(', ')||'[NICHT ZUGEORDNET]'}`,
        `Link(s): ${(x.urls||[]).join(' | ')||'[KEIN LINK ENTHALTEN]'}`,
        `Datensatztyp: ${x.record_kind==='document_context'?'Dokumentkontext':x.record_kind==='technical_exclusion'?'Technisch ausgeschlossen':'Meldungskandidat'}`,
         `Bearbeitungsstatus: ${x.status||'ungeprüft'}`);
      if(translated){lines.push(`Übersetzungsstatus: ${tr.reviewed?'manuell geprüft':'ungeprüft (externes dienstliches Übersetzungsprogramm)'}`,`Zugehöriges englisches Original: ${x.id} (Abschnitt B)`);}
      else if(languageGroup(x)==='en')lines.push(`Deutsche Fassung: ${tr.text?.trim()||tr.title?.trim()?'vorhanden · siehe Abschnitt A':'[NICHT VORHANDEN]'}`);
      if(x.event_date?.basis)lines.push(`Datumsbefund: ${x.event_date.basis}${x.event_date.evidence?' — '+x.event_date.evidence:''}`);
      if(x.review?.length)lines.push(`Prüfhinweise: ${x.review.join(' | ')}`);
      if(showContent)lines.push(translated?'Deutsche Fassung (extern eingefügt):':'Originalinhalt (bereinigt, NICHT übersetzt):',translated?(tr.text?.trim()||'[KEIN DEUTSCHER TEXT EINGEFÜGT]'):(x.text||'[KEIN AUSLESBARER TEXT]'));
      lines.push('');
    }
    lines.push('=== ABSCHNITT A — DEUTSCHE MELDUNGEN UND VORHANDENE ÜBERSETZUNGEN ===','');
    for(const x of groups.de)appendItem(x);
    for(const x of groups.en){if(x.translation_de?.text?.trim()||x.translation_de?.title?.trim())appendItem(x,true);}
    if(!groups.de.length&&!groups.en.some(x=>x.translation_de?.text?.trim()||x.translation_de?.title?.trim()))lines.push('[KEINE DEUTSCHEN MELDUNGEN ODER ÜBERSETZUNGEN]','');
    lines.push('=== ABSCHNITT B — ENGLISCHE ORIGINALMELDUNGEN ===','');
    for(const x of groups.en)appendItem(x);
    if(!groups.en.length)lines.push('[KEINE ENGLISCHEN MELDUNGEN]','');
    if(groups.other.length){lines.push('=== ABSCHNITT C — SPRACHE UNGEKLÄRT / GEMISCHT (PRÜFEN) ===','');for(const x of groups.other)appendItem(x);}
    return lines.join('\n');
  }
  // Markdown v1 is human-readable and machine-identifiable. JSON remains canonical
  // for consuming all provenance, ambiguities and dates without parsing prose.
  function asMarkdown(items,opts={}) {
    const showContent=opts.includeContent!==false, groups=groupedItems(items);
    const lines=[
      '<!-- WL_FORMAT: mowlsint.white_lightning.markdown.v1 -->',
      '# MOwlSINT White Lightning — Textdestillat',
      '',
      '> Regelbasierte Rohdaten. Kein Lagebild, keine Faktenbestätigung, keine automatische Übersetzung.',
      '> Fehlende Daten sind ausdrücklich unbekannt. Originalsprache und Quellenbezug bleiben erhalten.',
      '',
    ];
    const mdInline=s=>String(s??'').replace(/\\/g,'\\\\').replace(/([*_\[\]`<>])/g,'\\$1').replace(/\r?\n/g,' ');
    const writeField=(name,v)=>lines.push('- **'+name+':** '+(v===null||v===undefined||v===''?'[NICHT ERMITTELT]':(/^\[[^\]]+\]$/.test(String(v))?String(v):mdInline(v))));
    const fenced=(content)=>{
      const t=String(content||'');
      let n=4;
      for(const match of t.matchAll(/`+/g))n=Math.max(n,match[0].length+1);
      const fence='`'.repeat(n);
      lines.push(fence+'text',t||'[KEIN AUSLESBARER TEXT]',fence,'');
    };
    const writeDate=(label,obj,kind)=>{
      writeField(label,dateLabel(obj,kind));
      writeField(label+' — Status',obj?.status||'unknown');
      writeField(label+' — Prüfpflicht',obj?.review_required?'ja':'nein');
      if(obj?.basis)writeField(label+' — Beleggrundlage',obj.basis);
      if(obj?.evidence)writeField(label+' — Beleg',obj.evidence);
    };
    function appendItem(it,translated=false){
      const tr=it.translation_de||{};
      const title=translated?(tr.title||it.title+' [Übersetzungstitel fehlt]'):it.title;
      const form=translated?'de_translation':'original';
      lines.push('<!-- WL_RECORD_START id="'+String(it.id).replace(/[^a-zA-Z0-9_-]/g,'')+'" variant="'+form+'" -->');
      lines.push('### '+mdInline(title),'');
      writeField('Meldungs-ID',it.id);
      writeField('Fassung',translated?'de_translation':'original');
      writeField('Datensatztyp',it.record_kind||'report_candidate');
      writeField('Originalsprache',it.original_language||'unbestimmt');
      writeDate('Ereignisdatum',it.event_date,'event_date');
      writeDate('Meldedatum',it.report_date,'report_date');
      writeDate('Veröffentlichungsdatum',it.publication_date,'published_date');
      writeField('Meldungszeitpunkt UTC',it.reported_at);
      writeField('Eingangszeitpunkt UTC',it.received_at);
      writeField('Quelle',it.source_name);
      writeField('Quelldatei',it.source_file);
      writeField('Elterndatei/Anhang',it.parent_file);
      writeField('Seite von',it.source_page);
      writeField('Seite bis',it.source_page_end);
      writeField('Quellabschnitt',it.source_section);
      writeField('Extraktionsverfahren',it.extraction_method);
      writeField('Bearbeitungsstatus',it.status||'ungeprüfter Rohdatenhinweis');
      if(translated)writeField('Übersetzung',tr.reviewed?'manuell geprüft':'extern eingefügt, ungeprüft');
      if(!translated&&languageGroup(it)==='en')writeField('Deutsche Fassung',(tr.text||tr.title)?'siehe Abschnitt A, gleiche Meldungs-ID':'nicht vorhanden');
      if(it.derived_from_ids?.length)writeField('Ursprungskennungen',it.derived_from_ids.join(', '));
      if(it.source_origins?.length)writeField('Quellabschnitte',it.source_origins.map(o=>[o.id,o.source_file,o.source_page,o.source_section].filter(Boolean).join(' / ')).join(' ; '));
      if(it.topics?.length)writeField('Themen',it.topics.join(', '));
      if(it.urls?.length){lines.push('- **Links:**');for(const u of it.urls)lines.push('  - '+mdInline(u));}
      else writeField('Links','[KEIN LINK ENTHALTEN]');
      if(it.review?.length){lines.push('- **Prüfhinweise:**');for(const hint of it.review)lines.push('  - '+mdInline(hint));}
      lines.push('');
      if(showContent){lines.push('#### '+(translated?'Deutsche Fassung (extern eingefügt)':'Originalinhalt (bereinigt)'),'');fenced(translated?(tr.text||'[KEIN DEUTSCHER TEXT EINGEFÜGT]'):it.text);}
      lines.push('<!-- WL_RECORD_END -->','');
    }
    lines.push('## Abschnitt A — Deutsche Originalmeldungen und vorhandene Übersetzungen','');
    for(const it of groups.de)appendItem(it);
    for(const it of groups.en)if(it.translation_de?.text?.trim()||it.translation_de?.title?.trim())appendItem(it,true);
    if(!groups.de.length&&!groups.en.some(it=>it.translation_de?.text?.trim()||it.translation_de?.title?.trim()))lines.push('_Keine deutschen Originalmeldungen oder Übersetzungen._','');
    lines.push('## Abschnitt B — Englische Originalmeldungen','');
    for(const it of groups.en)appendItem(it);
    if(!groups.en.length)lines.push('_Keine englischen Meldungen._','');
    if(groups.other.length){lines.push('## Abschnitt C — Sprache ungeklärt / gemischt (prüfen)','');for(const it of groups.other)appendItem(it);}
    return lines.join('\n');
  }
  function splitManual(t){const s=trimmed(t);if(!s)return [];const parts=s.split(/\n\s*---\s*\n|\n\s*={4,}\s*\n/g).map(x=>x.trim()).filter(Boolean);return parts.map(p=>{const l=p.split('\n');return {title:l[0].slice(0,500),text:l.slice(1).join('\n')||l[0]};});}
  return { VERSION, SCHEMA, BUNDLE_SCHEMA, UNKNOWN, ...dates, ...evidence, hash, cleanText,
    normalizeInput, restoreRecord, makeBundle, mergeIdenticals: clusterRecords, asText, asMarkdown, splitManual,
    groupedItems, languageGroup };
});
