# Contributing

Thank you for helping. Reports from real Macs are worth the most right now.

## Reporting a problem

Open an [issue](https://github.com/im3an/edgemeter/issues/new/choose) with your macOS version, your chip and what you see. Please leave out API keys, prompts and private paths; crop screenshots if needed.
Security problems: see [SECURITY.md](SECURITY.md).

## Changing the code

```sh
npm install
npm start
npm test
```

- Browser tests need [Playwright](https://playwright.dev) with Chromium, the tests of the whole app also a display (Xvfb on Linux). Without them they are skipped, and the output says so.
- `npm run preview` builds the interface as one web page with sample data. It is the quickest way to work on it.
- [docs/architecture.md](docs/architecture.md) explains the folders and the rules the code keeps. Permission requests and other programs' settings deserve extra care.
- No new runtime dependencies, please. Plain JavaScript, two spaces, comments that say why.
- Test data must be made up. Never commit your own logs.

One topic per pull request, with a test if behaviour changes.

## Making a release

1. Set the version in `package.json` and `package-lock.json`, and describe it in `CHANGELOG.md`.
2. On GitHub, open **Actions > Release** and press **Run workflow**. It tests, builds both Mac versions, starts one of them and publishes them. A version with `-beta` becomes a pre-release.
3. Every installed EdgeMeter finds the new version within a day and offers it. Before it is published, the workflow lets an older version update itself to it on a real Mac.
4. The website takes its download links from the version in `package.json` and updates itself with the next push. The number of downloads and the newest files come from GitHub while somebody looks at the page.

`node scripts/walls.mjs` takes the still pictures of the wallpaper, `node scripts/screenshots.mjs` and `node scripts/tour.mjs` the ones in `docs/images`.
