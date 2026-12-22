# Protoface Docs

The Protoface docs are live here: [docs.protoface.com](https://docs.protoface.com/?utm_source=github&utm_medium=referral&utm_campaign=github_docs&utm_content=protoface-docs)

## About Protoface

Protoface provides low-cost APIs for frontier LLMs, generative media, and realtime avatars. Power coding agents, generate video, images, audio, and 3D assets, or add a live avatar to your voice agent—all with one API key. Pay as you go, with no required subscription.

Create a key at [protoface.com](https://protoface.com/?utm_source=github&utm_medium=referral&utm_campaign=github_docs&utm_content=protoface-docs), then choose a quickstart:

- [Media Quickstart](https://docs.protoface.com/guides/model-inference): generate video, images, audio, and 3D assets.
- [LLM Quickstart](https://docs.protoface.com/guides/llm-inference): generate text, stream responses, and connect coding agents.
- [Realtime Quickstart](https://docs.protoface.com/quickstart): add a live avatar to a voice agent.

The [Quickstarts repo](https://github.com/protoface-ai/protoface-quickstart) links the SDKs, plugins, and integration examples.

## For Docs Developers

To run the docs locally:

```sh
npm install -g mint
mint dev
```

## API Reference

The media, Realtime, and account API reference is generated from `openapi.json`. The LLM API reference uses `llm-openapi.json`, which describes the separate `llm.protoface.com` host.

## Supported Models Tables

The Media Models page includes a generated inference model table. Refresh it from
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

### LLM Models

The [LLM Models page](https://docs.protoface.com/guides/llm-models) has generated
pricing, context, ZDR, output-limit, and capability tables. Refresh only those
tables from the public text-model catalog, without an API key:

```sh
curl --fail --compressed 'https://api.protoface.com/v1/models?serving_api=llm_gateway' -o llm-models.json
node scripts/sync-supported-models.mjs --llm-catalog llm-models.json
node scripts/sync-supported-models.mjs --llm-catalog llm-models.json --check
```

Pass both `--catalog models.json` and `--llm-catalog llm-models.json` to refresh
both pages in one invocation. The catalog sync workflow exports canonical public
model declarations and opens an `automation/sync-openapi` pull request with both
snippets. Merging that PR triggers the normal localized docs deployment.
Model names, IDs, prices, and token limits stay unchanged in every language;
only table headings and Yes/No labels are localized. No inference requests are
made during catalog sync.

## Automated Localization

`master` stays **100% English-only** (no generated translated `.mdx` files are committed to `master`). `openapi.json` and the `API Reference` tab stay canonical English; non-English locales link directly to `/api-reference` without duplicating OpenAPI endpoints.

On every push to `master` (or manual `workflow_dispatch`), `.github/workflows/deploy-localized-docs.yml`:

1. Restores the SHA-256 translation cache from the orphan `translations-cache` branch.
2. Runs `node scripts/translate-docs.mjs` (default model `gpt-6-luna`, zero API calls for unchanged pages/UI labels).
3. Checkpoints valid translations back to `translations-cache` even on partial failures so OpenAI spend is never lost.
4. Assembles the full multilingual Mintlify site (`en` as default at `/` + 18 target locales + deterministically localized Media and LLM model snippets) via `node scripts/build-mintlify-deploy.mjs`.
5. Validates the assembled site with `npx mint@latest validate` and `npx mint@latest broken-links` before pushing to the `mintlify-deploy` branch.

### One-Time Setup

1. Add the `OPENAI_API_KEY` repository secret in GitHub: **Settings → Secrets and variables → Actions → Repository secrets → New repository secret**.
2. Merge to `master` (or run **Actions → Deploy Localized Docs → Run workflow**) once so the workflow creates the `mintlify-deploy` branch.
3. In the Mintlify Dashboard (**Settings → Project → Git Settings**, `https://app.mintlify.com/settings/project/git-settings`), switch the deployment branch to `mintlify-deploy`.
4. Optionally enable **Auto-route by language** in **Settings → Project → Site** (`https://app.mintlify.com/settings/project/site`).

### Local Localization Usage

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
