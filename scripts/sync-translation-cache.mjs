#!/usr/bin/env node
/**
 * Non-destructively merges valid cached translations from a working cache directory
 * into the `translations-cache` branch worktree.
 *
 * - Copies only valid, parseable translated MDX files and valid UI entries.
 * - Preserves untouched locales already present in the target cache branch.
 * - Prunes orphaned translated MDX files and stale UI keys when English pages or
 *   navigation labels are removed from `master`.
 * - Never writes unchanged bytes so git diffs on `translations-cache` stay minimal.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LOCALE_INFO,
  MANIFEST_FILENAME,
  REPO_ROOT,
  extractTranslatablePages,
  extractUiStrings,
  getLocaleDir,
  loadManifest,
  parseMdxDocument,
  saveManifest,
  writeFileAtomic,
} from "./translate-docs.mjs";

function walkMdxFiles(dir, baseDir = dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith(".")) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...walkMdxFiles(full, baseDir));
    } else if (ent.name.endsWith(".mdx")) {
      out.push(path.relative(baseDir, full).replace(/\\/g, "/"));
    }
  }
  return out.sort();
}

function removeEmptyParentDirs(filePath, stopDir) {
  let current = path.dirname(filePath);
  const resolvedStop = path.resolve(stopDir);
  while (
    path.resolve(current) !== resolvedStop &&
    path.resolve(current).startsWith(resolvedStop + path.sep)
  ) {
    if (fs.existsSync(current) && fs.readdirSync(current).length === 0) {
      fs.rmdirSync(current);
      current = path.dirname(current);
    } else {
      break;
    }
  }
}

function isValidCachedMdx(filePath) {
  if (!fs.existsSync(filePath)) return false;
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = parseMdxDocument(raw);
    return (
      typeof parsed.data.title === "string" &&
      parsed.data.title.trim().length > 0 &&
      typeof parsed.data.description === "string" &&
      parsed.data.description.trim().length > 0 &&
      parsed.body.trim().length > 0
    );
  } catch {
    return false;
  }
}

export function syncTranslationCache({
  sourceDir,
  targetDir,
  docsRoot = REPO_ROOT,
  prune = true,
}) {
  if (!sourceDir || !targetDir) {
    throw new Error("sourceDir and targetDir are required");
  }

  const resolvedSource = path.resolve(sourceDir);
  const resolvedTarget = path.resolve(targetDir);
  const resolvedDocsRoot = path.resolve(docsRoot);

  fs.mkdirSync(resolvedTarget, { recursive: true });

  const docsJson = JSON.parse(
    fs.readFileSync(path.join(resolvedDocsRoot, "docs.json"), "utf8"),
  );
  const validRelPaths = new Set(
    extractTranslatablePages(docsJson).map((p) => `${p}.mdx`),
  );
  const validUiKeys = new Set(Object.keys(extractUiStrings(docsJson)));

  const sourceManifest = loadManifest(resolvedSource);
  const targetManifest = loadManifest(resolvedTarget);
  const beforeManifestStr = fs.existsSync(
    path.join(resolvedTarget, MANIFEST_FILENAME),
  )
    ? fs.readFileSync(path.join(resolvedTarget, MANIFEST_FILENAME), "utf8")
    : "";

  const stats = {
    filesWritten: 0,
    filesSkippedInvalid: 0,
    filesPruned: 0,
    uiKeysMerged: 0,
    manifestUpdated: false,
  };

  // 1. Merge valid UI entries and valid MDX files from source into target
  for (const [locale, srcLocaleEntry] of Object.entries(
    sourceManifest.locales ?? {},
  )) {
    if (!LOCALE_INFO[locale]) continue;
    const langDir = getLocaleDir(locale);

    if (!targetManifest.locales[locale]) {
      targetManifest.locales[locale] = { pages: {}, ui: {} };
    }
    if (!targetManifest.locales[locale].pages) {
      targetManifest.locales[locale].pages = {};
    }
    if (!targetManifest.locales[locale].ui) {
      targetManifest.locales[locale].ui = {};
    }

    // Merge valid UI entries
    for (const [key, entry] of Object.entries(srcLocaleEntry?.ui ?? {})) {
      if (!validUiKeys.has(key)) continue;
      if (
        entry &&
        typeof entry.hash === "string" &&
        entry.hash &&
        typeof entry.value === "string" &&
        entry.value.trim()
      ) {
        const existing = targetManifest.locales[locale].ui[key];
        if (
          !existing ||
          existing.hash !== entry.hash ||
          existing.value !== entry.value
        ) {
          targetManifest.locales[locale].ui[key] = {
            hash: entry.hash,
            value: entry.value,
          };
          stats.uiKeysMerged += 1;
        }
      }
    }

    // Merge valid translated MDX pages
    for (const [relPath, pageMeta] of Object.entries(
      srcLocaleEntry?.pages ?? {},
    )) {
      if (!validRelPaths.has(relPath)) continue;
      if (!pageMeta || typeof pageMeta.sourceHash !== "string" || !pageMeta.sourceHash) {
        continue;
      }
      const srcFile = path.join(resolvedSource, langDir, relPath);
      if (!isValidCachedMdx(srcFile)) {
        stats.filesSkippedInvalid += 1;
        continue;
      }
      const destFile = path.join(resolvedTarget, langDir, relPath);
      const srcContent = fs.readFileSync(srcFile, "utf8");
      const existingContent = fs.existsSync(destFile)
        ? fs.readFileSync(destFile, "utf8")
        : null;
      if (existingContent !== srcContent) {
        writeFileAtomic(destFile, srcContent);
        stats.filesWritten += 1;
      }
      targetManifest.locales[locale].pages[relPath] = {
        sourceHash: pageMeta.sourceHash,
      };
    }
  }

  // 2. Prune orphaned files & stale manifest entries if enabled
  if (prune) {
    for (const [locale, targetLocaleEntry] of Object.entries(
      targetManifest.locales,
    )) {
      if (!LOCALE_INFO[locale]) {
        delete targetManifest.locales[locale];
        continue;
      }
      const langDir = getLocaleDir(locale);
      const targetLocaleDir = path.join(resolvedTarget, langDir);

      for (const relPath of walkMdxFiles(targetLocaleDir)) {
        if (!validRelPaths.has(relPath)) {
          const full = path.join(targetLocaleDir, relPath);
          fs.unlinkSync(full);
          removeEmptyParentDirs(full, resolvedTarget);
          stats.filesPruned += 1;
        }
      }

      for (const relPath of Object.keys(targetLocaleEntry.pages ?? {})) {
        const destFile = path.join(targetLocaleDir, relPath);
        if (!validRelPaths.has(relPath) || !fs.existsSync(destFile)) {
          delete targetLocaleEntry.pages[relPath];
        }
      }

      for (const key of Object.keys(targetLocaleEntry.ui ?? {})) {
        if (!validUiKeys.has(key)) {
          delete targetLocaleEntry.ui[key];
        }
      }
    }
  }

  // 3. Persist merged manifest only if content changed
  saveManifest(resolvedTarget, targetManifest);
  const afterManifestStr = fs.readFileSync(
    path.join(resolvedTarget, MANIFEST_FILENAME),
    "utf8",
  );
  stats.manifestUpdated = afterManifestStr !== beforeManifestStr;

  return stats;
}

function parseCliArgs(argv) {
  const opts = {
    sourceDir: "",
    targetDir: "",
    docsRoot: REPO_ROOT,
    prune: true,
  };

  for (const arg of argv) {
    if (arg.startsWith("--source=")) {
      opts.sourceDir = arg.slice("--source=".length).trim();
    } else if (arg.startsWith("--target=")) {
      opts.targetDir = arg.slice("--target=".length).trim();
    } else if (arg.startsWith("--docs-root=")) {
      opts.docsRoot = arg.slice("--docs-root=".length).trim();
    } else if (arg === "--no-prune") {
      opts.prune = false;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "Usage: node scripts/sync-translation-cache.mjs --source=<dir> --target=<dir> [options]",
          "",
          "Options:",
          "  --source=<dir>     Working cache directory with newly translated files",
          "  --target=<dir>     Checked-out `translations-cache` branch directory",
          "  --docs-root=<dir>  English docs root containing docs.json (default: repo root)",
          "  --no-prune         Skip removing orphaned translated files/UI keys",
        ].join("\n"),
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  if (!opts.sourceDir || !opts.targetDir) {
    throw new Error("Both --source=<dir> and --target=<dir> are required");
  }
  return opts;
}

const isCliEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCliEntrypoint) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const stats = syncTranslationCache(opts);
    console.log(
      `Synced translation cache: ${stats.filesWritten} file(s) written, ` +
        `${stats.uiKeysMerged} UI key(s) merged, ${stats.filesPruned} orphan(s) pruned, ` +
        `${stats.filesSkippedInvalid} invalid file(s) skipped, manifestUpdated=${stats.manifestUpdated}.`,
    );
  } catch (err) {
    console.error(`FATAL: ${err.message}`);
    process.exit(1);
  }
}
