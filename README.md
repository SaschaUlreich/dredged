# Dredged

Good things from the bottom of the internet. A personal, image-first feed without AI.

| Part | Where | What it does |
|---|---|---|
| Feed page | `index.html`, `app.js`, `headline.js`, `style.css` | Shows feed, haul and settings, hosted on GitHub Pages |
| Dredger | `dredger/`, `.github/workflows/dredge.yml` | Visits all sources every three hours and writes the `feed` branch |
| Plugin | `extension/` | Saves single finds into the haul and adds sites as sources |
| Data | `data/` | `sources.json`, `hauls.json` and the saved images (max. 50 KB each) |

## Rules of the feed

- The feed always holds the newest entries of each source (`keep`). Everything beyond that sinks after ten days.
- Every run adds up to ten new entries per source (`newPerRun`), the rest follows in the next run.
- These numbers live in `settings` at the top of `data/sources.json`. A package or a source can have its own `keep`.
- Every visit draws a new order: pinned items first, then what is new since the last visit, then the rest. Weight and freshness raise the odds.
- Every item has an image: from the feed, from the page, or a screenshot.
- `robots.txt` is respected.

The time in an opened item is the date of the page: published, otherwise last updated (metadata, sitemap, server). If the page gives no date away, it stays empty.

Sources, log and dark mode are found under Settings. The log lists the last 80 runs: when, why, what was found and what failed.

## Single images

Every project is also taken apart: captions, alt texts, file names and headings tell what an image shows. `data/kinds.json` holds the words for each kind in English and German and can be extended freely. For sources with `hero`, the first screen of the real website is photographed. The page shows these images between the projects and in the search.

The dredger also measures the colours, the brightness and the edges of every image (`look.js`). `data/looks.json` turns these numbers into words, so "dark", "friendly", "minimal" or "red" can be searched, alone or with a kind: "dark posters". A click on an image shows the closest ones below it. No AI is involved.

All images of a case study are listed one by one, with a name wherever the page gives a hint. Images and videos are never copied, the feed only holds their addresses. It shows the smaller versions a site offers; heavy images without one get a small preview, videos a still. Only salvaged finds keep a copy.

Every source has a category (`data/categories.json`): case study, website, article, icon or list. It can be searched and shows up as a tag.

The page can be put on the home screen of a phone and then runs like an app.

Weight, number of items, package and pause of every source can be changed under Settings, Sources on the page, on a connected device.

## A source in `data/sources.json`

| Field | Meaning |
|---|---|
| `type` | `feed` (RSS/Atom), `page` (links on this page), `site` (feed, sitemap or homepage links) |
| `match` | For `page`: only links directly below this path, e.g. `/work/` |
| `weight` | 1 to 5, overrides the weight of the package |
| `keep` | How many of the newest entries stay in the feed, overrides the general number |
| `kind` | For lists that only show one kind, e.g. `business-card`: the image in the list becomes the item |
| `hero` | Photograph the first screen of the linked websites |
| `maker` | For studios that show their own work: the name behind the dot in the captions |
| `pin` | How many of the newest entries always stay on top |

## Save from the feed

Each device needs the token once, the page asks for it on the first save. With a mouse, the buttons appear when hovering an image. On touch screens, hold an image to save it, hold it again to take it back. `salvage.yml` then copies the image into `data/images`.

## Reads

Articles (category `article`) have their own tab instead of a place in the feed. Case studies with 500 words or more are shown in both. The dredger counts the words of a page, never stores the text; the reading time assumes 220 words a minute.

## Pages of sources and studios

Every source and studio named below an item leads to a page with all its finds: `#from/<source id>` for sources, `#by/<name>` for studios, wherever their work turned up. Collections of the same site are linked with each other.

## Captions

`headline.js` turns titles and teasers into short captions such as "Graze Brand · Studio Nari" with plain rules. When the text does not say who made it, nobody is named; when no name is found, the title stays.

## Install the plugin

1. Download the repository as ZIP and unpack it.
2. Open `chrome://extensions`, switch on developer mode, choose **Load unpacked** and pick the `extension` folder.
3. Open the plugin options and connect the repository with a fine-grained GitHub token (only this repository, permission "Contents: Read and write").

## Run it locally

```
npm ci --prefix dredger
node dredger/dredge.mjs
npx serve .
```

After changing `app.js`, `touch.js`, `extension/github.js` or `style.css`, run `node stamp-assets.mjs` before committing. Otherwise browsers mix old and new files for a few minutes.

Font: Host Grotesk, SIL Open Font License.
