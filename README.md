This branch holds data only, which Shroudly reads:
- sites.json, state.json: the sites "only listed sites" routing uses, rebuilt every week by .github/workflows/site-list.yml on main;
- measured.json: by country, the sites measured blocked, from the same run;
- news.json, now.json: what the news reports blocked, and everything blocked, down or cut off now, by .github/workflows/country-watch.yml on main;
- adblock.txt: the ad and tracker list (GPL-3.0, sources in its header), rebuilt every week by .github/workflows/adblock-list.yml on main.
Do not edit it by hand.
