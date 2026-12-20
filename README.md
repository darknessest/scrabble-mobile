# Offline Scrabble PWA

An offline-first web version of the crossword tile game: play solo, or with two players over WebRTC. It is vanilla
TypeScript built with Vite, and installs as a PWA that works with no network after the first load.

```bash
npm ci
npm run dev      # dev server; downloads the real dictionaries into .dev-assets/ once and serves them at /dev-dicts
npm run lint
npm test         # vitest run
npm run build    # tsc + vite build -> dist/ (dist/sw.js gets the generated precache list)
```

| Variable           | Used for                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------ |
| `VITE_RELAY_URL`   | Signaling relay (`relay/`). If unset, only the offline two-QR pairing is offered.          |
| `VITE_BASE_PATH`   | Base path. Defaults to `/<repo>/` on GitHub Actions and `/` elsewhere.                    |
| `VITE_DICT_BASE`   | Overrides the dictionary URL (default: the `assets` branch on raw.githubusercontent.com). |

- Architecture and module contracts: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Dictionaries: [DICTIONARIES.md](DICTIONARIES.md)
- Relay: `relay/` is a separate Cloudflare Worker package (`npm run dev` / `npm run deploy` inside it)

Pushes to `main` run `.github/workflows/deploy.yml`, which lints, tests, builds with `VITE_RELAY_URL` taken from the
repository variable `RELAY_URL`, and deploys to GitHub Pages.
