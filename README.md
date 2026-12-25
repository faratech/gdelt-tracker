# GDELT tracker

![The home page: a lead story and a list of stories with pictures and summaries, beside a globe, a list of countries and a time chart](assets/ui.png)

Find and read the news from outlets around the world. The home page lists the most covered stories of the last 12 hours, in sections. Open one to compare what each outlet says about it and to go to the full articles, while a globe shows where it is reported. Search covers the last 7 days, using live data from the [GDELT Project](https://www.gdeltproject.org/).

It is one TypeScript project: a small Node server and a browser page. No API key or database server is needed: the last week of news is kept in one file.

## Run it

You need [Node.js](https://nodejs.org/) 22.21 or newer.

```bash
git clone https://github.com/faratech/gdelt-tracker.git
```

```bash
cd gdelt-tracker && npm install && npm start
```

Then open <http://localhost:8000>.

To try it without contacting GDELT, use the recorded sample data. It holds only articles about earthquakes, so other searches find little or nothing, and the page says so.

```bash
GDELT_FIXTURE=1 npm start
```

## Use it

- **The home page** ranks stories by how widely they are covered, or by what is rising or newest. **Top stories** need at least 5 outlets in 3 countries, and the sections (World, Politics, Business, Technology, Science, Health, Sport and Culture) at least 3 outlets. Both use English headlines only. A story's section comes from the outlets' own web addresses and the words in headlines, so a few land in the wrong one.
- **Open a story** to read its best summary, **What outlets say** (each different summary, with copies of the same text folded together), and all its reports. Links open the full article on the outlet's site. Summaries are the outlets' own, so some are missing or cut short.
- **Stories** group reports with similar headlines: those that share the same names and the same happening, and not only a place or a stock phrase. This is done by comparing words, so it can split or join stories wrongly, and reports in different languages stay apart.
- **Search** the last hour to 7 days. All words have to match, in any order, and are marked in the results. Use quotes for an exact phrase, brackets for either of two words, and `-` to leave a word out, as in `"interest rates" (cut OR rise) -crypto`.
- **Your topics:** save a search, and its 3 newest stories appear on the home page with a count of new articles. The star beside a story keeps it under **Saved**. Up to 20 searches and 20 stories are kept.
- **Read stories** are dimmed. If one gains reports, the list says how many. **Hide read** leaves the others.
- **Outlets:** the three dots beside a report let you prefer or hide its outlet. Preferred outlets supply the headline and summary where they can, and hidden ones disappear from lists, counts and the globe. The newspaper button lists your choices.
- **The globe** lights up the countries whose outlets report the story you point at, or all that are listed. That may not be where it happened. Taller beams mean more outlets. Select a country to see only its outlets. Outlets whose country is not known are not on the globe, nor are over 70 sites of one syndicated network that are named after places they do not publish from. The arrows button shows the globe on the whole page, where you can also scroll or pinch to zoom. On a phone, use the globe button. The shading is daylight at the time shown.
- **Time** can be played or dragged in the chart. Stories, countries and counts change to what was known then. **Watch it spread** plays one story from its first report. Shaded hours may be incomplete.
- **Colour** is the age of the newest report: under 1 hour, under 6 hours, or older.
- **New articles** are looked for every 2 minutes while the page is open. A button offers them, and nothing moves until you press it.
- **Headlines are shown in English**, translated on the server, and so are the summaries of a story you open. Untick the box to see them all as written, or use **See original** for one. **Read in English** opens the whole article in Google Translate.
- **Pictures:** where a story has no photo, or photos are turned off, the list shows a drawing of the subject if one of 46 fits, and otherwise only text. Stories about deaths or violence get no drawing. An open story has a map only if it was taken up around the world: in at least 8 countries, with no more than half of the outlets in any one. The map shows it spreading, once, and again when you point at it. **Pictures** above the list turns them all off or on.
- **Links to stories last.** Each story from the home page or a section has a page of its own, with every report since it began. Shared links show its headline, and the map if it has one. Results of a search have no such page, so links to them stop working once the articles are older than the search.
- **Day by day:** each day has a page with its 10 most widely reported stories, such as `/day/2026-12-25`, from the day the server first ran.
- **Feeds** for news readers: `/feed.xml` has each story once, when 20 outlets in 3 countries report it, and `/daily.xml` has the stories of each finished day.
- **Share or export** copies a link to the view, or downloads the articles shown as CSV or JSON.
- **Keys:** `/` searches, `J` and `K` move between stories, and `Esc` goes back.

Saved items, read stories, the pictures setting and outlet choices are kept in your browser only.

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
| `ARCHIVE_DIR` | a temporary folder | Where to keep the news archive, about 2.5 GB. A lasting folder saves loading it again after a restart |
| `STORY_DAYS` | `365` | Days to keep the page of a story after its last report. `0` keeps them for good |
| `ARCHIVE_DAYS` | `7` | Days of news to keep. Fewer take less disk |
| `TRANSLATE` | on | Set to `0` to turn translation off |
| `TRANSLATE_DIR` | a temporary folder | Where to keep downloaded translation models |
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

1. **Straight away**, the server searches its own copy of the last 7 days of articles, by headline and summary, in well under a second. The copy comes from the [article lists](https://blog.gdeltproject.org/announcing-the-gdelt-article-list-rss-feed/) GDELT publishes as files.
2. **When GDELT answers**, its own results are added. They take longer, but GDELT searches the full text of articles in every language.

If GDELT is busy, the first results stay and the page says what is missing. Searches using GDELT's own operators, such as `theme:` or `tone>5`, go only to GDELT.

### The news archive

It looks after itself. At the first start it loads the newest 12 hours in a few seconds, then the rest of the week in the background, which took 2 minutes in a test on a fast connection (about 800 MB). The page says how far back it reaches meanwhile. After that it looks for new articles every 2 minutes, drops those over 7 days old, and fetches again whatever it missed, for example while the server was off. If the file is damaged, or was made by an older version, it is loaded again. Everything in it is a copy of public files, so it needs no backup.

The pages of stories are in a file of their own beside it, `stories.db`, which cannot be loaded again. Back it up if links should outlast the disk.

A week is about 2.8 million articles.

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

## API

`GET /api/news`

| Parameter | Required | Value |
|---|---|---|
| `q` | yes | Search term, up to 200 characters |
| `timespan` | no | `1h`, `6h`, `24h` (default), `3d` or `7d` |
| `country` | no | Country name, such as `South Korea` |
| `wait` | no | `1` waits for GDELT's own results. Without it, an answer may be marked `pending` |
| `quick` | no | `1` answers only from memory, never asks GDELT, and sends `204` if there is nothing to answer from |
| `refresh` | no | `1` asks GDELT again if the cached answer is over 2 minutes old |

The reply is a `NewsResponse`, and errors are an `ErrorResponse`; both are defined in [`src/shared/types.ts`](src/shared/types.ts). `GET /api/translations` takes the same parameters, for a search already made. It sends the headlines in English as they are ready: each line is a JSON list of `Translation`. Repeat `url` for up to 24 articles to get their summaries instead.

`GET /api/top` gives the home page's stories, as a `TopResponse`. `section` picks one of `world`, `politics`, `business`, `technology`, `science`, `health`, `sport` and `culture`. `GET /api/story` gives one story that has a page, by the `id` in its address, as a `StoryResponse`. `GET /api/counts` counts new articles for up to 20 searches: repeat `s`, each an encoded search with a `since` time in milliseconds. `GET /api/topics` takes the same, and adds the 3 newest stories of each, as a `TopicsResponse`.

Error statuses are `400` (bad search), `429` (too many searches), `502` (GDELT failed) and `503` (GDELT is busy).

## Develop it

```bash
npm run dev
```

This rebuilds and restarts on every change. Before committing, run:

```bash
npm run typecheck && npm test
```

`npm run test:browser` drives the built page in Chromium and needs [Playwright](https://playwright.dev/), which Claude Code cloud sessions already have. Those sessions also install the dependencies by themselves, through `.claude/settings.json`.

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
