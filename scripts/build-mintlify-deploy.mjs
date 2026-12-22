#!/usr/bin/env node
/**
 * Assembles the complete multilingual Mintlify deployment tree for `mintlify-deploy`.
 *
 * - Copies English source files from `master` (excluding CI/dev/script files).
 * - Copies translated `{langDir}/**\/*.mdx` pages from `<cacheDir>` with idempotent
 *   internal-link and snippet-import rewriting.
 * - Deterministically generates `snippets/{langDir}/supported-models.mdx` at $0 LLM
 *   cost from `master`'s latest `snippets/supported-models.mdx` + cached UI labels.
 * - Synthesizes multilingual `docs.json` with `en` as `default: true` (keeping root
 *   URLs and canonical English OpenAPI tab intact) and non-English `API Reference`
 *   tabs linking to `/api-reference` without duplicating OpenAPI endpoints.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_CACHE_DIR,
  LOCALE_INFO,
  MANIFEST_FILENAME,
  REPO_ROOT,
  SUPPORTED_MODELS_HEADERS,
  SUPPORTED_LLM_TABLE_HEADERS,
  SUPPORTED_MODELS_TYPES,
  TARGET_LOCALES,
  extractTranslatablePages,
  extractUiStrings,
  getLocaleDir,
  loadManifest,
  parseMdxDocument,
  rewriteInternalLinks,
  rewriteSnippetImports,
  serializeMdxDocument,
  syncNonTranslatableFrontmatter,
  writeFileAtomic,
} from "./translate-docs.mjs";

const EXCLUDED_TOP_LEVEL = new Set([
  ".git",
  ".github",
  ".gitignore",
  ".i18n-cache",
  ".mintlify",
  ".DS_Store",
  MANIFEST_FILENAME,
  "node_modules",
  "scripts",
  "README.md",
]);

function escapeMdxTableCell(value) {
  return String(value)
    .replace(
      /[&<>|{}]/g,
      (ch) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          "|": "&#124;",
          "{": "&#123;",
          "}": "&#125;",
        })[ch],
    )
    .replace(/[\r\n]+/g, " ")
    .trim();
}

/** Localize LLM headings and flags while preserving public identities and numbers. */
export function localizeSupportedLlmModelsSnippet(enSnippetRaw, uiValueMap, locale) {
  const translated = (key) => {
    const value = uiValueMap[key];
    if (typeof value !== "string" || !value.trim())
      throw new Error(`Missing UI translation "${key}" for locale "${locale}"`);
    return escapeMdxTableCell(value);
  };
  let table = -1;
  const seen = new Set();
  const rowCounts = [0, 0];
  const lines = String(enSnippetRaw).replace(/\r\n/g, "\n").split("\n").map((line) => {
    if (line === "## Model Capabilities")
      return "## " + translated("supportedLlmModels.heading.capabilities");
    const headerIndex = SUPPORTED_LLM_TABLE_HEADERS.findIndex(
      (headers) => line === "| " + headers.join(" | ") + " |",
    );
    if (headerIndex !== -1) {
      table = headerIndex;
      seen.add(table);
      return "| " + SUPPORTED_LLM_TABLE_HEADERS[table].map(
        (header) => translated(`supportedLlmModels.header.${header}`),
      ).join(" | ") + " |";
    }
    if (!line.startsWith("| ") || /^\|[\s|:-]+$/.test(line)) return line;
    if (table === -1) throw new Error("LLM table row precedes its header");
    const cells = line.split("|").slice(1, -1);
    if (cells.length !== SUPPORTED_LLM_TABLE_HEADERS[table].length)
      throw new Error("Unexpected LLM table column count");
    const flagColumns = table === 0 ? [6] : [2, 3, 4, 5];
    for (const column of flagColumns) {
      const value = cells[column].trim();
      if (!["Yes", "No"].includes(value)) throw new Error("Unexpected LLM capability value");
      cells[column] = " " + translated(`supportedLlmModels.value.${value}`) + " ";
    }
    rowCounts[table] += 1;
    return "|" + cells.join("|") + "|";
  });
  if (seen.size !== 2 || rowCounts.some((count) => count === 0))
    throw new Error("Missing LLM pricing or capability table");
  return lines.join("\n");
}

/**
 * Deterministically localize `snippets/supported-models.mdx` by translating ONLY
 * the 3 table headers (`Model`, `Provider`, `Type`) and the 5 modality labels
 * (`Image`, `Video`, `Audio`, `Text`, `3D`). Preserves model names, model IDs,
 * provider logos, and provider names 100% verbatim.
 */
export function localizeSupportedModelsSnippet(enSnippetRaw, uiValueMap, locale) {
  for (const h of SUPPORTED_MODELS_HEADERS) {
    const k = `supportedModels.header.${h}`;
    if (typeof uiValueMap[k] !== "string" || !uiValueMap[k].trim()) {
      throw new Error(`Missing UI translation "${k}" for locale "${locale}"`);
    }
  }
  for (const t of SUPPORTED_MODELS_TYPES) {
    const k = `supportedModels.type.${t}`;
    if (typeof uiValueMap[k] !== "string" || !uiValueMap[k].trim()) {
      throw new Error(`Missing UI translation "${k}" for locale "${locale}"`);
    }
  }

  const normalized = String(enSnippetRaw ?? "").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const outLines = [];
  let sawHeader = false;
  let sawSeparator = false;
  let rowCount = 0;

  for (const line of lines) {
    if (!sawHeader && line.trim() === "| Model | Provider | Type |") {
      sawHeader = true;
      const hModel = escapeMdxTableCell(uiValueMap["supportedModels.header.Model"]);
      const hProvider = escapeMdxTableCell(
        uiValueMap["supportedModels.header.Provider"],
      );
      const hType = escapeMdxTableCell(uiValueMap["supportedModels.header.Type"]);
      outLines.push(`| ${hModel} | ${hProvider} | ${hType} |`);
      continue;
    }

    if (sawHeader && !sawSeparator && /^\|\s*---\s*\|\s*---\s*\|\s*---\s*\|$/.test(line.trim())) {
      sawSeparator = true;
      outLines.push(line);
      continue;
    }

    if (sawSeparator && line.startsWith("| ") && line.endsWith(" |")) {
      const lastSep = line.lastIndexOf(" | ", line.length - 2);
      if (lastSep === -1) {
        throw new Error(`Unexpected supported-models table row: ${line}`);
      }
      const prefix = line.slice(0, lastSep + 3);
      const rawTypesCell = line.slice(lastSep + 3, -2).trim();
      const parts = rawTypesCell.split(/\s*,\s*/).filter(Boolean);
      if (parts.length === 0) {
        throw new Error(`Empty modality cell in supported-models row: ${line}`);
      }
      const localizedTypes = parts.map((tok) => {
        const key = `supportedModels.type.${tok}`;
        if (!Object.prototype.hasOwnProperty.call(uiValueMap, key)) {
          throw new Error(
            `Unknown modality token "${tok}" in supported-models row: ${line}`,
          );
        }
        return escapeMdxTableCell(uiValueMap[key]);
      });
      outLines.push(`${prefix}${localizedTypes.join(", ")} |`);
      rowCount += 1;
      continue;
    }

    outLines.push(line);
  }

  if (!sawHeader || !sawSeparator || rowCount === 0) {
    throw new Error(
      "Could not parse supported-models.mdx table header/rows during localization",
    );
  }

  return outLines.join("\n");
}

function localizeNavItems(items, langDir, uiValueMap, includedPageKeys) {
  const out = [];
  for (const item of items ?? []) {
    if (typeof item === "string") {
      if (includedPageKeys.has(item)) {
        out.push(`${langDir}/${item}`);
      }
    } else if (item && typeof item === "object") {
      const childPages = localizeNavItems(
        item.pages,
        langDir,
        uiValueMap,
        includedPageKeys,
      );
      if (childPages.length === 0) continue;
      const translatedGroup = item.group
        ? uiValueMap[`nav.group.${item.group}`] || item.group
        : item.group;
      out.push({
        ...item,
        ...(translatedGroup ? { group: translatedGroup } : {}),
        pages: childPages,
      });
    }
  }
  return out;
}

function buildLocalizedNavbar(enNavbar, uiValueMap) {
  if (!enNavbar || typeof enNavbar !== "object") return undefined;
  const out = {};
  if (Array.isArray(enNavbar.links)) {
    out.links = enNavbar.links.map((link) => ({
      ...link,
      ...(link.label
        ? { label: uiValueMap[`nav.navbar.${link.label}`] || link.label }
        : {}),
    }));
  }
  if (enNavbar.primary && typeof enNavbar.primary === "object") {
    out.primary = {
      ...enNavbar.primary,
      ...(enNavbar.primary.label
        ? {
            label:
              uiValueMap[`nav.navbar.${enNavbar.primary.label}`] ||
              enNavbar.primary.label,
          }
        : {}),
    };
  }
  return out;
}

function buildLocalizedGlobal(enGlobal, uiValueMap) {
  if (!enGlobal || typeof enGlobal !== "object") return undefined;
  const out = { ...enGlobal };
  if (Array.isArray(enGlobal.anchors)) {
    out.anchors = enGlobal.anchors.map((anchor) => ({
      ...anchor,
      ...(anchor.anchor
        ? { anchor: uiValueMap[`nav.anchor.${anchor.anchor}`] || anchor.anchor }
        : {}),
    }));
  }
  return out;
}

function buildLocalizedFooter(enFooter, uiValueMap) {
  if (!enFooter || typeof enFooter !== "object") return undefined;
  const out = { ...enFooter };
  if (Array.isArray(enFooter.links)) {
    out.links = enFooter.links.map((col) => ({
      ...col,
      ...(col.header
        ? {
            header:
              uiValueMap[`nav.footer.header.${col.header}`] || col.header,
          }
        : {}),
      ...(Array.isArray(col.items)
        ? {
            items: col.items.map((item) => ({
              ...item,
              ...(item.label
                ? {
                    label:
                      uiValueMap[`nav.footer.item.${item.label}`] || item.label,
                  }
                : {}),
            })),
          }
        : {}),
    }));
  }
  return out;
}

/**
 * Programmatically synthesize multilingual `docs.json` from `master`'s single-language
 * `docs.json`. Keeps `en` as `default: true` at root URLs with the full OpenAPI tab,
 * and adds each active translated locale with localized nav + canonical `/api-reference`
 * link tab (zero duplicate OpenAPI pages).
 */
export function synthesizeMultilingualDocsJson(
  enDocsJson,
  localeConfigs,
) {
  const enNav = enDocsJson?.navigation ?? {};
  const enTabs = Array.isArray(enNav.tabs) ? enNav.tabs : [];

  const enEntry = {
    language: "en",
    default: true,
    ...(enNav.global ? { global: structuredClone(enNav.global) } : {}),
    tabs: structuredClone(enTabs),
  };

  const languages = [enEntry];

  for (const cfg of localeConfigs) {
    const { locale, langDir, uiValueMap, includedPageKeys } = cfg;
    const tabs = [];

    for (const tab of enTabs) {
      const tabLabel = uiValueMap[`nav.tab.${tab.tab}`] || tab.tab;
      if (tab.openapi) {
        // Link directly to canonical English API Reference without duplicating OpenAPI pages
        tabs.push({
          tab: tabLabel,
          ...(tab.icon ? { icon: tab.icon } : {}),
          href: "/api-reference",
        });
      } else if (tab.href) {
        tabs.push({
          ...structuredClone(tab),
          tab: tabLabel,
        });
      } else {
        const localizedPages = localizeNavItems(
          tab.pages,
          langDir,
          uiValueMap,
          includedPageKeys,
        );
        if (localizedPages.length > 0) {
          tabs.push({
            tab: tabLabel,
            ...(tab.icon ? { icon: tab.icon } : {}),
            pages: localizedPages,
          });
        }
      }
    }

    const localizedNavbar = buildLocalizedNavbar(enDocsJson.navbar, uiValueMap);
    const localizedGlobal = buildLocalizedGlobal(enNav.global, uiValueMap);
    const localizedFooter = buildLocalizedFooter(enDocsJson.footer, uiValueMap);

    languages.push({
      language: locale,
      ...(localizedNavbar ? { navbar: localizedNavbar } : {}),
      ...(localizedGlobal ? { global: localizedGlobal } : {}),
      ...(localizedFooter ? { footer: localizedFooter } : {}),
      tabs,
    });
  }

  return {
    ...structuredClone(enDocsJson),
    navigation: {
      languages,
    },
  };
}

function getLocaleUiValueMap(manifest, locale, requiredUiKeys) {
  const uiEntries = manifest.locales?.[locale]?.ui ?? {};
  const valueMap = {};
  const missingKeys = [];
  for (const key of requiredUiKeys) {
    const entry = uiEntries[key];
    if (entry && typeof entry.value === "string" && entry.value.trim()) {
      valueMap[key] = entry.value.trim();
    } else {
      missingKeys.push(key);
    }
  }
  return { valueMap, missingKeys };
}

function copyEnglishTree(docsRoot, outDir, skipAbsolutePaths) {
  const entries = fs.readdirSync(docsRoot, { withFileTypes: true });
  const localeDirs = new Set(TARGET_LOCALES.map((loc) => getLocaleDir(loc)));

  for (const ent of entries) {
    if (EXCLUDED_TOP_LEVEL.has(ent.name)) continue;
    if (localeDirs.has(ent.name)) continue;
    const srcPath = path.join(docsRoot, ent.name);
    const resolvedSrc = path.resolve(srcPath);
    if (skipAbsolutePaths.has(resolvedSrc)) continue;

    const destPath = path.join(outDir, ent.name);
    if (ent.isDirectory()) {
      fs.cpSync(srcPath, destPath, {
        recursive: true,
        filter: (p) => {
          const base = path.basename(p);
          if (base === ".DS_Store") return false;
          if (skipAbsolutePaths.has(path.resolve(p))) return false;
          return true;
        },
      });
    } else if (ent.isFile()) {
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

export function buildMintlifyDeploy({
  docsRoot = REPO_ROOT,
  cacheDir = DEFAULT_CACHE_DIR,
  outDir,
  locales = null,
  requireAll = false,
  allowPartialPages = false,
}) {
  if (!outDir) {
    throw new Error("outDir is required");
  }
  const resolvedDocsRoot = path.resolve(docsRoot);
  const resolvedCacheDir = path.resolve(cacheDir);
  const resolvedOutDir = path.resolve(outDir);

  if (resolvedOutDir === resolvedDocsRoot) {
    throw new Error("Refusing to assemble directly into docsRoot; pass a separate --out-dir");
  }

  const enDocsJsonPath = path.join(resolvedDocsRoot, "docs.json");
  const enDocsJson = JSON.parse(fs.readFileSync(enDocsJsonPath, "utf8"));
  const allPageKeys = extractTranslatablePages(enDocsJson);
  const enUi = extractUiStrings(enDocsJson);
  const requiredUiKeys = Object.keys(enUi);
  const manifest = loadManifest(resolvedCacheDir);

  let targetLocales;
  if (locales && locales.length > 0) {
    targetLocales = TARGET_LOCALES.filter((loc) => locales.includes(loc));
  } else if (requireAll) {
    targetLocales = [...TARGET_LOCALES];
  } else {
    targetLocales = TARGET_LOCALES.filter((loc) =>
      Boolean(manifest.locales?.[loc]),
    );
  }

  if (targetLocales.length === 0) {
    throw new Error(
      `No translated locales found in cache directory: ${resolvedCacheDir}`,
    );
  }

  const localeConfigs = [];
  const errors = [];

  for (const locale of targetLocales) {
    const langDir = getLocaleDir(locale);
    const { valueMap, missingKeys } = getLocaleUiValueMap(
      manifest,
      locale,
      requiredUiKeys,
    );
    if (missingKeys.length > 0) {
      errors.push(
        `Locale "${locale}" is missing ${missingKeys.length} UI translation(s): ${missingKeys.slice(0, 6).join(", ")}`,
      );
      continue;
    }

    const includedPageKeys = new Set();
    const missingPages = [];
    for (const pageKey of allPageKeys) {
      const relPath = `${pageKey}.mdx`;
      const cachedPath = path.join(resolvedCacheDir, langDir, relPath);
      if (fs.existsSync(cachedPath)) {
        includedPageKeys.add(pageKey);
      } else {
        missingPages.push(relPath);
      }
    }

    if (missingPages.length > 0 && !allowPartialPages) {
      errors.push(
        `Locale "${locale}" is missing ${missingPages.length}/${allPageKeys.length} translated page(s): ${missingPages.slice(0, 6).join(", ")}`,
      );
      continue;
    }

    if (includedPageKeys.size === 0) {
      errors.push(`Locale "${locale}" has 0 translated pages in ${resolvedCacheDir}`);
      continue;
    }

    localeConfigs.push({
      locale,
      langDir,
      uiValueMap: valueMap,
      includedPageKeys,
    });
  }

  if (errors.length > 0) {
    throw new Error(
      `Cannot assemble Mintlify deploy tree:\n  - ${errors.join("\n  - ")}`,
    );
  }

  // Clean and recreate staging output directory
  fs.rmSync(resolvedOutDir, { recursive: true, force: true });
  fs.mkdirSync(resolvedOutDir, { recursive: true });

  // 1. Copy English source tree
  const skipAbs = new Set([resolvedCacheDir, resolvedOutDir]);
  copyEnglishTree(resolvedDocsRoot, resolvedOutDir, skipAbs);

  // 2. Copy translated MDX pages with idempotent link & snippet rewriting
  const enSupportedModelsPath = path.join(
    resolvedDocsRoot,
    "snippets",
    "supported-models.mdx",
  );
  const enSupportedModelsRaw = fs.existsSync(enSupportedModelsPath)
    ? fs.readFileSync(enSupportedModelsPath, "utf8")
    : null;

  const enLlmModelsPath = path.join(resolvedDocsRoot, "snippets", "supported-llm-models.mdx");
  const enLlmModelsRaw = fs.existsSync(enLlmModelsPath)
    ? fs.readFileSync(enLlmModelsPath, "utf8") : null;

  const enPageCache = new Map();
  const getParsedEnPage = (relPath) => {
    if (!enPageCache.has(relPath)) {
      const enPath = path.join(resolvedDocsRoot, relPath);
      enPageCache.set(
        relPath,
        fs.existsSync(enPath)
          ? parseMdxDocument(fs.readFileSync(enPath, "utf8"))
          : null,
      );
    }
    return enPageCache.get(relPath);
  };

  let totalCopiedPages = 0;
  let totalLocalizedSnippets = 0;

  for (const cfg of localeConfigs) {
    const { locale, langDir, uiValueMap, includedPageKeys } = cfg;

    for (const pageKey of allPageKeys) {
      if (!includedPageKeys.has(pageKey)) continue;
      const relPath = `${pageKey}.mdx`;
      const srcPath = path.join(resolvedCacheDir, langDir, relPath);
      const destPath = path.join(resolvedOutDir, langDir, relPath);

      const raw = fs.readFileSync(srcPath, "utf8");
      const parsed = parseMdxDocument(raw);
      const enParsed = getParsedEnPage(relPath);
      const finalData = enParsed
        ? syncNonTranslatableFrontmatter(
            enParsed.data,
            parsed.data,
            enParsed.keyOrder,
            parsed.keyOrder,
          ).data
        : parsed.data;
      const finalKeyOrder = enParsed ? enParsed.keyOrder : parsed.keyOrder;
      const rewrittenBody = rewriteSnippetImports(
        rewriteInternalLinks(parsed.body, langDir, includedPageKeys),
        langDir,
      );
      const output = serializeMdxDocument(
        finalData,
        rewrittenBody,
        finalKeyOrder,
      );
      writeFileAtomic(destPath, output);
      totalCopiedPages += 1;
    }

    if (enSupportedModelsRaw !== null) {
      const localizedSnippet = localizeSupportedModelsSnippet(
        enSupportedModelsRaw,
        uiValueMap,
        locale,
      );
      const snippetDest = path.join(
        resolvedOutDir,
        "snippets",
        langDir,
        "supported-models.mdx",
      );
      writeFileAtomic(snippetDest, localizedSnippet);
      totalLocalizedSnippets += 1;
    }
    if (enLlmModelsRaw !== null) {
      writeFileAtomic(
        path.join(resolvedOutDir, "snippets", langDir, "supported-llm-models.mdx"),
        localizeSupportedLlmModelsSnippet(enLlmModelsRaw, uiValueMap, locale),
      );
      totalLocalizedSnippets += 1;
    }
  }

  // 3. Synthesize and write multilingual docs.json
  const multilingualDocsJson = synthesizeMultilingualDocsJson(
    enDocsJson,
    localeConfigs,
  );
  writeFileAtomic(
    path.join(resolvedOutDir, "docs.json"),
    `${JSON.stringify(multilingualDocsJson, null, 2)}\n`,
  );

  return {
    outDir: resolvedOutDir,
    locales: localeConfigs.map((c) => c.locale),
    totalCopiedPages,
    totalLocalizedSnippets,
  };
}

function parseCliArgs(argv) {
  const opts = {
    docsRoot: REPO_ROOT,
    cacheDir: DEFAULT_CACHE_DIR,
    outDir: "",
    locales: null,
    requireAll: false,
    allowPartialPages: false,
  };

  for (const arg of argv) {
    if (arg.startsWith("--docs-root=")) {
      opts.docsRoot = arg.slice("--docs-root=".length).trim();
    } else if (arg.startsWith("--cache-dir=")) {
      opts.cacheDir = arg.slice("--cache-dir=".length).trim();
    } else if (arg.startsWith("--out-dir=")) {
      opts.outDir = arg.slice("--out-dir=".length).trim();
    } else if (arg.startsWith("--locales=")) {
      const list = arg
        .slice("--locales=".length)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const loc of list) {
        if (!LOCALE_INFO[loc]) {
          throw new Error(`Unknown target locale "${loc}"`);
        }
      }
      opts.locales = [...new Set(list)];
    } else if (arg === "--require-all") {
      opts.requireAll = true;
    } else if (arg === "--allow-partial-pages") {
      opts.allowPartialPages = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "Usage: node scripts/build-mintlify-deploy.mjs --out-dir=<dir> [options]",
          "",
          "Options:",
          "  --out-dir=<dir>        Output staging directory (required)",
          "  --cache-dir=<dir>      Translation cache directory (default: .i18n-cache)",
          "  --docs-root=<dir>      English source docs root (default: repo root)",
          "  --locales=es,ja,zh-TW  Restrict active locales (default: all cached locales)",
          "  --require-all          Fail unless all 18 target locales are completely cached",
          "  --allow-partial-pages  Allow locales with a subset of pages (local testing only)",
        ].join("\n"),
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  if (!opts.outDir) {
    throw new Error("--out-dir=<dir> is required");
  }
  return opts;
}

const isCliEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCliEntrypoint) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const result = buildMintlifyDeploy(opts);
    console.log(
      `Assembled Mintlify deploy tree at ${result.outDir}: ` +
        `en + ${result.locales.length} locale(s) [${result.locales.join(", ")}], ` +
        `${result.totalCopiedPages} translated page(s), ` +
        `${result.totalLocalizedSnippets} localized supported-models snippet(s).`,
    );
  } catch (err) {
    console.error(`FATAL: ${err.message}`);
    process.exit(1);
  }
}
