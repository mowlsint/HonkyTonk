import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import WLCore from '../white-lightning/wl-core.js';
import { assertShareableAutomationInput } from '../automation/core.mjs';

const context = { WLCore };
runInNewContext(readFileSync(new URL('../report-contract.js', import.meta.url), 'utf8'), context);
const Contract = context.HonkyTonkReport;
const emptyDiscarded = () => ({ OUT_OF_SCOPE: [], DUPLIKAT: [], IRRELEVANT: [] });
const window = { start: '2026-12-11T04:00:00Z', end: '2026-12-13T04:00:00Z' };
function item(patch = {}) {
  return {
    date: '2026-12-12', event_date: '2026-12-12', publication_date: '2026-12-12', event_at: '2026-12-12T10:00:00Z',
    time_window_status: 'IN_SCOPE', headline_de: 'Hafen wird wieder geöffnet', headline_en: 'Port reopens',
    summary_de: 'Der Zugang wurde nach Ende der Arbeiten freigegeben.', summary_en: 'Access reopened after the end of works.',
    assessment_de: 'Die Seeverkehre können wieder aufgenommen werden.', assessment_en: 'Maritime traffic can resume.',
    evidence_de: 'A – Hafenmitteilung', evidence_en: 'A – Harbour notice', category: 'safety', severity: 'unbekannt',
    eu_relevance_de: 'Nordseehafen', eu_relevance_en: 'North Sea port', prueffelder_de: [], prueffelder_en: [],
    sources: ['https://port.example.test/notice'], places: [], ...patch
  };
}
function payload(items = [item()], coverage = {}) {
  return { meta: { report_date: '2026-12-13', period: 'letzte 48 Stunden', language_mode: 'bilingual_de_en',
    output_contract: 'json_only', item_count: items.length, source_count: new Set(items.flatMap(x => x?.sources || [])).size,
    search_coverage: { web_research_enabled: true, ukmto_checked: false, negative_findings_de: [], negative_findings_en: [],
      notes_de: 'UKMTO ungeprüft wegen Budgetende.', notes_en: 'UKMTO unchecked when the budget ended.', ...coverage } },
    items, discarded: emptyDiscarded() };
}
const fatal = value => Array.from(Contract.validate(value, { window })).filter(issue => issue.startsWith('FEHLER:'));

test('manual budget presets, priorities and terminal Data Freeze', () => {
  for (const [preset, amount] of [['compact', 20], ['standard', 40], ['deep', 80]]) {
    const prompt = Contract.buildPrompt({ preset, web: true, mandatory: true, date: '2026-12-13', period: 'letzte 48 Stunden', window, region: 'Ostsee', executive: true });
    assert.match(prompt, new RegExp('bis zu ' + amount + ' einzelne Suchaufträge'));
    assert.match(prompt, /UKMTO/);
    const order = ['Rohdatenprüfung', 'Gezielte Quellenrecherche', 'Konsolidierung der Meldungen', 'Data Freeze',
      'Analyse und zweisprachige Produktion', 'Technische Abschlussprüfung', 'Finale Ausgabe'];
    for (let i = 1; i < order.length; i++) assert.ok(prompt.indexOf(order[i]) > prompt.indexOf(order[i - 1]));
    assert.doesNotMatch(prompt, /GPT-5\.5/);
  }
  const custom = Contract.buildPrompt({ queries: 32, reads: 25, followups: 1, web: true });
  assert.match(custom, /32 einzelne Suchaufträge.*25 gezielte Quellenöffnungen.*1 Nachrecherchen/);
});

test('partial coverage and genuinely empty reports stay valid', () => {
  assert.deepEqual(fatal(payload([])), []);
  assert.deepEqual(fatal(payload()), []);
  const falseNegative = payload([], {web_research_enabled:false,ukmto_checked:true,negative_findings_en:['Nothing'],negative_findings_de:['Keine Befunde']});
  assert.match(fatal(falseNegative).join(' '), /ausgefallen/);
});

test('malformed bilingual JSON identifies concrete field errors and rejects wrong types', () => {
  const value = payload([item({ headline_en: '', summary_en: {}, date: '2077-87-24', event_at: '2026-12-14T01:00Z',
    places: [{ name: 'Port', lat: 999, lon: 8, role: 'event_location', precision: 'exact' }], sources: ['javascript:alert(1)'] }), null]);
  const issues = fatal(value).join(' ');
  for (const field of ['items[0].headline','items[0].summary','items[0].date','items[0].places[0]','items[0].sources[0]','items[1]']) assert.ok(issues.includes(field));
  assert.equal(Contract.parsePayload('{"meta": {}, "items": [{"headline_de": "Partial"}]'), null);
  const syntactic = Contract.parsePayload('~~~json\n{"meta":{}, "items":[1,], "discarded":{},}\n~~~');
  assert.equal(syntactic.items.length, 1);
});

test('time windows, mapped coordinates, counts and duplicate disposition are checked', () => {
  const event = item({ date: '2026-12-14', event_date: '2026-12-14', publication_date: '2026-12-14', event_at: '2026-12-14T09:00:00Z' });
  const result = payload([event, event]);
  result.meta.item_count = 1;
  result.discarded.OUT_OF_SCOPE.push({ title: event.headline_de, date: event.date, reason_de: 'Außerhalb', reason_en: 'Outside' });
  const issues = fatal(result).join(' ');
  for (const text of ['Recherchefensters', 'item_count', 'Doppelte Meldung', 'zugleich in items']) assert.match(issues,new RegExp(text));
  assert.deepEqual(fatal(payload([item(),item({headline_de:'Zweite Hafenmeldung',headline_en:'Another port report'})])), []);
});

test('formatting unwraps sources without altering legitimate encoded paths or text', () => {
  const url = 'https://port.example.test/Article%28Part%29?x=3';
  const raw = payload([item({sources:['[Original]('+url+')']})]);
  assert.equal(Contract.cleanPayload(raw).items[0].sources[0],url);
  assert.deepEqual(fatal(Contract.cleanPayload(raw)),[]);
  assert.equal(raw.items[0].sources[0],'[Original]('+url+')');
});

test('automation endpoint rejects legacy and new White Lightning rows', () => {
  assert.throws(() => assertShareableAutomationInput({ keep_reason:[], raw:'Local sample' }), /lokalen Prüfbestand/);
  assert.throws(() => assertShareableAutomationInput({ evidence:{schema:'mowlsint.white_lightning.event.v1'} }), /lokalen Prüfbestand/);
  assert.doesNotThrow(() => assertShareableAutomationInput({ title:'Public automation source',url:'https://example.test/a' }));
});
