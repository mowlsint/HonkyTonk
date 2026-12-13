/* Local MIME and forwarded-message reading. Embedded HTML is handled as text. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./wl-core.js'));
  else root.WLMail = factory(root.WLCore);
})(globalThis, function (C) {
  'use strict';
  const lines = input => String(input ?? '').replace(/\r\n?/g, '\n');
  const from = /^(?:from|von)\s*:\s*(.*)$/i;
  const header = /^(from|von|date|sent|gesendet|received|empfangen|to|an|cc|bcc|betreff|subject|reply-to|message-id|return-path|content-type|mime-version|content-transfer-encoding|x-[\w-]+|dkim-signature|authentication-results)\s*:\s*(.*)$/i;
  const marker = /^\s*(?:-{2,}\s*(?:original message|forwarded message|ursprüngliche nachricht|weitergeleitete nachricht)\s*-*|begin forwarded message:|anfang der weitergeleiteten nachricht:)\s*$/i;
  const technical = /^\s*(?:(?:diagnostic-code|remote-mta|reporting-mta|final-recipient|original-recipient|status|action|delivery-status)\s*:|(?:smtp|esmtp)\s+(?:diagnos|reply|error)|(?:[45]\d\d[ -])(?:[45]\.\d+\.\d+))/i;
  const failureSubject = /(?:undeliverable|unzustellbar|delivery (?:status notification|failure|has failed)|undelivered mail|mail delivery failed|non-delivery report|zustellung (?:fehlgeschlagen|nicht möglich))/i;
  const footer = /^\s*(?:--\s*$|this (?:e-?mail|message) (?:and any attachments )?(?:is|may contain) confidential|diese (?:e-mail|nachricht) (?:ist vertraulich|kann vertrauliche informationen enthalten)|unsubscribe(?: here| from .*)?[:.!]?$|please (?:do not reply|consider the environment)|mit freundlichen grüßen\s*$|kind regards[,.]?\s*$)/i;

  function decodeBytes(bytes, charset = 'utf-8') {
    const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
      : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : charset;
    try {
      return { text: new TextDecoder(encoding, { fatal: true }).decode(bytes), fallback: false };
    } catch {
      return { text: new TextDecoder('windows-1252').decode(bytes), fallback: true };
    }
  }

  function binaryBase64(value) {
    return Uint8Array.from(atob(value.replace(/\s+/g, '')), char => char.charCodeAt(0));
  }

  function quotedPrintable(value, charset = 'utf-8') {
    const parts = value.replace(/=\r?\n/g, '').split(/((?:=[\da-f]{2})+)/i);
    return parts.map((part, index) => {
      if (!(index % 2)) return part;
      const bytes = Uint8Array.from(part.match(/[\da-f]{2}/gi), byte => parseInt(byte, 16));
      return decodeBytes(bytes, charset).text;
    }).join('');
  }

  function decodeWords(value) {
    const joined = String(value ?? '').replace(/(\?=)\s+(?==\?)/g, '$1');
    return joined.replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (whole, charset, method, encoded) => {
      try {
        return method.toUpperCase() === 'B' ? decodeBytes(binaryBase64(encoded), charset).text
          : quotedPrintable(encoded.replace(/_/g, ' '), charset);
      } catch { return whole; }
    });
  }

  function entities(text) {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’',
      auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß' };
    return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (token, key) => {
      if (!key.startsWith('#')) return named[key] || token;
      const hex = key[1].toLowerCase() === 'x';
      const codePoint = parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
      return codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : token;
    });
  }

  function htmlToText(input) {
    return entities(lines(input)
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<\s*(script|style|iframe|object|embed|head)\b[^>]*>[\s\S]*?(?:<\s*\/\s*\1\s*>|$)/gi, '')
      .replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (_, attrs, label) => {
        const match = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs);
        const url = C.validUrl(entities(match?.[1] || match?.[2] || match?.[3] || ''));
        return label + (url && !label.includes(url) ? ' (' + url + ')' : '');
      })
      .replace(/<\/?(?:br|p|div|li|tr|h[1-6]|blockquote|hr)\b[^>]*>/gi, '\n')
      .replace(/<[^>]*>/g, '')
      .replace(/\n{3,}/g, '\n\n')).trim();
  }

  function splitHeaders(input) {
    const separator = input.indexOf('\n\n');
    const head = separator < 0 ? input : input.slice(0, separator);
    if (!/^[\w-]+:\s*/.test(head) || head.length > 100000) return { headers: Object.create(null), body: input, head: '' };
    const headers = Object.create(null);
    const unfolded = head.replace(/\n[ \t]+/g, ' ');
    for (const row of unfolded.split('\n')) {
      const match = /^([\w-]+):\s*(.*)$/.exec(row);
      if (!match) return { headers: Object.create(null), body: input, head: '' };
      const key = match[1].toLowerCase();
      headers[key] = headers[key] === undefined ? match[2] : headers[key] + '\n' + match[2];
    }
    if (!Object.keys(headers).some(key => /^(?:from|to|subject|date|received|mime-version|content-|message-id|return-path|x-)/i.test(key))) {
      return { headers: Object.create(null), body: input, head: '' };
    }
    return { headers, body: separator < 0 ? '' : input.slice(separator + 2), head };
  }

  function mimeParameter(value, key) {
    const pattern = new RegExp('(?:^|;)\\s*' + key + '(\\*)?\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))', 'i');
    const match = pattern.exec(value || '');
    if (!match) return '';
    const raw = match[2] ?? match[3] ?? '';
    if (match[1]) {
      try { return decodeURIComponent(raw.replace(/^[^']*'[^']*'/, '')); } catch { return raw; }
    }
    return decodeWords(raw);
  }

  function mimeChildren(body, boundary) {
    const start = '--' + boundary;
    const finish = start + '--';
    const result = [];
    let part = null;
    for (const line of body.split('\n')) {
      if (line.trimEnd() === start || line.trimEnd() === finish) {
        if (part !== null) result.push(part.join('\n'));
        if (line.trimEnd() === finish) return result;
        part = [];
      } else if (part !== null) part.push(line);
    }
    if (part?.length) result.push(part.join('\n'));
    return result;
  }

  function decodePart(body, transfer, charset) {
    if (transfer === 'base64') {
      const bytes = binaryBase64(body);
      return { bytes, decode: () => decodeBytes(bytes, charset) };
    }
    if (transfer === 'quoted-printable') {
      const text = quotedPrintable(body, charset);
      return { bytes: new TextEncoder().encode(text), decode: () => ({ text, fallback: false }) };
    }
    return { bytes: new TextEncoder().encode(body), decode: () => ({ text: body, fallback: false }) };
  }

  function readEntity(headers, body, depth = 0) {
    if (depth > 12) throw Error('E-Mail enthält zu viele verschachtelte MIME-Ebenen.');
    const type = (headers['content-type'] || 'text/plain').split(';')[0].trim().toLowerCase();
    const disposition = headers['content-disposition'] || '';
    const filename = mimeParameter(disposition, 'filename') || mimeParameter(headers['content-type'], 'name');
    const boundary = mimeParameter(headers['content-type'], 'boundary');
    if (type.startsWith('multipart/') && boundary) {
      const children = mimeChildren(body, boundary).map(part => {
        const entity = splitHeaders(part);
        return readEntity(entity.headers, entity.body, depth + 1);
      });
      const attachments = children.flatMap(child => child.attachments);
      const warnings = children.flatMap(child => child.warnings);
      const bodies = type === 'multipart/alternative'
        ? [children.find(child => child.type === 'text/plain' && child.text) || children.find(child => child.text)].filter(Boolean)
        : children.filter(child => child.text);
      return { type: bodies[0]?.type || type, text: bodies.map(child => child.text).join('\n\n'), attachments, warnings };
    }
    const charset = mimeParameter(headers['content-type'], 'charset') || 'utf-8';
    const transfer = (headers['content-transfer-encoding'] || '').trim().toLowerCase();
    let data;
    try { data = decodePart(body, transfer, charset); }
    catch {
      return { type, text: '', attachments: [], warnings: ['Ungültige MIME-Kodierung' + (filename ? ' · ' + filename : '') + '.'] };
    }
    if (type === 'message/rfc822' || filename || /^attachment/i.test(disposition)) {
      const name = filename || (type === 'message/rfc822' ? 'Weitergeleitet.eml' : 'Anhang.bin');
      return { type, text: '', attachments: [{ filename: name, bytes: data.bytes }], warnings: [] };
    }
    const decoded = data.decode();
    const text = type === 'text/html' ? htmlToText(decoded.text) : type.startsWith('text/') ? decoded.text : '';
    return { type, text, attachments: [], warnings: [
      ...(decoded.fallback ? ['MIME-Zeichensatz mit Windows-1252-Ersatz dekodiert.'] : []),
      ...(type === 'message/delivery-status' ? ['Technische MIME-Zustellinformation.'] : [])
    ] };
  }

  function parseEml(raw) {
    const envelope = splitHeaders(lines(raw));
    const { headers, head } = envelope;
    const entity = readEntity(headers, envelope.body);
    const receipt = (headers.received || '').split('\n').find(entry => entry.includes(';'));
    const received = receipt ? receipt.slice(receipt.lastIndexOf(';') + 1).trim() : '';
    return {
      subject: decodeWords(headers.subject), from: decodeWords(headers.from), sent_raw: (headers.date || '').trim(),
      received_raw: received, message_id: headers['message-id'] || '', body: entity.text,
      original_body: envelope.body, headers: head, attachments: entity.attachments, warnings: entity.warnings,
      delivery_status: /multipart\/report|message\/delivery-status/i.test(headers['content-type'] || '')
    };
  }

  function forwardedSections(input) {
    // Dequote forwarded headers and bodies together so their local source boundaries remain aligned.
    const normalized = lines(input);
    const rows = normalized.split('\n').map(line => line.replace(/^(?:>\s*)+/, ''));
    const cuts = [];
    for (let i = 0; i < rows.length; i++) {
      const isMarker = marker.test(rows[i]);
      const first = isMarker ? rows.findIndex((line, index) => index > i && line.trim()) : i;
      if (isMarker && (first < 0 || first > i + 3)) {
        cuts.push({ start: i, end: i + 1, headers: {} });
        continue;
      }
      if (!isMarker && !from.test(rows[first])) continue;
      let end = first;
      const headers = Object.create(null);
      while (end < Math.min(rows.length, first + 30)) {
        const match = header.exec(rows[end]);
        if (!match) {
          if (end > first && /^\s+\S/.test(rows[end]) && !marker.test(rows[end])) {
            const previous = Object.keys(headers).at(-1);
            headers[previous] += ' ' + rows[end].trim();
            end++;
            continue;
          }
          break;
        }
        headers[match[1].toLowerCase()] = match[2];
        end++;
      }
      if (isMarker || ((headers.from || headers.von) && end - first >= 2)) {
        cuts.push({ start: i, end, headers });
        i = Math.max(i, end - 1);
      }
    }
    if (!cuts.length) return [{ body: normalized, headers: {}, headerText: '' }];
    const sections = [];
    if (cuts[0].start > 0) sections.push({ body: rows.slice(0, cuts[0].start).join('\n'), headers: {}, headerText: '' });
    cuts.forEach((cut, index) => sections.push({
      body: rows.slice(cut.end, cuts[index + 1]?.start ?? rows.length).join('\n'),
      headers: cut.headers, headerText: rows.slice(cut.start, cut.end).join('\n')
    }));
    return sections;
  }

  function transportText(body) {
    const kept = [], removed = [];
    for (const line of lines(body).split('\n')) {
      const isFooter = footer.test(line);
      if (isFooter) {
        removed.push(...lines(body).split('\n').slice(kept.length + removed.length));
        break;
      }
      if (technical.test(line) || C.cleanText(line).removed_lines) removed.push(line);
      else kept.push(line);
    }
    return { text: kept.join('\n').trim(), excluded: removed.join('\n').trim() };
  }

  return { parseEml, decodeBytes, decodeWords, quotedPrintable, entities, htmlToText, forwardedSections,
    transportText, isFailureSubject: value => failureSubject.test(value), isTechnicalLine: value => technical.test(value) };
});
