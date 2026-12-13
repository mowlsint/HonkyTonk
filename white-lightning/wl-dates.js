/* Calendar validation and date evidence shared by all White Lightning importers. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WLDates = factory();
})(globalThis, function () {
  'use strict';

  const months = [
    'january|januar|jan', 'february|februar|feb', 'march|märz|maerz|mar|mär|mrz',
    'april|apr', 'may|mai', 'june|juni|jun', 'july|juli|jul', 'august|aug',
    'september|sept|sep', 'october|oktober|oct|okt', 'november|nov', 'december|dezember|dec|dez'
  ];
  const monthNumbers = Object.fromEntries(months.flatMap((names, index) =>
    names.split('|').map(name => [name, index + 1])));
  const month = '(' + months.join('|') + ')\\.?';
  const clock = '(\\d{1,2}):(\\d{2})(?::(\\d{2})(\\.\\d{1,9})?)?';
  const zone = '(Z|UTC|GMT|[+-]\\d{2}:?\\d{2}|(?:CET|CEST|BST|EST|EDT|CST|CDT|MST|MDT|PST|PDT|EET|EEST|MESZ|MEZ|UT))';
  const time = '(?:[T \\t]+' + clock + '(?:[ \\t]*' + zone + ')?)?';
  const iso = '(\\d{4})-(\\d{1,2})-(\\d{1,2})' + time;
  const numeric = '(\\d{1,2})([./-])[ \\t]*(\\d{1,2})\\2[ \\t]*(\\d{4}|\\d{2})' + time;
  const dayMonth = '(\\d{1,2})\\.?[ \\t]+' + month + ',?[ \\t]+(\\d{4})' + time;
  const monthDay = month + '[ \\t]+(\\d{1,2}),?[ \\t]+(\\d{4})' + time;
  const prefix = '(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\\s+)?';
  const rfc = new RegExp('^' + prefix + dayMonth + '$', 'i');
  const isoPattern = new RegExp('^' + iso + '$', 'i');
  const numericPattern = new RegExp('^' + numeric + '$', 'i');
  const monthDayPattern = new RegExp('^' + monthDay + '$', 'i');
  const partialPattern = new RegExp('^(?:' + month + '\\s+(\\d{1,2})|(\\d{1,2})\\.?\\s+' + month + ')$', 'i');
  const labels = {
    event: /^(?:event(?: date| time)?|incident(?: date| time)?|occurred(?: at| on)?|ereignis(?:datum|zeit|zeitpunkt)|vorfallsdatum)$/i,
    publication: /^(?:publish(?:ed| date)(?: at| on)?|publication(?: date| time)?|veröffentlicht(?: am)?|veröffentlichungsdatum|publikationsdatum)$/i,
    update: /^(?:update(?:d| date)(?: at| on)?|last update(?:d)?|aktualisiert(?: am)?|aktualisierungsdatum)$/i
  };
  const action = /\b(?:closed|opened|arrived|docked|departed|started|starts?|starting|begins?|began|occurred|happened|arrested|detained|seized|attacked|sank|collided|introduced|reintroduced|reinstated|enforced|effective|took place|geschlossen|gesperrt|eröffnet|begann|beginnt|begonnen|festgenommen|verhaftet|eingeführt|wieder eingeführt|beschlagnahmt|ereignete|explodierte|angriff|übernommen|kollidierte|sank|lief ein|angelegt)\b/i;
  const technical = /^\s*(?:received|x-[\w-]+|date|sent|gesendet|empfangen|message-id|return-path|final-recipient|original-recipient|diagnostic-code|remote-mta|reporting-mta|smtp|status|action|version|build|phone|tel(?:efon)?|imo|mmsi)\s*:/i;

  function isoDay(year, monthNumber, dayNumber) {
    const [y, m, d] = [year, monthNumber, dayNumber].map(Number);
    if (![y, m, d].every(Number.isInteger) || y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const date = new Date(Date.UTC(y, m - 1, d));
    if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
    return date.toISOString().slice(0, 10);
  }

  function dateObj(value = null, status = 'unknown', basis = '', evidence = '', opts = {}) {
    return {
      value, status: value ? 'known' : status, precision: opts.precision || (value ? 'day' : null),
      basis: basis || null, evidence: evidence || null, review_required: Boolean(opts.review_required),
      candidates: opts.candidates || [], raw: opts.raw || null,
      local_time: opts.local_time || null, timezone: opts.timezone || null, timestamp: opts.timestamp || null
    };
  }

  function calendarDate(raw, basis, y, m, d, values = []) {
    const value = isoDay(y, m, d);
    const [hour, minute, seconds, fraction, timezone] = values;
    if (!value || (hour !== undefined && (+hour > 23 || +minute > 59 || +seconds > 59))) {
      return dateObj(null, 'invalid', basis, raw, { raw, review_required: true });
    }
    const local_time = hour === undefined ? null : hour.padStart(2, '0') + ':' + minute + ':' + (seconds || '00') + (fraction || '');
    let offset = timezone?.toUpperCase();
    if (['UTC', 'GMT', 'UT', 'Z'].includes(offset)) offset = 'Z';
    if (offset && /^[+-]\d{4}$/.test(offset)) offset = offset.slice(0, 3) + ':' + offset.slice(3);
    const offsetMatch = /^([+-])(\d{2}):(\d{2})$/.exec(offset || '');
    if (offsetMatch && (+offsetMatch[2] > 23 || +offsetMatch[3] > 59)) {
      return dateObj(null, 'invalid', basis, raw, { raw, timezone, review_required: true });
    }
    // RFC 5322 -0000 explicitly says the local offset is unknown.
    const hasOffset = offset === 'Z' || (offsetMatch && offset !== '-00:00');
    const timestamp = hasOffset && local_time ? new Date(value + 'T' + local_time + offset).toISOString() : null;
    return dateObj(value, 'known', basis, raw, {
      raw, timezone, local_time, timestamp, precision: local_time ? 'time' : 'day',
      review_required: Boolean(local_time && !timestamp)
    });
  }

  function parseDate(input, { basis = '', dayFirst } = {}) {
    const raw = String(input ?? '').trim();
    if (!raw) return dateObj();
    let match = isoPattern.exec(raw);
    if (match) return calendarDate(raw, basis, match[1], match[2], match[3], match.slice(4));
    match = rfc.exec(raw);
    if (match) return calendarDate(raw, basis, match[3], monthNumbers[match[2].toLowerCase()], match[1], match.slice(4));
    match = monthDayPattern.exec(raw);
    if (match) return calendarDate(raw, basis, match[3], monthNumbers[match[1].toLowerCase()], match[2], match.slice(4));
    match = numericPattern.exec(raw);
    if (match) {
      const [, first, sep, second, year, ...values] = match;
      // Two-digit years are retained for review. A source may supply its full year explicitly.
      if (year.length !== 4) return dateObj(null, 'partial', basis, raw, { raw, precision: 'partial', review_required: true });
      const dayMonthDate = isoDay(year, second, first);
      const monthDayDate = isoDay(year, first, second);
      if (sep !== '.' && dayFirst === undefined && dayMonthDate && monthDayDate && dayMonthDate !== monthDayDate) {
        return dateObj(null, 'ambiguous', basis, raw, {
          raw, review_required: true,
          candidates: [dayMonthDate, monthDayDate].map(value => ({ value, raw }))
        });
      }
      const dmy = sep === '.' || dayFirst === true || (dayFirst === undefined && dayMonthDate);
      return calendarDate(raw, basis, year, dmy ? second : first, dmy ? first : second, values);
    }
    if (partialPattern.test(raw)) return dateObj(null, 'partial', basis, raw, { raw, precision: 'partial', review_required: true });
    return dateObj(null, 'invalid', basis, raw, { raw, review_required: true });
  }

  function maskTechnical(line) {
    const blank = token => ' '.repeat(token.length);
    return line
      .replace(/(?:https?:\/\/|www\.)[^\s<>"']+/gi, blank)
      .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, blank)
      .replace(/(?<![\w:])(?:[a-f\d]{0,4}:){4,}[a-f\d:.]*|(?<![\w:])[a-f\d:]*::[a-f\d:.]*/gi, blank)
      .replace(/\+\d(?:[\t ().-]*\d){6,}/g, blank)
      .replace(/\b(?:v(?:ersion)?|build|sha(?:1|256)?|id|imo|mmsi)\s*[:#=]?\s*[\w]+(?:[./:-][\w]+)+/gi, blank);
  }

  function candidateDates(input) {
    const lineStart = '(?<![\\p{L}\\d_/.:+-])';
    const lineEnd = '(?![\\p{L}\\d_]|[./:-][\\p{L}\\d])';
    // numeric uses a backreference and is compiled separately.
    const full = new RegExp(lineStart + '(?:' + [iso, dayMonth, monthDay].join('|') + ')' + lineEnd, 'giu');
    const common = new RegExp(lineStart + numeric + lineEnd, 'giu');
    const partial = new RegExp(lineStart + '(?:' + month + '\\s+\\d{1,2}|\\d{1,2}\\.?\\s+' + month + ')(?![\\d]|,?\\s+\\d)' + lineEnd, 'giu');
    const found = [];
    let lineOffset = 0;
    for (const line of String(input ?? '').slice(0, 120000).split('\n')) {
      if (!technical.test(line) && !/\b(?:smtp diagnostic|relay refused|undeliverable.*(?:smtp|mailbox))\b/i.test(line)) {
        const safe = maskTechnical(line);
        const accepted = [];
        for (const pattern of [full, common, partial]) {
          for (const match of safe.matchAll(pattern)) {
            const start = match.index;
            const end = start + match[0].length;
            if (accepted.some(([a, b]) => start < b && end > a)) continue;
            accepted.push([start, end]);
            const raw = line.slice(start, end);
            const left = line.slice(0, start).split(/[!?;]\s+|\.\s+(?=[A-ZÄÖÜ])/u).at(-1);
            const right = line.slice(end).split(/[!?;]\s+|\.\s+(?=[A-ZÄÖÜ])/u)[0];
            found.push({ ...parseDate(raw), offset: lineOffset + start, context: left.slice(-120) + raw + right.slice(0, 120),
              label: left.match(/^\s*(?:[-*]\s*)?([^:]+):\s*$/)?.[1]?.trim() || null });
            if (found.length === 100) return found.sort((a, b) => a.offset - b.offset);
          }
        }
      }
      lineOffset += line.length + 1;
    }
    return found.sort((a, b) => a.offset - b.offset);
  }

  function selectDate(candidates, relevant, basis) {
    const values = [...new Set(relevant.filter(hit => hit.value).map(hit => hit.value))];
    if (values.length === 1 && !relevant.some(hit => hit.status === 'ambiguous')) {
      const strongest = relevant.find(hit => hit.value === values[0] && hit.timestamp) || relevant.find(hit => hit.value === values[0]);
      const instants = new Set(relevant.filter(hit => hit.timestamp).map(hit => hit.timestamp));
      return instants.size > 1
        ? dateObj(null, 'ambiguous', basis, null, { review_required: true, candidates })
        : dateObj(strongest.value, 'known', basis, strongest.context, { ...strongest, review_required: true, candidates });
    }
    const status = values.length > 1 || relevant.some(hit => hit.status === 'ambiguous') ? 'ambiguous'
      : relevant.find(hit => hit.status === 'invalid' || hit.status === 'partial')?.status
        || (candidates.length ? 'unverified' : 'unknown');
    return dateObj(null, status, candidates.length ? basis : '', relevant[0]?.context, {
      raw: relevant[0]?.raw, precision: status === 'partial' ? 'partial' : null, review_required: candidates.length > 0, candidates
    });
  }

  function detectEventDate(title, body) {
    const candidates = candidateDates(String(title || '') + '\n' + String(body || ''));
    const explicit = candidates.filter(hit => labels.event.test(hit.label || ''));
    const nearby = candidates.filter(hit => !labels.publication.test(hit.label || '') && !labels.update.test(hit.label || '')
      && !/^(?:release date|export(?: date| timestamp)?|import(?: date| timestamp)?|report(?: date| timestamp)?|meldedatum|exportdatum|importdatum|datum|date)$/i.test(hit.label || '')
      && !/\b(?:published|veröffentlicht|updated|aktualisiert|exported|imported)\s+(?:on|am|at)?\s*$/i.test(hit.context.split(hit.raw)[0])
      && action.test(hit.context));
    return selectDate(candidates, explicit.length ? explicit : nearby,
      explicit.length ? 'Ereignisfeld der Quelle' : 'Ereignisbezug im Text prüfen');
  }

  function detectPublished(text, filename = '') {
    const source = String(text || '').split('\n').slice(0, 20).join('\n');
    const hits = candidateDates(source).filter(hit => labels.publication.test(hit.label || '')
      || /\b(?:ausgabe|edition|issue|veröffentlicht|published)\b/i.test(hit.context.split(hit.raw)[0])
      || /^\s*(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(hit.context));
    return selectDate([...hits, ...candidateDates(filename.replaceAll('_', ' '))], hits, 'Publikationskopf prüfen');
  }

  function detectUpdated(text) {
    const hits = candidateDates(text).filter(hit => labels.update.test(hit.label || ''));
    return selectDate(hits, hits, 'Aktualisierungsfeld der Quelle');
  }

  const dayFromRFC = input => parseDate(String(input ?? '').replace(/\s+\([^()]*\)\s*$/, '')).timestamp;
  return { isoDay, dateObj, parseDate, candidateDates, detectEventDate, detectPublished, detectUpdated, dayFromRFC };
});
