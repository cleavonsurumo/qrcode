# QR Generator

Instant QR code generator for text and URLs. Runs entirely in the browser — nothing is uploaded.

**Features**
- Live preview that updates as you type
- Error correction levels L / M / Q / H
- Links get the site's favicon in the centre, sized to what the error correction level can absorb (looked up via [icon.horse](https://icon.horse); only the domain is sent)
- Dots (default) or square modules
- Custom foreground and background colors
- Download as PNG (up to 4096px) or vector SVG, or copy to clipboard

## File transfer over QR (Send / Receive)

The **Send** and **Receive** modes move a file or text between two devices as an animated QR stream, screen to camera, with no network between them. Pick Send on one device and Receive on the other. `#send` and `#receive` link straight to a mode.

They are [Decimen Optical Transfer](https://github.com/bashalarmistalt/decimen-optical-transfer) v0.5.3, embedded from [`decimen/`](decimen/) by [`transfer.js`](transfer.js) and restyled to match this page by [`decimen/theme.css`](decimen/theme.css). Decimen is © Evan Crawley and contributors, licensed **AGPL-3.0-or-later**; the edits made to it are listed in [`decimen/CHANGES.txt`](decimen/CHANGES.txt), which its footer links to.

To update Decimen, download the sender and receiver HTML files from a newer [release](https://github.com/bashalarmistalt/decimen-optical-transfer/releases) and run `node decimen/patch.js <sender.html> <receiver.html>`. Also update the version in `CHANGES.txt` and the licence files.

## Invoices & quotes

The **Invoice** mode (`#invoice`) builds invoices and quotations and downloads them as PDFs. Like the rest of the page it runs entirely in the browser.

- Your business details, logo, payment details and accent colour are remembered and reused on every document
- Line items with quantity and unit price, discount, tax (VAT by default) and deposits already paid (shows the balance due)
- Currencies: KES, UGX, TZS, RWF, USD, EUR, GBP, ZAR, NGN; totals are worked out in whole cents so they always add up
- Automatic numbering (`INV-0001`, `QUO-0001`), issue and due / valid-until dates
- A QR code on the document: a **summary** (number, amount due, due date and how to pay) or any **link** or text, such as a payment link
- Download as a vector PDF (A4, multi-page for long item lists), or **Share** it straight to WhatsApp or email on phones that support sharing files
- Saved documents and client suggestions are kept in `localStorage`. **Back up** exports everything to a JSON file and **Restore** merges it back in, on the same or another device

Code: [`invoice.js`](invoice.js) and [`invoice.css`](invoice.css). PDFs are drawn with [jsPDF](https://github.com/parallax/jsPDF) 4.2.1 (MIT, [`vendor/`](vendor/)), served from this site and loaded only when the Invoice mode is opened. Its built-in Helvetica covers Western European characters; anything else prints as `?`.

**Stack:** plain HTML, CSS, and JavaScript. QR encoding via [qrcode-generator](https://cdnjs.com/libraries/qrcode-generator) (CDN), custom canvas/SVG rendering.

## Run locally

Open `index.html` in a browser. That's it — no build step.

Send and Receive need the page served over `http://localhost` (for example `npx serve .`), not opened from disk: browsers lock down frames and the camera on `file://` pages.

## Deploy to GitHub Pages

1. Push these files to a repo
2. Settings → Pages → Source: `main` branch, `/ (root)`
3. Live at `https://<username>.github.io/<repo>/`
