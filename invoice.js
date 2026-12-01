// Invoice & quote builder. Runs entirely in the browser: the business profile,
// the current draft and saved documents are kept in localStorage, the preview
// is plain HTML, and the PDF is drawn with jsPDF (vendor/jspdf.umd.min.js,
// MIT), loaded the first time the Invoice mode is opened. The QR code on a
// document uses the same qrcode-generator library as the generator.
(function () {
  'use strict';

  var root = document.getElementById('invoiceTool');
  if (!root) return;

  var KEYS = {
    profile: 'qrc.invoice.profile',
    draft: 'qrc.invoice.draft',
    docs: 'qrc.invoice.docs',
    counters: 'qrc.invoice.counters'
  };
  var JSPDF_SRC = 'vendor/jspdf.umd.min.js';
  var PAPER_W = 794; // A4 width in CSS px; .inv-paper is laid out at this width
  var PREFIX = { invoice: 'INV-', quote: 'QUO-' };
  var TITLE = { invoice: 'Invoice', quote: 'Quotation' };
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var INK = '#10284A';
  var MUTED = '#4A5F7E';
  var RULE = '#D6E0EC';
  var DEFAULT_ACCENT = '#37BEFF';
  var OLD_DEFAULT_ACCENT = '#2c6cb0';
  var DEFAULT_LOGO = 'invoice-logo.png'; // shipped brand mark, used until the visitor uploads or removes one
  var LOGO_MAX = 600; // px, longest side of the stored logo
  var QR_HINTS = {
    none: 'No QR code on the document.',
    summary: 'Scanning shows the document number, amount due, due date and your payment details.',
    link: 'Put a payment link, your website or any text in the code.'
  };
  var PROFILE_DEFAULTS = {
    name: '', email: '', phone: '', taxId: '', address: '',
    payment: '', taxLabel: '', accent: DEFAULT_ACCENT, currency: 'KES', logo: null, logoOff: false
  };

  function $(id) { return document.getElementById(id); }

  var paper = $('invPaper');
  var stage = $('invStage');
  var itemList = $('itemList');
  var savedList = $('savedList');
  var statusEl = $('invStatus');
  var pdfBtn = $('invPdf');
  var shareBtn = $('invShare');
  var logoInput = $('logoInput');
  var typeButtons = root.querySelectorAll('#docTypeSeg button');
  var qrButtons = root.querySelectorAll('#qrModeSeg button');
  var bound = Array.prototype.slice.call(root.querySelectorAll('[data-bind]'));

  // ---------- Storage ----------
  function read(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function write(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      return false; // full, or storage blocked (private mode on some browsers)
    }
  }

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function str(v) { return v == null ? '' : String(v); }
  function trimmed(v) { return str(v).trim(); }

  var profile = Object.assign({}, PROFILE_DEFAULTS, read(KEYS.profile, {}));
  if (String(profile.accent).toLowerCase() === OLD_DEFAULT_ACCENT) profile.accent = DEFAULT_ACCENT;
  var counters = Object.assign({ invoice: 0, quote: 0 }, read(KEYS.counters, {}));
  var docs = read(KEYS.docs, []);
  if (!Array.isArray(docs)) docs = [];
  docs = docs.map(normalizeDoc).filter(Boolean);

  // ---------- Documents ----------
  function nextNumber(type) {
    return PREFIX[type] + String((counters[type] || 0) + 1).padStart(4, '0');
  }

  function seqOf(type, number) {
    var m = new RegExp('^' + PREFIX[type] + '(\\d+)$').exec(trimmed(number));
    return m ? parseInt(m[1], 10) : 0;
  }

  function blankItem() { return { desc: '', qty: '1', price: '' }; }

  function blankDoc(type) {
    var issued = today();
    return {
      id: null,
      type: type,
      number: nextNumber(type),
      issued: issued,
      due: addDays(issued, type === 'quote' ? 30 : 14),
      currency: profile.currency || 'KES',
      client: { name: '', email: '', phone: '', address: '' },
      items: [blankItem()],
      discount: '',
      taxRate: '',
      paid: '',
      qrMode: 'summary',
      qrText: '',
      qrCaption: '',
      notes: ''
    };
  }

  // Fills in anything missing from a draft, saved document or backup.
  function normalizeDoc(d) {
    if (!d || typeof d !== 'object') return null;
    var type = d.type === 'quote' ? 'quote' : 'invoice';
    var base = blankDoc(type);
    var out = Object.assign(base, d, { type: type });
    out.client = Object.assign(blankDoc(type).client, d.client || {});
    out.items = Array.isArray(d.items) && d.items.length
      ? d.items.map(function (it) { return Object.assign(blankItem(), it || {}); })
      : [blankItem()];
    if (!QR_HINTS[out.qrMode]) out.qrMode = 'summary';
    return out;
  }

  function newId() {
    return 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function savedIndex(id) {
    for (var i = 0; i < docs.length; i++) if (docs[i].id === id) return i;
    return -1;
  }

  function withoutMeta(d) {
    var c = clone(d);
    delete c.savedAt;
    return JSON.stringify(c);
  }

  function hasContent(d) {
    return !!trimmed(d.client.name) || d.items.some(function (it) {
      return trimmed(it.desc) || num(it.price) !== 0;
    });
  }

  function isDirty() {
    if (!doc.id) return hasContent(doc);
    var i = savedIndex(doc.id);
    return i < 0 || withoutMeta(docs[i]) !== withoutMeta(doc);
  }

  var doc = normalizeDoc(read(KEYS.draft, null)) || blankDoc('invoice');

  // ---------- Numbers, money and dates ----------
  function num(v) {
    var n = parseFloat(str(v).replace(/[\s,]/g, ''));
    return isFinite(n) ? n : 0;
  }

  var digitCache = {};
  function digits(code) {
    if (!(code in digitCache)) {
      try {
        digitCache[code] = new Intl.NumberFormat('en', { style: 'currency', currency: code })
          .resolvedOptions().maximumFractionDigits;
      } catch (e) {
        digitCache[code] = 2;
      }
    }
    return digitCache[code];
  }

  // Amounts are worked out in whole minor units (cents) so totals add up exactly.
  function toMinor(value, factor) {
    return Math.round(Number((value * factor).toPrecision(12)));
  }

  function plain(minor, d) {
    var dg = digits(d.currency);
    return (minor / Math.pow(10, dg)).toLocaleString('en-US', { minimumFractionDigits: dg, maximumFractionDigits: dg });
  }

  function money(minor, d) {
    return (minor < 0 ? '-' : '') + d.currency + ' ' + plain(Math.abs(minor), d);
  }

  function fmtNum(n, max) {
    return n.toLocaleString('en-US', { maximumFractionDigits: max });
  }

  function totals(d) {
    var f = Math.pow(10, digits(d.currency));
    var rows = [];
    d.items.forEach(function (it) {
      if (!trimmed(it.desc) && num(it.price) === 0) return; // blank row
      rows.push({
        desc: trimmed(it.desc),
        qty: num(it.qty),
        price: toMinor(num(it.price), f),
        amount: toMinor(num(it.qty) * num(it.price), f)
      });
    });
    var sub = rows.reduce(function (s, r) { return s + r.amount; }, 0);
    var discount = Math.max(0, Math.min(toMinor(num(d.discount), f), Math.max(sub, 0)));
    var rate = num(d.taxRate);
    var tax = Math.round((sub - discount) * rate / 100);
    var total = sub - discount + tax;
    var paid = d.type === 'invoice' ? Math.max(0, toMinor(num(d.paid), f)) : 0;
    return { rows: rows, sub: sub, discount: discount, rate: rate, tax: tax, total: total, paid: paid, due: total - paid };
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function iso(dt) { return dt.getFullYear() + '-' + pad2(dt.getMonth() + 1) + '-' + pad2(dt.getDate()); }
  function today() { return iso(new Date()); }

  function parseIso(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(s));
    return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
  }

  function addDays(s, n) {
    var dt = parseIso(s);
    dt.setDate(dt.getDate() + n);
    return iso(dt);
  }

  function fmtDate(s) {
    var dt = parseIso(s);
    return dt ? dt.getDate() + ' ' + MONTHS[dt.getMonth()] + ' ' + dt.getFullYear() : '';
  }

  function joinLines(list) {
    return list.filter(Boolean).map(trimmed).filter(Boolean).join('\n');
  }

  // ---------- Colour ----------
  function rgb(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(str(hex)) || [0, DEFAULT_ACCENT.slice(1)];
    var n = parseInt(m[1], 16);
    return [n >> 16, (n >> 8) & 255, n & 255];
  }

  function tint(c, amount) { // mix with white
    return c.map(function (v) { return Math.round(255 - (255 - v) * amount); });
  }

  function hex(c) {
    return '#' + c.map(function (v) { return pad2Hex(v); }).join('');
  }
  function pad2Hex(v) { var h = v.toString(16); return h.length < 2 ? '0' + h : h; }

  // ---------- QR code ----------
  // Text is encoded as UTF-8, which phones expect: script.js switches the
  // library's encoder over for the whole page, and this repeats it in case
  // that file ever loads after this one.
  function makeQr(text) {
    if (!text || typeof qrcode !== 'function') return null;
    if (qrcode.stringToBytesFuncs && qrcode.stringToBytesFuncs['UTF-8']) {
      qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];
    }
    try {
      var qr = qrcode(0, 'M');
      qr.addData(text);
      qr.make();
      return qr;
    } catch (e) {
      return false; // too long for one code
    }
  }

  // Each dark run in a row becomes one rectangle: fewer shapes, no seams.
  function qrRuns(qr) {
    var n = qr.getModuleCount();
    var runs = [];
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n;) {
        if (!qr.isDark(r, c)) { c++; continue; }
        var start = c;
        while (c < n && qr.isDark(r, c)) c++;
        runs.push([r, start, c - start]);
      }
    }
    return runs;
  }

  function qrSvg(qr) {
    var n = qr.getModuleCount();
    var q = 2; // the white paper around it completes the quiet zone
    var d = qrRuns(qr).map(function (run) {
      return 'M' + (run[1] + q) + ' ' + (run[0] + q) + 'h' + run[2] + 'v1h-' + run[2] + 'z';
    }).join('');
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + (n + 2 * q) + ' ' + (n + 2 * q) +
      '" shape-rendering="crispEdges" role="img" aria-label="QR code"><path fill="' + INK + '" d="' + d + '"/></svg>';
  }

  // ---------- What the document says (shared by preview and PDF) ----------
  function view(d) {
    var t = totals(d);
    var isQuote = d.type === 'quote';
    var v = { t: t, title: TITLE[d.type], d: d };

    v.kv = [
      ['No.', trimmed(d.number)],
      ['Issued', fmtDate(d.issued)],
      [isQuote ? 'Valid until' : 'Due', fmtDate(d.due)]
    ].filter(function (r) { return r[1]; });

    if (isQuote) {
      v.dueHead = 'Total';
      v.dueAmount = money(t.total, d);
      v.dueSub = d.due ? 'Valid until ' + fmtDate(d.due) : '';
    } else if (t.paid && t.due <= 0) {
      v.dueHead = 'Paid in full';
      v.dueAmount = money(t.total, d);
      v.dueSub = '';
    } else {
      v.dueHead = 'Amount due';
      v.dueAmount = money(t.due, d);
      v.dueSub = d.due ? 'Due ' + fmtDate(d.due) : '';
    }

    v.bizName = trimmed(profile.name);
    v.bizLines = joinLines([profile.email, profile.phone, profile.taxId, profile.address]);
    v.clientName = trimmed(d.client.name);
    v.clientLines = joinLines([d.client.email, d.client.phone, d.client.address]);

    v.items = t.rows.map(function (r) {
      return { desc: r.desc, qty: fmtNum(r.qty, 3), price: plain(r.price, d), amount: plain(r.amount, d) };
    });

    v.rows = [['Subtotal', money(t.sub, d)]];
    if (t.discount) v.rows.push(['Discount', money(-t.discount, d)]);
    if (t.rate) v.rows.push([(trimmed(profile.taxLabel) || 'VAT') + ' (' + fmtNum(t.rate, 2) + '%)', money(t.tax, d)]);
    if (t.paid) {
      v.rows.push(['Total', money(t.total, d), true]);
      v.rows.push(['Paid', money(-t.paid, d)]);
      v.band = ['Balance due', money(t.due, d)];
    } else {
      v.band = [isQuote ? 'Total' : 'Total due', money(t.total, d)];
    }

    v.payment = trimmed(profile.payment);
    v.notes = trimmed(d.notes);

    if (d.qrMode === 'link') {
      v.qrText = trimmed(d.qrText);
      v.qrCaption = trimmed(d.qrCaption) || 'Scan to pay';
    } else if (d.qrMode === 'summary') {
      v.qrText = joinLines([
        v.title + ' ' + trimmed(d.number),
        v.bizName && 'From: ' + v.bizName,
        v.clientName && 'To: ' + v.clientName,
        (isQuote ? 'Total: ' : 'Amount due: ') + (isQuote ? money(t.total, d) : money(t.due, d)),
        !isQuote && d.due && 'Due: ' + fmtDate(d.due),
        v.payment && 'Pay to: ' + v.payment
      ]);
      v.qrCaption = isQuote ? 'Scan for quote details' : 'Scan for payment details';
    } else {
      v.qrText = '';
    }
    v.qr = makeQr(v.qrText);

    v.footLeft = [profile.name, profile.email, profile.phone].map(trimmed).filter(Boolean).join('  ·  ');
    v.footRight = trimmed(d.number);
    return v;
  }

  // ---------- Preview ----------
  function esc(s) {
    return str(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function renderPreview() {
    var v = view(doc);
    var accent = rgb(profile.accent);
    paper.style.setProperty('--inv-accent', hex(accent));
    paper.style.setProperty('--inv-tint', hex(tint(accent, 0.12)));

    var h = [];
    h.push('<div class="p-head"><div class="p-from">');
    if (profile.logo) h.push('<img class="p-logo" src="' + esc(profile.logo.data) + '" alt="">');
    if (v.bizName) h.push('<div class="p-biz">' + esc(v.bizName) + '</div>');
    else if (!profile.logo) h.push('<div class="p-biz p-muted">Your business name</div>');
    if (v.bizLines) h.push('<div class="p-lines">' + esc(v.bizLines) + '</div>');
    h.push('</div><div class="p-doc"><div class="p-title">' + esc(v.title) + '</div><table class="p-kv">');
    v.kv.forEach(function (r) { h.push('<tr><th>' + esc(r[0]) + '</th><td>' + esc(r[1]) + '</td></tr>'); });
    h.push('</table></div></div><hr class="p-rule">');

    h.push('<div class="p-parties"><div><div class="p-label">Bill to</div>');
    if (v.clientName) h.push('<div class="p-client">' + esc(v.clientName) + '</div>');
    if (v.clientLines) h.push('<div class="p-lines">' + esc(v.clientLines) + '</div>');
    if (!v.clientName && !v.clientLines) h.push('<div class="p-lines">—</div>');
    h.push('</div><div class="p-due"><div class="p-label">' + esc(v.dueHead) + '</div><div class="p-amount">' +
      esc(v.dueAmount) + '</div>' + (v.dueSub ? '<div class="p-lines">' + esc(v.dueSub) + '</div>' : '') + '</div></div>');

    h.push('<table class="p-items"><thead><tr><th>Description</th><th>Qty</th><th>Unit price</th><th>Amount</th></tr></thead><tbody>');
    if (!v.items.length) h.push('<tr class="p-empty"><td colspan="4">No items yet</td></tr>');
    v.items.forEach(function (r) {
      h.push('<tr><td>' + esc(r.desc) + '</td><td>' + esc(r.qty) + '</td><td>' + esc(r.price) + '</td><td>' + esc(r.amount) + '</td></tr>');
    });
    h.push('</tbody></table>');

    h.push('<div class="p-totals">');
    v.rows.forEach(function (r) {
      h.push('<div class="p-row' + (r[2] ? ' p-strong' : '') + '"><span>' + esc(r[0]) + '</span><span>' + esc(r[1]) + '</span></div>');
    });
    h.push('<div class="p-band"><span>' + esc(v.band[0]) + '</span><span>' + esc(v.band[1]) + '</span></div></div>');

    if (v.payment || v.notes || v.qrText) {
      h.push('<div class="p-extra"><div class="p-extra-text">');
      if (v.payment) h.push('<div class="p-label">Payment details</div><div class="p-text">' + esc(v.payment) + '</div>');
      if (v.notes) h.push('<div class="p-label">Notes</div><div class="p-text">' + esc(v.notes) + '</div>');
      h.push('</div>');
      if (v.qr) h.push('<div class="p-qr">' + qrSvg(v.qr) + '<div class="p-cap">' + esc(v.qrCaption) + '</div></div>');
      else if (v.qr === false) h.push('<div class="p-qr"><div class="p-err">Too much text for one QR code</div></div>');
      h.push('</div>');
    }

    h.push('<div class="p-footer"><span>' + esc(v.footLeft) + '</span><span>' + esc(v.footRight) + '</span></div>');
    paper.innerHTML = h.join('');
    fitPaper();
  }

  function fitPaper() {
    var w = stage.clientWidth;
    if (!w) return; // hidden
    var s = w / PAPER_W;
    paper.style.transform = 'scale(' + s + ')';
    stage.style.height = Math.ceil(paper.offsetHeight * s) + 'px';
  }

  if (typeof ResizeObserver === 'function') new ResizeObserver(fitPaper).observe(stage);
  window.addEventListener('resize', fitPaper);

  // ---------- PDF ----------
  var jspdfPromise = null;

  function loadJsPdf() {
    if (window.jspdf && window.jspdf.jsPDF) return Promise.resolve(window.jspdf.jsPDF);
    if (!jspdfPromise) {
      jspdfPromise = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = JSPDF_SRC;
        s.async = true;
        s.onload = function () {
          if (window.jspdf && window.jspdf.jsPDF) resolve(window.jspdf.jsPDF);
          else reject(new Error('the PDF library did not start'));
        };
        s.onerror = function () {
          jspdfPromise = null; // let the next click try again
          s.remove();
          reject(new Error('the PDF library could not be loaded — check your connection'));
        };
        document.head.appendChild(s);
      });
    }
    return jspdfPromise;
  }

  // jsPDF's built-in Helvetica only has the Windows-1252 characters. Anything
  // else would print as garbage, so it becomes "?" (common symbols are mapped).
  var WIN_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ' +
    '‘’“”•–—˜™š›œžŸ';
  function pdfSafe(s) {
    return str(s)
      .replace(/[−‐‑]/g, '-')
      .replace(/[    ]/g, ' ')
      .replace(/[^\n\x20-\x7E¡-ÿ]/g, function (c) { return WIN_EXTRA.indexOf(c) >= 0 ? c : '?'; });
  }

  function buildPdf(JsPDF) {
    var v = view(doc);
    var pdf = new JsPDF({ unit: 'mm', format: 'a4', compress: true });
    var W = 210, H = 297, M = 16, R = W - M, BOTTOM = H - 22;
    var accent = rgb(profile.accent);
    var ink = rgb(INK), muted = rgb(MUTED), rule = rgb(RULE), white = [255, 255, 255];
    var y = M;

    pdf.setProperties({
      title: pdfSafe(v.title + ' ' + trimmed(doc.number)),
      subject: pdfSafe(v.clientName ? v.title + ' for ' + v.clientName : v.title),
      author: pdfSafe(v.bizName),
      creator: 'qrcode.cleavon.ke'
    });

    function font(size, style, color) {
      pdf.setFont('helvetica', style || 'normal');
      pdf.setFontSize(size);
      pdf.setTextColor(color[0], color[1], color[2]);
    }
    function lead(size) { return size * 0.3528 * 1.38; }
    // Wraps to width with the current font; keeps the user's line breaks.
    function wrap(text, width) {
      var out = [];
      pdfSafe(text).split('\n').forEach(function (para) {
        out = out.concat(para.trim() ? pdf.splitTextToSize(para, width) : ['']);
      });
      return out;
    }
    // Draws lines whose tops start at `top`; returns the y below them.
    function draw(lines, x, top, size, align) {
      var asc = size * 0.3528 * 0.8;
      var step = lead(size);
      lines.forEach(function (l, i) {
        pdf.text(pdfSafe(l), x, top + asc + i * step, align ? { align: align } : undefined);
      });
      return top + lines.length * step;
    }
    function hline(at, x1, x2, width) {
      pdf.setDrawColor(rule[0], rule[1], rule[2]);
      pdf.setLineWidth(width || 0.25);
      pdf.line(x1, at, x2, at);
    }
    function newPage() {
      pdf.addPage();
      y = M;
    }

    // --- Header: logo, business and document details ---
    var leftW = 110;
    var ly = y;
    if (profile.logo && profile.logo.data) {
      var sc = Math.min(48 / profile.logo.w, 18 / profile.logo.h);
      var lw = profile.logo.w * sc, lh = profile.logo.h * sc;
      try {
        pdf.addImage(profile.logo.data, 'PNG', M, ly, lw, lh, 'logo', 'FAST');
        ly += lh + 4;
      } catch (e) { /* unreadable logo: leave it off */ }
    }
    if (v.bizName) {
      font(14, 'bold', ink);
      ly = draw(wrap(v.bizName, leftW), M, ly, 14) + 0.5;
    }
    if (v.bizLines) {
      font(9, 'normal', muted);
      ly = draw(wrap(v.bizLines, leftW), M, ly, 9);
    }

    font(22, 'bold', accent);
    var ry = draw([v.title.toUpperCase()], R, y, 22, 'right') + 2.5;
    v.kv.forEach(function (row) {
      font(9.5, 'normal', muted);
      pdf.text(row[0], R - 52, ry + 3.4);
      font(9.5, 'normal', ink);
      pdf.text(pdfSafe(row[1]), R, ry + 3.4, { align: 'right' });
      ry += lead(9.5);
    });

    y = Math.max(ly, ry) + 6;
    hline(y, M, R);
    y += 7;

    // --- Bill to / amount due ---
    var top = y;
    font(8, 'bold', muted);
    var py = draw(['BILL TO'], M, top, 8) + 1;
    if (v.clientName) {
      font(11.5, 'bold', ink);
      py = draw(wrap(v.clientName, leftW), M, py, 11.5) + 0.5;
    }
    font(9, 'normal', muted);
    if (v.clientLines) py = draw(wrap(v.clientLines, leftW), M, py, 9);
    if (!v.clientName && !v.clientLines) py = draw(['—'], M, py, 9);

    font(8, 'bold', muted);
    var dy = draw([v.dueHead.toUpperCase()], R, top, 8, 'right') + 1;
    font(17, 'bold', accent);
    dy = draw([v.dueAmount], R, dy, 17, 'right') + 0.5;
    if (v.dueSub) {
      font(9, 'normal', muted);
      dy = draw([v.dueSub], R, dy, 9, 'right');
    }
    y = Math.max(py, dy) + 8;

    // --- Items ---
    var cDesc = M + 3, wDesc = 88, cQty = 132, cPrice = 162, cAmt = R - 3;
    var head = tint(accent, 0.12);
    function tableHead() {
      pdf.setFillColor(head[0], head[1], head[2]);
      pdf.roundedRect(M, y, R - M, 8, 1.5, 1.5, 'F');
      font(7.5, 'bold', accent);
      var base = y + 5.2;
      pdf.text('DESCRIPTION', cDesc, base);
      pdf.text('QTY', cQty, base, { align: 'right' });
      pdf.text('UNIT PRICE', cPrice, base, { align: 'right' });
      pdf.text('AMOUNT', cAmt, base, { align: 'right' });
      y += 8;
    }
    tableHead();
    if (!v.items.length) {
      font(9.5, 'normal', muted);
      y = draw(['No items yet'], cDesc, y + 2.4, 9.5) + 2.4;
      hline(y, M, R, 0.2);
    }
    v.items.forEach(function (it) {
      font(9.5, 'normal', ink);
      var lines = wrap(it.desc || ' ', wDesc);
      var h = lines.length * lead(9.5) + 4.8;
      if (y + h > BOTTOM) {
        newPage();
        tableHead();
        font(9.5, 'normal', ink);
      }
      var rowTop = y + 2.4;
      draw(lines, cDesc, rowTop, 9.5);
      draw([it.qty], cQty, rowTop, 9.5, 'right');
      draw([it.price], cPrice, rowTop, 9.5, 'right');
      draw([it.amount], cAmt, rowTop, 9.5, 'right');
      y += h;
      hline(y, M, R, 0.2);
    });

    // --- Totals ---
    var bx = 116, rowH = 6.2;
    y += 4;
    if (y + v.rows.length * rowH + 12 > BOTTOM) newPage();
    v.rows.forEach(function (row) {
      if (row[2]) {
        hline(y + 0.6, bx, R, 0.25);
        y += 1.2;
        font(9.5, 'bold', ink);
        pdf.text(row[0], bx + 3, y + 4.3);
      } else {
        font(9.5, 'normal', muted);
        pdf.text(pdfSafe(row[0]), bx + 3, y + 4.3);
        font(9.5, 'normal', ink);
      }
      pdf.text(pdfSafe(row[1]), R - 3, y + 4.3, { align: 'right' });
      y += rowH;
    });
    y += 1.5;
    pdf.setFillColor(accent[0], accent[1], accent[2]);
    pdf.roundedRect(bx, y, R - bx, 9, 1.5, 1.5, 'F');
    font(10.5, 'bold', white);
    pdf.text(v.band[0], bx + 3, y + 6.1);
    pdf.text(pdfSafe(v.band[1]), R - 3, y + 6.1, { align: 'right' });
    y += 9;

    // --- Payment details, notes and QR code ---
    var qr = v.qr || null;
    if (v.payment || v.notes || qr) {
      y += 10;
      var textW = qr ? 116 : R - M;
      // The code shrinks a little (still easy to scan in print) rather than
      // move to a page of its own when it only just misses fitting.
      var qrSize = Math.min(34, Math.max(26, BOTTOM - y - 6));
      font(9.5, 'normal', ink);
      var blocks = [];
      if (v.payment) blocks.push(['PAYMENT DETAILS', wrap(v.payment, textW)]);
      if (v.notes) blocks.push(['NOTES', wrap(v.notes, textW)]);
      var firstH = blocks.length ? lead(8) + 1 + Math.min(blocks[0][1].length, 3) * lead(9.5) : 0;
      if (y + Math.max(firstH, qr ? qrSize + 6 : 0) > BOTTOM) {
        newPage();
        qrSize = 34;
      }

      var sectionTop = y, sectionPage = pdf.getNumberOfPages();
      if (qr) {
        var n = qr.getModuleCount();
        var mod = qrSize / n, qx = R - qrSize;
        pdf.setFillColor(ink[0], ink[1], ink[2]);
        qrRuns(qr).forEach(function (run) {
          // a hair taller than one module so viewers draw no seams between rows
          pdf.rect(qx + run[1] * mod, sectionTop + run[0] * mod, run[2] * mod, mod + 0.02, 'F');
        });
        font(7.5, 'normal', muted);
        pdf.text(pdfSafe(v.qrCaption), qx + qrSize / 2, sectionTop + qrSize + 4, { align: 'center' });
      }
      blocks.forEach(function (b) {
        if (y + lead(8) + 1 + lead(9.5) > BOTTOM) newPage();
        font(8, 'bold', muted);
        y = draw([b[0]], M, y, 8) + 1;
        font(9.5, 'normal', ink);
        b[1].forEach(function (line) {
          if (y + lead(9.5) > BOTTOM) {
            newPage();
            font(9.5, 'normal', ink);
          }
          y = draw([line], M, y, 9.5);
        });
        y += 5;
      });
      if (qr && pdf.getNumberOfPages() === sectionPage) y = Math.max(y, sectionTop + qrSize + 6);
    }

    // --- Footer on every page ---
    var pages = pdf.getNumberOfPages();
    for (var p = 1; p <= pages; p++) {
      pdf.setPage(p);
      hline(H - 15, M, R, 0.2);
      font(7.5, 'normal', muted);
      if (v.footLeft) pdf.text(pdf.splitTextToSize(pdfSafe(v.footLeft), 120)[0], M, H - 10.5);
      var right = pdfSafe(v.footRight) + (pages > 1 ? '  ·  Page ' + p + ' of ' + pages : '');
      pdf.text(right, R, H - 10.5, { align: 'right' });
    }
    return pdf;
  }

  function fileName() {
    var parts = [TITLE[doc.type], trimmed(doc.number), trimmed(doc.client.name)]
      .filter(Boolean)
      .map(function (p) { return p.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, ''); })
      .filter(Boolean);
    return parts.join('-') + '.pdf';
  }

  // Share needs the click's user activation, so when jsPDF is already loaded
  // the PDF is built synchronously inside the click handler.
  function withPdf(button, done) {
    if (button.disabled) return;
    var ready = window.jspdf && window.jspdf.jsPDF;
    function run(JsPDF) {
      var pdf;
      try {
        pdf = buildPdf(JsPDF);
      } catch (e) {
        setStatus('Could not make the PDF: ' + e.message, true);
        return;
      }
      if (hasContent(doc)) saveDoc(true);
      done(pdf);
    }
    if (ready) return run(window.jspdf.jsPDF);
    button.disabled = true;
    setStatus('Preparing PDF…');
    loadJsPdf().then(run, function (e) {
      setStatus('Could not make the PDF: ' + e.message, true);
    }).then(function () { button.disabled = false; });
  }

  pdfBtn.addEventListener('click', function () {
    withPdf(pdfBtn, function (pdf) {
      pdf.save(fileName());
      setStatus('Downloaded ' + fileName());
    });
  });

  var canShareFiles = false;
  try {
    canShareFiles = typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [new File(['%PDF-'], 'test.pdf', { type: 'application/pdf' })] });
  } catch (e) { /* no file sharing */ }
  shareBtn.hidden = !canShareFiles;

  shareBtn.addEventListener('click', function () {
    withPdf(shareBtn, function (pdf) {
      var file = new File([pdf.output('blob')], fileName(), { type: 'application/pdf' });
      navigator.share({ files: [file], title: TITLE[doc.type] + ' ' + trimmed(doc.number) }).catch(function (e) {
        if (e && e.name === 'AbortError') return; // closed the share sheet
        setStatus(e && e.name === 'NotAllowedError'
          ? 'Tap Share again to send the PDF.'
          : 'Could not share the PDF — download it instead.', true);
      });
    });
  });

  // ---------- Saving ----------
  var saveTimer;
  function scheduleWrite() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(writeState, 300);
  }

  function writeState() {
    clearTimeout(saveTimer);
    var ok = write(KEYS.draft, doc) && write(KEYS.profile, profile);
    if (!ok) setStatus('This browser would not store your changes. Its storage may be full or blocked.', true);
    return ok;
  }

  function saveDoc(quiet) {
    if (!doc.id) doc.id = newId();
    doc.savedAt = Date.now();
    var i = savedIndex(doc.id);
    if (i >= 0) docs[i] = clone(doc);
    else docs.push(clone(doc));
    var seq = seqOf(doc.type, doc.number);
    if (seq > (counters[doc.type] || 0)) counters[doc.type] = seq;
    if (!write(KEYS.docs, docs)) {
      setStatus('Could not save — this browser’s storage is full or blocked.', true);
      return false;
    }
    write(KEYS.counters, counters);
    writeState();
    renderSaved();
    if (!quiet) setStatus('Saved ' + trimmed(doc.number));
    else renderStatus();
    return true;
  }

  // Switching away keeps the work: a changed document with content is saved.
  function keepCurrent() {
    if (isDirty() && hasContent(doc)) saveDoc(true);
  }

  function openDoc(id) {
    var i = savedIndex(id);
    if (i < 0 || id === doc.id) return;
    keepCurrent();
    doc = normalizeDoc(clone(docs[i]));
    fillForm();
    render();
    writeState();
    renderSaved();
    setStatus('Opened ' + trimmed(doc.number));
    root.querySelector('.inv-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function deleteDoc(id) {
    var i = savedIndex(id);
    if (i < 0) return;
    var number = docs[i].number;
    docs.splice(i, 1);
    write(KEYS.docs, docs);
    if (doc.id === id) {
      doc.id = null; // keep it on screen as an unsaved copy
      delete doc.savedAt;
      writeState();
    }
    renderSaved();
    setStatus('Deleted ' + trimmed(number));
  }

  function newDoc() {
    keepCurrent();
    doc = blankDoc(doc.type);
    fillForm();
    render();
    writeState();
    renderSaved();
    setStatus('New ' + TITLE[doc.type].toLowerCase() + ' ' + doc.number);
  }

  // ---------- Status line ----------
  var statusTimer;
  function setStatus(msg, isError) {
    clearTimeout(statusTimer);
    statusEl.textContent = msg;
    statusEl.classList.toggle('is-error', !!isError);
    statusTimer = setTimeout(renderStatus, isError ? 6000 : 2500);
  }

  function renderStatus() {
    statusEl.classList.remove('is-error');
    if (!doc.id) statusEl.textContent = hasContent(doc) ? 'Not saved yet' : '';
    else statusEl.textContent = isDirty() ? 'Unsaved changes' : 'Saved';
  }

  // ---------- Form ----------
  function slot(path) {
    var p = path.split('.');
    if (p[0] === 'profile') return { obj: profile, key: p[1] };
    if (p[0] === 'client') return { obj: doc.client, key: p[1] };
    return { obj: doc, key: p[0] };
  }

  function setPressed(buttons, attr, value) {
    Array.prototype.forEach.call(buttons, function (b) {
      b.setAttribute('aria-pressed', String(b.dataset[attr] === value));
    });
  }

  function fillForm() {
    if (!/^#[0-9a-f]{6}$/i.test(profile.accent)) profile.accent = DEFAULT_ACCENT;
    bound.forEach(function (el) {
      var s = slot(el.dataset.bind);
      el.value = str(s.obj[s.key]);
    });
    $('invAccentHex').value = profile.accent.toUpperCase();
    $('invAccentHex').classList.remove('is-invalid');
    setPressed(typeButtons, 'type', doc.type);
    setPressed(qrButtons, 'qr', doc.qrMode);
    updateTypeFields();
    updateQrFields();
    renderItems();
    renderLogo();
  }

  function updateTypeFields() {
    $('invDueLabel').textContent = doc.type === 'quote' ? 'Valid until' : 'Due date';
    $('paidField').hidden = doc.type === 'quote';
  }

  function updateQrFields() {
    $('qrTextField').hidden = doc.qrMode !== 'link';
    $('qrHint').textContent = QR_HINTS[doc.qrMode];
  }

  function changed() {
    render();
    scheduleWrite();
  }

  function render() {
    renderPreview();
    renderStatus();
  }

  // The accent colour can be typed as a hex code (#RGB or #RRGGBB) or picked.
  // Typing updates the preview once the code is complete; the box is tidied
  // up when you leave it.
  function parseHex(v) {
    var s = str(v).trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(s)) s = s.replace(/./g, '$&$&');
    return /^[0-9a-f]{6}$/i.test(s) ? '#' + s.toLowerCase() : null;
  }

  var accentHex = $('invAccentHex');
  accentHex.addEventListener('input', function () {
    var c = parseHex(accentHex.value);
    accentHex.classList.toggle('is-invalid', !c && trimmed(accentHex.value) !== '');
    if (!c || c === profile.accent) return;
    profile.accent = c;
    $('invAccent').value = c;
    changed();
  });
  accentHex.addEventListener('blur', function () {
    accentHex.value = profile.accent.toUpperCase();
    accentHex.classList.remove('is-invalid');
  });

  root.addEventListener('input', function (e) {
    var el = e.target;
    var path = el.dataset && el.dataset.bind;
    if (!path) return;
    var s = slot(path);
    s.obj[s.key] = el.value;
    if (path === 'profile.accent') {
      $('invAccentHex').value = el.value.toUpperCase();
      $('invAccentHex').classList.remove('is-invalid');
    }
    if (path === 'currency') {
      profile.currency = el.value;
      renderAmounts();
    }
    if (path === 'client.name') suggestClient(el.value);
    changed();
  });

  typeButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var type = btn.dataset.type;
      if (type === doc.type) return;
      // An untouched automatic number follows the type: INV-0004 -> QUO-0002
      if (!doc.id && trimmed(doc.number) === nextNumber(doc.type)) {
        doc.number = nextNumber(type);
        $('invNumber').value = doc.number;
      }
      doc.type = type;
      setPressed(typeButtons, 'type', type);
      updateTypeFields();
      changed();
    });
  });

  qrButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      doc.qrMode = btn.dataset.qr;
      setPressed(qrButtons, 'qr', doc.qrMode);
      updateQrFields();
      changed();
    });
  });

  // Picking a client used before fills in their details.
  function suggestClient(name) {
    var key = trimmed(name).toLowerCase();
    if (!key) return;
    var match = null;
    docs.forEach(function (sd) {
      if (trimmed(sd.client.name).toLowerCase() === key && (!match || (sd.savedAt || 0) > (match.savedAt || 0))) match = sd;
    });
    if (!match) return;
    ['email', 'phone', 'address'].forEach(function (k) {
      if (!trimmed(doc.client[k]) && trimmed(match.client[k])) doc.client[k] = match.client[k];
    });
    $('clientEmail').value = doc.client.email;
    $('clientPhone').value = doc.client.phone;
    $('clientAddress').value = doc.client.address;
  }

  // ---------- Items ----------
  function itemInput(field, value, label, decimal) {
    var el = document.createElement('input');
    el.type = 'text';
    el.dataset.field = field;
    el.value = str(value);
    el.setAttribute('aria-label', label);
    el.autocomplete = 'off';
    if (decimal) {
      el.inputMode = 'decimal';
      el.placeholder = field === 'qty' ? '1' : '0.00';
    } else {
      el.placeholder = 'Item or service';
    }
    return el;
  }

  function renderItems() {
    itemList.textContent = '';
    doc.items.forEach(function (it, i) {
      var row = document.createElement('div');
      row.className = 'inv-item';
      row.dataset.index = i;
      row.appendChild(itemInput('desc', it.desc, 'Item ' + (i + 1) + ' description'));
      row.appendChild(itemInput('qty', it.qty, 'Item ' + (i + 1) + ' quantity', true));
      row.appendChild(itemInput('price', it.price, 'Item ' + (i + 1) + ' unit price', true));
      var amount = document.createElement('span');
      amount.className = 'inv-amount';
      row.appendChild(amount);
      var rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'inv-remove';
      rm.textContent = '×';
      rm.setAttribute('aria-label', 'Remove item ' + (i + 1));
      row.appendChild(rm);
      itemList.appendChild(row);
    });
    renderAmounts();
  }

  function renderAmounts() {
    var f = Math.pow(10, digits(doc.currency));
    Array.prototype.forEach.call(itemList.children, function (row) {
      var it = doc.items[row.dataset.index];
      var text = it && (trimmed(it.desc) || num(it.price)) ? plain(toMinor(num(it.qty) * num(it.price), f), doc) : '';
      var cell = row.querySelector('.inv-amount');
      cell.textContent = text;
      cell.title = text ? doc.currency + ' ' + text : '';
    });
  }

  itemList.addEventListener('input', function (e) {
    var row = e.target.closest('.inv-item');
    var field = e.target.dataset.field;
    if (!row || !field) return;
    doc.items[row.dataset.index][field] = e.target.value;
    renderAmounts();
    changed();
  });

  itemList.addEventListener('click', function (e) {
    var btn = e.target.closest('.inv-remove');
    if (!btn) return;
    var i = +btn.closest('.inv-item').dataset.index;
    doc.items.splice(i, 1);
    if (!doc.items.length) doc.items.push(blankItem());
    renderItems();
    var next = itemList.children[Math.min(i, doc.items.length - 1)];
    if (next) next.querySelector('input').focus();
    changed();
  });

  $('addItem').addEventListener('click', function () {
    doc.items.push(blankItem());
    renderItems();
    itemList.lastElementChild.querySelector('input').focus();
    changed();
  });

  // ---------- Logo ----------
  function renderLogo() {
    var img = $('logoImg');
    var has = !!(profile.logo && profile.logo.data);
    img.hidden = !has;
    if (has) img.src = profile.logo.data;
    else img.removeAttribute('src');
    $('logoThumb').classList.toggle('has-logo', has);
    $('logoRemove').hidden = !has;
  }

  logoInput.addEventListener('change', function () {
    var file = logoInput.files && logoInput.files[0];
    logoInput.value = '';
    if (!file) return;
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      var w = img.naturalWidth || 300;
      var h = img.naturalHeight || 150;
      var s = Math.min(1, LOGO_MAX / Math.max(w, h));
      var c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w * s));
      c.height = Math.max(1, Math.round(h * s));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      var previous = profile.logo;
      var previousOff = profile.logoOff;
      profile.logo = { data: c.toDataURL('image/png'), w: c.width, h: c.height };
      profile.logoOff = false;
      if (!write(KEYS.profile, profile)) {
        profile.logo = previous;
        profile.logoOff = previousOff;
        setStatus('That logo is too large to keep in this browser. Try a smaller image.', true);
        return;
      }
      renderLogo();
      changed();
    };
    img.onerror = function () {
      URL.revokeObjectURL(url);
      setStatus('That image could not be read. Use a PNG or JPG.', true);
    };
    img.src = url;
  });

  $('logoRemove').addEventListener('click', function () {
    profile.logo = null;
    profile.logoOff = true;
    writeState();
    renderLogo();
    changed();
  });

  // Loads the shipped brand mark once, unless the visitor has removed the logo.
  function loadDefaultLogo() {
    if (profile.logo || profile.logoOff) return;
    var img = new Image();
    img.onload = function () {
      if (profile.logo || profile.logoOff) return;
      var c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      profile.logo = { data: c.toDataURL('image/png'), w: c.width, h: c.height };
      write(KEYS.profile, profile);
      renderLogo();
      render();
    };
    img.src = DEFAULT_LOGO;
  }

  // ---------- Saved list ----------
  function renderSaved() {
    savedList.textContent = '';
    docs.slice().sort(function (a, b) { return (b.savedAt || 0) - (a.savedAt || 0); }).forEach(function (sd) {
      var li = document.createElement('li');
      if (sd.id === doc.id) li.className = 'is-current';

      var main = document.createElement('button');
      main.type = 'button';
      main.className = 's-main';
      var title = document.createElement('span');
      title.className = 's-title';
      title.textContent = trimmed(sd.number) + ' · ' + (trimmed(sd.client.name) || 'No client');
      var sub = document.createElement('span');
      sub.className = 's-sub';
      sub.textContent = TITLE[sd.type] + ' · ' + money(totals(sd).total, sd) + (sd.issued ? ' · ' + fmtDate(sd.issued) : '');
      main.appendChild(title);
      main.appendChild(sub);
      main.addEventListener('click', function () { openDoc(sd.id); });

      // Two taps to delete, instead of a blocking confirm() dialog.
      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn small danger';
      del.textContent = 'Delete';
      del.setAttribute('aria-label', 'Delete ' + trimmed(sd.number));
      del.addEventListener('click', function () {
        if (del.dataset.armed) return deleteDoc(sd.id);
        del.dataset.armed = '1';
        del.textContent = 'Sure?';
        setTimeout(function () {
          delete del.dataset.armed;
          del.textContent = 'Delete';
        }, 3000);
      });

      li.appendChild(main);
      li.appendChild(del);
      savedList.appendChild(li);
    });
    $('savedEmpty').hidden = docs.length > 0;

    // Client names for the "Bill to" suggestions
    var seen = {};
    var list = $('clientList');
    list.textContent = '';
    docs.forEach(function (sd) {
      var name = trimmed(sd.client.name);
      if (!name || seen[name.toLowerCase()]) return;
      seen[name.toLowerCase()] = true;
      var opt = document.createElement('option');
      opt.value = name;
      list.appendChild(opt);
    });
  }

  $('invSave').addEventListener('click', function () {
    if (!hasContent(doc)) {
      setStatus('Add a client or an item first.', true);
      return;
    }
    saveDoc(false);
  });
  $('invNew').addEventListener('click', newDoc);

  // ---------- Backup & restore ----------
  $('backupBtn').addEventListener('click', function () {
    keepCurrent();
    var data = {
      app: 'qrcode.cleavon.ke invoices',
      version: 1,
      exportedAt: new Date().toISOString(),
      profile: profile,
      counters: counters,
      docs: docs
    };
    var blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'invoices-backup-' + today() + '.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    setStatus('Backed up ' + docs.length + (docs.length === 1 ? ' document' : ' documents'));
  });

  $('restoreInput').addEventListener('change', function () {
    var input = this;
    var file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    file.text().then(function (text) {
      var data = JSON.parse(text);
      if (!data || !Array.isArray(data.docs)) throw new Error('not a backup file');
      var added = 0;
      data.docs.map(normalizeDoc).filter(Boolean).forEach(function (incoming) {
        if (!incoming.id) incoming.id = newId();
        var i = savedIndex(incoming.id);
        if (i < 0) {
          docs.push(incoming);
          added++;
        } else if ((incoming.savedAt || 0) > (docs[i].savedAt || 0)) {
          docs[i] = incoming;
          added++;
        }
      });
      // Business details: fill only what is blank here
      if (data.profile && typeof data.profile === 'object') {
        Object.keys(PROFILE_DEFAULTS).forEach(function (k) {
          var current = profile[k];
          var blank = !current || (k === 'accent' && current === DEFAULT_ACCENT) || (k === 'currency' && current === 'KES');
          if (blank && data.profile[k]) profile[k] = data.profile[k];
        });
      }
      if (data.counters) {
        ['invoice', 'quote'].forEach(function (k) {
          counters[k] = Math.max(counters[k] || 0, parseInt(data.counters[k], 10) || 0);
        });
      }
      if (!write(KEYS.docs, docs)) throw new Error('this browser’s storage is full');
      write(KEYS.counters, counters);
      writeState();
      fillForm();
      render();
      renderSaved();
      setStatus('Restored ' + added + (added === 1 ? ' document' : ' documents'));
    }).catch(function (e) {
      setStatus('Could not restore: ' + (e instanceof SyntaxError ? 'that file is not a backup' : e.message), true);
    });
  });

  // ---------- Start ----------
  document.addEventListener('qr:mode', function (e) {
    if (e.detail !== 'invoice') return;
    fitPaper();
    loadJsPdf().catch(function () { /* retried on click */ });
  });

  // Saves the draft when the tab is closed or hidden mid-typing.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') writeState();
  });

  fillForm();
  renderLogo();
  render();
  renderSaved();
  loadDefaultLogo();
})();
