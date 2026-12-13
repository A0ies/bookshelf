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
