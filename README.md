# Protoface Docs

The Protoface docs are live here: [docs.protoface.com](https://docs.protoface.com/?utm_source=github&utm_medium=referral&utm_campaign=github_docs&utm_content=protoface-docs)

## About Protoface

Protoface is a cost-effective generative media inference platform, running frontier models for video, images, speech, music, 3D assets, and realtime avatars behind a single API key. Now with the cheapest [Seedance 2.5 API](https://docs.protoface.com/guides/generate-video), alongside [MiniMax H3](https://docs.protoface.com/guides/model-inference) and more. Read the docs (published from this repo) to find out more!

Get a **free** API key at [protoface.com](https://protoface.com/?utm_source=github&utm_medium=referral&utm_campaign=github_docs&utm_content=protoface-docs).

Want to get started quickly? Check out the [Quickstart Repo](https://github.com/protoface-ai/protoface-quickstart), which has examples you can easily clone and run in under 5 minutes.

## For Docs Developers

To run the docs locally:

```sh
npm install -g mint
mint dev
```

## API Reference

The API reference is generated from `openapi.json`.

## Supported models table

The Models page includes a generated inference model table. Refresh it from
the live catalog with an API key supplied through the environment:

```sh
node scripts/sync-supported-models.mjs
```

Set `PROTOFACE_API_KEY` before running the command. Alternatively, use an
exported `GET /v1/models` response:

```sh
node scripts/sync-supported-models.mjs --catalog models.json
node scripts/sync-supported-models.mjs --catalog models.json --check
node --test scripts/sync-supported-models.test.mjs
```

Only public, available inference models are included. The generated table
contains model names, IDs, providers, and types derived from supported inference
operations. Video with a soundtrack is listed as Video; Audio denotes standalone
audio, speech, or music operations. Text denotes subtitle or transcript output.
Add provider marks
under `images/providers/<owner>.png` as new providers join the catalog.

## Automated Localization

`master` stays **100% English-only** (no generated translated `.mdx` files are committed to `master`). `openapi.json` and the `API Reference` tab stay canonical English; non-English locales link directly to `/api-reference` without duplicating OpenAPI endpoints.

On every push to `master` (or manual `workflow_dispatch`), `.github/workflows/deploy-localized-docs.yml`:

1. Restores the SHA-256 translation cache from the orphan `translations-cache` branch.
2. Runs `node scripts/translate-docs.mjs` (default model `gpt-6-luna`, zero API calls for unchanged pages/UI labels).
3. Checkpoints valid translations back to `translations-cache` even on partial failures so OpenAI spend is never lost.
4. Assembles the full multilingual Mintlify site (`en` as default at `/` + 18 target locales + deterministically localized `snippets/{lang}/supported-models.mdx`) via `node scripts/build-mintlify-deploy.mjs`.
5. Validates the assembled site with `npx mint@latest validate` and `npx mint@latest broken-links` before pushing to the `mintlify-deploy` branch.

### One-time setup

1. Add the `OPENAI_API_KEY` repository secret in GitHub: **Settings → Secrets and variables → Actions → Repository secrets → New repository secret**.
2. Merge to `master` (or run **Actions → Deploy Localized Docs → Run workflow**) once so the workflow creates the `mintlify-deploy` branch.
3. In the Mintlify Dashboard (**Settings → Project → Git Settings**, `https://app.mintlify.com/settings/project/git-settings`), switch the deployment branch to `mintlify-deploy`.
4. Optionally enable **Auto-route by language** in **Settings → Project → Site** (`https://app.mintlify.com/settings/project/site`).

### Local localization usage

```sh
# Dry-run plan (0 API calls)
node scripts/translate-docs.mjs --dry-run

# Translate selected locales/pages into gitignored .i18n-cache/
OPENAI_API_KEY=... node scripts/translate-docs.mjs --locales=es,ja --file=quickstart.mdx,guides/models.mdx

# Verify 0 pending translations (exits 0 when up to date)
node scripts/translate-docs.mjs --locales=es,ja --file=quickstart.mdx,guides/models.mdx --check

# Run localization unit tests
node --test scripts/test-i18n.mjs
```
