/* HonkyTonk's two editors use the same local White Lightning adapter. */
let whiteLightningRecords = [];

function wlSettings() {
  const field = id => document.getElementById(id);
  const enabled = field('whiteLightningEnabled')?.checked !== false;
  return {
    mode: enabled ? field('wlMode')?.value || 'normal' : 'conservative',
    maxBlocks: enabled ? Number(field('wlMaxBlocks')?.value) || 60 : 5000,
    maxChars: Number(field('wlMaxChars')?.value) || 900,
    fullText: !enabled
  };
}

function wlStatus(message) {
  const element = document.getElementById('wlStatus');
  if (element) element.textContent = message;
}

function sourceQuality(record) {
  const source = record.provenance?.original_source;
  if (!source) return record.provenance?.source_assignment === 'ambiguous' ? 'Quellenzuordnung offen' : 'Originalquelle offen';
  if (source.type === 'social_media') return 'Social Media · ungeprüft';
  if (source.type === 'authority_domain') return 'Behördendomain · Inhalt ungeprüft';
  return 'Webquelle · ungeprüft';
}

function toHonkyTonkImport(record) {
  const context = record.title + '\n' + record.text;
  const source = record.provenance?.original_source;
  return {
    id: record.id, title: record.title, snippet: record.excerpt, raw: record.text, file: record.source_file,
    url: source?.url || '', urls: record.urls, date: record.event_date?.value || '', source: record.source_name,
    source_type: record.source_type, keep_reason: record.relevance?.signals || [],
    source_quality_hint: sourceQuality(record), duplicate_count: record.duplicate_sources?.length || 0,
    category: categoryFor(context), severity: severityFor(context), evidence: record
  };
}

function refreshWhiteLightning(notice = '') {
  const selection = WLIngest.select(whiteLightningRecords, wlSettings());
  imports = selection.items.map(toHonkyTonkImport);
  const s = selection.stats;
  window.whiteLightningLastStats = { ...s, raw_blocks: s.input, duplicates_removed: s.duplicates,
    low_quality_removed: s.filtered, truncated: s.limited };
  wlStatus([notice, s.input + ' Blöcke · ' + s.returned + ' im Prompt · ' + s.duplicates
    + ' Dubletten · ' + (s.contexts + s.excluded + s.filtered + s.limited) + ' Blöcke zur lokalen Prüfung'].filter(Boolean).join(' · '));
  renderImports(selection.review);
  updatePrompt();
}

async function readFileSmart(file) {
  return WLMail.decodeBytes(new Uint8Array(await file.arrayBuffer())).text;
}

function renderImports(review = []) {
  const element = document.getElementById('importList');
  const results = imports.map((item, index) => {
    const date = fmtDate(item.date) || 'Ereignisdatum offen';
    return '<div class="item"><b>' + (index + 1) + '. ' + esc(item.title) + '</b><span>'
      + esc([date, item.source_quality_hint, item.url || item.file].filter(Boolean).join(' · '))
      + '</span><span>' + esc(item.snippet) + '</span></div>';
  });
  const retained = review.slice(0, 40).map(item => '<p><b>' + esc(item.title) + '</b><br>'
    + esc(item.exclusion_reason || item.review?.[0] || 'Für den Prompt zurückgestellt') + '</p>'
    + '<pre style="white-space:pre-wrap">' + esc(String(item.original_text || '').slice(0, 5000)) + '</pre>');
  element.innerHTML = (results.join('') || '<span class="small">Keine Meldungskandidaten ausgewählt.</span>')
    + (review.length ? '<details><summary>Lokaler Prüfbestand (' + review.length + ')</summary>'
      + retained.join('') + (review.length > 40 ? '<p>Weitere Einträge befinden sich im lokalen JSON-Export.</p>' : '') + '</details>' : '');
}

function acceptWhiteLightning(result) {
  whiteLightningRecords.push(...result.items);
  return [result.notice, ...result.warnings].filter(Boolean).join(' · ');
}

async function ingestWhiteLightningFiles(event) {
  const input = event.target;
  const files = [...input.files];
  input.value = '';
  const messages = [];
  for (const file of files) {
    try {
      const result = await WLFiles.readFile(file, { imported_at: new Date().toISOString() });
      const notice = acceptWhiteLightning(result);
      if (notice) messages.push(file.name + ' · ' + notice);
    } catch (error) { messages.push(file.name + ' · ' + error.message); }
  }
  refreshWhiteLightning(messages.join(' | '));
}

function ingestRaw() {
  const field = document.getElementById('rawInput');
  if (!field.value.trim()) { wlStatus('Kein Rohtext im Eingabefeld.'); return; }
  try {
    const notice = acceptWhiteLightning(WLIngest.parseText(field.value, 'Eingabefeld', { imported_at: new Date().toISOString() }));
    field.value = '';
    refreshWhiteLightning(notice);
  } catch (error) { wlStatus(error.message); }
}

function resetWhiteLightning() {
  whiteLightningRecords = [];
  imports = [];
  window.whiteLightningLastStats = null;
}

function clearImports() {
  resetWhiteLightning();
  document.getElementById('rawInput').value = '';
  document.getElementById('fileInput').value = '';
  renderImports();
  updatePrompt();
  wlStatus('White Lightning bereit.');
}

function exportWhiteLightningArchive() {
  if (!whiteLightningRecords.length) { wlStatus('Keine lokalen Rohdaten zum Exportieren.'); return; }
  const timestamp = new Date().toISOString();
  const records = WLCore.clusterRecords(whiteLightningRecords).items;
  download('white-lightning-events.json', JSON.stringify(WLCore.makeBundle(records, timestamp), null, 2), 'application/json');
  wlStatus('Lokales White-Lightning-JSON erstellt.');
}

function bindWhiteLightning() {
  document.getElementById('fileInput').addEventListener('change', ingestWhiteLightningFiles);
  for (const id of ['whiteLightningEnabled', 'wlMode', 'wlMaxBlocks', 'wlMaxChars']) {
    document.getElementById(id)?.addEventListener('change', () => refreshWhiteLightning());
  }
}
