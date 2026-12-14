# Apple Stores Data

An unofficial catalog of Apple retail stores worldwide. The public
[JSON feed](https://eugene-lysy.github.io/apple-stores-data/stores.json) includes
locations, opening dates, regular weekly hours and links to store photos.
Hours may differ on holidays. Check the linked Apple page before visiting.

## Sources

The initial snapshot uses [Apple Retail](https://www.apple.com/retail/storelist/),
opening dates from [Apple Wiki contributors](https://apple.fandom.com/wiki/List_of_Apple_Stores_by_opening_date)
and corrections from [Apple Newsroom](https://www.apple.com/newsroom/topics/store-news/).
Daily discovery compares the latest [All The Places](https://github.com/alltheplaces/alltheplaces)
Apple feed. Photo URLs point to Apple; this repository does not host the images.

## Reviewing changes

The discovery workflow runs daily at 07:23 UTC and can also be started manually.
It proposes new stores, photos and weekly hours in a pull request and leaves an
existing review branch untouched. See the run summary for missing IDs or conflicts.
Names and addresses of existing stores are preserved to avoid replacing English labels.

- Verify new locations against Apple. Fill in the actual opening date, English
  address and store name. Do not use the discovery date as the opening date.
- Keep historical IDs. Set `closedDate` only after confirming a permanent closure.
- Use YYYY-MM-DD for dates. The root `revision` must increase whenever records
  change. Discovery increments it automatically. Corrections also need a new revision.
- Run the checks below before merging. The Pages workflow validates changes on
  main before deploying just the JSON file. No app release is needed.

## Local commands

Use Node.js 22. No package installation is needed.

```sh
node --test tests/catalog.test.mjs
node scripts/catalog.mjs check
node scripts/catalog.mjs preview
node scripts/catalog.mjs publish
```

`preview` reads the feed without modifying the catalog. `discover` writes proposed
changes to `stores.json`. Both accept an optional local GeoJSON path.
`publish` writes `site/stores.json` locally; only GitHub Actions deploys it.
