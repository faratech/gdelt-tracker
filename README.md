# GDELT tracker

![Technology coverage with an AI briefing, individual story summaries and an interactive globe showing publisher locations](assets/ui.png)

Find and read news from outlets around the world. The [live tracker](https://gdelt.faratech.dev/) is free to use without an account. Publishers may have their own access rules. The home page lists the most covered stories of the last 12 hours, in sections. Open one to compare reports and see where it is covered. Search rolling periods or specific dates in a local archive of data from the [GDELT Project](https://www.gdeltproject.org/).

The TypeScript server includes a SQLite archive. The tracker runs without a database service, subscription or API key. AI summaries are optional and off by default.

## Run it

Use [Node.js](https://nodejs.org/) 22.21 or newer with SQLite, FTS5 and contentless delete support. The tested version is in [`.nvmrc`](.nvmrc). The build checks SQLite support and uses the pinned esbuild compiler if Node lacks native TypeScript support.

```bash
git clone https://github.com/faratech/gdelt-tracker.git
```

```bash
cd gdelt-tracker && npm ci && npm start
```

Then open <http://localhost:8000>.

To try it without contacting GDELT, use the recorded sample data. It holds only articles about earthquakes, so other searches find little or nothing, and the page says so.

```bash
GDELT_FIXTURE=1 TRANSLATE=0 PHOTOS=0 HOST=127.0.0.1 npm start
```

## Use it

- **Top now** is the default for the front page and all eight sections. It weighs how much an event matters across different reports, how recently outlets joined and how quickly coverage is growing. Choose **Widest coverage**, **Rising** or **Newest** for a different order. Open the information button beside the date for the ranking method.
- **AI report** marks a published article. Its headline opens the full story with a cited summary, the sequence of events, their significance and the next known steps. Select the source count for the bibliography or **Compare** to see wider coverage. A publisher name above a headline identifies source coverage, which remains available while an article is being prepared.
- **Across the sections** adds a distinct pick from each section beyond the main lineup. Select its headline to read the article when available or compare reports. Select its section name to see the full list. The roundup is hidden during playback, alternate sorts, filtering and when publishers are hidden.
- **AI briefing** covers up to five stories in the current order. It follows your filters and links to the original reports. Choose a headline to compare coverage.
- **AI summary** on the live site opens an article explaining what happened, why it matters and what comes next. Numbers beside each paragraph open the cited publications. A labelled short brief is available for stories with limited access.
- **[News desk](https://gdelt.faratech.dev/reports)** collects published articles. Browse the [latest edition](https://gdelt.faratech.dev/reports?view=latest) or filter by section. Search the publication by words or quoted phrases. A separate link opens the full GDELT search. A story keeps its address when it develops. **What changed** lists dated developments and sources. The full pages and the [RSS feed](https://gdelt.faratech.dev/reports.xml) work without JavaScript.
- **Compare coverage** to read a publisher summary, **What outlets say** (each different summary, with copies of the same text folded together), and all its reports. Links open the full article on the outlet's site. Summaries are the outlets' own, so some are missing or cut short.
- **Stories** group similar headlines. In search results, turn on **In English** and **Group translations** to compare translated headlines with English ones. Reports without translations retain their original text. Headline matching can split or combine stories incorrectly. Identical headlines from different publishers count as separate reports. Search ranking rewards both the number of outlets and the number of distinct headlines.
- **Search** the last hour to 7 days. All words have to match, in any order, and are marked in the results. Use quotes for an exact phrase, brackets for either of two words, and `-` to leave a word out, as in `"interest rates" (cut OR rise) -crypto`.
- **Advanced search** builds a query from words, phrases, alternatives and exclusions. Custom dates are inclusive UTC calendar days. A publisher domain includes subdomains. A date, domain or original language filter uses the local headline and summary archive. The rolling time options still include GDELT full-text search. **Filters** also lets you narrow current results, change picture settings or hide read stories.
- **Watchlist** holds up to 20 searches. The first six appear under **Your topics** on the home page with up to three recent stories apiece. Type a topic to track the last 24 hours or save a filtered search from its results. The bookmark beside a story keeps it under **Saved**. Up to 20 stories can be saved.
- **Install and read offline** from a secure connection or localhost. Use your browser’s install option or Add to Home Screen. Once the offline reader is ready, opening the tracker without a connection displays saved headlines and excerpts with your hidden outlets excluded. Full reports and new summaries need a connection. The service worker caches only the offline page, fonts, icon and interface files. The reader never stores API responses or search pages in the offline cache.
- **Live updates** shows recent headlines beside the home and section feeds. A new story, additional coverage or an AI article can appear there while you read. Open a headline, choose **View all** for the full list, or press **Refresh** to update the main feed. On a phone, tap the strip above the lead story. Pending coverage shows when it joined the feed. **View all** also shows when GDELT first saw the latest source. Times use your local clock.
- **In-page alerts** count new matching archive reports since the search was last opened. Pick a threshold per rolling search. New searches start at one report. Previously saved searches start with alerts off. Fixed dates do not trigger alerts. Checks run every two minutes while the page is visible. No email or background notifications are sent. Counts can be incomplete while the archive is loading, for capped results and for upstream-only operators.
- **Read stories** are dimmed. If one gains reports, the list says how many. **Hide read** leaves the others.
- **Outlets** can be preferred or hidden from the three-dot menu beside a report. Preferred outlets supply the headline and summary where they can. Hidden ones disappear from lists, watchlist counts, saved stories and the globe. The newspaper button lists your choices. Unhiding a publisher restores its saved reports.
- **The globe** lights up the countries whose outlets report the story you point at, or all that are listed. That may not be where it happened. Taller beams mean more outlets. Select a country to see only its outlets. Outlets whose country is not known are not on the globe, nor are over 70 sites of one syndicated network that are named after places they do not publish from. The arrows button shows the globe on the whole page, where you can also scroll or pinch to zoom. On a phone, tap **Map**. The shading is daylight at the time shown.
- **Map** switches the globe to a flat world map. On small screens, use the Map button on the bottom bar to open either view. Country buttons offer the same filter as selecting the map.
- **Time** can be played or dragged in the chart. **Range** limits reports to a start and end within the timeline. Choose **Full period** to reset. **Watch it spread** plays one story from its first report. Shaded hours may be incomplete.
- **Colour** is the age of the newest report: under 1 hour, under 6 hours, or older.
- **New articles** are looked for every 2 minutes while the page is open. A button offers them, and nothing moves until you press it.
- **Headlines are shown in English**, translated on the server, and so are the summaries of a story you open. Untick the box to see them all as written, or use **See original** for one. **Read in English** opens the whole article in Google Translate.
- **Pictures** in **Filters** lets you show or hide artwork and maps. When photos are unavailable or disabled, the tracker selects from 21 locally hosted, AI-generated illustrations. They represent topics and are labeled as illustrations. The list leaves space for text when all suitable illustrations were just used. Stories covered in at least eight countries with no more than half of their outlets in one country can show an animated map of publisher locations.
- **Links to stories last.** Each story from the home page or a section has a page of its own, with every report since it began. Shared links show its headline, and the map if it has one. Results of a search have no such page, so links to them stop working once the articles are older than the search.
- **Day by day:** each day has a page with its 10 most widely reported stories, such as `/day/2026-12-25`, from the day the server first ran.
- **Feeds** for news readers: `/feed.xml` has each story once, when 20 outlets in 3 countries report it, and `/daily.xml` has the stories of each finished day.
- **Analytics** analyzes the currently selected results or the open story. Compare countries or publishers, inspect counts in 24 equal time intervals and track repeated names as exact phrases. These suggestions use capitalization in displayed headlines and may contain false matches. **Customize** remembers which panels you want to see.
- **Breaking coverage** flags a story when at least three new publishers joined during the final hour and at least twice as many joined as in the preceding hour. They must span two or more countries and have at least two different headlines. This is a measure of coverage growth. It does not verify an event. The comparison needs two hours of results.
- **Share or export** opens your device’s share sheet where supported, copies a link, downloads the selected articles as CSV or JSON, or creates a printable HTML research report with original links, first-seen times, breakdowns and coverage limitations. The report is generated in your browser. Open the downloaded file and print it to save a PDF. URLs preserve searches, archive filters and countries. The on-screen time selection, local display filters and hidden publishers stay local.
- **Keys:** `/` searches, `J` and `K` move between stories, and `Esc` goes back.

Saved items, thresholds, read history, panel visibility, projection, theme and outlet choices are stored in this browser. Saved queries and last-seen times are sent to this server for counts. If you hide publishers, the browser asks for a breakdown by domain and excludes those publishers locally. A saved story can survive removal from the live feed. Shared links and reports include only tracker parameters, omitting unrelated link parameters and fragments.

## Settings

All settings are environment variables, and all are optional.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8000` | Port to listen on |
| `HOST` | `0.0.0.0` | Address to listen on |
| `GDELT_RATE_LIMIT` | `20` | New searches allowed per visitor per minute. Cached answers are not counted |
| `TRUST_PROXY` | off | Set to `1` behind a reverse proxy, so visitors are told apart by `X-Forwarded-For` |
| `GDELT_API_BASE` | `https://api.gdeltproject.org/api/v2/doc/doc` | Where to find GDELT |
| `GDELT_FIXTURE` | off | Set to `1` to use recorded sample data |
| `ARCHIVE` | on | Set to `0` to keep no articles. Searches then wait for GDELT, and there are no top stories, live updates or counts |
| `ARCHIVE_DIR` | `$XDG_DATA_HOME/gdelt-tracker/news` or `~/.local/share/gdelt-tracker/news` | Persistent directory for `news.db` and `stories.db`. Docker and the systemd installer set explicit paths. |
| `STORY_DAYS` | `365` | Days to keep the page of a story after its last report. `0` keeps them for good |
| `ARCHIVE_DAYS` | `7` | Days of news to keep, minimum 1. Longer retention uses more disk and download bandwidth. |
| `GDELT_THEMES` | on | Set to `0` to skip Global Knowledge Graph topic files. Publisher sections and headline matching still work. |
| `GDELT_NGRAMS` | on | Set to `0` to skip local Web NGrams downloads, indexing, search and editorial signals. |
| `GDELT_METADATA` | on | Set to `0` to skip the Global Embedded Metadata Graph when an Article List batch is late. |\n| `GDELT_RSS` | on | Set to `0` to check the usual Article List file times without consulting the RSS channel timestamp. |
| `TRANSLATE` | on | Set to `0` to turn translation off |
| `TRANSLATE_DIR` | a temporary folder | Where to keep downloaded translation models |
| `SUMMARY_URL` | unset | Full URL of an administrator-selected model service. Use HTTPS or loopback HTTP. |
| `SUMMARY_MODEL` | unset | Model identifier. Set this together with `SUMMARY_URL` to offer AI summaries. |
| `SUMMARY_MODE` | `chat` | Use `openrouter` for free generation or `extractive` for the [local sentence transformer](deploy/summary/README.md). |
| `SUMMARY_API_KEY` | unset | Optional server-side bearer token for chat or extractive mode. |
| `OPENROUTER_API_KEY` | unset | Server-only credential for `openrouter` mode. A systemd credential named `openrouter-api-key` also works. |
| `NEWS_DESK` | off | Set to `1` with `SUMMARY_MODE=openrouter` and the live archive for detailed, cited articles and automatic updates. |
| `NEWS_DESK_PER_HOUR` | `auto` | Automatically use available free requests. Set a positive integer for an additional rolling hourly cap on checks, or `0` for on-demand articles only. |
| `PUBLIC_SITE` | off | Set to `1` for a copy open to the public: no photos, and at most 150 characters of each summary |
| `PHOTOS` | on, or off with `PUBLIC_SITE` | `0` or `1` to choose whether outlets' photos are shown |
| `SITE_NAME` | `GDELT tracker` | What the site calls itself, on its pages, in feeds and in pictures for shared links. At most 40 characters |
| `TZ` | the system's | The time zone in which a day begins and ends, such as `America/New_York` |
| `SITE_URL` | what the visitor asked for | The site's address on the web, such as `https://example.com`. Shared links and search engines need it |
| `CONTACT` | none | An email or web address, shown at the foot of the page, for asking that something be removed |
| `REMOVED_FILE` | none | A file listing outlets and articles never to show. See below |
| `NODE_USE_ENV_PROXY` | off | Node's own setting: `1` makes it use `HTTPS_PROXY` |

### Opening it to the public

GDELT allows any use of its data, if it is credited, and the foot of the page does that. Photos and texts belong to the outlets or their agencies, and photos bring the most claims. `PUBLIC_SITE=1` leaves photos out, so that browsers do not load them either, and shortens summaries. This lowers the risk, but it is not legal advice.

Set `SITE_URL` too. Search engines may then list the pages of stories, which are in `/sitemap.xml`. Without `PUBLIC_SITE`, the pages ask not to be listed.

Each HTML response has a fresh nonce in its Content Security Policy. A reverse proxy can use it for a browser verification script. Keep the origin's cache settings so HTML is revalidated and files under `/assets/` can be cached for a year.

To remove something for everyone, add a line to the file named by `REMOVED_FILE`. It takes effect within seconds, without a restart:

```
# An outlet, with all its subdomains
example.com
# One article
https://news.example.org/2026/some-article
```

A story that someone saved in their browser stays there until they remove it.

## Deploy it

Any host that runs Node works. PHP-only hosting, which suited version 1, does not.

```bash
docker build -t gdelt-tracker . && docker run -p 8000:8000 -v gdelt-data:/data gdelt-tracker
```

The `/data` volume keeps the news archive and the translation models when the container is replaced.

On a Linux server with systemd, run this as root from a checkout of the repository, and again after pulling to update:

```bash
deploy/install.sh
```

It sets up a service that starts at boot, with its own Node, its own user, and limits of 3 GB of memory and 2 processor cores. The program goes in `/opt/gdelt-tracker` and the news in `/var/lib/gdelt-tracker`, which needs about 3 GB. Put further settings in `/etc/gdelt-tracker.env`, such as `PUBLIC_SITE=1`, `SITE_NAME=My news` and `SITE_URL`, and restart it with `systemctl restart gdelt-tracker`. The list of removals is `/etc/gdelt-tracker.removed`. It listens only on the server itself, at port 8000 or the one given as `PORT=8001 deploy/install.sh`, so nobody else can open it until a web server or tunnel passes visitors on.

To run it by hand, use `npm ci && npm run build`, then `node --disable-warning=ExperimentalWarning dist/server.js`. The warning is about Node's built-in SQLite, which holds the archive. Only `dist/` and `package.json` are needed at run time. `/healthz` answers `ok`.

Run a single instance. The cache and the spacing between GDELT requests are kept in memory.

## How a search works

1. **Straight away**, a read-only SQLite worker searches local headlines, summaries and recent [Web NGrams](https://blog.gdeltproject.org/using-the-new-web-ngrams-dataset-to-find-relevant-coverage/). Identical simultaneous requests share work. A short cache holds up to 12 answers and tracks archive progress and quarter-hour changes. The copy comes from the [article lists](https://blog.gdeltproject.org/announcing-the-gdelt-article-list-rss-feed/) GDELT publishes as files.
2. When the phrase index covers the eligible batches of a short search, the page can finish locally. Otherwise, GDELT’s own full-text results can supplement those matches.

If GDELT is busy, the first results stay and the page says what is missing. Searches using GDELT's own operators, such as `theme:` or `tone>5`, go only to GDELT.

### Searching inside articles with Web NGrams

GDELT’s [Web NGrams guide](https://blog.gdeltproject.org/using-the-new-web-ngrams-dataset-to-find-relevant-coverage/) describes a temporary feed. A worker downloads the paired `.toc.json.gz` and `.ngrams.txt.gz` files for actual article release minutes, starting five minutes after the file timestamp. The worker indexes newer batches first. Gaps are retried. Each file’s numeric document IDs apply only to its own table of contents. The archive looks up the exact URL in that minute, with the table of contents as a fallback. Publisher, date, language, country and removal filters still apply.

The [parser](src/server/ngramTerms.ts) processes the compressed histogram one document at a time. The [search index](src/server/ngramIndex.ts) keeps unordered phrase fingerprints and news card metadata. It retains no article bodies, positions or reconstructed passages. Searches include up to eight terms and quoted phrases of one to four words in the original language. Matching folds case and normalizes punctuation at word boundaries. It may miss variants or phrases split across scripts. Complex expressions, exclusions and longer quotes keep the existing search path. A mention can be incidental.

- `news.db.webgrams` is disposable. The target is 12 hours, with a 3 GiB limit on indexed data, plus SQLite pages and journal. The worker pauses new downloads if free disk space falls below 2 GiB. For scale, one 72-batch sample occupied about 1.2 GiB on disk. Network and storage use vary with news volume.
- Section placement uses repeated subject phrases from multiple publishers alongside the usual editorial signals. The same outlet’s GKG tags and phrase evidence count once. Agreement across many repeated phrases can identify syndicated copy with different headlines.
- A supporting report can qualify through two shared headline terms and multiple repeated phrases shared with two original sites. This happens after ranking. Phrase counts cannot serve as article text, quotations or evidence in a generated report. The news desk still reads the available publisher pages.
- `GET /api/status` exposes aggregate `webNgrams` batch, document and index entry counts. The `newsroom` fields `phraseMatches`, `phraseTopics` and `phraseReports` track eligible articles with editorial signals, those with section cues and additional reports found through phrase overlap.

### The news archive

Set `ARCHIVE_DIR` to keep using an existing installation or to choose a persistent volume. With no explicit path, the first start copies an owned `stories.db` from the old temporary `gdelt-tracker-news` folder when there is no destination yet. It uses SQLite backup so committed changes in the write-ahead log are included. The original stays in place. The rolling news index is rebuilt from public files at the new path. Existing v2 indexes used in place keep serving older records as the new searchable publisher and language tags roll in.

The updater prioritizes the newest 12 hours, then fills the rest of the configured period in the background. A week can require about 800 MB of downloads and several GB of disk. The data status button shows the newest downloaded file, the last check and the start of continuous coverage. Every two minutes the updater looks for new files, retries missing ones and drops files older than the configured retention period with a quarter-hour margin. A damaged or incompatible news index can be rebuilt from public files.

The pages of stories are in a file of their own beside it, `stories.db`, which cannot be loaded again. Back it up if links should outlast the disk.

A week is about 2.8 million articles.

### How each edition is chosen

The [Article List](https://blog.gdeltproject.org/announcing-the-gdelt-article-list-rss-feed/) supplies headlines, summaries and publisher information. The updater polls [GDELT’s data service](https://blog.gdeltproject.org/a-reminder-to-ensure-you-are-using-the-https-data-gdeltproject-org-endpoint/) for the usual files at minutes one and two of each quarter hour. It also reads up to 2 KB of the [RSS channel](https://data.gdeltproject.org/gdeltv3/gal/feed.rss) to catch other release times. Only the recent channel timestamp is used. The file host and paths are fixed. A brief grace period reduces early requests and a 70-minute retry window accounts for cached missing-file responses. After serving new reports the worker rechecks up to 12 old misses per poll, prioritizing empty intervals and trying embedded metadata where available. A persistent cooldown avoids repeated lookups on restart.

When a recent announced batch is missing, the updater checks [GDELT’s Global Embedded Metadata Graph](https://blog.gdeltproject.org/announcing-the-global-embedded-metadata-graph/), which supplies much of the Article List data. It can also recover the first minute of a missed quarter. It extracts only news card fields and skips raw markup and JSON-LD. The archive keeps these records searchable while retrying the regular file for 12 hours. A nonempty regular file replaces the provisional rows and search index together in one database transaction. `metadataBatches` in `/api/status` counts recent batches using this fallback.

Every edition considers 12 hours of English reporting. Discovery times remain available for searches, playback and public timestamps. Where GDELT supplies a credible earlier publication date, that date controls eligibility and freshness. Older batches without that metadata retain their discovery times. Search includes other languages and retains reports outside the edition window.

The [topic reader](src/server/knowledge.ts) matches Article List URLs to [GKG 2.1](https://data.gdeltproject.org/documentation/GDELT-Global_Knowledge_Graph_Codebook-V2.1.pdf) web documents. These include [World Bank topic codes](https://blog.gdeltproject.org/world-bank-group-topical-taxonomy-now-in-gkg/). GKG files are labelled by the end of a quarter hour. Their [release manifest](https://data.gdeltproject.org/gdeltv2/lastupdate.txt) can announce the next interval before the quarter closes. A rolling cache stores short URL identifiers, topic flags and location hints in `news.db`. The GKG location names and FIPS codes help distinguish places already mentioned in a cited lead. The first place in a document can be unrelated to the event. Topic downloads run in the ingestion worker independently of the main feed. A missing batch leaves headline and publisher signals available. No model request is needed to file or rank a story.

- [Grouping](src/server/top.ts) uses weighted headline overlap and compares groups through an inverted index. Complementary groups can share a single assignment when multiple publishers describe the same action and agree on specific details in their opening paragraphs. Conflicting incident countries and ambiguous matches keep separate coverage. Every eligible group can compete for a section even if it has limited international coverage.
- [Section placement](src/shared/sections.ts) combines publishers’ section names, headline language and recurring GDELT themes corroborated by reporting. A story can belong to two sections. An incidental tag alone cannot place it.
- [Ranking](src/server/ranking.ts) considers different headlines, publisher countries, new outlets in the last hour versus the hour before and repeated indications of public impact. The latest two publishers determine freshness. Sport and markets age faster than research. Mirrored articles, repeated wire headlines and closely related events receive less weight. The editor excludes explicit subscription pitches, selected year-end lists and lawsuit solicitations before grouping stories. A shared holiday name alone cannot join unrelated events. The original listings, offers and press releases remain searchable.
- After ranking, the [source matcher](src/server/supporting.ts) looks for isolated reports with different headlines. It can add up to three more publisher sites to a story with fewer than 24 sites. Two existing sites must support the match. Ambiguous matches are dropped. Added sources cannot qualify a story for inclusion, change its rank or corroborate more additions.
- The front page has up to 30 stories, each from at least five publisher sites in three countries. Each section has up to 25 stories from at least three publisher sites. Publisher geography describes where an outlet is based. Automated grouping can miss connections or join unrelated headlines. Coverage and rank do not establish the accuracy of a claim.
- The server rebuilds the lists after new batches arrive and periodically during gaps. A reader can accept the next edition without losing their place during a refresh. The writing queue covers the front page, then distinct section picks and remaining stories by rank across sections.

## GDELT's limits

GDELT allows one request every 5 seconds from an IP address, and answers `429` beyond that. The server is built around this:

- Answers are cached for 15 minutes, which is how often GDELT updates.
- A narrower period or country is answered from a wider search, if that one was complete.
- Identical searches made at the same time share one request, and a search nobody is waiting for is given up.
- Requests wait in a short queue, and are retried when GDELT refuses or drops them.
- If GDELT stays unavailable, an earlier answer up to a day old is shown and labelled.

On shared addresses, including most cloud platforms, other people's requests may count towards the same limit. Searches there can take a minute or fail, and the page then retries by itself.

GDELT returns up to 250 articles per search, and the server adds up to 2,000 of its own.

## Translation

Headlines and summaries are translated by the server itself, using the open models that Mozilla makes for Firefox. No key is needed, and nothing is sent to a translation service.

- 58 languages are covered. Others, such as Armenian, stay as written.
- A language's model, about 20 to 50 MB, is downloaded from Mozilla the first time it is needed, and checked against the hash in `src/server/translate/models.json`. Point `TRANSLATE_DIR` at a lasting folder to keep the models across restarts.
- Translating uses up to about 1 GB of memory, which is freed after 10 idle minutes. On a smaller machine, set `TRANSLATE=0`.
- These are small models, so expect some mistakes, above all with names.

`npm run update-models` picks up Mozilla's newer models.

## Optional AI summaries

AI is off on an unconfigured installation. With a provider enabled, **AI summary** is available beside each story and in the open story. Short summaries run on request using headlines and available excerpts from up to eight publishers. The optional news desk can also prepare stories in the background. The server applies public-site shortening and source removals before selection. Saved stories stay private.

### OpenRouter free summaries

The live edition uses `SUMMARY_MODE=openrouter`. Store the key in a server-side secret manager as `OPENROUTER_API_KEY` or use a systemd credential. Leave `SUMMARY_URL` and `SUMMARY_MODEL` unset. For the [systemd installer](deploy/install.sh), set the mode in `/etc/gdelt-tracker.env`. Place only the key in `/etc/gdelt-tracker.openrouter-key`, owned by root with permissions `0600`. Add this drop-in to `gdelt-tracker.service` and restart the service after reloading systemd.

```ini
[Service]
LoadCredential=openrouter-api-key:/etc/gdelt-tracker.openrouter-key
```

Keep secrets out of the source tree, build, client code and logs. The browser sends report IDs to the tracker. Only the server calls the [free router](https://openrouter.ai/docs/guides/routing/routers/free-models-router). Short summaries send publisher names, headlines and available excerpts. Enabling the news desk also sends text from accessible public articles. The router can choose different free models. The server [prioritizes low latency](https://openrouter.ai/docs/guides/routing/provider-selection) and caps input, output and request prices at zero. Model availability and response times vary.

Short summaries use fresh wording with links to the supporting reports. The server filters copied and lightly edited passages, checks citations and compares figures against the cited reports. Briefs and full articles share checks for dates, amounts, casualty estimates, malformed text and repeated wording within a paragraph. It can link an additional selected report when it contains a matching phrase missing from the model’s citations. These checks help readers trace a claim and cannot prove it. If a response is slow or unusable, the server can retry once within an 18-second deadline. If there is only a headline, readers are directed to the original report. AI can still make mistakes.

Identical short summaries can be reused for up to 12 hours while the selected reports and supplied text stay the same. Each client may request ten new summaries per minute. The server shares a rolling limit of 20 free OpenRouter requests per minute across all readers, writing, review and retries. [OpenRouter’s free limits](https://openrouter.ai/docs/api/reference/limits) and provider cooldowns also apply. The five-story briefing reuses available published articles or the short summary cache. It loads up to two stories at once. Readers can retry a single failed item without repeating successful requests.

### Developing articles

Set `NEWS_DESK=1` alongside `SUMMARY_MODE=openrouter`. This requires a live archive. The sample installation never fetches publisher pages. Free requests are subject to provider limits and availability. Allow time for reading the articles, writing the story and checking it. Each full article uses up to three requests on the same free-only route, including recovery attempts. No model is used if there is no article body to read.

- **Reading.** The [publisher worker](src/server/desk/publisher.ts) identifies itself as `GDELTTracker`. It uses HTTPS for article pages, checks robots rules, crawl delays and AI input restrictions, and rechecks destinations on same-site redirects. It pins public DNS results, limits time, memory and decompressed size, and runs without the server environment. It parses visible HTML, skips recognized paywalls and restrictive page directives, never executes publisher code and never logs in. Sites that require scripts or deny access can be unavailable.
- **Selection.** The [source selector](src/server/desk/evidence.ts) compares the whole eligible story group for changes. New publishers are read alongside prior citations. Within a story, a headline that shares two terms with both the lead and a local account can keep that account in the reading list as the lead changes. This comparison stops after one intermediate headline. It starts with up to twelve publishers and can try up to 24 when access is limited. It filters near-identical wire copies, repeated teasers and headlines that add only a short suffix. It uses up to six distinct articles. If only one is readable, up to three supporting headlines or excerpts can supply additional details. A 44,000-character body budget gives shorter articles their full text. A long piece can contribute up to 20,000 characters of relevant paragraphs, marked *Selected passages*. Labels describe the available material. A full article means the extracted public article text was supplied in full. Publishers can still omit parts from their public HTML.
- **Writing.** The writer follows the [inverted pyramid](https://owl.purdue.edu/owl/subject_specific_writing/journalism_and_journalistic_writing/the_inverted_pyramid.html). It gives the main development and location in a standalone summary, then reconstructs the sequence, explains what changed for the people affected and identifies confirmed next steps or a specific open question. A cited **Background** section can explain an earlier decision, a baseline or a cause. The model is asked to attribute competing accounts explicitly. With at least three articles and 8,000 characters of material, the target is 380–540 body words. With two articles and 4,000 characters it is 280–420. Limited evidence calls for a shorter account. These are targets. There is no reward for speculation or padding.
- **Place.** The [location check](src/server/desk/location.ts) looks for the event site in the opening and cited material, preserving qualifiers such as *near* or *south of*. A place above a headline links to supporting sources. It describes the event and makes no claim that a reporter was there. Short summaries need a location in the first point and its cited coverage. A publisher’s country is never used as the event location. A region in the opening can be paired with its country when the cited article explicitly gives both together. New editions consider geographic hints before the final review. A missing location stays blank until the next edition. Older stories can still use geographic hints for locations named in their text.
- **Editing.** A second request checks the claims, timing, attribution and geographic scope and supplies two headline choices. Both are checked locally for overlap with publisher headlines across the eligible group. Only material supplied to the writer can support a claim. The summary must cite sources already used in the body and cannot satisfy the length, source diversity or revision checks. Older editions and drafts without a usable separate summary promote the first cited paragraph without repeating it. Checks flag unsupported quotations, some title and name mismatches, figures, explicit times, weekdays, historical comparisons, generic conclusions and overlapping passages. Specific checks flag a planned action presented as certain, a duration attached to the wrong starting year and common cases where deaths, injuries or estimates get interchanged. For sums of money, the checker looks for the amount, scale, limits and qualifying language in the cited text. It flags cases where a draft presents unverified claims or suspicious transactions as confirmed losses. A publication timestamp alone cannot substantiate a figure. We filter standalone timestamps and require weekday and date combinations to occur together in the reporting. Where a year is supplied we also check the calendar. When reports give different weekdays for a named person reaching the same destination, the writer is asked to compare accounts. The headline and standalone brief cannot simply choose a disputed day. A comparison in the body needs sources for both versions. A final wording repair uses separately identified passages. It cannot change a paragraph’s source links or borrow a new number from a different paragraph. The editing pass can replace repeated details and cut wholly redundant optional paragraphs. The editor excludes previous paragraphs that depended on an article missing from the current evidence. A short final edit may repair specific passages. The server constructs links from the original records. If the evidence includes multiple distinct articles, at least two have to be cited. AI can misinterpret sources and these checks do not establish independent verification.
- **Publication decision.** A separate [evidence check](src/server/desk/decision.ts) compares the finished headline, location, summary, every body sentence and the update note with passages from the cited outlets. It must return a verdict for every claim and pass both a positive and a negative control. Each rejection must quote disputed words from that claim, identify the problem and explain how to fix it. Incomplete or contradictory results cannot approve an article. The free router may select the same model for different steps. These checks measure agreement with the reporting and cannot establish that the underlying accounts are true.
- **Corrections before publication.** The [writer](src/server/desk/revision.ts) gets the rejected sentences, their positions, the reviewer’s notes and the numbered source texts in one request. The server accepts changes only to flagged parts. It rejects unchanged claims with the same evidence and restricts update notes to new reporting. It repeats local validation and requests a fresh decision on the entire revision, without showing the checker its earlier feedback. A second rejection holds the article. New evidence can trigger another job. Readers keep the last published version during review. Drafts and feedback stay out of the archive, logs and public API.
- **Automatic coverage.** The editor follows the full Top stories list without waiting for a visitor. It alternates new stories and changed reporting. Once new front-page stories have had a turn, it makes room for section picks during sustained updates. Other section coverage uses surplus capacity. Two background jobs can run alongside a reader. A change to the selected sources becomes eligible on the next feed refresh. Unchanged Top stories and section picks are eligible for a fresh read after an hour. A matching content fingerprint saves a model call. An unavailable source, a rejected draft and a busy provider get different retry delays. Readers can still request an article directly.
- **Free requests.** The server privately checks `GET https://openrouter.ai/api/v1/key` at most once per active minute to reconcile the account’s remaining free requests. It paces work through the UTC day. An unchanged source selection needs no new generation. A normal article uses three requests, one each for drafting, editing and the final decision. A returned draft normally takes five requests including the correction and recheck. One constrained line edit and one unusable-response retry can bring the maximum to seven. First editions get extra room during a lineup change, limited by page size and the time left in the day. When the daily allowance is tight, new front-page assignments can use spare capacity from the previous half hour. The delay between jobs reflects the requests actually used. Updates and section picks can move forward once each eligible Top story has had a turn, even when some first editions need retries. If metadata is unavailable it uses the last valid reading, or the lower 50-request allowance for automatic work. Requests share the minute limit across restarts. After a provider cooldown the scheduler increases throughput gradually. A 12-minute in-memory cache can resume interrupted work with identical requests. A terminal rejection is never cached for publication, and a revised article always gets a new final check. Daily exhaustion can delay publishing until the reset. No paid model is used.
- **Updates.** Checking again does not change the publication time. New editions require new article evidence and a sourced change note. A repeat or failed check leaves the last good article available. Open readers check for a newer edition every 90 seconds while visible. The link stays the same, even after a headline change. When coverage splits, the largest set of continuing sources keeps its earlier address. On a merger, a published article with substantial overlap gets priority.
- **Storage.** Back up `reports.db` alongside `stories.db` in the archive directory. It contains the latest article, up to twelve recent update notes plus retained corrections, linked sources, content fingerprints, automatic attempt times, retry status and a day of free request timestamps. Retention follows `STORY_DAYS`. Publisher pages and bodies are excluded from this database. Extracted text is cached in memory for up to 35 minutes. Source removals also apply to citations in older update notes.
- **Privacy.** Search, date, country, language and hidden-outlet selections are excluded from publication and cached in memory for up to 30 minutes. The model receives public source material, publisher metadata and, for updates, the previous article. The tracker excludes the reader’s query, preferences, address and credentials from the model input. Review provider data handling before enabling this option.

### Editorial corrections

An operator can correct an existing public story with [the correction command](scripts/correct-report.ts). The command reads a JSON document on standard input. Supply `id`, the exact `version` and a complete `revision` using the [writer schema](src/server/desk/writer.ts). Include a cited `change` paragraph stating the error and the correct fact. Paragraphs use one-based numbers from the current article’s source list. An optional `sourceIds` array selects an ordered subset of IDs from that list and defines the numbering for the entire revision. Earlier links stay in the public history. The command accepts no new source URLs.

Run as the service account with the path to the existing `reports.db`. The default is a validation run. It rereads the selected public articles, checks the draft and refuses unsupported material. To publish a reviewed correction, repeat the command with `--publish`. A concurrent publication invalidates a stale revision. The original URL continues to work and the publication date stays the same. When a correction explicitly mentions the headline, new links use the article ID alone to avoid circulating a corrected claim. Readers see the new edition and a dated correction. On a new request the service checks for corrections committed by another process, with up to one second between checks for single articles.

```sh
node scripts/correct-report.ts /path/to/reports.db < revision.json
node scripts/correct-report.ts /path/to/reports.db --publish < revision.json
```

### Local AI summaries

The [local service](deploy/summary/README.md) uses a multilingual sentence transformer to compare passages. Clicking **AI summary** returns up to three representative excerpts or headlines in their original language, each linked to the article. The model ranks the text. Publishers supply the wording. The tracker checks that each passage appears in the displayed sources. Set `SUMMARY_MODE=extractive` with a loopback URL. The **AI briefing** button sends up to five of these requests in sequence. Closing the briefing stops further requests. Short bursts of up to ten additional local requests can wait for up to three seconds while both model slots are busy. This mode allows 20 new summaries per client per minute, times out after eight seconds and reuses identical results for up to 12 hours.

### Chat completion providers

To use a chat model, point the server at a trusted endpoint that accepts the following request format. A loopback service may use HTTP.

```bash
SUMMARY_URL=http://127.0.0.1:9000/v1/chat/completions SUMMARY_MODEL=your-local-model npm start
```

The reader can review the selected sources before choosing **Generate summary**. The request contains `model`, `messages`, `stream: false`, `temperature: 0` and `max_tokens: 450`. The system message specifies a JSON answer. The user message contains a numbered list of reports. The service must return a JSON string in `choices[0].message.content`, for example `{"points":[{"text":"Two outlets reported a closure.","sources":[1,2]}]}`.

The tracker accepts one to three points, each with valid source numbers. It renders plain text and links citations to the original articles. Citation checks cannot establish the truth of a claim. Always verify summaries against the source material.

The model may charge per request and may retain submitted text. Choose the provider and access controls accordingly. Chat providers have a limit of five new summaries per client per minute, a 25-second timeout and a ten-minute cache. All modes coalesce duplicate requests, allow two simultaneous model requests and store up to 256 answers in memory. The API key stays on the server.

## API

`GET /api/news`

| Parameter | Required | Value |
|---|---|---|
| `q` | yes | Search term, up to 200 characters |
| `timespan` | no | `1h`, `6h`, `24h` (default), `3d` or `7d` |
| `country` | no | Country name, such as `South Korea` |
| `from` and `to` | no | Inclusive dates in `YYYY-MM-DD` format, UTC. Supply both. Overrides `timespan`. |
| `domain` | no | Publisher host such as `example.com`, including subdomains |
| `language` | no | Original language name such as `French` |
| `wait` | no | `1` waits for GDELT's own results. Without it, an answer may be marked `pending` |
| `quick` | no | `1` uses the archive and cached results, never requests a new GDELT full-text search, and sends `204` when neither has an answer |
| `refresh` | no | `1` asks GDELT again if the cached answer is over 2 minutes old |

The reply is a `NewsResponse` and errors are an `ErrorResponse`, both defined in [`src/shared/types.ts`](src/shared/types.ts). Date, domain and language constraints set `archiveOnly: true` and `pending: false`. They require an archive and cannot be combined with GDELT-only operators. Dates after today, invalid dates and periods entirely outside retention return `400`. Check `coveredFrom` and `capped` for partial results. `webNgrams` identifies the first and last indexed release in the query window and whether eligible local batches were covered. `inText: true` identifies an article added by a phrase match.

`GET /api/translations` takes the same parameters for an existing search. It streams newline-delimited JSON lists of `Translation`. Repeat `url` for up to 24 articles to request their summaries. Missing translations leave the original visible and can be retried.

`GET /api/top` returns the ranked edition as a `TopResponse`. An unfiltered edition can include a compact `highlights` list of additional section stories, with a story ID, headline, section, newest observation and outlet count. `section` picks one of `world`, `politics`, `business`, `technology`, `science`, `health`, `sport` and `culture`. When the news desk is enabled, `storyIds` resolves a changed list key to the permanent address of its current group. `previews` maps current story keys to published leads and permanent article IDs. Reading a list never starts article generation. Unfiltered cards with a published article use its headline and summary. Each preview includes the edition number, update time and source count. A section highlight and a comparison page may also contain a `preview`. `GET /api/story` gives one story that has a page, by the `id` in its address, as a `StoryResponse`.

When the archive is running, `GET /api/top` includes a `live` revision. `GET /api/top/live` returns a server-sent event stream with the current revision on connection, on changes and as a heartbeat every 20 seconds. On a different revision the page retrieves the current section again. Keep proxy buffering off for this route. Hidden tabs disconnect and catch up when visible. Browsers without a working stream check every two minutes. The stream sends no story text or reader queries and does not trigger model calls.

`GET /api/counts` counts new articles for up to 20 searches. Repeat `s`, each an encoded search with a `since` time in milliseconds. `GET /api/topics` takes the same parameters and adds up to three stories for each search. Both routes support `byPublisher=1` for an optional `byPublisher` array in request order. Each entry lists `[domain, newReportCount]` pairs or is `null` for an unavailable search. With this option, topic stories also include their publisher domains.

`GET /api/coverage` aggregates top stories or a `section`. Pass `q` and optional archive filters to analyze an archive search. This route never starts a GDELT full-text request. It returns totals, distinct headlines, unknown countries and times, 24 time bins, publisher, country and language breakdowns and estimated names. See [`Coverage`](src/shared/coverage.ts). Times are epoch milliseconds. The returned `period.to` for a past calendar day is the exclusive start of the next UTC day. Each report URL counts once. Counts reflect the loaded selection and may be capped. Geography describes the publisher. Browser Analytics can differ because it includes local filters, hidden publishers, translations and any available full-text matches.

```text
GET /api/news?q=earthquake&domain=example.com&language=English
GET /api/coverage?q=earthquake&timespan=7d&country=Japan
GET /api/coverage?section=world
```

`GET /api/status` reports archive mode, retention, latest successful file, progress, enabled services, uptime, total requests, server errors and p95 latency in milliseconds for the last 512 completed responses. It omits client addresses and searches. `GET /healthz` remains a lightweight liveness check.

`POST /api/summary` is available only when a provider is configured. Send the header `X-GDELT-Request: summary`, a `story` ID or the search parameters of an existing result, and one to eight repeated `source` parameters using the report IDs from [`idOf`](src/shared/links.ts). There is no request body. Source IDs are verified against currently available server records. The response contains `points` with `text` and an array of cited report IDs in `sources`. OpenRouter responses include `reviewed` with the IDs used in the prompt, which can be a subset after a feed refresh. Extractive results include `kind` set to `headline` or `excerpt`.

Once the first live edition is ready, `GET /api/status` includes `newsroom`. It reports the edition time and window, eligible English article count, older publications set aside, candidate group count, number of supporting reports, latest GKG interval end, URL matches and section sizes. A URL match can have no selected topic code.

With the news desk enabled, `GET /api/status` includes `newsDeskCoverage`. The `top` total consists of `published` reports, first editions in progress (`checking`), `queued` stories and those `waiting` for another attempt. The `updating` count is a subset of published reports. The `latest` time is the most recent Top story publication or update in Unix milliseconds. When present, `picks` reports `total`, `published` and `latest` for the additional section highlights. No key details or account balances are public.

With the news desk enabled, `GET /reports`, `GET /reports/<id>/<slug>` and `GET /reports.xml` serve published articles. The HTML, feed and link previews share the article headline and lead. Use `/reports?view=latest` for chronological browsing or `/reports?section=science` and `/reports.xml?section=science` for a single section. `/reports?q=climate+change` searches the current headline, summary and body of each published article. It accepts quoted phrases and an optional section. The index excludes publisher titles and text, earlier editions, revision notes and private selections. A section is assigned with the evidence available when the story is filed. Earlier articles use their cited headlines and own lead. Pages return up to 20 visible stories. Follow the older and newer links to preserve the position and search terms. `GET /api/report?story=<id>` returns `{report}` or `{report:null}` with no model call. Add `since=<updatedAt>` to receive `{current:true}` if the article is unchanged.

`POST /api/report?story=<id>` with `X-GDELT-Request: summary` requests a current public article. The tracker resolves the story and source URLs itself. Use `selection=1` with the selected `source` IDs for a filtered view. A search uses the existing search parameters with its selected IDs. When an edition already exists, the server can return it immediately with `checking:true` while checking newer material. A private report has `id:null`. Without enough readable material the server returns `{report:null}`. If a draft could not be verified it adds `withheld:true`. Use the short summary endpoint with the selected IDs to request a brief.

Error statuses include `400` for bad requests, `404` for unavailable resources, `429` for rate limits, `502` for an upstream failure and `503` for temporary unavailability.

## Develop it

```bash
npm run dev
```

This rebuilds and restarts on every change. Before committing, run:

```bash
npm run typecheck && npm test && npm run test:server
```

Playwright is pinned in the lockfile. Install its Chromium build with `npx playwright install chromium`, or point `CHROMIUM_PATH` to a locally installed executable. Run the suites in sequence as each builds the same `dist` directory.

```bash
npm run test:browser
npm run test:session
npm run benchmark
```

The server suite uses a seeded archive and a mock model endpoint on loopback. The browser tests use recorded or generated data. The session test measures retained heap, DOM nodes and listeners under repeated searches and simulated live updates. The [performance notes](docs/performance.md) describe the three-million-article benchmark, its costs and how to reproduce it.

```
src/shared/   types, countries, story grouping, addresses, map layout, time and query rules used by both sides
src/server/   HTTP server, GDELT client, article archive, top stories, story and day pages, feeds, preview pictures, cache, rate limit, translation
src/client/   page, story list, reading view, globe, time chart, saved items, outlet choices, dialogs
scripts/      the globe's dots and borders, made at each build, and the translation model updater
test/         unit tests, browser checks and the recorded sample
```

## Credits

News data from the [GDELT Project](https://www.gdeltproject.org/). Land shapes from [Natural Earth](https://www.naturalearthdata.com/). Translated with [Bergamot](https://browser.mt/) and [Mozilla's models](https://github.com/mozilla/translations), under the MPL 2.0. Pictures for shared links are made with [resvg](https://github.com/thx/resvg-js), under the MPL 2.0. Type is [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) and [Geist](https://github.com/vercel/geist-font).

[MIT License](LICENSE)
