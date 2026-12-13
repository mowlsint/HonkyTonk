'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../wl-core.js');
const I = require('../wl-ingest.js');
const F = require('../wl-files.js');

const parse = (value, filename = 'synthetisch.txt') => I.parseText(value, filename, { imported_at: '2026-12-13T04:00:00Z' });
const candidates = result => result.items.filter(item => item.record_kind === 'report_candidate');
const original = item => item.provenance.original_source?.url;
const item = (input, file = 'fixture.txt') => C.normalizeInput({
  filename: file, title: 'Vessel grounding near Beacon Island', vessel: 'MV Example', imo: '1234567',
  text: 'The vessel ran aground on a sandbank near Beacon Island. A tug brought the ship safely alongside the nearest port.',
  event_date: '2026-12-12', region: 'Beacon Island', urls: ['https://marine.example.test/case'], ...input
});

test('DataMinr singleton preserves the event, timestamp roles and original reference', () => {
  const result = parse('From: DataMinr <alert@dataminr.example.test>\nSubject: First Alert — cable cut\nDate: Sat, 12 Dec 2026 23:50:00 -0200\n\n'
    + 'Excerpt From publisher: Offshore cable severed.\nEvent date: 2026-12-12\nLink to original source:\nhttps://wire.example.test/cable', 'alert.eml');
  const [record] = candidates(result);
  assert.equal(record.event_date.value, '2026-12-12');
  assert.equal(record.sent_date.value, '2026-12-12');
  assert.equal(record.sent_date.timezone, '-0200');
  assert.equal(record.reported_at, '2026-12-13T01:50:00.000Z');
  assert.equal(record.import_date.value, '2026-12-13');
  assert.equal(original(record), 'https://wire.example.test/cable');
  assert.equal(result.items.find(x => x.exclusion_reason === 'mail_headers').record_kind, 'technical_exclusion');
});

test('DataMinr Live Brief splits independent events and keeps an update', () => {
  const result = parse('DataMinr Live Brief\n\nEvent 1: Vessel collision\nEvent date: 2026-12-12\nLink to original source: https://wire.example.test/a\n'
    + 'Update: Tow arrived\nUpdated: 2026-12-12T11:30:00Z\nLink to original source: https://wire.example.test/a\n'
    + 'Event 2: Offshore cable failure\nLink to original source: https://news.example.test/b');
  const items = candidates(result);
  assert.deepEqual(items.map(original), ['https://wire.example.test/a', 'https://wire.example.test/a', 'https://news.example.test/b']);
  assert.ok(items[1].is_update);
  assert.equal(items[2].event_date.value, null);
  const clustered = C.clusterRecords(items).items;
  assert.equal(clustered.length, 3);
  assert.ok(clustered[0].event_links.some(link => link.id === clustered[1].id && link.type === 'event_update'));
});

test('forwarded mail chains keep subject, sender, source and date inside each segment', () => {
  const result = parse('From: reader@example.test\nSubject: Fwd: alerts\nDate: Sun, 13 Dec 2026 07:00:00 +0100\n\nZur Info.\n'
    + '-----Original Message-----\nFrom: a@example.test\nSent: 11 December 2026\nSubject: Port closed\n\nhttps://port.example.test/1\n'
    + '-----Original Message-----\nFrom: b@example.test\nSent: 12 December 2026\nSubject: Tug ran aground\n\nhttps://local.example.test/2', 'chain.eml');
  const items = candidates(result);
  assert.deepEqual(items.map(original), ['https://port.example.test/1', 'https://local.example.test/2']);
  assert.deepEqual(items.map(x => x.sent_date.value), ['2026-12-11', '2026-12-12']);
  assert.equal(items[0].provenance.forwarded_by[0], 'reader@example.test');
  assert.equal(items[1].provenance.mail_sender, 'b@example.test');
});

test('delivery failures are retained locally and excluded from candidates', () => {
  const parsed = parse('From: postmaster@example.test\nSubject: Undeliverable: Navy ships in port\n\n'
    + 'Diagnostic-Code: smtp; 550 5.1.1 user unknown\nOriginal recipient: hidden@example.test', 'bounce.eml');
  assert.equal(candidates(parsed).length, 0);
  assert.equal(parsed.items[0].exclusion_reason, 'mail_delivery_failure');
  assert.match(parsed.items[0].original_text, /550/);
});

test('SMTP IPv4 diagnosis is never a date or actionable evidence', () => {
  const parsed = parse('Diagnostic-Code: smtp; sender 77.87.224.131 rejected');
  assert.equal(candidates(parsed).length, 0);
  for (const text of ['77.87.224.131', 'reply from 2026.02.29.2', 'IMO 1234567, MMSI 123456789',
    'version 2026-01-03', 'TLS at https://example.test/2026-01-02/article', '+49 44 12 02 2026']) {
    assert.deepEqual(C.candidateDates(text), [], text);
  }
});

test('IPv6 mail headers never create a date or a candidate', () => {
  const parsed = parse('Received: from [2001:0db8:2026:02:29::77]\nMessage-ID: <stub@example.test>\n', 'header.eml');
  assert.equal(candidates(parsed).length, 0);
  assert.equal(C.candidateDates('host 2001:0db8:2026:02:29::77').length, 0);
});

test('a government forward leaves a social post unverified', () => {
  const [record] = candidates(parse('From: Navy Customs Office <officer@agency.gov>\nSubject: FW: Port update\n\n'
    + 'Link to original source: https://x.com/example/status/43\nExcerpt From x.com: The ship entered the port.', 'from-agency.eml'));
  assert.equal(record.provenance.mail_sender, 'Navy Customs Office <officer@agency.gov>');
  assert.equal(record.source_quality.source_type, 'social_media');
  assert.equal(record.source_quality.verification, 'unverified');
  assert.equal(record.source_name, 'x.com');
});

test('two alerts in a single message have only their own original links', () => {
  const [a, b] = candidates(parse('First Alert\nTitle: Suspected grounding\nLink to original source: https://news.example.test/grounding\n'
    + 'Title: Unscheduled port closure\nLink to original source: https://port.example.test/closure'));
  assert.deepEqual(a.urls, ['https://news.example.test/grounding']);
  assert.deepEqual(b.urls, ['https://port.example.test/closure']);
});

test('German dates accept dots and localized month names', () => {
  for (const raw of ['12.12.2026', '12. Dezember 2026']) assert.equal(C.parseDate(raw).value, '2026-12-12');
});

test('English dates accept both full month orders and preserve offsets', () => {
  assert.equal(C.parseDate('December 12, 2026').value, '2026-12-12');
  assert.equal(C.parseDate('12 Dec 2026 06:12 UTC').timestamp, '2026-12-12T06:12:00.000Z');
  assert.equal(C.parseDate('12/10/2026').status, 'ambiguous');
});

test('invalid calendar dates and times survive as review evidence', () => {
  for (const raw of ['31.04.2026', '2026-12-32', '2026-01-01T25:00Z', '2026-01-01T23:60-11:00', '2026-12-12T03:12:20+25:00']) {
    const checked = C.parseDate(raw);
    assert.equal(checked.value, null);
    assert.equal(checked.raw, raw);
    assert.equal(checked.status, 'invalid');
  }
  assert.equal(C.detectEventDate('', 'Incident date: 2026-02-29').status, 'invalid');
});

test('leap years follow the Gregorian century rule', () => {
  assert.equal(C.parseDate('2024-02-29').value, '2024-02-29');
  assert.equal(C.parseDate('2000-02-29').value, '2000-02-29');
  assert.equal(C.parseDate('2100-02-29').value, null);
});

test('send, receive, import and export clocks never fill a missing event date', () => {
  const record = item({ event_date: '', received_at: '2026-12-12T23:50:00Z', reported_at: '2026-12-12T23:40:00Z',
    imported_at: '2026-12-13T06:00:00Z', exported_at: '2026-12-13T05:30:00Z' });
  assert.equal(record.event_date.value, null);
  assert.equal(record.received_date.value, '2026-12-12');
  assert.equal(record.export_date.value, '2026-12-13');
});

test('event, publication and update dates can all differ', () => {
  const record = item({ event_date: '', text: 'Published: December 13, 2026\nEvent date: 12. Dezember 2026\nUpdated: 2026-12-14T11:00+02:00' });
  assert.equal(record.event_date.value, '2026-12-12');
  assert.equal(record.publication_date.value, '2026-12-13');
  assert.equal(record.update_date.value, '2026-12-14');
});

test('exact duplicate, retransmission and URL tracking preserve origin', () => {
  const one = item({});
  const same = item({});
  const forwarded = item({ urls: ['https://marine.example.test/case?utm_source=alert'] }, 'forwarded.eml');
  const gathered = C.clusterRecords([one, same, forwarded]);
  assert.equal(gathered.duplicates, 2);
  assert.deepEqual(gathered.items[0].duplicate_sources.map(x => x.kind), ['exact_duplicate', 'multiple_delivery']);
  assert.equal(gathered.items[0].duplicate_sources[1].urls[0], 'https://marine.example.test/case?utm_source=alert');
});

test('identical syndication is grouped with full source provenance', () => {
  const gathered = C.clusterRecords([item({}), item({ urls: ['https://mirror.example.test/copy'] }, 'wire-copy.txt')]);
  assert.equal(gathered.duplicates, 1);
  assert.equal(gathered.items[0].duplicate_sources[0].kind, 'syndication_duplicate');
});

test('independent source stays available alongside the first report', () => {
  const two = item({ text: 'A captain confirmed that the bulk carrier touched bottom on the northern approach.',
    urls: ['https://news.example.test/port-update'] }, 'independent.txt');
  const { items } = C.clusterRecords([item({}), two]);
  assert.equal(items.length, 2);
  assert.equal(items[1].event_links[0].type, 'independent_confirmation_candidate');
});

test('a dated update is kept even when the shared article URL is unchanged', () => {
  const live = item({ updated_date: '2026-12-13T12:31:00Z', text: 'Following the grounding, the ship has been towed to the quay.' });
  const { items } = C.clusterRecords([item({}), live]);
  assert.equal(items.length, 2);
  assert.equal(items[1].event_links[0].type, 'event_update');
});

test('similar headlines with different vessel IDs stay isolated', () => {
  const { items } = C.clusterRecords([item({}), item({ imo: '7654321', region: 'New Anchorage' })]);
  assert.equal(items.length, 2);
  assert.ok(items.every(record => record.event_links.length === 0));
});

test('IT, OT, AIS and STS fragments have no effect without maritime context', () => {
  const [record] = candidates(parse('This bipartisan committee lists raisins and biscuits.\nThe city votes after its artists protest.'));
  assert.deepEqual(record.topics, []);
  assert.ok(C.relevance('OT network outage in port', 'The port systems were down.').topics.includes('Cyber / Hafen'));
  assert.ok(C.relevance('Ship AIS gap', 'The vessel left port.').topics.includes('Schiffsverkehr / Schattenflotte'));
});

test('empty structured export produces zero candidate records', () => {
  assert.equal(parse('{"exported_at":"2026-12-13T00:00:00Z","events":[]}', 'voodoo.json').items.length, 0);
});

test('VoodooWhiskers event retains ship fields and separates export date', () => {
  const result = parse(JSON.stringify({ exported_at: '2026-12-13T03:00:00Z', filters: {}, events: [{
    id: 'synthetic-1', title: 'Tanker transit', imo: 1234567, mmsi: '001234567', ship_type: 'Tanker', region: 'North Sea',
    date: '2026-12-12T07:15:00Z', sanctions_status: 'unverified', url: 'https://example.test/transit'
  }] }), 'voodoo.json');
  const [record] = result.items;
  assert.equal(record.source_type, 'voodoo_whiskers_json');
  assert.equal(record.entities.imo, '1234567');
  assert.equal(record.entities.mmsi, '001234567');
  assert.equal(record.entities.sanctions_status, 'unverified');
  assert.equal(record.event_date.value, null);
  assert.equal(record.report_date.timestamp, '2026-12-12T07:15:00.000Z');
  assert.equal(record.export_date.value, '2026-12-13');
});

test('compatible Magic Paws feed imports locally', () => {
  const [record] = parse(JSON.stringify({ schema: 'magicpaws-honkytonk-feed-1', generated_at: '2026-12-13T04:00:00Z',
    events: [{ title: 'Port access', text: 'The port has reopened.', ts: '2026-12-13T03:00:00Z', url: 'https://port.example.test/news' }] }), 'feed.json').items;
  assert.equal(record.source_type, 'magic_paws_json');
  assert.equal(record.report_date.timestamp, '2026-12-13T03:00:00.000Z');
  assert.equal(record.event_date.value, null);
});

test('document headings and instructions stay out of selected event records', () => {
  const parsed = parse('# Lagebild\\n\\n## Methodik\\nHier ist die Anleitung zur Auswertung.\\n\\n## Meldung A\\nThe ship remains in port.'.replaceAll('\\n', '\n'), 'report.md');
  const selection = I.select(parsed.items);
  assert.equal(selection.items.length, 1);
  assert.equal(selection.review.length, 2);
  assert.equal(selection.items[0].title, 'Meldung A');
  assert.equal(I.select(parse('# Inhaltsverzeichnis', 'heading.md').items).items.length, 0);
});

test('multiple unlabeled origins are offered for review without a default primary link', () => {
  const [record] = candidates(parse('Port notice.\nhttps://a.example.test/story\nhttps://b.example.test/story'));
  assert.equal(original(record), undefined);
  assert.equal(record.provenance.source_assignment, 'ambiguous');
  assert.equal(record.provenance.original_source_candidates.length, 2);
});

test('invalid URLs remain traceable without producing link fields', () => {
  const [record] = parse('[{"title":"Test","url":"https://user:pass@example.test/private"}]', 'bad.json').items;
  assert.deepEqual(record.urls, []);
  assert.match(record.review.join(' '), /Ungültiger Link/);
  assert.equal(C.validUrl('javascript:https://example.test'), '');
});

test('incorrect UTF-8 produces a local charset review marker', async () => {
  const { items } = await F.readBytes('latin.txt', new Uint8Array([0x48, 0xe4, 0x66, 0x65, 0x6e, 10, 0x4f, 0x4b]));
  assert.match(items[0].original_text, /Häfen/);
  assert.equal(items[0].source_quality.technical_quality.charset_fallback, true);
});

test('originals, mixed language and intentional local edits survive bundle import', () => {
  const base = item({ title: 'Die Schiffe und der Hafen – The vessel and the port',
    text: 'Die Behörden haben das Schiff gesehen. The authorities saw the ship.' });
  const restored = parse(JSON.stringify(C.makeBundle([{ ...base, edit_history: [{ action: 'edit' }] }], '2026-12-13T00:00:00Z')), 'bundle.json').items[0];
  assert.equal(restored.id, base.id);
  assert.equal(restored.original_language, 'gemischt');
  assert.equal(restored.edit_history[0].action, 'edit');
  assert.equal(restored.original_text, base.text);
});

test('CSV delimiting preserves quoted commas, newlines and event/publication roles', () => {
  const [record] = parse('title;event_date;published_at;url;text\n"Vessel, update";2026-12-12;2026-12-13;https://example.test/a;"Line 1\nLine 2"', 'fixture.csv').items;
  assert.equal(record.title, 'Vessel, update');
  assert.equal(record.original_text, 'Line 1\nLine 2');
  assert.equal(record.event_date.value, '2026-12-12');
  assert.equal(record.publication_date.value, '2026-12-13');
});

test('nested EML MIME preserves inline source location and safe text attachments', async () => {
  const body = 'From: Synthetic <alerts@example.test>\nSubject: =?UTF-8?Q?H=C3=A4fen?=\nContent-Type: multipart/mixed; boundary="top"\n\n'
    + '--top\nContent-Type: multipart/alternative; boundary="body"\n\n--body\nContent-Type: text/html\n\n'
    + '<p>The port is open <a href="https://a.example.test/page">port notice</a>.</p><img src="https://track.example.test/pixel">\n'
    + '--body--\n--top\nContent-Type: text/plain; name="note.txt"\nContent-Transfer-Encoding: base64\n\n'
    + Buffer.from('Ship docked in port.').toString('base64') + '\n--top--';
  const [mail, attachment] = candidates(await F.readBytes('multipart.eml', new TextEncoder().encode(body)));
  assert.equal(mail.title, 'Häfen');
  assert.equal(original(mail), 'https://a.example.test/page');
  assert.equal(attachment.parent_file, 'multipart.eml');
});

test('Talkwalker article dates, links and publisher are scoped to each result', () => {
  const parsed = parse('Talkwalker Alerts\n<https://a.example.test/news> Port closure 12.12.2026 11:15 | DE | Port News\n'
    + '<https://b.example.test/news> Tug arrives 12.12.26 13:15 | UK | Marine News', 'talkwalker.txt');
  assert.deepEqual(parsed.items.map(original), ['https://a.example.test/news', 'https://b.example.test/news']);
  assert.equal(parsed.items[0].publication_date.value, '2026-12-12');
  assert.equal(parsed.items[1].publication_date.status, 'partial');
});

test('numbered First Alert Live Brief and Unicode word boundaries', () => {
  const two = candidates(parse('First Alert Live Brief\n\n1. Port access\nLink to original source: https://a.example.test/access\n'
    + '2. Anchorage warning\nLink to original source: https://b.example.test/warning'));
  assert.deepEqual(two.map(original), ['https://a.example.test/access', 'https://b.example.test/warning']);
  assert.ok(two.every(record => record.event_date.value === null));
  assert.deepEqual(C.relevance('StraßAIS data on the ship', 'caféOT system').topics, []);
});

test('synthetic compound Outlook MSG is read through the shared binary entry point', async () => {
  // 512-byte header; FAT, directory, mini stream and mini FAT.
  const bytes = Buffer.alloc(512 * 5);
  bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  const end = 0xfffffffe, free = 0xffffffff;
  const u32 = (offset, value) => bytes.writeUInt32LE(value, offset);
  bytes.writeUInt16LE(0x003e, 24);
  bytes.writeUInt16LE(3, 26);
  bytes.writeUInt16LE(0xfffe, 28);
  bytes.writeUInt16LE(9, 30);
  bytes.writeUInt16LE(6, 32);
  u32(44, 1); u32(48, 1); u32(56, 4096); u32(60, 3); u32(64, 1); u32(68, end);
  bytes.fill(255, 76, 512);
  u32(76, 0);
  bytes.fill(255, 512, 1024);
  [0xfffffffd, end, end, end].forEach((value, i) => u32(512 + i * 4, value));
  const directory = (index, label, type, right, child, start, size) => {
    const offset = 1024 + index * 128;
    const name = Buffer.from(label + '\0', 'utf16le');
    bytes.set(name, offset);
    bytes.writeUInt16LE(name.length, offset + 64);
    bytes[offset + 66] = type;
    bytes[offset + 67] = 1;
    u32(offset + 68, free); u32(offset + 72, right); u32(offset + 76, child);
    u32(offset + 116, start); u32(offset + 120, size);
  };
  const entries = [
    ['__substg1.0_0037001F', 'Port security notice'],
    ['__substg1.0_1000001F', 'The port closed on 2026-12-12.\nLink to original source: https://example.test/notice'],
    ['__substg1.0_0C1F001F', 'synthetic@example.test']
  ];
  let next = 0;
  bytes.fill(255, 2048);
  entries.forEach(([tag, value], i) => {
    const buffer = Buffer.from(value + '\0', 'utf16le');
    const count = Math.ceil(buffer.length / 64);
    directory(i + 1, tag, 2, i === entries.length - 1 ? free : i + 2, free, next, buffer.length);
    bytes.set(buffer, 1536 + next * 64);
    for (let j = 0; j < count; j++) u32(2048 + (next + j) * 4, j + 1 === count ? end : next + j + 1);
    next += count;
  });
  directory(0, 'Root Entry', 5, free, 1, 2, next * 64);
  const [record] = candidates(await F.readBytes('message.msg', bytes));
  assert.equal(record.title, 'Port security notice');
  assert.equal(record.event_date.value, '2026-12-12');
  assert.equal(record.provenance.mail_sender, 'synthetic@example.test');
  assert.equal(original(record), 'https://example.test/notice');
});
