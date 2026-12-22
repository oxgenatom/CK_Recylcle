# Receipt-style payment review view deployed

Live site: https://ck-recycle.vercel.app
Deployment: dpl_EMg98d7dhvyXi3DxmW8Dd9KmLoCW
Exact previous production source: dpl_6gBFybf7zoNr3tvmrgt1oWtDUmMn
Release: D:/work/ck-payment-receipt-view-20261222/release

The source-bill link in payment details now opens /receipts/{sourceId}/view?payment={paymentId}. This dedicated read-only page reuses ReceiptPrint to show the bill as a receipt, with larger screen text, product names, quantities, prices, line totals, discounts, VAT, final total and bank details. Controls allow printing and returning to the original payment. Authentication, receipt access and login return paths use the existing protected API/client behavior. Old workspace deep links remain available.

Only the payment-link component and its existing browser test changed. Added the receipt route, ReceiptViewer component and scoped screen/print CSS. No changes to business totals, source receipt data, payment transitions, global receipt printing, workers or environment settings.

Validation: production build and six local browser tests passed on mobile 390 and tablet 1024, covering employee/admin, exact source contents, read-only layout, printing, reload, return link, inaccessible/unlinked source and authentication redirect. Staged and public verification used synthetic API interception with business writes blocked; both viewports passed all checks with no horizontal overflow. All 263 deployed source hashes match the frozen manifest; protected APIs require authentication and live receipt-list draft-delete positioning/no-wrap styles are preserved.

Evidence: validation.json, release-manifest.json, staged-ui-verification.json, live-ui-verification.json and live/staged receipt screenshots in this folder. No migrations, real transfers, messages or business-data writes were performed.
