/* Browser file adapters. Extraction uses local bytes and locally shipped libraries. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(root, require('./wl-core.js'), require('./wl-mail.js'), require('./wl-msg.js'),
      require('./wl-document.js'), require('./wl-ingest.js'));
  } else root.WLFiles = factory(root, root.WLCore, root.WLMail, root.WLMsg, root.WLDocument, root.WLIngest);
})(globalThis, function (root, C, M, Msg, D, Ingest) {
  'use strict';
  const scriptUrl = root.document?.currentScript?.src;
  const maxFile = 40 * 1024 * 1024;
  const maxXml = 8 * 1024 * 1024;
  const supported = /\.(?:pdf|docx|txt|md|markdown|eml|msg|html?|jsonl?|csv|tsv)$/i;
  const baseName = name => String(name || 'Eingabefeld').split(/[\\/]/).at(-1);
  let pdfReady;

  function localScript(path) {
    return new Promise((resolve, reject) => {
      if (!scriptUrl) { reject(Error('Lokaler PDF-Parser ist hier nicht verfügbar.')); return; }
      const script = root.document.createElement('script');
      script.src = new URL(path, scriptUrl).href;
      script.onload = resolve;
      script.onerror = () => reject(Error('PDF-Parser fehlt im lokalen Anwendungspaket.'));
      root.document.head.append(script);
    });
  }

  async function pdfLibrary() {
    if (!pdfReady) pdfReady = (async () => {
      // The local worker code is loaded as a classic script for file:// installations.
      // PDF.js connects it to its in-process WorkerMessageHandler.
      await localScript('vendor/pdfjs-worker.js');
      await localScript('vendor/pdfjs.js');
      if (!root.pdfjsLib?.getDocument || !root.pdfjsWorker?.WorkerMessageHandler) throw Error('Lokaler PDF-Parser konnte nicht gestartet werden.');
      return root.pdfjsLib;
    })().catch(error => { pdfReady = null; throw error; });
    return pdfReady;
  }

  async function parsePdf(bytes, filename, meta) {
    const pdf = await pdfLibrary();
    const task = pdf.getDocument({ data: bytes.slice(), isEvalSupported: false, useWasm: false, useWorkerFetch: false,
      disableFontFace: true, useSystemFonts: false, enableXfa: false, stopAtErrors: true });
    const pages = [];
    let publication;
    try {
      const doc = await task.promise;
      for (let index = 1; index <= doc.numPages; index++) {
        const page = await doc.getPage(index);
        const viewport = page.getViewport({ scale: 1 });
        const content = await page.getTextContent();
        const blocks = D.pdfPage(content.items, viewport.width, viewport.height, index);
        if (index === 1) publication = C.detectPublished(blocks.map(block => block.text).join('\n'), filename);
        pages.push({ page: index, blocks });
        page.cleanup();
      }
    } finally { await task.destroy(); }
    const labeled = D.splitLabeledReports(pages, filename);
    const blocks = labeled || pages.flatMap(page => page.blocks);
    const items = blocks.map(part => C.normalizeInput({
      ...meta, title: labeled ? part.title : filename + ' — ' + part.title, text: part.text, filename,
      type: 'pdf', page: part.page, page_end: part.pageEnd,
      section: part.column ? 'Spalte ' + part.column + '/' + part.columns : labeled ? 'Eintrag aus PDF' : null,
      extraction_method: part.method, report_date: part.reportDate ? part.reportDate + ' ' + part.reportTime : meta.report_date,
      report_basis: part.reportDate ? 'Datierter Berichtseintrag' : meta.report_basis,
      published_date: publication?.raw || publication?.value, published_basis: 'Publikationskopf der ersten PDF-Seite',
      published_evidence: publication?.evidence, published_review: Boolean(publication?.value),
      warnings: [...(meta.warnings || []), ...part.warnings]
    }));
    return Ingest.result(items, { format: 'pdf' });
  }

  async function inflateZipPart(bytes, expected) {
    if (typeof DecompressionStream !== 'function') throw Error('Der Browser unterstützt das lokale Entpacken von DOCX nicht.');
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const output = new Uint8Array(expected);
    let offset = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.length > expected) throw Error('DOCX-Teil überschreitet die deklarierte Größe.');
        output.set(value, offset);
        offset += value.length;
      }
    } finally { await reader.cancel(); }
    if (offset !== expected) throw Error('Unvollständiger DOCX-Teil.');
    return output;
  }

  async function readDocxXml(bytes) {
    const wanted = new Set(['word/document.xml', 'word/_rels/document.xml.rels', 'docProps/core.xml']);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = at => view.getUint16(at, true);
    const u32 = at => view.getUint32(at, true);
    let end = bytes.length - 22;
    const minEnd = Math.max(0, end - 65535);
    while (end >= minEnd && !(u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length)) end--;
    if (end < minEnd || u16(end + 4) || u16(end + 6)) throw Error('Keine vollständige DOCX-ZIP-Datei.');
    const entries = u16(end + 10);
    const directoryStart = u32(end + 16);
    const directoryEnd = directoryStart + u32(end + 12);
    if (directoryEnd > end) throw Error('DOCX-ZIP-Verzeichnis außerhalb der Datei.');
    let cursor = directoryStart;
    const decoded = new Map();
    for (let index = 0; index < entries; index++) {
      if (cursor + 46 > directoryEnd || u32(cursor) !== 0x02014b50) throw Error('Ungültiger DOCX-ZIP-Eintrag.');
      const flags = u16(cursor + 8);
      const method = u16(cursor + 10);
      const compressed = u32(cursor + 20);
      const original = u32(cursor + 24);
      const nameLength = u16(cursor + 28);
      const local = u32(cursor + 42);
      const name = new TextDecoder().decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
      cursor += 46 + nameLength + u16(cursor + 30) + u16(cursor + 32);
      if (cursor > directoryEnd) throw Error('Ungültige DOCX-ZIP-Eintragslänge.');
      if (!wanted.has(name)) continue;
      if (decoded.has(name) || flags & 1 || original > maxXml || local + 30 > directoryStart || u32(local) !== 0x04034b50) {
        throw Error('Ungültiger, verschlüsselter oder zu großer DOCX-XML-Teil.');
      }
      const start = local + 30 + u16(local + 26) + u16(local + 28);
      if (start + compressed > directoryStart) throw Error('Unvollständige DOCX-Dateidaten.');
      const data = bytes.subarray(start, start + compressed);
      const unpacked = method === 0 ? data : method === 8 ? await inflateZipPart(data, original) : null;
      if (!unpacked || unpacked.length !== original) throw Error('DOCX-Kompression oder Teilgröße ungültig.');
      const xml = M.decodeBytes(unpacked).text;
      if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('DOCX-XML enthält eine nicht unterstützte DTD.');
      const parsed = new DOMParser().parseFromString(xml, 'application/xml');
      if (parsed.querySelector('parsererror')) throw Error('Ungültiges DOCX-XML.');
      decoded.set(name, parsed);
    }
    return decoded;
  }

  const children = (node, name) => [...(node?.children || [])].filter(child => !name || child.localName === name);
  const descendant = (node, name) => [...(node?.getElementsByTagNameNS('*', name) || [])];
  const attr = (node, name) => [...(node?.attributes || [])].find(attribute => attribute.localName === name)?.value || '';
  const content = node => children(node).map(child => {
    if (child.localName === 't') return child.textContent;
    if (child.localName === 'tab') return '\t';
    if (child.localName === 'br' || child.localName === 'cr') return '\n';
    return content(child);
  }).join('');

  function renderParagraph(node, links) {
    const renderRun = run => {
      let text = content(run);
      const props = children(run, 'rPr')[0];
      if (text.trim() && children(props, 'b').length) text = '**' + text + '**';
      if (text.trim() && children(props, 'i').length) text = '*' + text + '*';
      return text;
    };
    const pieces = children(node).map(child => {
      if (child.localName === 'r') return renderRun(child);
      if (child.localName === 'hyperlink') {
        const link = links.get(attr(child, 'id'));
        const label = descendant(child, 'r').map(renderRun).join('');
        return link ? '[' + label + '](<' + link + '>)' : label;
      }
      return child.localName === 'fldSimple' || child.localName === 'sdt' ? content(child) : '';
    });
    const text = pieces.join('').trim();
    if (!text) return '';
    const pPr = children(node, 'pPr')[0];
    const style = attr(children(pPr, 'pStyle')[0], 'val');
    const heading = /(?:heading|überschrift|ueberschrift|berschrift)\s*([1-6])/i.exec(style);
    if (heading) return '#'.repeat(Number(heading[1])) + ' ' + text;
    return children(pPr, 'numPr').length ? '- ' + text : text;
  }

  function renderTable(node, links) {
    const rows = children(node, 'tr').map(row => children(row, 'tc')
      .map(cell => descendant(cell, 'p').map(paragraph => renderParagraph(paragraph, links)).filter(Boolean)
        .join('<br>').replaceAll('|', '\\|').replaceAll('\n', '<br>'))).filter(row => row.length);
    if (!rows.length) return '';
    const width = Math.max(...rows.map(row => row.length));
    const line = row => '| ' + Array.from({ length: width }, (_, index) => row[index] || '').join(' | ') + ' |';
    return [line(rows[0]), line(Array(width).fill('---')), ...rows.slice(1).map(line)].join('\n');
  }

  async function docxToMarkdown(bytes, filename) {
    if (typeof DOMParser !== 'function') throw Error('DOCX-Extraktion benötigt den lokalen XML-Parser des Browsers.');
    const parts = await readDocxXml(bytes);
    const body = descendant(parts.get('word/document.xml'), 'body')[0];
    if (!body) throw Error('word/document.xml oder DOCX-Dokumentinhalt fehlt.');
    const links = new Map(descendant(parts.get('word/_rels/document.xml.rels'), 'Relationship')
      .map(relation => [attr(relation, 'Id'), C.validUrl(attr(relation, 'Target'))]).filter(([, url]) => url));
    const title = descendant(parts.get('docProps/core.xml'), 'title')[0]?.textContent?.trim();
    const sections = children(body).map(node => {
      if (node.localName === 'p') return renderParagraph(node, links);
      if (node.localName === 'tbl') return renderTable(node, links);
      return '';
    }).filter(Boolean);
    return {
      markdown: ['<!-- Konvertiert offline aus DOCX -->', title ? '# ' + title : '', ...sections].filter(Boolean).join('\n\n') + '\n',
      text: [title ? '# ' + title : '', ...sections].filter(Boolean).join('\n\n'),
      filename
    };
  }

  async function readBytes(name, input, meta = {}, depth = 0) {
    const filename = baseName(name);
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (bytes.length > maxFile) throw Error('Datei ist größer als 40 MB.');
    if (depth > 4) throw Error('Zu viele ineinander verschachtelte E-Mail-Anhänge.');
    if (/\.pdf$/i.test(filename)) return parsePdf(bytes, filename, meta);
    if (/\.docx$/i.test(filename)) {
      const document = await docxToMarkdown(bytes, filename);
      return { ...Ingest.result(Ingest.documentRecords(document.text, filename, { ...meta, type: 'docx' }, 'md'), { format: 'docx' }),
        markdown: document.markdown };
    }
    const binary = /\.msg$/i.test(filename);
    const decoded = binary ? null : M.decodeBytes(bytes);
    const encodingMeta = decoded?.fallback ? { ...meta, charset_fallback: true,
      warnings: [...(meta.warnings || []), 'Windows-1252-Ersatz beim Lesen des Zeichensatzes.'] } : meta;
    if (!binary && !/\.eml$/i.test(filename)) {
      const parsed = Ingest.parseText(decoded.text, filename, encodingMeta);
      return { ...parsed, warnings: [...(encodingMeta.warnings || []), ...parsed.warnings] };
    }
    const mail = binary ? Msg.parseMSG(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)) : M.parseEml(decoded.text);
    if (mail.html_body && !mail.body.trim()) mail.body = M.htmlToText(mail.html_body);
    const type = binary ? 'outlook_msg' : 'eml_mail';
    const items = Ingest.parseMail(mail, filename, type, encodingMeta);
    const warnings = [...(encodingMeta.warnings || []), ...(mail.warnings || [])];
    if (!mail.delivery_status && !M.isFailureSubject(mail.subject || '')) {
      for (const attachment of mail.attachments || []) {
        if (!attachment.bytes || !supported.test(attachment.filename)) {
          warnings.push('Anhang nicht verarbeitet · ' + baseName(attachment.filename));
          continue;
        }
        try {
          const parsed = await readBytes(attachment.filename, attachment.bytes, {
            imported_at: meta.imported_at, parent_file: filename, forwarded_by: [mail.from].filter(Boolean)
          }, depth + 1);
          items.push(...parsed.items);
          warnings.push(...parsed.warnings);
        } catch (error) {
          warnings.push(baseName(attachment.filename) + ' · ' + error.message);
        }
      }
    }
    return Ingest.result(items, { warnings, format: type });
  }

  async function readFile(file, meta = {}) {
    if (file.size > maxFile) throw Error('Datei ist größer als 40 MB.');
    return readBytes(file.name, await file.arrayBuffer(), meta);
  }

  return { readFile, readBytes, docxToMarkdown };
});
