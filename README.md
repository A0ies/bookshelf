# Bookshelf

A bookshelf page for the Reading database in Notion: every book is a spine,
hovering shows the cover and clicking opens the book's page in Notion.

Every hour a GitHub Action reads the Notion database, looks up missing covers
and page counts (Goodreads, then Open Library), fills in missing dates and covers
in Notion, and publishes the page to GitHub Pages. Book data is only part of the
published page, never committed to this repository.

## Setup

1. Create an internal integration at https://www.notion.so/profile/integrations
   with read and update content access, and copy its secret.
2. In Notion, open the Reading database → ••• → Connections → add the integration.
3. Add the secret to this repository as `NOTION_TOKEN`
   (Settings → Secrets and variables → Actions).
4. Run the workflow once from the Actions tab.

Options: add `?theme=dark` or `?theme=light` to the page URL to force a theme.

## Reading sessions from the Seeed Sticky (CrossInk)

`crossink-plugin/notion-reading/` is a CrossInk plugin. When you leave a book,
or the reader goes to sleep, it sends that reading session (book file, start
and end time, progress) to this repository as a `repository_dispatch` event.
The **Reading session from the Sticky** workflow then:

- logs the session in the Notion database *Reading sessions* (calendar view),
- finds the book in *Reading* by file name (or adds it if it is missing),
- sets *Started* on the first session, moves *Want to read* to *Currently reading*,
- marks the book *Read* with today's *Date read* once you pass 98%.

If a session lands on the wrong book, fix the *Book* field on that session once:
later sessions of the same file follow it.

### Setup

1. Create a fine-grained GitHub token at https://github.com/settings/personal-access-tokens/new:
   only this repository, permission **Contents: Read and write**, nothing else.
   It is stored on the SD card, so keep it this narrow.
2. Copy `crossink-plugin/notion-reading/` to `/plugins/notion-reading/` on the SD card.
3. On the reader: **Settings > System > Plugins > Enabled**, and save your Wi-Fi network.
4. Open **File Transfer > Join a Network**, open the reader's address in a browser,
   go to Settings → *Notion reading sync*, paste the token, press *Test connection*, then *Save*.
