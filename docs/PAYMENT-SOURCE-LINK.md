# Payment source bill link deployed

Live site: https://ck-recycle.vercel.app
Deployment: dpl_6gBFybf7zoNr3tvmrgt1oWtDUmMn
Exact previous production source: dpl_2871uW9n97243xw4ifPs8yiB9Tzi
Release: D:/work/ck-payment-source-link-20261222/release

Removed creator, LINE notification and confirmer rows from the payment detail summary. Source-linked payments now show a labelled link opening the exact receipt in a new tab so staff can recheck products, quantities, prices and totals. Receipt links survive reload and preserve the target through login. Existing receipt access checks continue to apply.

Rebased on the active deployment rather than copying the local workspace wholesale. Only components/Workspace.tsx, components/payments/PaymentApp.tsx and components/payments/payments.module.css changed; the source-link browser test was added. Current company/account features and previous returned-payment corrections were preserved.

Production build and 8 local integration browser tests passed across mobile (390) and tablet (1024). Staged and public-site checks verified removed fields, correct bill link, new-tab navigation, goods and quantities, reload and no horizontal overflow, using intercepted synthetic API data. All 260 deployed source hashes match the frozen release. Anonymous protected APIs return 401; desktop receipt action column, no-wrap draft-delete button and mobile bottom-right delete alignment remain present in live CSS.

User explicitly authorized use of the local Vercel account, reading current private deployment source and publishing this change after the prior automatic-review rejection. No environment changes, migrations, worker deployments, real payment actions or business-data writes were performed. Source and release manifests, validation.json, staged-ui-verification.json, live-ui-verification.json and screenshots are in D:/work/ck-payment-source-link-20261222.
