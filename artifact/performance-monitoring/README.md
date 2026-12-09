# Performance Monitoring artifact (page source, no data)

**Try it first:** open `demo/index.html` in a browser. It shows invented clients ("Acme Plumbing" and others) with generated figures and a red DEMO DATA banner. Regenerate it with `node tools/make_demo_data.js` (seeded, so the output is the same every time). Nothing in `demo/` comes from a real account.

`index.html` plus `report.js` (the Export Report builder, generated from `apps/morning-marketing-intelligence/frontend/static/export.js`), `rules.js` and `site-match.js`.

The page expects data files you generate from your own accounts: `data.js` (`PERIODS`, per-period Ads/Search Console/GA4/SE Ranking figures), `daily.js` (`DAILY`: per-account daily rows `[date, cost, conversions, clicks, impressions, calls]`), `daily2.js` (`DAILY2`: daily Search Console, GA4 and SE Ranking) and `sections.js` (`SECTIONDATA`). They are git-ignored because they hold real figures. Fill `ACCOUNTS` in `index.html` from the same read, set `YOUR-GOOGLE-SHEET-ID` if you use the live Sheet line, then publish as a private artifact.
