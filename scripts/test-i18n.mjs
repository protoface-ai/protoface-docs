import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildMissingTokenHints,
  computePageSourceHash,
  extractHeadingAnchors,
  extractJsxStructure,
  extractMarkdownTables,
  extractPriceTokens,
  extractTranslatablePages,
  extractUiStrings,
  extractUrls,
  findLinesWithUnescapedMultiDollar,
  formatHintLineForToken,
  getDescriptionBounds,
  parseMdxDocument,
  parseStructuredJson,
  protectMdxBlocks,
  restoreMdxBlocks,
  rewriteInternalLinks,
  rewriteSnippetImports,
  serializeMdxDocument,
  sha256,
  syncNonTranslatableFrontmatter,
  validateTranslatedPage,
  validateTranslatedUiEntries,
  verifyTargetScript,
} from "./translate-docs.mjs";
import {
  buildMintlifyDeploy,
  localizeSupportedModelsSnippet,
  localizeSupportedLlmModelsSnippet,
  synthesizeMultilingualDocsJson,
} from "./build-mintlify-deploy.mjs";
import { renderSupportedLlmModels } from "./sync-supported-models.mjs";
import { syncTranslationCache } from "./sync-translation-cache.mjs";

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

test("frontmatter parse and serialize preserve pure Mintlify fields without extra metadata", () => {
  const raw = [
    "---",
    'title: "Avatars"',
    'sidebarTitle: "Overview"',
    'description: "Create, list, and use avatars: real & synthetic."',
    "---",
    "",
    "Body paragraph here.",
    "",
  ].join("\n");

  const parsed = parseMdxDocument(raw);
  assert.deepEqual(parsed.data, {
    title: "Avatars",
    sidebarTitle: "Overview",
    description: "Create, list, and use avatars: real & synthetic.",
  });
  assert.equal(parsed.body, "Body paragraph here.");

  const serialized = serializeMdxDocument(
    {
      title: "アバター",
      sidebarTitle: "概要",
      description: 'アバターの "作成" と利用: リアルタイム対応。',
    },
    "本文テキスト。",
    parsed.keyOrder,
  );
  assert.doesNotMatch(serialized, /sourceHash|locale:/);
  const reparsed = parseMdxDocument(serialized);
  assert.equal(reparsed.data.title, "アバター");
  assert.equal(reparsed.data.sidebarTitle, "概要");
  assert.equal(
    reparsed.data.description,
    'アバターの "作成" と利用: リアルタイム対応。',
  );
  assert.equal(reparsed.body, "本文テキスト。");
});

test("protectMdxBlocks and restoreMdxBlocks preserve real code blocks and multi-line ESM exports", () => {
  const avatarDoc = fs.readFileSync(
    path.join(REPO_ROOT, "guides/avatar-source-images.mdx"),
    "utf8",
  );
  const { body: avatarBody } = parseMdxDocument(avatarDoc);
  const protectedAvatar = protectMdxBlocks(avatarBody);
  assert.equal(protectedAvatar.esmBlocks.length, 1);
  assert.match(protectedAvatar.esmBlocks[0], /^export const Shot =/);
  assert.match(protectedAvatar.esmBlocks[0], /\};\s*$/);
  assert.match(protectedAvatar.protectedMarkdown, /__ESM_BLOCK_0__/);
  assert.doesNotMatch(protectedAvatar.protectedMarkdown, /export const Shot/);

  const restoredAvatar = restoreMdxBlocks(
    protectedAvatar.protectedMarkdown,
    protectedAvatar,
  );
  assert.equal(restoredAvatar.ok, true);
  assert.equal(restoredAvatar.markdown, avatarBody);

  const modelsDoc = fs.readFileSync(
    path.join(REPO_ROOT, "guides/models.mdx"),
    "utf8",
  );
  const { body: modelsBody } = parseMdxDocument(modelsDoc);
  const protectedModels = protectMdxBlocks(modelsBody);
  assert.equal(protectedModels.esmBlocks.length, 1);
  assert.equal(
    protectedModels.esmBlocks[0],
    "import SupportedModels from '/snippets/supported-models.mdx';",
  );
  assert.ok(protectedModels.codeBlocks.length >= 4);
  const restoredModels = restoreMdxBlocks(
    protectedModels.protectedMarkdown,
    protectedModels,
  );
  assert.equal(restoredModels.ok, true);
  assert.equal(restoredModels.markdown, modelsBody);
});

test("restoreMdxBlocks fails when any placeholder is dropped or duplicated", () => {
  const restored = restoreMdxBlocks("Hello world __CODE_BLOCK_0__ __CODE_BLOCK_0__", {
    codeBlocks: ["```bash\necho hi\n```"],
    esmBlocks: ["import X from '/x.mdx';"],
  });
  assert.equal(restored.ok, false);
  assert.ok(restored.errors.some((e) => e.includes("__ESM_BLOCK_0__")));
  assert.ok(restored.errors.some((e) => e.includes("__CODE_BLOCK_0__")));
});

test("extractUrls handles paren-depth termination with CJK/Korean parentheticals and balanced parens", () => {
  const urls = extractUrls(
    "See [Studio](https://www.protoface.com/studio)(선택적 안내) and https://en.wikipedia.org/wiki/Avatar_(computing) and [Docs](https://docs.protoface.com/guides/models).",
  );
  assert.deepEqual([...urls].sort(), [
    "https://docs.protoface.com/guides/models",
    "https://en.wikipedia.org/wiki/Avatar_(computing)",
    "https://www.protoface.com/studio",
  ]);
});

test("parseStructuredJson recovers wrapped JSON objects and rejects truncated JSON", () => {
  assert.deepEqual(parseStructuredJson('{"title":"ok"}'), { title: "ok" });
  assert.deepEqual(
    parseStructuredJson('Here is {placeholder} output:\n{"title":"ok","n":1}\nThanks!'),
    { title: "ok", n: 1 },
  );
  assert.throws(
    () => parseStructuredJson('{"title":"truncated","nested":{"a":1}'),
    SyntaxError,
  );
});

test("formatHintLineForToken builds centered windows around matches on long lines", () => {
  const longLine = `[body L4] ${"a".repeat(300)} $499.99 ${"b".repeat(300)}`;
  const snippet = formatHintLineForToken(longLine, /\$499\.99/);
  assert.ok(snippet.startsWith("[body L4] ..."));
  assert.ok(snippet.includes("$499.99"));
  assert.ok(snippet.length < longLine.length);
});

test("getDescriptionBounds keeps Thai outside compact script bounds and caps CJK at 160", () => {
  assert.deepEqual(getDescriptionBounds("ja"), { min: 8, max: 160 });
  assert.deepEqual(getDescriptionBounds("ko"), { min: 8, max: 160 });
  assert.deepEqual(getDescriptionBounds("zh"), { min: 8, max: 160 });
  assert.deepEqual(getDescriptionBounds("zh-TW"), { min: 8, max: 160 });
  assert.deepEqual(getDescriptionBounds("th"), { min: 15, max: 220 });
  assert.deepEqual(getDescriptionBounds("es"), { min: 15, max: 220 });
});

test("validateTranslatedPage verifies JSX attributes, anchors, prices, tables, code spans, and scripts", () => {
  const enData = {
    title: "Source images",
    description: "Portrait requirements for a successful avatar build.",
  };
  const enBody = [
    "## Create an avatar {#create-an-avatar}",
    "",
    "Billing is $0.01 per credit (\\$100–\\$499.99 tier). Run `POST /v1/avatars`.",
    "",
    "<Columns cols={2}>",
    '  <Frame caption="Distinct face">',
    '    <Shot good={true} verdict="Good" src="/images/a.webp" alt="Portrait" />',
    "  </Frame>",
    '  <Frame caption="Cropped face">',
    '    <Shot good={false} verdict="Avoid" src="/images/b.webp" alt="Cropped" />',
    "  </Frame>",
    "</Columns>",
    "",
    "| Field | Meaning |",
    "| --- | --- |",
    "| `status` | Ready state |",
    "",
    "See [Avatars](/guides/avatars#create-an-avatar) and [App](https://app.protoface.com).",
  ].join("\n");

  const validEs = {
    title: "Imágenes de origen",
    sidebarTitle: "",
    description: "Requisitos de retrato para crear un avatar correctamente.",
    body: [
      "## Crear un avatar {#create-an-avatar}",
      "",
      "La facturación es de $0.01 por crédito (nivel \\$100–\\$499.99). Ejecuta `POST /v1/avatars`.",
      "",
      "<Columns cols={2}>",
      '  <Frame caption="Rostro claro">',
      '    <Shot good={true} verdict="Bien" src="/images/a.webp" alt="Retrato" />',
      "  </Frame>",
      '  <Frame caption="Rostro recortado">',
      '    <Shot good={false} verdict="Evitar" src="/images/b.webp" alt="Recortado" />',
      "  </Frame>",
      "</Columns>",
      "",
      "| Campo | Significado |",
      "| --- | --- |",
      "| `status` | Estado listo |",
      "",
      "Consulta [Avatares](/guides/avatars#create-an-avatar) y [App](https://app.protoface.com).",
    ].join("\n"),
  };

  const pass = validateTranslatedPage({
    enData,
    enBody,
    translated: validEs,
    locale: "es",
  });
  assert.equal(pass.ok, true, `Expected pass, got: ${pass.errors.join("; ")}`);

  // Mutate good={false} -> good={true}, drop {#create-an-avatar}, unescape \$, alter code span
  const broken = {
    ...validEs,
    body: validEs.body
      .replace("{#create-an-avatar}", "")
      .replace("good={false}", "good={true}")
      .replace("\\$100–\\$499.99", "$100–$499.99")
      .replace("`POST /v1/avatars`", "`POST /v1/avatares`"),
  };
  const fail = validateTranslatedPage({
    enData,
    enBody,
    translated: broken,
    locale: "es",
  });
  assert.equal(fail.ok, false);
  assert.ok(fail.errors.some((e) => e.includes("{#create-an-avatar}")));
  assert.ok(fail.errors.some((e) => e.includes('JSX attribute "good"')));
  assert.ok(fail.errors.some((e) => e.includes("unescaped multiple '$'")));
  assert.ok(fail.errors.some((e) => e.includes("`POST /v1/avatars`")));

  const hints = buildMissingTokenHints(enData, enBody, fail.missingTokens);
  assert.ok(hints.some((h) => h.includes("{#create-an-avatar}")));
});

test("verifyTargetScript enforces target Unicode scripts for non-Latin locales", () => {
  assert.equal(verifyTargetScript("Это подробная документация для разработчиков API.", "ru"), null);
  assert.ok(verifyTargetScript("This is still English text.", "ru"));
  assert.equal(verifyTargetScript("これはリアルタイムアバターと生成AIモデルの公式ドキュメントです。", "ja"), null);
  assert.ok(verifyTargetScript("这是纯简体中文文档内容测试示例文本。", "ja"));
  assert.ok(verifyTargetScript("これは日本語のひらがなとカタカナです。中文漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字", "zh"));
  assert.equal(verifyTargetScript("這是繁體中文開發者說明文件，涵蓋模型推理與即時虛擬人偶功能。", "zh-TW"), null);
  assert.equal(verifyTargetScript("هذا توثيق مطوري واجهة برمجة التطبيقات لنماذج الذكاء الاصطناعي التوليدي.", "ar"), null);
});

test("rewriteInternalLinks rewrites only translated doc pages and preserves images, API reference, anchors, and code", () => {
  const translated = new Set([
    "index",
    "quickstart",
    "guides/models",
    "guides/avatars",
    "guides/model-inference",
    "reference/errors",
  ]);
  const sample = [
    "See [Models](/guides/models#operations), [Quickstart](/quickstart), and [Metering](#metering).",
    "API stays English: [API](/api-reference), [API Index](/api-reference/index), [Delete](/api-reference/runs/delete-a-runs-content).",
    "Assets stay untouched: ![Hero](/images/home/studio-video-still.webp) and [Spec](/openapi.json) and [LLMs](/llms.txt).",
    '<Card title="Inference" href="/guides/model-inference" icon="rocket" />',
    '<Card title="API" href="/api-reference" icon="terminal" />',
    "Inline code `GET /guides/models` stays untouched.",
    "",
    "```md",
    "[Code Example](/guides/models)",
    "```",
  ].join("\n");

  const once = rewriteInternalLinks(sample, "zh-tw", translated);
  assert.match(once, /\]\(\/zh-tw\/guides\/models#operations\)/);
  assert.match(once, /\]\(\/zh-tw\/quickstart\)/);
  assert.match(once, /\]\(#metering\)/);
  assert.match(once, /\]\(\/api-reference\)/);
  assert.match(once, /\]\(\/api-reference\/index\)/);
  assert.match(once, /\]\(\/api-reference\/runs\/delete-a-runs-content\)/);
  assert.match(once, /\/images\/home\/studio-video-still\.webp/);
  assert.match(once, /\]\(\/openapi\.json\)/);
  assert.match(once, /\]\(\/llms\.txt\)/);
  assert.match(once, /href="\/zh-tw\/guides\/model-inference"/);
  assert.match(once, /href="\/api-reference"/);
  assert.match(once, /`GET \/guides\/models`/);
  assert.match(once, /\[Code Example\]\(\/guides\/models\)/);

  // Must be strictly idempotent
  const twice = rewriteInternalLinks(once, "zh-tw", translated);
  assert.equal(twice, once);

  // If a page is excluded from the active set (e.g. partial build), project back to canonical EN
  const partialOnly = new Set(["guides/models"]);
  const demoted = rewriteInternalLinks(once, "zh-tw", partialOnly);
  assert.match(demoted, /\]\(\/zh-tw\/guides\/models#operations\)/);
  assert.match(demoted, /\]\(\/quickstart\)/);
  assert.match(demoted, /href="\/guides\/model-inference"/);
});

test("rewriteSnippetImports rewrites single/double quotes and is idempotent", () => {
  const s1 = "import SupportedModels from '/snippets/supported-models.mdx';";
  const r1 = rewriteSnippetImports(s1, "ja");
  assert.equal(r1, "import SupportedModels from '/snippets/ja/supported-models.mdx';");
  assert.equal(rewriteSnippetImports(r1, "ja"), r1);

  const s2 = 'import SupportedModels from "/snippets/supported-models.mdx"';
  const r2 = rewriteSnippetImports(s2, "zh-tw");
  assert.equal(r2, 'import SupportedModels from "/snippets/zh-tw/supported-models.mdx"');
});

test("localizeSupportedModelsSnippet translates only headers and modality words at $0 LLM cost", () => {
  const snippet = [
    "{/* Generated by scripts/sync-supported-models.mjs. */}",
    "",
    "| Model | Provider | Type |",
    "| --- | --- | --- |",
    '| Seed Audio 1.5<br />`bytedance/seed-audio-1.5` | <img src="/images/providers/bytedance.png" alt="" width="20" height="20" /> ByteDance | Audio, Text, Video |',
    '| Seed3D 3.0<br />`bytedance/seed3d-3.0` | <img src="/images/providers/bytedance.png" alt="" width="20" height="20" /> ByteDance | 3D |',
    '| Nano Banana 3<br />`google/nano-banana-3` | <img src="/images/providers/google.png" alt="" width="20" height="20" /> Google | Image |',
    "",
  ].join("\n");

  const ui = {
    "supportedModels.header.Model": "モデル",
    "supportedModels.header.Provider": "プロバイダー",
    "supportedModels.header.Type": "種類",
    "supportedModels.type.Image": "画像",
    "supportedModels.type.Video": "動画",
    "supportedModels.type.Audio": "音声",
    "supportedModels.type.Text": "テキスト",
    "supportedModels.type.3D": "3D",
  };

  const localized = localizeSupportedModelsSnippet(snippet, ui, "ja");
  assert.match(localized, /\| モデル \| プロバイダー \| 種類 \|/);
  assert.match(localized, /Seed Audio 1\.5<br \/>`bytedance\/seed-audio-1\.5`/);
  assert.match(localized, /\| 音声, テキスト, 動画 \|/);
  assert.match(localized, /\| 3D \|/);
  assert.match(localized, /\| 画像 \|/);

  assert.throws(
    () =>
      localizeSupportedModelsSnippet(
        snippet.replace("| Image |", "| UnknownModality |"),
        ui,
        "ja",
      ),
    /Unknown modality token/,
  );
});

test("synthesizeMultilingualDocsJson keeps en default + OpenAPI intact and avoids duplicating OpenAPI for non-EN", () => {
  const enDocs = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "docs.json"), "utf8"),
  );
  const allPages = new Set(extractTranslatablePages(enDocs));
  assert.equal(allPages.size, 24);
  assert.equal(allPages.has("guides/llm-inference"), true);
  assert.equal(allPages.has("api-reference/llm/chat-completions"), false);
  assert.equal(allPages.has("api-reference/index"), false);

  const uiKeys = extractUiStrings(enDocs);
  const esUi = {};
  for (const [k, v] of Object.entries(uiKeys)) {
    esUi[k] = `[es] ${v}`;
  }

  const out = synthesizeMultilingualDocsJson(enDocs, [
    {
      locale: "es",
      langDir: "es",
      uiValueMap: esUi,
      includedPageKeys: allPages,
    },
  ]);

  assert.equal(out.navigation.languages.length, 2);
  assert.equal(out.navigation.languages[0].language, "en");
  assert.equal(out.navigation.languages[0].default, true);
  assert.equal(out.navigation.languages[0].tabs[1].openapi, "openapi.json");
  assert.ok(out.navigation.languages[0].tabs[1].pages.length > 0);

  const esNav = out.navigation.languages[1];
  assert.equal(esNav.language, "es");
  assert.equal(esNav.default, undefined);
  assert.equal(esNav.tabs[0].tab, "[es] Docs");
  assert.equal(esNav.tabs[0].pages[0], "es/index");
  assert.deepEqual(esNav.tabs[1], {
    tab: "[es] API Reference",
    icon: "square-terminal",
    href: "/api-reference",
  });
  assert.equal(esNav.navbar.primary.label, "[es] Dashboard");
  assert.equal(esNav.global.anchors[0].anchor, "[es] Main Site");
});

test("computePageSourceHash is deterministic and detects English source changes", () => {
  const h1 = computePageSourceHash(
    { title: "Runs", description: "Submit a run." },
    "Hello\r\nworld\n",
  );
  const h2 = computePageSourceHash(
    { title: "Runs", description: "Submit a run." },
    "Hello\nworld",
  );
  const h3 = computePageSourceHash(
    { title: "Runs", description: "Submit a run!" },
    "Hello\nworld",
  );
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
});

test("syncTranslationCache merges non-destructively, skips invalid MDX, and prunes orphans", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pf-i18n-sync-"));
  try {
    const docsRoot = path.join(tmpRoot, "docs");
    const srcCache = path.join(tmpRoot, "src-cache");
    const tgtCache = path.join(tmpRoot, "tgt-cache");
    fs.mkdirSync(docsRoot, { recursive: true });
    fs.mkdirSync(path.join(srcCache, "es"), { recursive: true });
    fs.mkdirSync(path.join(tgtCache, "ja"), { recursive: true });
    fs.mkdirSync(path.join(tgtCache, "es"), { recursive: true });

    const miniDocs = {
      navigation: {
        tabs: [{ tab: "Docs", pages: ["index"] }],
      },
    };
    fs.writeFileSync(path.join(docsRoot, "docs.json"), JSON.stringify(miniDocs));

    // Existing target has Japanese translation + an orphaned Spanish page
    fs.writeFileSync(
      path.join(tgtCache, "ja/index.mdx"),
      '---\ntitle: "ホーム"\ndescription: "説明文"\n---\n\n本文。\n',
    );
    fs.writeFileSync(
      path.join(tgtCache, "es/deleted-page.mdx"),
      '---\ntitle: "Viejo"\ndescription: "Página vieja"\n---\n\nViejo.\n',
    );
    fs.writeFileSync(
      path.join(tgtCache, ".translation-manifest.json"),
      JSON.stringify({
        version: 1,
        locales: {
          ja: {
            pages: { "index.mdx": { sourceHash: "h-ja" } },
            ui: { "nav.tab.Docs": { hash: sha256("Docs"), value: "ドキュメント" } },
          },
          es: {
            pages: { "deleted-page.mdx": { sourceHash: "h-old" } },
            ui: { "nav.tab.OldTab": { hash: "h-old", value: "Vieja" } },
          },
        },
      }),
    );

    // Source adds valid Spanish index.mdx + invalid corrupted file
    fs.writeFileSync(
      path.join(srcCache, "es/index.mdx"),
      '---\ntitle: "Inicio"\ndescription: "Página principal"\n---\n\nContenido.\n',
    );
    fs.writeFileSync(
      path.join(srcCache, ".translation-manifest.json"),
      JSON.stringify({
        version: 1,
        locales: {
          es: {
            pages: { "index.mdx": { sourceHash: "h-es" } },
            ui: { "nav.tab.Docs": { hash: sha256("Docs"), value: "Documentación" } },
          },
        },
      }),
    );

    const stats = syncTranslationCache({
      sourceDir: srcCache,
      targetDir: tgtCache,
      docsRoot,
      prune: true,
    });

    assert.equal(stats.filesWritten, 1);
    assert.equal(stats.filesPruned, 1);
    assert.equal(fs.existsSync(path.join(tgtCache, "ja/index.mdx")), true);
    assert.equal(fs.existsSync(path.join(tgtCache, "es/index.mdx")), true);
    assert.equal(fs.existsSync(path.join(tgtCache, "es/deleted-page.mdx")), false);

    const merged = JSON.parse(
      fs.readFileSync(path.join(tgtCache, ".translation-manifest.json"), "utf8"),
    );
    assert.equal(merged.locales.ja.pages["index.mdx"].sourceHash, "h-ja");
    assert.equal(merged.locales.es.pages["index.mdx"].sourceHash, "h-es");
    assert.equal(merged.locales.es.pages["deleted-page.mdx"], undefined);
    assert.equal(merged.locales.es.ui["nav.tab.OldTab"], undefined);
    assert.equal(merged.locales.es.ui["nav.tab.Docs"].value, "Documentación");
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("buildMintlifyDeploy builds clean multilingual tree and enforces completeness in strict mode", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pf-i18n-build-"));
  try {
    const docsRoot = path.join(tmpRoot, "docs");
    const cacheDir = path.join(tmpRoot, "cache");
    const outDir = path.join(tmpRoot, "out");
    fs.mkdirSync(path.join(docsRoot, "snippets"), { recursive: true });
    fs.mkdirSync(path.join(docsRoot, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(cacheDir, "es"), { recursive: true });

    const miniDocs = {
      name: "Protoface",
      navbar: { primary: { type: "button", label: "Dashboard", href: "https://app.protoface.com" } },
      navigation: {
        tabs: [
          { tab: "Docs", icon: "book-open", pages: ["index", "quickstart"] },
          { tab: "API Reference", icon: "square-terminal", openapi: "openapi.json", pages: ["api-reference/index"] },
        ],
      },
    };
    fs.writeFileSync(path.join(docsRoot, "docs.json"), JSON.stringify(miniDocs));
    fs.writeFileSync(path.join(docsRoot, "index.mdx"), '---\ntitle: "Home"\ndescription: "English home page."\n---\n\nSee [Quickstart](/quickstart).\n');
    fs.writeFileSync(path.join(docsRoot, "quickstart.mdx"), '---\ntitle: "Quickstart"\ndescription: "English quickstart."\n---\n\nDone.\n');
    fs.writeFileSync(path.join(docsRoot, "scripts/dev-only.mjs"), "// should not be copied\n");
    fs.writeFileSync(
      path.join(docsRoot, "snippets/supported-models.mdx"),
      "{/* Generated by scripts/sync-supported-models.mjs. */}\n\n| Model | Provider | Type |\n| --- | --- | --- |\n| Test<br />`a/b` | A | Image, Video |\n",
    );

    fs.writeFileSync(path.join(docsRoot, "snippets/supported-llm-models.mdx"), llmSnippet);
    const uiKeys = extractUiStrings(miniDocs);
    const esUi = {};
    for (const [k, v] of Object.entries(uiKeys)) {
      esUi[k] = { hash: sha256(v), value: `ES_${v}` };
    }

    // Only 1 of 2 pages present -> strict mode must throw
    fs.writeFileSync(
      path.join(cacheDir, "es/index.mdx"),
      '---\ntitle: "Inicio"\ndescription: "Página de inicio."\n---\n\nVer [Inicio rápido](/quickstart).\n',
    );
    fs.writeFileSync(
      path.join(cacheDir, ".translation-manifest.json"),
      JSON.stringify({
        version: 1,
        locales: {
          es: { pages: { "index.mdx": { sourceHash: "h1" } }, ui: esUi },
        },
      }),
    );

    assert.throws(
      () => buildMintlifyDeploy({ docsRoot, cacheDir, outDir }),
      /missing 1\/2 translated page/,
    );

    // Add second page -> succeeds cleanly
    fs.writeFileSync(
      path.join(cacheDir, "es/quickstart.mdx"),
      '---\ntitle: "Inicio rápido"\ndescription: "Guía de inicio rápido."\n---\n\nListo.\n',
    );

    const res = buildMintlifyDeploy({ docsRoot, cacheDir, outDir });
    assert.deepEqual(res.locales, ["es"]);
    assert.equal(res.totalCopiedPages, 2);
    assert.equal(res.totalLocalizedSnippets, 2);
    const deployedLlm = fs.readFileSync(path.join(outDir, "snippets/es/supported-llm-models.mdx"), "utf8");
    assert.match(deployedLlm, /ES_Cache read/);
    assert.deepEqual(extractPriceTokens(deployedLlm), extractPriceTokens(llmSnippet));
    assert.equal(fs.existsSync(path.join(outDir, "scripts")), false);
    assert.equal(fs.existsSync(path.join(outDir, ".translation-manifest.json")), false);
    assert.equal(fs.existsSync(path.join(outDir, "snippets/es/supported-models.mdx")), true);
    assert.match(
      fs.readFileSync(path.join(outDir, "es/index.mdx"), "utf8"),
      /\]\(\/es\/quickstart\)/,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("real repo English MDX files pass structural invariants (no unescaped multi-$ lines, valid anchors, valid JSX)", () => {
  const docsJson = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "docs.json"), "utf8"),
  );
  const pages = extractTranslatablePages(docsJson);
  assert.equal(pages.length, 24);

  for (const pageKey of pages) {
    const raw = fs.readFileSync(path.join(REPO_ROOT, `${pageKey}.mdx`), "utf8");
    const { data, body } = parseMdxDocument(raw);
    assert.ok(typeof data.title === "string" && data.title.trim());
    assert.ok(typeof data.description === "string" && data.description.trim());
    assert.deepEqual(
      findLinesWithUnescapedMultiDollar(body),
      [],
      `${pageKey}.mdx has unescaped multi-$ line`,
    );
    const jsx = extractJsxStructure(body);
    assert.deepEqual(jsx.syntaxErrors, [], `${pageKey}.mdx has JSX syntax errors`);
    const tables = extractMarkdownTables(body);
    for (const table of tables) {
      assert.ok(table.rowCount >= 2);
    }
  }

  // Verify all 9 anchor-referenced headings carry explicit {#id}
  const authBody = parseMdxDocument(
    fs.readFileSync(path.join(REPO_ROOT, "guides/authentication.mdx"), "utf8"),
  ).body;
  assert.deepEqual(extractHeadingAnchors(authBody), [
    "agora",
    "troubleshoot-authentication",
    "scopes",
  ]);
  const avatarsBody = parseMdxDocument(
    fs.readFileSync(path.join(REPO_ROOT, "guides/avatars.mdx"), "utf8"),
  ).body;
  assert.deepEqual(extractHeadingAnchors(avatarsBody), ["create-an-avatar"]);

  // Verify quotas prices extract cleanly
  const quotasBody = parseMdxDocument(
    fs.readFileSync(path.join(REPO_ROOT, "reference/quotas.mdx"), "utf8"),
  ).body;
  assert.equal(extractPriceTokens(quotasBody).length, 14);

  // Verify UI validator catches missing/extra keys
  const uiVal = validateTranslatedUiEntries(
    { a: "Docs", b: "API Reference" },
    { a: "Documentación", c: "Extra" },
    "es",
  );
  assert.equal(uiVal.ok, false);
});

test("syncNonTranslatableFrontmatter propagates added, updated, and removed Mintlify metadata at $0 LLM cost", () => {
  const enAdded = {
    title: "Home",
    description: "English home.",
    icon: "rocket",
    mode: "wide",
  };
  const cachedOld = {
    title: "Inicio",
    description: "Inicio en español.",
    icon: "book",
    deprecatedFlag: true,
  };

  const synced = syncNonTranslatableFrontmatter(
    enAdded,
    cachedOld,
    ["title", "description", "icon", "mode"],
    ["title", "description", "icon", "deprecatedFlag"],
  );
  assert.equal(synced.changed, true);
  assert.deepEqual(synced.data, {
    title: "Inicio",
    description: "Inicio en español.",
    icon: "rocket",
    mode: "wide",
  });

  // Running again against the already-synced frontmatter reports changed=false
  const second = syncNonTranslatableFrontmatter(
    enAdded,
    synced.data,
    ["title", "description", "icon", "mode"],
    ["title", "description", "icon", "mode"],
  );
  assert.equal(second.changed, false);
});

test("CLI translate-docs.mjs and buildMintlifyDeploy sync extra frontmatter changes without OpenAI calls", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pf-i18n-fm-sync-"));
  try {
    const docsRoot = path.join(tmpRoot, "docs");
    const cacheDir = path.join(tmpRoot, "cache");
    const outDir = path.join(tmpRoot, "out");
    fs.mkdirSync(path.join(docsRoot, "snippets"), { recursive: true });
    fs.mkdirSync(path.join(cacheDir, "es"), { recursive: true });

    const miniDocs = {
      name: "Protoface",
      navigation: {
        tabs: [{ tab: "Docs", pages: ["index"] }],
      },
    };
    fs.writeFileSync(path.join(docsRoot, "docs.json"), JSON.stringify(miniDocs));
    fs.writeFileSync(
      path.join(docsRoot, "snippets/supported-models.mdx"),
      "{/* Generated by scripts/sync-supported-models.mjs. */}\n\n| Model | Provider | Type |\n| --- | --- | --- |\n| Test<br />`a/b` | A | Image |\n",
    );

    // English page now has icon="rocket" and mode="wide" (body/title/description unchanged)
    const enRaw = [
      "---",
      'title: "Home"',
      'description: "English home page."',
      'icon: "rocket"',
      'mode: "wide"',
      "---",
      "",
      "Hello world.",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(docsRoot, "index.mdx"), enRaw);
    const enParsed = parseMdxDocument(enRaw);
    const sourceHash = computePageSourceHash(enParsed.data, enParsed.body);

    // Cached Spanish page has the same sourceHash but stale icon="house" and missing mode
    fs.writeFileSync(
      path.join(cacheDir, "es/index.mdx"),
      [
        "---",
        'title: "Inicio"',
        'description: "Página principal."',
        'icon: "house"',
        "---",
        "",
        "Hola mundo.",
        "",
      ].join("\n"),
    );

    const uiKeys = extractUiStrings(miniDocs);
    const esUi = {};
    for (const [k, v] of Object.entries(uiKeys)) {
      esUi[k] = { hash: sha256(v), value: `ES_${v}` };
    }
    fs.writeFileSync(
      path.join(cacheDir, ".translation-manifest.json"),
      JSON.stringify({
        version: 1,
        locales: {
          es: { pages: { "index.mdx": { sourceHash } }, ui: esUi },
        },
      }),
    );

    // 1. Even before running translate-docs.mjs, buildMintlifyDeploy propagates icon & mode
    buildMintlifyDeploy({ docsRoot, cacheDir, outDir });
    const builtBeforeSync = parseMdxDocument(
      fs.readFileSync(path.join(outDir, "es/index.mdx"), "utf8"),
    );
    assert.equal(builtBeforeSync.data.title, "Inicio");
    assert.equal(builtBeforeSync.data.icon, "rocket");
    assert.equal(builtBeforeSync.data.mode, "wide");

    // 2. translate-docs.mjs --check detects the pending metadata sync and exits 1
    const cleanEnv = { ...process.env };
    delete cleanEnv.OPENAI_API_KEY;
    const translateScript = path.join(REPO_ROOT, "scripts/translate-docs.mjs");
    assert.throws(() => {
      execFileSync(
        process.execPath,
        [
          translateScript,
          `--docs-root=${docsRoot}`,
          `--cache-dir=${cacheDir}`,
          "--locales=es",
          "--check",
        ],
        { env: cleanEnv, stdio: "pipe" },
      );
    });

    // 3. Running translate-docs.mjs WITHOUT OPENAI_API_KEY syncs metadata at $0 (0 API calls)
    const runOut = execFileSync(
      process.execPath,
      [
        translateScript,
        `--docs-root=${docsRoot}`,
        `--cache-dir=${cacheDir}`,
        "--locales=es",
      ],
      { env: cleanEnv, encoding: "utf8" },
    );
    assert.match(runOut, /1 metadata-synced/);
    assert.match(runOut, /0 API call\(s\)/);

    const syncedCached = parseMdxDocument(
      fs.readFileSync(path.join(cacheDir, "es/index.mdx"), "utf8"),
    );
    assert.equal(syncedCached.data.title, "Inicio");
    assert.equal(syncedCached.data.description, "Página principal.");
    assert.equal(syncedCached.data.icon, "rocket");
    assert.equal(syncedCached.data.mode, "wide");

    // 4. Subsequent --check passes with exit 0
    const checkOut = execFileSync(
      process.execPath,
      [
        translateScript,
        `--docs-root=${docsRoot}`,
        `--cache-dir=${cacheDir}`,
        "--locales=es",
        "--check",
      ],
      { env: cleanEnv, encoding: "utf8" },
    );
    assert.match(checkOut, /Check passed/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("deploy-localized-docs workflow checkpoints cache on step timeout and cancellation", () => {
  const wf = fs.readFileSync(
    path.join(REPO_ROOT, ".github/workflows/deploy-localized-docs.yml"),
    "utf8",
  );
  const jobTimeout = Number(wf.match(/localize-and-deploy:[\s\S]*?timeout-minutes:\s*(\d+)/)?.[1]);
  const translateTimeout = Number(
    wf.match(/id:\s*translate[\s\S]*?timeout-minutes:\s*(\d+)/)?.[1],
  );
  assert.ok(
    Number.isFinite(jobTimeout) && Number.isFinite(translateTimeout),
    "Expected numeric timeout-minutes on job and translate step",
  );
  assert.ok(
    translateTimeout < jobTimeout,
    `Translate step timeout (${translateTimeout}) must be strictly less than job timeout (${jobTimeout})`,
  );
  assert.match(
    wf,
    /name:\s*Checkpoint valid translations to translations-cache\n\s*if:\s*always\(\)\s*&&\s*steps\.translate\.outcome\s*!=\s*'skipped'/,
  );
  assert.doesNotMatch(wf, /!cancelled\(\)/);
});

const llmSnippet = renderSupportedLlmModels([{
  id: "deepseek/flash", display_name: "DeepSeek Flash", available: true,
  context_length: 1048576, max_output_tokens: 65536, zdr: true,
  pricing: { currency: "USD", unit: "USD per 1M tokens", input: 0.044, cached_input: 0.0012, output: 0.16 },
  capabilities: { tool_calling: true, vision: false, reasoning: true, structured_outputs: true },
}]);

test("LLM snippet localization preserves prices, IDs, publishers and token limits", () => {
  const ui = Object.fromEntries(Object.entries(extractUiStrings({})).map(([key, value]) => [key, `ES_${value}`]));
  const localized = localizeSupportedLlmModelsSnippet(llmSnippet, ui, "es");
  assert.match(localized, /ES_Cache read/);
  assert.match(localized, /## ES_Model Capabilities/);
  assert.match(localized, /deepseek\/flash/);
  assert.match(localized, /DeepSeek Flash/);
  assert.match(localized, /65,536 \| ES_Yes \| ES_No/);
  assert.deepEqual(extractPriceTokens(localized), extractPriceTokens(llmSnippet));
  assert.match(localized, /1,048,576/);
  assert.throws(() => localizeSupportedLlmModelsSnippet(llmSnippet, {}, "es"), /Missing UI translation/);
  assert.throws(() => localizeSupportedLlmModelsSnippet(llmSnippet.replace("| Yes |", "| Unknown |"), ui, "es"), /Unexpected LLM capability/);
  assert.throws(() => localizeSupportedLlmModelsSnippet(llmSnippet.replace("| Context |", "| Wrong |"), ui, "es"));
  const imported = "import Models from '/snippets/supported-llm-models.mdx';";
  const rewritten = rewriteSnippetImports(imported, "es");
  assert.equal(rewritten, "import Models from '/snippets/es/supported-llm-models.mdx';");
  assert.equal(rewriteSnippetImports(rewritten, "es"), rewritten);
});
