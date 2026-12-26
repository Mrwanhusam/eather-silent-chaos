# Import audit — EATHER — Silent Chaos

Imported from an externally-built app (arrived 2026-11-24T21:17:37.657Z, audited 2026-11-24T21:17:39.549Z). 22 file(s), 10311612 bytes; largest: images/gif.gif.

## Bucket: website

- No app signals — hand-written pages and assets, the website bucket

## External services

- cdn — https://fonts.googleapis.com (`admin.html`)
- unknown — https://api.resend.com (`api/send.js`)
- cdn — https://fonts.googleapis.com (`faq.html`)
- cdn — https://fonts.googleapis.com (`index.html`)
- cdn — https://fonts.googleapis.com (`privacy.html`)
- cdn — https://fonts.googleapis.com (`receipt.html`)
- cdn — https://fonts.googleapis.com (`shipping.html`)
- cdn — https://fonts.googleapis.com (`size-chart.html`)
- cdn — https://fonts.googleapis.com (`terms.html`)

## Data stores

- localStorage `ae_tok` (`admin.html`)

## Recommended target: static+functions

- External services called from the browser: https://api.resend.com

### Migration steps

1. Promote as-is into a Managed space — no functions or database rung needed
