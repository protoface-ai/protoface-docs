#!/usr/bin/env node
/**
 * Incremental zero-retranslate LLM localization pipeline for docs.protoface.com.
 *
 * Uses OpenAI Responses API (default model: gpt-6-luna, reasoning.effort: "none"
 * escalating to "low" on retry, strict JSON Schema) with SHA-256 content hashing
 * stored in `<cacheDir>/.translation-manifest.json` so unchanged MDX pages and
 * navigation UI labels cost $0.00 (0 API calls) on subsequent runs.
 *
 * Keeps translated MDX frontmatter 100% pure Mintlify (`title`, `sidebarTitle`,
 * `description`) and never mutates English source files on `master`.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
export const DEFAULT_CACHE_DIR = path.join(REPO_ROOT, ".i18n-cache");
export const MANIFEST_FILENAME = ".translation-manifest.json";

export const DEFAULT_LOCALE = "en";
export const TRANSLATION_SCHEMA_VERSION = 1;
export const DEFAULT_MODEL = "gpt-6-luna";
export const DEFAULT_CONCURRENCY = 20;

export const LOCALE_INFO = {
  ar: {
    code: "ar",
    dir: "ar",
    nativeName: "العربية",
    englishName: "Arabic",
    hreflang: "ar",
    dirAttr: "rtl",
    compactScript: false,
  },
  de: {
    code: "de",
    dir: "de",
    nativeName: "Deutsch",
    englishName: "German",
    hreflang: "de",
    dirAttr: "ltr",
    compactScript: false,
  },
  es: {
    code: "es",
    dir: "es",
    nativeName: "Español",
    englishName: "Spanish",
    hreflang: "es",
    dirAttr: "ltr",
    compactScript: false,
  },
  fr: {
    code: "fr",
    dir: "fr",
    nativeName: "Français",
    englishName: "French",
    hreflang: "fr",
    dirAttr: "ltr",
    compactScript: false,
  },
  id: {
    code: "id",
    dir: "id",
    nativeName: "Bahasa Indonesia",
    englishName: "Indonesian",
    hreflang: "id",
    dirAttr: "ltr",
    compactScript: false,
  },
  it: {
    code: "it",
    dir: "it",
    nativeName: "Italiano",
    englishName: "Italian",
    hreflang: "it",
    dirAttr: "ltr",
    compactScript: false,
  },
  ja: {
    code: "ja",
    dir: "ja",
    nativeName: "日本語",
    englishName: "Japanese",
    hreflang: "ja",
    dirAttr: "ltr",
    compactScript: true,
  },
  ko: {
    code: "ko",
    dir: "ko",
    nativeName: "한국어",
    englishName: "Korean",
    hreflang: "ko",
    dirAttr: "ltr",
    compactScript: true,
  },
  nl: {
    code: "nl",
    dir: "nl",
    nativeName: "Nederlands",
    englishName: "Dutch",
    hreflang: "nl",
    dirAttr: "ltr",
    compactScript: false,
  },
  pl: {
    code: "pl",
    dir: "pl",
    nativeName: "Polski",
    englishName: "Polish",
    hreflang: "pl",
    dirAttr: "ltr",
    compactScript: false,
  },
  pt: {
    code: "pt",
    dir: "pt",
    nativeName: "Português",
    englishName: "Portuguese (Brazil)",
    hreflang: "pt",
    dirAttr: "ltr",
    compactScript: false,
  },
  ru: {
    code: "ru",
    dir: "ru",
    nativeName: "Русский",
    englishName: "Russian",
    hreflang: "ru",
    dirAttr: "ltr",
    compactScript: false,
  },
  sv: {
    code: "sv",
    dir: "sv",
    nativeName: "Svenska",
    englishName: "Swedish",
    hreflang: "sv",
    dirAttr: "ltr",
    compactScript: false,
  },
  th: {
    code: "th",
    dir: "th",
    nativeName: "ไทย",
    englishName: "Thai",
    hreflang: "th",
    dirAttr: "ltr",
    compactScript: false,
  },
  tr: {
    code: "tr",
    dir: "tr",
    nativeName: "Türkçe",
    englishName: "Turkish",
    hreflang: "tr",
    dirAttr: "ltr",
    compactScript: false,
  },
  vi: {
    code: "vi",
    dir: "vi",
    nativeName: "Tiếng Việt",
    englishName: "Vietnamese",
    hreflang: "vi",
    dirAttr: "ltr",
    compactScript: false,
  },
  zh: {
    code: "zh",
    dir: "zh",
    nativeName: "简体中文",
    englishName: "Chinese (Simplified)",
    hreflang: "zh-Hans",
    dirAttr: "ltr",
    compactScript: true,
  },
  "zh-TW": {
    code: "zh-TW",
    dir: "zh-tw",
    nativeName: "繁體中文",
    englishName: "Chinese (Traditional)",
    hreflang: "zh-Hant",
    dirAttr: "ltr",
    compactScript: true,
  },
};

export const TARGET_LOCALES = Object.keys(LOCALE_INFO);
const COMPACT_SCRIPT_LOCALES = new Set(["ja", "ko", "zh", "zh-TW"]);

export const SUPPORTED_MODELS_HEADERS = ["Model", "Provider", "Type"];
export const SUPPORTED_MODELS_TYPES = ["Image", "Video", "Audio", "Text", "3D"];
export const SUPPORTED_LLM_TABLE_HEADERS = [
  ["Model", "Provider", "Input", "Cache read", "Output", "Context", "ZDR"],
  ["Model", "Max output", "Tools", "Vision", "Reasoning", "Structured outputs"],
];

const PAGE_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    sidebarTitle: { type: "string" },
    description: { type: "string" },
    body: { type: "string" },
  },
  required: ["title", "sidebarTitle", "description", "body"],
  additionalProperties: false,
};

const UI_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          key: { type: "string" },
          value: { type: "string" },
        },
        required: ["key", "value"],
        additionalProperties: false,
      },
    },
  },
  required: ["items"],
  additionalProperties: false,
};

export function sha256(text) {
  return crypto.createHash("sha256").update(String(text), "utf8").digest("hex");
}

export function getDescriptionBounds(locale) {
  if (locale === DEFAULT_LOCALE) return { min: 15, max: 180 };
  if (COMPACT_SCRIPT_LOCALES.has(locale)) return { min: 8, max: 160 };
  return { min: 15, max: 220 };
}

export function getLocaleDir(locale) {
  const info = LOCALE_INFO[locale];
  if (!info) {
    throw new Error(`Unknown target locale "${locale}"`);
  }
  return info.dir;
}

export function writeFileAtomic(targetPath, content) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
  fs.writeFileSync(tmpPath, content, "utf8");
  fs.renameSync(tmpPath, targetPath);
}

/**
 * Parse a YAML scalar line from Mintlify MDX frontmatter without external deps.
 */
function parseYamlScalar(rawValue) {
  const trimmed = rawValue.trim();
  if (trimmed === "") return "";
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

export function parseMdxDocument(raw) {
  const normalized = String(raw ?? "").replace(/\r\n/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) {
    throw new Error("Missing valid YAML frontmatter delimited by ---");
  }
  const fmRaw = match[1];
  const data = {};
  const keyOrder = [];
  for (const line of fmRaw.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) {
      throw new Error(`Unsupported frontmatter line: ${line}`);
    }
    const key = kv[1];
    data[key] = parseYamlScalar(kv[2]);
    keyOrder.push(key);
  }
  return {
    data,
    keyOrder,
    body: match[2].replace(/^\n+/, "").trimEnd(),
  };
}

export function serializeMdxDocument(data, body, keyOrder = null) {
  const preferredOrder = keyOrder && keyOrder.length > 0
    ? [...new Set([...keyOrder, ...Object.keys(data)])]
    : ["title", "sidebarTitle", "description", ...Object.keys(data)];
  const seen = new Set();
  const lines = ["---"];
  for (const key of preferredOrder) {
    if (seen.has(key)) continue;
    if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
    const val = data[key];
    if (val === undefined || val === null) continue;
    seen.add(key);
    if (typeof val === "boolean" || typeof val === "number") {
      lines.push(`${key}: ${val}`);
    } else {
      lines.push(`${key}: ${JSON.stringify(String(val))}`);
    }
  }
  lines.push("---");
  const cleanBody = String(body ?? "").replace(/\r\n/g, "\n").trim();
  return `${lines.join("\n")}\n\n${cleanBody}\n`;
}

export function computePageSourceHash(data, body) {
  const canonical = {
    schemaVersion: TRANSLATION_SCHEMA_VERSION,
    title: String(data?.title ?? ""),
    sidebarTitle:
      typeof data?.sidebarTitle === "string" ? data.sidebarTitle : "",
    description: String(data?.description ?? ""),
    body: String(body ?? "").replace(/\r\n/g, "\n").trim(),
  };
  return sha256(JSON.stringify(canonical));
}

/**
 * Sync non-translatable Mintlify frontmatter fields (e.g. `icon`, `mode`,
 * `noindex`) from the English source onto a cached translated page at $0 LLM
 * cost while preserving translated `title`, `sidebarTitle`, and `description`.
 */
export function syncNonTranslatableFrontmatter(
  enData,
  cachedData,
  enKeyOrder = null,
  cachedKeyOrder = null,
) {
  const nextData = { ...enData };
  nextData.title = cachedData.title;
  if (
    typeof enData?.sidebarTitle === "string" &&
    enData.sidebarTitle.trim() !== ""
  ) {
    nextData.sidebarTitle = cachedData.sidebarTitle;
  } else {
    delete nextData.sidebarTitle;
  }
  nextData.description = cachedData.description;

  const beforeFm = serializeMdxDocument(cachedData, "", cachedKeyOrder);
  const afterFm = serializeMdxDocument(nextData, "", enKeyOrder);
  return {
    changed: beforeFm !== afterFm,
    data: nextData,
  };
}

/**
 * Protect fenced code blocks (` ``` ` / `~~~`) into `__CODE_BLOCK_N__`.
 */
export function protectCodeBlocks(markdown) {
  const normalized = String(markdown ?? "").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const outLines = [];
  const blocks = [];

  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let currentBlock = [];

  for (const line of lines) {
    if (!inFence) {
      const openMatch = line.match(/^[ \t]*(`{3,}|~{3,})/);
      if (openMatch) {
        inFence = true;
        fenceChar = openMatch[1][0];
        fenceLen = openMatch[1].length;
        currentBlock = [line];
      } else {
        outLines.push(line);
      }
    } else {
      currentBlock.push(line);
      const closeRe = new RegExp(`^[ \\t]*${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        const idx = blocks.length;
        blocks.push(currentBlock.join("\n"));
        outLines.push(`__CODE_BLOCK_${idx}__`);
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
        currentBlock = [];
      }
    }
  }

  if (inFence && currentBlock.length > 0) {
    const idx = blocks.length;
    blocks.push(currentBlock.join("\n"));
    outLines.push(`__CODE_BLOCK_${idx}__`);
  }

  return {
    protectedMarkdown: outLines.join("\n"),
    blocks,
  };
}

function updateJsDelimiterState(line, state) {
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    const next = line[i + 1];

    if (state.inLineComment) break;
    if (state.inBlockComment) {
      if (ch === "*" && next === "/") {
        state.inBlockComment = false;
        i += 1;
      }
      continue;
    }

    if (state.quote) {
      if (state.escaped) {
        state.escaped = false;
        continue;
      }
      if (ch === "\\") {
        state.escaped = true;
        continue;
      }
      if (state.quote === "`" && ch === "$" && next === "{") {
        state.templateExprDepths.push(state.braces);
        state.quote = null;
        state.braces += 1;
        i += 1;
        continue;
      }
      if (ch === state.quote) {
        state.quote = null;
      }
      continue;
    }

    if (ch === "/" && next === "/") {
      state.inLineComment = true;
      break;
    }
    if (ch === "/" && next === "*") {
      state.inBlockComment = true;
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === "`") {
      state.quote = ch;
      continue;
    }

    if (ch === "{") {
      state.braces += 1;
    } else if (ch === "}") {
      state.braces = Math.max(0, state.braces - 1);
      if (
        state.templateExprDepths.length > 0 &&
        state.braces ===
          state.templateExprDepths[state.templateExprDepths.length - 1]
      ) {
        state.templateExprDepths.pop();
        state.quote = "`";
      }
    } else if (ch === "(") {
      state.parens += 1;
    } else if (ch === ")") {
      state.parens = Math.max(0, state.parens - 1);
    } else if (ch === "[") {
      state.brackets += 1;
    } else if (ch === "]") {
      state.brackets = Math.max(0, state.brackets - 1);
    }
  }
  state.inLineComment = false;
}

/**
 * Protect top-level MDX ESM `import` / `export` statements (single- or multi-line)
 * into `__ESM_BLOCK_N__`. Expects fenced code blocks to already be protected.
 */
export function protectEsmBlocks(markdownWithProtectedCode) {
  const lines = String(markdownWithProtectedCode ?? "").split("\n");
  const outLines = [];
  const esmBlocks = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^(?:import|export)\s/.test(line)) {
      const state = {
        braces: 0,
        parens: 0,
        brackets: 0,
        quote: null,
        escaped: false,
        inBlockComment: false,
        inLineComment: false,
        templateExprDepths: [],
      };
      const blockLines = [line];
      updateJsDelimiterState(line, state);

      const isBalanced = () =>
        state.braces === 0 &&
        state.parens === 0 &&
        state.brackets === 0 &&
        !state.quote &&
        !state.inBlockComment &&
        state.templateExprDepths.length === 0;

      const looksComplete = (ln) => {
        const t = ln.trim();
        if (t.endsWith(";")) return true;
        if (/^import\s+[\s\S]+\s+from\s+["'][^"']+["']\s*$/.test(t)) return true;
        if (/^import\s+["'][^"']+["']\s*$/.test(t)) return true;
        if (t.endsWith("}") || t.endsWith(")")) return true;
        return false;
      };

      while (
        i + 1 < lines.length &&
        (!isBalanced() || !looksComplete(blockLines[blockLines.length - 1]))
      ) {
        if (isBalanced() && lines[i + 1].trim() === "") {
          break;
        }
        i += 1;
        blockLines.push(lines[i]);
        updateJsDelimiterState(lines[i], state);
      }

      const idx = esmBlocks.length;
      esmBlocks.push(blockLines.join("\n"));
      outLines.push(`__ESM_BLOCK_${idx}__`);
      i += 1;
    } else {
      outLines.push(line);
      i += 1;
    }
  }

  return {
    protectedMarkdown: outLines.join("\n"),
    esmBlocks,
  };
}

export function protectMdxBlocks(markdown) {
  const code = protectCodeBlocks(markdown);
  const esm = protectEsmBlocks(code.protectedMarkdown);
  return {
    protectedMarkdown: esm.protectedMarkdown,
    codeBlocks: code.blocks,
    esmBlocks: esm.esmBlocks,
  };
}

export function restoreMdxBlocks(translatedMarkdown, { codeBlocks, esmBlocks }) {
  let result = String(translatedMarkdown ?? "").replace(/\r\n/g, "\n");
  const errors = [];

  for (let i = 0; i < esmBlocks.length; i += 1) {
    const token = `__ESM_BLOCK_${i}__`;
    const matches = result.split(token).length - 1;
    if (matches !== 1) {
      errors.push(
        `Placeholder ${token} expected exactly 1 occurrence, found ${matches}`,
      );
    } else {
      result = result.replace(token, () => esmBlocks[i]);
    }
  }

  for (let i = 0; i < codeBlocks.length; i += 1) {
    const token = `__CODE_BLOCK_${i}__`;
    const matches = result.split(token).length - 1;
    if (matches !== 1) {
      errors.push(
        `Placeholder ${token} expected exactly 1 occurrence, found ${matches}`,
      );
    } else {
      result = result.replace(token, () => codeBlocks[i]);
    }
  }

  const leftoverEsm = result.match(/__ESM_BLOCK_\d+__/g);
  if (leftoverEsm && leftoverEsm.length > 0) {
    errors.push(`Unexpected leftover ESM placeholder(s): ${leftoverEsm.join(", ")}`);
  }
  const leftoverCode = result.match(/__CODE_BLOCK_\d+__/g);
  if (leftoverCode && leftoverCode.length > 0) {
    errors.push(`Unexpected leftover code placeholder(s): ${leftoverCode.join(", ")}`);
  }

  return {
    ok: errors.length === 0,
    markdown: result,
    errors,
  };
}

const URL_CHAR_RE = /[A-Za-z0-9\-._~:/?#@!$&*+,;=%()]/;

function stripTrailingUrlPunctuation(url) {
  let clean = url;
  while (clean.length > 0) {
    const prev = clean;
    clean = clean.replace(/[.,;:!?'"\]}>。、！？））」』】]+$/, "");
    while (clean.endsWith("(")) {
      const opens = (clean.match(/\(/g) ?? []).length;
      const closes = (clean.match(/\)/g) ?? []).length;
      if (opens > closes) {
        clean = clean.slice(0, -1);
      } else {
        break;
      }
    }
    while (clean.endsWith(")")) {
      const opens = (clean.match(/\(/g) ?? []).length;
      const closes = (clean.match(/\)/g) ?? []).length;
      if (closes > opens) {
        clean = clean.slice(0, -1);
      } else {
        break;
      }
    }
    if (clean === prev) break;
  }
  return clean;
}

export function extractUrls(text) {
  const input = String(text ?? "");
  const urls = new Set();
  const startRe = /https?:\/\//g;
  let match;

  while ((match = startRe.exec(input)) !== null) {
    const start = match.index;
    let pos = start + match[0].length;
    let depth = 0;

    // Paren-depth scanner: stops at unmatched ')' (e.g. Markdown links followed
    // immediately by CJK/Korean parentheticals) while preserving balanced parens.
    while (pos < input.length) {
      const ch = input[pos];
      if (!URL_CHAR_RE.test(ch)) break;
      if (ch === "(") {
        depth += 1;
      } else if (ch === ")") {
        if (depth === 0) break;
        depth -= 1;
      }
      pos += 1;
    }

    const cleaned = stripTrailingUrlPunctuation(input.slice(start, pos));
    if (cleaned.length > match[0].length) {
      urls.add(cleaned);
    }
    startRe.lastIndex = Math.max(pos, start + match[0].length);
  }

  return urls;
}

export function extractPriceTokens(text) {
  const matches =
    String(text ?? "").match(/\\?\$\d+(?:,\d{3})*(?:\.\d+)?/g) ?? [];
  return matches.map((m) => (m.startsWith("\\$") ? m.slice(1) : m)).sort();
}

export function findLinesWithUnescapedMultiDollar(markdown) {
  const { protectedMarkdown } = protectMdxBlocks(markdown);
  const badLines = [];
  for (const [idx, rawLine] of protectedMarkdown.split("\n").entries()) {
    const noInlineCode = rawLine.replace(/`[^`\n]+`/g, " ");
    const unescaped = noInlineCode.match(/(?<!\\)\$/g) ?? [];
    if (unescaped.length >= 2) {
      badLines.push(`L${idx + 1}: ${rawLine.trim().slice(0, 120)}`);
    }
  }
  return badLines;
}

export function extractMarkdownTables(markdown) {
  const { protectedMarkdown } = protectMdxBlocks(markdown);
  const lines = protectedMarkdown.split("\n");
  const tables = [];

  const splitRowCells = (row) => {
    let trimmed = row.trim();
    if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
    if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
    return trimmed.split(/(?<!\\)\|/).length;
  };

  const isSeparatorLine = (line) =>
    /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);

  let i = 0;
  while (i < lines.length - 1) {
    if (lines[i].includes("|") && isSeparatorLine(lines[i + 1])) {
      const rowCols = [splitRowCells(lines[i]), splitRowCells(lines[i + 1])];
      let j = i + 2;
      while (j < lines.length && lines[j].trim() !== "" && lines[j].includes("|")) {
        rowCols.push(splitRowCells(lines[j]));
        j += 1;
      }
      tables.push({ rowCount: rowCols.length, columnCounts: rowCols });
      i = j;
    } else {
      i += 1;
    }
  }
  return tables;
}

export function extractHeadingAnchors(markdown) {
  const { protectedMarkdown } = protectMdxBlocks(markdown);
  const ids = [];
  for (const line of protectedMarkdown.split("\n")) {
    if (/^#{2,6}\s+/.test(line)) {
      const m = line.match(/\{#([A-Za-z0-9_-]+)\}\s*$/);
      if (m) ids.push(m[1]);
    }
  }
  return ids;
}

export function extractInlineCodeSpans(markdown) {
  const { protectedMarkdown } = protectMdxBlocks(markdown);
  const spans = [];
  for (const m of protectedMarkdown.matchAll(/`([^`\n]+)`/g)) {
    spans.push(m[1]);
  }
  return spans;
}

export function extractInternalMarkdownLinks(markdown) {
  const { protectedMarkdown } = protectMdxBlocks(markdown);
  const noInlineCode = protectedMarkdown.replace(/`[^`\n]+`/g, " ");
  const links = [];
  for (const m of noInlineCode.matchAll(/\]\((\/[^)\s]+|#[^)\s]+)\)/g)) {
    links.push(m[1]);
  }
  return links.sort();
}

/**
 * Scan JSX opening, closing, and self-closing tags outside code blocks, ESM blocks,
 * and inline backtick spans. Preserves technical attributes for strict validation.
 */
export function extractJsxStructure(markdown) {
  const { protectedMarkdown } = protectMdxBlocks(markdown);
  const input = protectedMarkdown.replace(/`[^`\n]+`/g, " ");

  const tagCounts = Object.create(null);
  const preservedAttrs = {
    src: [],
    href: [],
    icon: [],
    cols: [],
    good: [],
    style: [],
  };
  const syntaxErrors = [];

  let i = 0;
  while (i < input.length) {
    if (input[i] !== "<") {
      i += 1;
      continue;
    }

    // Skip MDX comments or non-tag '<' (e.g. '< 5' or '<=')
    const tagStartMatch = input
      .slice(i)
      .match(/^<(\/)?([A-Za-z][A-Za-z0-9_.-]*)(?=[\s/>])/);
    if (!tagStartMatch) {
      i += 1;
      continue;
    }

    const isClosing = Boolean(tagStartMatch[1]);
    const tagName = tagStartMatch[2];
    let pos = i + tagStartMatch[0].length;
    let braceDepth = 0;
    let quote = null;
    let escaped = false;
    let foundEnd = false;

    while (pos < input.length) {
      const ch = input[pos];
      if (quote) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === quote) {
          quote = null;
        }
        pos += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        pos += 1;
        continue;
      }
      if (ch === "{") {
        braceDepth += 1;
        pos += 1;
        continue;
      }
      if (ch === "}") {
        braceDepth = Math.max(0, braceDepth - 1);
        pos += 1;
        continue;
      }
      if (ch === ">" && braceDepth === 0) {
        foundEnd = true;
        break;
      }
      pos += 1;
    }

    if (!foundEnd) {
      syntaxErrors.push(`Unclosed JSX tag <${isClosing ? "/" : ""}${tagName}>`);
      break;
    }

    const rawTag = input.slice(i, pos + 1);
    const isSelfClosing = !isClosing && /\/\s*>$/.test(rawTag);
    const key = isClosing
      ? `</${tagName}>`
      : isSelfClosing
        ? `<${tagName}/>`
        : `<${tagName}>`;
    tagCounts[key] = (tagCounts[key] ?? 0) + 1;

    if (!isClosing) {
      const inner = rawTag
        .slice(tagStartMatch[0].length, rawTag.length - (isSelfClosing ? 2 : 1))
        .trim();
      parseJsxAttributes(inner, tagName, preservedAttrs, syntaxErrors);
    }

    i = pos + 1;
  }

  for (const attr of Object.keys(preservedAttrs)) {
    preservedAttrs[attr].sort();
  }

  return { tagCounts, preservedAttrs, syntaxErrors };
}

function parseJsxAttributes(inner, tagName, preservedAttrs, syntaxErrors) {
  let pos = 0;
  while (pos < inner.length) {
    while (pos < inner.length && /\s/.test(inner[pos])) pos += 1;
    if (pos >= inner.length) break;
    const nameMatch = inner.slice(pos).match(/^([A-Za-z_][A-Za-z0-9_-]*)/);
    if (!nameMatch) {
      pos += 1;
      continue;
    }
    const attrName = nameMatch[1];
    pos += attrName.length;
    while (pos < inner.length && /\s/.test(inner[pos])) pos += 1;
    if (inner[pos] !== "=") {
      continue;
    }
    pos += 1;
    while (pos < inner.length && /\s/.test(inner[pos])) pos += 1;

    let attrVal = "";
    if (inner[pos] === '"' || inner[pos] === "'") {
      const q = inner[pos];
      pos += 1;
      const start = pos;
      let esc = false;
      while (pos < inner.length) {
        if (esc) {
          esc = false;
        } else if (inner[pos] === "\\") {
          esc = true;
        } else if (inner[pos] === q) {
          break;
        }
        pos += 1;
      }
      if (pos >= inner.length) {
        syntaxErrors.push(`Unterminated string attribute ${attrName} on <${tagName}>`);
        break;
      }
      attrVal = inner.slice(start, pos);
      pos += 1;
    } else if (inner[pos] === "{") {
      const start = pos;
      let depth = 0;
      let q = null;
      let esc = false;
      while (pos < inner.length) {
        const ch = inner[pos];
        if (q) {
          if (esc) esc = false;
          else if (ch === "\\") esc = true;
          else if (ch === q) q = null;
        } else if (ch === '"' || ch === "'" || ch === "`") {
          q = ch;
        } else if (ch === "{") {
          depth += 1;
        } else if (ch === "}") {
          depth -= 1;
          if (depth === 0) {
            pos += 1;
            break;
          }
        }
        pos += 1;
      }
      attrVal = inner.slice(start, pos).replace(/\s+/g, " ").trim();
    }

    if (Object.prototype.hasOwnProperty.call(preservedAttrs, attrName)) {
      preservedAttrs[attrName].push(`${tagName}.${attrName}=${attrVal}`);
    }
  }
}

export function verifyTargetScript(text, locale) {
  const { protectedMarkdown } = protectMdxBlocks(text);
  const stripped = protectedMarkdown
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/`[^`\n]+`/g, " ");

  switch (locale) {
    case "ar": {
      const count = (stripped.match(/[\u0600-\u06FF]/g) ?? []).length;
      if (count < 15) {
        return `Expected Arabic script characters for locale "ar" (found ${count})`;
      }
      return null;
    }
    case "ja": {
      const kanaCount = (stripped.match(/[\u3040-\u30FF]/g) ?? []).length;
      if (kanaCount < 8) {
        return `Expected Japanese Hiragana/Katakana characters for locale "ja" (found ${kanaCount})`;
      }
      return null;
    }
    case "ko": {
      const count = (stripped.match(/[\uAC00-\uD7AF]/g) ?? []).length;
      if (count < 12) {
        return `Expected Korean Hangul characters for locale "ko" (found ${count})`;
      }
      return null;
    }
    case "zh":
    case "zh-TW": {
      const hanCount = (stripped.match(/[\u4E00-\u9FFF]/g) ?? []).length;
      const kanaCount = (stripped.match(/[\u3040-\u30FF]/g) ?? []).length;
      if (hanCount < 12) {
        return `Expected Chinese Han characters for locale "${locale}" (found ${hanCount})`;
      }
      if (kanaCount > 5) {
        return `Found unexpected Japanese Kana (${kanaCount}) in Chinese locale "${locale}"`;
      }
      return null;
    }
    case "ru": {
      const count = (stripped.match(/[\u0400-\u04FF]/g) ?? []).length;
      if (count < 15) {
        return `Expected Cyrillic script characters for locale "ru" (found ${count})`;
      }
      return null;
    }
    case "th": {
      const count = (stripped.match(/[\u0E00-\u0E7F]/g) ?? []).length;
      if (count < 15) {
        return `Expected Thai script characters for locale "th" (found ${count})`;
      }
      return null;
    }
    default:
      return null;
  }
}

function multisetDiff(expectedList, actualList) {
  const counts = new Map();
  for (const item of expectedList) {
    counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  for (const item of actualList) {
    counts.set(item, (counts.get(item) ?? 0) - 1);
  }
  const missing = [];
  const missingTokens = [];
  const extra = [];
  for (const [token, delta] of counts.entries()) {
    if (delta > 0) {
      missing.push(`${token} (x${delta})`);
      missingTokens.push(token);
    }
    if (delta < 0) extra.push(`${token} (x${-delta})`);
  }
  return { missing, missingTokens, extra };
}

export function validateTranslatedPage({ enData, enBody, translated, locale }) {
  const errors = [];
  const missingTokens = new Set();

  if (!translated || typeof translated !== "object") {
    return {
      ok: false,
      errors: ["Translated payload is not an object"],
      missingTokens: [],
    };
  }

  for (const field of ["title", "description", "body"]) {
    if (typeof translated[field] !== "string" || !translated[field].trim()) {
      errors.push(`Missing non-empty translated "${field}"`);
    }
  }

  const hasSidebarTitle =
    typeof enData?.sidebarTitle === "string" && enData.sidebarTitle.trim() !== "";
  if (
    hasSidebarTitle &&
    (typeof translated.sidebarTitle !== "string" || !translated.sidebarTitle.trim())
  ) {
    errors.push(`Missing non-empty translated "sidebarTitle"`);
  }

  const bounds = getDescriptionBounds(locale);
  const descLen =
    typeof translated.description === "string"
      ? translated.description.trim().length
      : 0;
  if (descLen < bounds.min || descLen > bounds.max) {
    errors.push(
      `description length ${descLen} for locale "${locale}" must be between ${bounds.min} and ${bounds.max} characters`,
    );
  }

  if (
    typeof translated.body !== "string" ||
    !translated.body.trim() ||
    typeof translated.title !== "string" ||
    !translated.title.trim()
  ) {
    return { ok: false, errors, missingTokens: [] };
  }

  // Exact external URL set match outside protected code/ESM blocks
  const enProseBody = protectMdxBlocks(enBody).protectedMarkdown;
  const trProseBody = protectMdxBlocks(translated.body).protectedMarkdown;

  const enUrls = extractUrls(`${enData.description ?? ""}\n${enProseBody}`);
  const trUrls = extractUrls(`${translated.description ?? ""}\n${trProseBody}`);
  const missingUrls = [...enUrls].filter((u) => !trUrls.has(u));
  const extraUrls = [...trUrls].filter((u) => !enUrls.has(u));
  if (missingUrls.length > 0 || extraUrls.length > 0) {
    for (const u of missingUrls) missingTokens.add(u);
    errors.push(
      `External URL set mismatch` +
        (missingUrls.length ? ` (missing: ${missingUrls.join(", ")})` : "") +
        (extraUrls.length ? ` (extra: ${extraUrls.join(", ")})` : ""),
    );
  }

  // Exact internal Markdown links (pre-rewriting — must keep English targets verbatim)
  const enInternalLinks = extractInternalMarkdownLinks(enBody);
  const trInternalLinks = extractInternalMarkdownLinks(translated.body);
  const linkDiff = multisetDiff(enInternalLinks, trInternalLinks);
  if (linkDiff.missing.length > 0 || linkDiff.extra.length > 0) {
    for (const tok of linkDiff.missingTokens) missingTokens.add(tok);
    errors.push(
      `Internal Markdown link target mismatch (keep /... and #... targets verbatim in English)` +
        (linkDiff.missing.length ? ` (missing: ${linkDiff.missing.join(", ")})` : "") +
        (linkDiff.extra.length ? ` (extra: ${linkDiff.extra.join(", ")})` : ""),
    );
  }

  // Exact custom heading {#anchor-id} preservation
  const enAnchors = extractHeadingAnchors(enBody).map((id) => `{#${id}}`);
  const trAnchors = extractHeadingAnchors(translated.body).map((id) => `{#${id}}`);
  const anchorDiff = multisetDiff(enAnchors, trAnchors);
  if (anchorDiff.missing.length > 0 || anchorDiff.extra.length > 0) {
    for (const tok of anchorDiff.missingTokens) missingTokens.add(tok);
    errors.push(
      `Custom heading anchor {#id} mismatch` +
        (anchorDiff.missing.length ? ` (missing: ${anchorDiff.missing.join(", ")})` : "") +
        (anchorDiff.extra.length ? ` (extra: ${anchorDiff.extra.join(", ")})` : ""),
    );
  }

  // Exact USD $ price token multiset match + Mintlify multi-$ LaTeX guard
  const priceFields = [
    ["title", enData.title ?? "", translated.title ?? ""],
    ["description", enData.description ?? "", translated.description ?? ""],
    ["body", enProseBody, trProseBody],
  ];
  for (const [fieldName, enText, trText] of priceFields) {
    const fieldDiff = multisetDiff(
      extractPriceTokens(enText),
      extractPriceTokens(trText),
    );
    if (fieldDiff.missing.length > 0 || fieldDiff.extra.length > 0) {
      for (const tok of fieldDiff.missingTokens) missingTokens.add(tok);
      errors.push(
        `USD price token mismatch in "${fieldName}"` +
          (fieldDiff.missing.length
            ? ` (missing: ${fieldDiff.missing.join(", ")})`
            : "") +
          (fieldDiff.extra.length ? ` (extra: ${fieldDiff.extra.join(", ")})` : ""),
      );
    }
  }
  const enMultiDollar = findLinesWithUnescapedMultiDollar(enBody);
  const trMultiDollar = findLinesWithUnescapedMultiDollar(translated.body);
  if (enMultiDollar.length === 0 && trMultiDollar.length > 0) {
    errors.push(
      `Found unescaped multiple '$' signs on a line (breaks Mintlify MDX via LaTeX math; keep '\\$' escaped): ${trMultiDollar.join("; ")}`,
    );
  }

  // Exact JSX component tags & technical attributes preservation
  const enJsx = extractJsxStructure(enBody);
  const trJsx = extractJsxStructure(translated.body);
  for (const err of trJsx.syntaxErrors) {
    errors.push(`JSX syntax error: ${err}`);
  }
  const allTagKeys = new Set([
    ...Object.keys(enJsx.tagCounts),
    ...Object.keys(trJsx.tagCounts),
  ]);
  for (const tagKey of [...allTagKeys].sort()) {
    const expectedCount = enJsx.tagCounts[tagKey] ?? 0;
    const actualCount = trJsx.tagCounts[tagKey] ?? 0;
    if (expectedCount !== actualCount) {
      errors.push(
        `JSX tag count mismatch for ${tagKey}: expected ${expectedCount}, got ${actualCount}`,
      );
    }
  }
  for (const attrName of Object.keys(enJsx.preservedAttrs)) {
    const diff = multisetDiff(
      enJsx.preservedAttrs[attrName],
      trJsx.preservedAttrs[attrName],
    );
    if (diff.missing.length > 0 || diff.extra.length > 0) {
      for (const tok of diff.missingTokens) {
        const eqIdx = tok.indexOf("=");
        if (eqIdx !== -1) missingTokens.add(tok.slice(eqIdx + 1));
      }
      errors.push(
        `JSX attribute "${attrName}" mismatch` +
          (diff.missing.length ? ` (missing: ${diff.missing.join(", ")})` : "") +
          (diff.extra.length ? ` (extra: ${diff.extra.join(", ")})` : ""),
      );
    }
  }

  // Exact Markdown table count, row counts, and column counts
  const enTables = extractMarkdownTables(enBody);
  const trTables = extractMarkdownTables(translated.body);
  if (enTables.length !== trTables.length) {
    errors.push(
      `Markdown table count mismatch: expected ${enTables.length}, got ${trTables.length}`,
    );
  } else {
    for (let t = 0; t < enTables.length; t += 1) {
      if (enTables[t].rowCount !== trTables[t].rowCount) {
        errors.push(
          `Markdown table #${t + 1} row count mismatch: expected ${enTables[t].rowCount}, got ${trTables[t].rowCount}`,
        );
      } else if (
        JSON.stringify(enTables[t].columnCounts) !==
        JSON.stringify(trTables[t].columnCounts)
      ) {
        errors.push(
          `Markdown table #${t + 1} column counts mismatch: expected [${enTables[t].columnCounts.join(",")}], got [${trTables[t].columnCounts.join(",")}]`,
        );
      }
    }
  }

  // Exact inline code span set preservation (every unique EN backtick identifier stays verbatim)
  const enCodeSet = new Set(extractInlineCodeSpans(enBody));
  const trCodeSet = new Set(extractInlineCodeSpans(translated.body));
  const missingCodeSpans = [...enCodeSet].filter((s) => !trCodeSet.has(s));
  if (missingCodeSpans.length > 0) {
    for (const span of missingCodeSpans) missingTokens.add(`\`${span}\``);
    errors.push(
      `Inline code span(s) altered or dropped (keep all backtick identifiers verbatim): ${missingCodeSpans.map((s) => `\`${s}\``).join(", ")}`,
    );
  }

  // Non-English check
  const enDescTrim = String(enData.description ?? "").trim().toLowerCase();
  const trDescTrim = translated.description.trim().toLowerCase();
  if (
    trDescTrim === enDescTrim &&
    trProseBody.trim().toLowerCase() === enProseBody.trim().toLowerCase()
  ) {
    errors.push(
      "Translated description and body appear untranslated (identical to English)",
    );
  }

  // Target Unicode script verification
  const scriptError = verifyTargetScript(
    `${translated.title}\n${translated.description}\n${translated.body}`,
    locale,
  );
  if (scriptError) {
    errors.push(scriptError);
  }

  return {
    ok: errors.length === 0,
    errors,
    missingTokens: [...missingTokens],
  };
}

/**
 * Deterministically rewrite internal doc links (`](/...)` and JSX `href="/..."`)
 * to `/{langDir}/...` ONLY for translated MDX page routes.
 * Never rewrites `/images/...`, `/api-reference`, `/api-reference/...`,
 * `/openapi.json`, `/llms.txt`, external URLs, or already-prefixed links.
 * Idempotent.
 */
export function rewriteInternalLinks(mdxText, langDir, translatedPageKeys) {
  const { protectedMarkdown, codeBlocks, esmBlocks } = protectMdxBlocks(mdxText);
  const inlineSpans = [];
  const withoutInlineCode = protectedMarkdown.replace(/`[^`\n]+`/g, (match) => {
    const idx = inlineSpans.length;
    inlineSpans.push(match);
    return `__INLINE_CODE_${idx}__`;
  });

  const rewriteTarget = (rawTarget) => {
    if (!rawTarget.startsWith("/") || rawTarget.startsWith("//")) {
      return rawTarget;
    }

    const match = rawTarget.match(/^([^?#]*)(\?[^#]*)?(#.*)?$/);
    if (!match) return rawTarget;
    const rawPathname = match[1] || "/";
    const query = match[2] || "";
    const hash = match[3] || "";

    // Strip existing `/{langDir}` prefix so rewriting is a true canonical projection
    // (idempotent when included, cleanly falls back to canonical EN if excluded).
    let canonicalPathname = rawPathname;
    if (canonicalPathname === `/${langDir}`) {
      canonicalPathname = "/";
    } else if (canonicalPathname.startsWith(`/${langDir}/`)) {
      canonicalPathname = canonicalPathname.slice(langDir.length + 1);
    }

    const normalizedPath =
      canonicalPathname === "/" ? "/" : canonicalPathname.replace(/\/+$/, "");
    const pageKey =
      normalizedPath === "/"
        ? "index"
        : normalizedPath.replace(/^\//, "").replace(/\/index$/, "");

    if (!translatedPageKeys.has(pageKey)) {
      return `${normalizedPath}${query}${hash}`;
    }

    const localizedPath =
      normalizedPath === "/" ? `/${langDir}` : `/${langDir}${normalizedPath}`;
    return `${localizedPath}${query}${hash}`;
  };

  let rewritten = withoutInlineCode.replace(
    /\]\((\/[^)\s]+)\)/g,
    (_full, target) => `](${rewriteTarget(target)})`,
  );

  rewritten = rewritten.replace(
    /\bhref=(["'])(\/[^"']+)\1/g,
    (_full, quote, target) => `href=${quote}${rewriteTarget(target)}${quote}`,
  );

  rewritten = rewritten.replace(
    /__INLINE_CODE_(\d+)__/g,
    (_full, idx) => inlineSpans[Number(idx)],
  );

  const restored = restoreMdxBlocks(rewritten, { codeBlocks, esmBlocks });
  if (!restored.ok) {
    throw new Error(
      `Failed to restore blocks during link rewrite: ${restored.errors.join("; ")}`,
    );
  }
  return restored.markdown;
}

/**
 * Deterministically rewrite `import ... from '/snippets/supported-models.mdx'`
 * to `'/snippets/{langDir}/supported-models.mdx'`. Idempotent.
 */
export function rewriteSnippetImports(mdxText, langDir) {
  return String(mdxText ?? "").replace(
    /(^import\s+[^\n]+\s+from\s+)(["'])\/snippets\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(supported-(?:llm-)?models)\.mdx\2/gm,
    `$1$2/snippets/${langDir}/$3.mdx$2`,
  );
}

/**
 * Extract all translatable English MDX page keys from `docs.json`
 * (every page inside non-OpenAPI tabs).
 */
export function extractTranslatablePages(docsJson) {
  const pages = [];
  const seen = new Set();

  function walkPages(entries) {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (typeof entry === "string") {
        // Skip OpenAPI method specs like "GET /v1/models"
        if (/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\//.test(entry)) {
          continue;
        }
        if (!seen.has(entry)) {
          seen.add(entry);
          pages.push(entry);
        }
      } else if (entry && typeof entry === "object") {
        if (Array.isArray(entry.pages)) walkPages(entry.pages);
        if (Array.isArray(entry.groups)) walkPages(entry.groups);
      }
    }
  }

  const nav = docsJson?.navigation ?? {};
  const tabs = Array.isArray(nav.tabs) ? nav.tabs : [];
  for (const tab of tabs) {
    // OpenAPI tabs (e.g. API Reference) stay canonical English
    if (tab?.openapi || tab?.href) continue;
    walkPages(tab?.pages);
    walkPages(tab?.groups);
  }
  if (tabs.length === 0) {
    walkPages(nav.groups);
    walkPages(nav.pages);
  }

  return pages;
}

/**
 * Extract all localizable UI/navigation strings from `docs.json` +
 * supported-models table headers & modality labels.
 */
export function extractUiStrings(docsJson) {
  const ui = {};

  const add = (key, value) => {
    if (typeof value === "string" && value.trim()) {
      ui[key] = value.trim();
    }
  };

  for (const link of docsJson?.navbar?.links ?? []) {
    if (link?.label) add(`nav.navbar.${link.label}`, link.label);
  }
  if (docsJson?.navbar?.primary?.label) {
    add(`nav.navbar.${docsJson.navbar.primary.label}`, docsJson.navbar.primary.label);
  }

  for (const anchor of docsJson?.navigation?.global?.anchors ?? []) {
    if (anchor?.anchor) add(`nav.anchor.${anchor.anchor}`, anchor.anchor);
  }

  function walkGroups(entries) {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (entry && typeof entry === "object") {
        if (entry.group) add(`nav.group.${entry.group}`, entry.group);
        if (Array.isArray(entry.pages)) walkGroups(entry.pages);
        if (Array.isArray(entry.groups)) walkGroups(entry.groups);
      }
    }
  }

  for (const tab of docsJson?.navigation?.tabs ?? []) {
    if (tab?.tab) add(`nav.tab.${tab.tab}`, tab.tab);
    if (!tab?.openapi && !tab?.href) {
      walkGroups(tab?.pages);
      walkGroups(tab?.groups);
    }
  }

  for (const col of docsJson?.footer?.links ?? []) {
    if (col?.header) add(`nav.footer.header.${col.header}`, col.header);
    for (const item of col?.items ?? []) {
      if (item?.label) add(`nav.footer.item.${item.label}`, item.label);
    }
  }

  for (const header of SUPPORTED_MODELS_HEADERS) {
    add(`supportedModels.header.${header}`, header);
  }
  for (const typeName of SUPPORTED_MODELS_TYPES) {
    add(`supportedModels.type.${typeName}`, typeName);
  }

  for (const header of new Set(SUPPORTED_LLM_TABLE_HEADERS.flat())) {
    add(`supportedLlmModels.header.${header}`, header);
  }
  for (const value of ["Yes", "No"]) add(`supportedLlmModels.value.${value}`, value);
  add("supportedLlmModels.heading.capabilities", "Model Capabilities");

  return ui;
}

export function validateTranslatedUiEntries(sourceSubset, translatedMap, locale) {
  const errors = [];
  const allTranslatedValues = [];
  const safeTranslated =
    translatedMap && typeof translatedMap === "object" ? translatedMap : {};

  for (const key of Object.keys(safeTranslated)) {
    if (!Object.prototype.hasOwnProperty.call(sourceSubset, key)) {
      errors.push(`Unexpected UI key "${key}" not present in source subset`);
    }
  }

  for (const [key] of Object.entries(sourceSubset)) {
    const trVal = Object.prototype.hasOwnProperty.call(safeTranslated, key)
      ? safeTranslated[key]
      : undefined;
    if (typeof trVal !== "string" || !trVal.trim()) {
      errors.push(`Missing non-empty translation for UI key "${key}"`);
      continue;
    }
    if (/[\r\n]/.test(trVal)) {
      errors.push(`UI key "${key}" must be a single line`);
    }
    allTranslatedValues.push(trVal);
  }

  if (allTranslatedValues.length >= 6) {
    const scriptError = verifyTargetScript(allTranslatedValues.join("\n"), locale);
    if (scriptError) {
      errors.push(scriptError);
    }
  }

  return { ok: errors.length === 0, errors };
}

export function loadManifest(cacheDir) {
  const manifestPath = path.join(cacheDir, MANIFEST_FILENAME);
  if (!fs.existsSync(manifestPath)) {
    return { version: TRANSLATION_SCHEMA_VERSION, locales: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (parsed && typeof parsed === "object" && typeof parsed.locales === "object") {
      return {
        version: TRANSLATION_SCHEMA_VERSION,
        locales: parsed.locales,
      };
    }
  } catch {
    // Fall back to empty manifest if corrupted
  }
  return { version: TRANSLATION_SCHEMA_VERSION, locales: {} };
}

export function saveManifest(cacheDir, manifest) {
  const sortedLocales = {};
  for (const loc of Object.keys(manifest.locales ?? {}).sort()) {
    const entry = manifest.locales[loc] ?? {};
    const sortedPages = {};
    for (const rel of Object.keys(entry.pages ?? {}).sort()) {
      sortedPages[rel] = entry.pages[rel];
    }
    const sortedUi = {};
    for (const key of Object.keys(entry.ui ?? {}).sort()) {
      sortedUi[key] = entry.ui[key];
    }
    sortedLocales[loc] = {
      pages: sortedPages,
      ui: sortedUi,
    };
  }
  const out = {
    version: TRANSLATION_SCHEMA_VERSION,
    locales: sortedLocales,
  };
  writeFileAtomic(
    path.join(cacheDir, MANIFEST_FILENAME),
    `${JSON.stringify(out, null, 2)}\n`,
  );
}

function buildPageSystemPrompt(localeMeta, bounds, hasSidebarTitle) {
  return [
    `You are a senior technical documentation localization editor translating Mintlify MDX developer docs for Protoface (docs.protoface.com) from English into ${localeMeta.englishName} (${localeMeta.nativeName}, BCP-47: ${localeMeta.hreflang}).`,
    "",
    "STRICT TECHNICAL & MDX RULES:",
    "1. Preserve ALL brand, product, and platform names verbatim: Protoface, Protoface API, Protoface Realtime, LiveKit, LiveKit Agents, Pipecat, Agora, Vapi, OpenAI Realtime, ComfyUI, Codex, Claude Code, Cursor, Seedance 2.5, MiniMax H3, Gemini Live, Discourse, GitHub.",
    "2. Preserve EVERY inline backtick code span (`...`), API endpoint (`POST /v1/run/{model_id}`, `GET /v1/models`, etc.), HTTP status/header, error code (`missing_authorization`, `run.operation_required`, etc.), environment variable (`PROTOFACE_API_KEY`, `LIVEKIT_URL`), CLI command (`uvx protoface-mcp@latest`, `pip install ...`, `npm install ...`), model ID, and JSON field name character-for-character verbatim.",
    "3. Preserve EVERY `__CODE_BLOCK_N__` and `__ESM_BLOCK_N__` placeholder verbatim on its own line in the exact same position. Do NOT translate, rename, duplicate, or drop any placeholder.",
    "4. Preserve EVERY external URL (`https://...`) and EVERY internal Markdown link target (`](/...)`, `](#...)`) character-for-character verbatim in English. Translate ONLY the visible link label `[...]` — NEVER prepend a language code like `/es/` and NEVER translate `#anchor` slugs.",
    "5. Preserve EVERY custom heading anchor ID `{#...}` verbatim at the end of its heading (for example: `## Create an avatar {#create-an-avatar}` -> `## Crear un avatar {#create-an-avatar}`).",
    "6. Preserve EVERY JSX/MDX component tag and structure (`<Columns>`, `<Frame>`, `<Shot>`, `<Card>`, `<CodeGroup>`, `<Info>`, `<SupportedModels />`, `<div>`, `<img>`) with exact opening/closing/self-closing balance. Preserve `src`, `href`, `icon`, `cols`, `good`, and `style` attributes 100% verbatim (including `good={true}` and `good={false}`!). Translate ONLY human-readable text props (`caption`, `title`, `alt`, `verdict`) and element inner prose.",
    "7. Preserve EVERY USD `$` amount character-for-character verbatim (e.g. `$0.01`, `\\$100`, `\\$499.99`, `\\$3,000`). Keep backslash-escaped `\\$` whenever English uses `\\$` (two unescaped `$` signs on one line break Mintlify via LaTeX math).",
    "8. Preserve EVERY Markdown table with the exact same number of tables, rows, and pipe (`|`) columns per row.",
    `9. Frontmatter: \`description\` must be concise natural ${localeMeta.englishName} between ${bounds.min} and ${bounds.max} characters (inclusive). ${hasSidebarTitle ? "Translate `sidebarTitle` concisely." : "Return an empty string \"\" for `sidebarTitle`."}`,
    "10. Style: direct, concrete, developer-first technical prose matching the English source. Zero filler, zero invented facts.",
  ].join("\n");
}

function buildUiSystemPrompt(localeMeta) {
  return [
    `You are localizing concise navigation and table labels for Protoface developer documentation (docs.protoface.com) from English into ${localeMeta.englishName} (${localeMeta.nativeName}, BCP-47: ${localeMeta.hreflang}).`,
    "",
    "STRICT RULES:",
    "1. Return an entry in `items` for EVERY input key with the exact same `key` string.",
    "2. Keep each label short, idiomatic, single-line, and natural for developer docs navigation/tables.",
    "3. Keep `API` and `3D` standard for developer docs in the target language (e.g. keep `3D` as `3D` where standard).",
    "4. Keep brand names like `Protoface` verbatim if present.",
  ].join("\n");
}

function extractResponseText(apiJson) {
  if (typeof apiJson?.output_text === "string" && apiJson.output_text.trim()) {
    return apiJson.output_text;
  }
  if (Array.isArray(apiJson?.output)) {
    for (const item of apiJson.output) {
      if (item?.type === "message" && Array.isArray(item.content)) {
        for (const part of item.content) {
          if (part?.type === "refusal") {
            throw new Error(`Model refused request: ${part.refusal ?? "unknown"}`);
          }
          if (part?.type === "output_text" && typeof part.text === "string") {
            return part.text;
          }
        }
      }
    }
  }
  throw new Error(
    `Unexpected OpenAI Responses payload (status=${apiJson?.status ?? "unknown"})`,
  );
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseStructuredJson(rawText) {
  if (typeof rawText !== "string") {
    throw new SyntaxError("Structured JSON output must be a string");
  }
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new SyntaxError("Structured JSON output is empty");
  }

  let directError = null;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
    throw new SyntaxError(
      `Expected top-level JSON object, got ${parsed === null ? "null" : Array.isArray(parsed) ? "array" : typeof parsed}`,
    );
  } catch (err) {
    if (
      err instanceof SyntaxError &&
      err.message.startsWith("Expected top-level JSON object")
    ) {
      throw err;
    }
    directError = err;
  }

  let searchFrom = 0;
  while (searchFrom < trimmed.length) {
    const start = trimmed.indexOf("{", searchFrom);
    if (start === -1) break;

    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;

    for (let i = start; i < trimmed.length; i += 1) {
      const ch = trimmed[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === "{") {
        depth += 1;
      } else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }

    if (end === -1) {
      if (/^\{\s*(?:"|\})/.test(trimmed.slice(start))) {
        break;
      }
      searchFrom = start + 1;
      continue;
    }

    try {
      const parsed = JSON.parse(trimmed.slice(start, end + 1));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // Ignore non-JSON brace groups in leading prose
    }

    if (start === 0) break;
    searchFrom = end + 1;
  }

  throw new SyntaxError(
    `Failed to parse structured JSON object: ${directError?.message ?? "invalid JSON"}`,
  );
}

async function callOpenAiStructured({
  apiKey,
  model,
  schemaName,
  schema,
  messages,
  usageTracker,
  reasoningEffort = "none",
}) {
  const maxHttpRetries = 4;
  const maxStructuredRetries = 3;
  let httpRetries = 0;
  let structuredRetries = 0;
  let currentReasoningEffort = reasoningEffort;
  let reasoningLowRejected = false;
  let lastError = null;

  while (true) {
    try {
      const res = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          reasoning: { effort: currentReasoningEffort },
          input: messages,
          text: {
            format: {
              type: "json_schema",
              name: schemaName,
              strict: true,
              schema,
            },
          },
        }),
        signal: AbortSignal.timeout(120_000),
      });

      const rawText = await res.text();
      let json = null;
      try {
        json = JSON.parse(rawText);
      } catch {
        json = null;
      }

      if (!res.ok) {
        const errMsg =
          json?.error?.message || `HTTP ${res.status}: ${rawText.slice(0, 240)}`;
        if (
          res.status === 400 &&
          currentReasoningEffort !== "none" &&
          !reasoningLowRejected &&
          /reasoning|effort/i.test(errMsg)
        ) {
          reasoningLowRejected = true;
          currentReasoningEffort = "none";
          continue;
        }
        const retryable = res.status === 429 || res.status >= 500;
        if (retryable && httpRetries < maxHttpRetries) {
          const retryAfter = Number(res.headers.get("retry-after"));
          const backoffMs =
            Number.isFinite(retryAfter) && retryAfter > 0
              ? retryAfter * 1000
              : Math.min(30_000, 1000 * 2 ** httpRetries + Math.random() * 500);
          httpRetries += 1;
          await sleep(backoffMs);
          continue;
        }
        throw new Error(`OpenAI API error (${res.status}): ${errMsg}`);
      }

      if (json?.usage) {
        usageTracker.apiCalls += 1;
        usageTracker.inputTokens += json.usage.input_tokens ?? 0;
        usageTracker.cachedTokens +=
          json.usage.input_tokens_details?.cached_tokens ?? 0;
        usageTracker.outputTokens += json.usage.output_tokens ?? 0;
      } else {
        usageTracker.apiCalls += 1;
      }

      if (!json || typeof json !== "object") {
        const malformedErr = new SyntaxError(
          `OpenAI returned non-JSON HTTP ${res.status} response body`,
        );
        malformedErr.retryableStructured = true;
        throw malformedErr;
      }

      if (json.status === "incomplete") {
        const reason = json.incomplete_details?.reason ?? "unknown";
        const incompleteErr = new Error(
          `OpenAI response incomplete (reason=${reason})`,
        );
        incompleteErr.retryableStructured = true;
        throw incompleteErr;
      }

      const outputText = extractResponseText(json);
      return parseStructuredJson(outputText);
    } catch (err) {
      lastError = err;
      const isStructuredFailure =
        err instanceof SyntaxError || err?.retryableStructured === true;
      if (isStructuredFailure && structuredRetries < maxStructuredRetries) {
        structuredRetries += 1;
        if (!reasoningLowRejected && currentReasoningEffort === "none") {
          currentReasoningEffort = "low";
        }
        const backoffMs = Math.min(
          10_000,
          1000 * structuredRetries + Math.random() * 400,
        );
        await sleep(backoffMs);
        continue;
      }

      const isNetworkOrTimeout =
        err?.name === "TimeoutError" ||
        err?.name === "AbortError" ||
        err?.cause?.code === "ECONNRESET" ||
        err?.cause?.code === "ETIMEDOUT" ||
        err instanceof TypeError;
      if (isNetworkOrTimeout && httpRetries < maxHttpRetries) {
        const backoffMs = Math.min(
          20_000,
          1000 * 2 ** httpRetries + Math.random() * 400,
        );
        httpRetries += 1;
        await sleep(backoffMs);
        continue;
      }
      throw lastError;
    }
  }
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (true) {
      const idx = nextIndex;
      nextIndex += 1;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const count = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: count }, () => runWorker()));
  return results;
}

export function formatHintLineForToken(line, tokenRe) {
  const maxFullLen = 420;
  if (line.length <= maxFullLen) {
    return line;
  }
  const labelMatch = line.match(/^(\[[^\]]+\]\s*)/);
  const label = labelMatch ? labelMatch[1] : "";
  const content = label ? line.slice(label.length) : line;

  const globalRe = new RegExp(tokenRe.source, "g");
  const windows = [];
  let match;
  while ((match = globalRe.exec(content)) !== null) {
    const start = Math.max(0, match.index - 80);
    const end = Math.min(content.length, match.index + match[0].length + 80);
    if (windows.length > 0 && start <= windows[windows.length - 1][1] + 10) {
      windows[windows.length - 1][1] = Math.max(
        windows[windows.length - 1][1],
        end,
      );
    } else {
      windows.push([start, end]);
    }
    if (match[0].length === 0) break;
  }

  if (windows.length === 0) {
    return `${line.slice(0, maxFullLen - 3)}...`;
  }

  const snippets = windows.map(([start, end]) => {
    const prefix = start > 0 ? "..." : "";
    const suffix = end < content.length ? "..." : "";
    return `${prefix}${content.slice(start, end)}${suffix}`;
  });
  return `${label}${snippets.join(" / ")}`;
}

export function buildMissingTokenHints(enData, enBody, missingTokens) {
  const hints = [];
  const fullEn = [
    `[title] ${enData.title ?? ""}`,
    `[description] ${enData.description ?? ""}`,
    ...(String(enBody ?? "")
      .split("\n")
      .map((line, i) => `[body L${i + 1}] ${line}`)),
  ];

  const uniqueTokens = new Set();
  for (const rawTok of missingTokens ?? []) {
    const tok = String(rawTok ?? "").trim();
    if (tok) uniqueTokens.add(tok);
  }

  for (const tok of uniqueTokens) {
    const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = tok.startsWith("$")
      ? new RegExp(`${escaped}(?![\\d.]|,\\d{3})`)
      : new RegExp(escaped);
    const globalRe = new RegExp(re.source, "g");
    const matchedEntries = [];
    let totalOccurrences = 0;
    for (const line of fullEn) {
      const count = (line.match(globalRe) ?? []).length;
      if (count > 0) {
        totalOccurrences += count;
        matchedEntries.push({ line, count });
      }
    }
    const matchingLines = matchedEntries
      .slice(0, 12)
      .map(({ line, count }) => {
        const snippet = formatHintLineForToken(line, re);
        return count > 1 ? `${snippet} (${count}x on this line)` : snippet;
      });
    if (matchingLines.length > 0) {
      hints.push(
        `Source locations containing "${tok}" (${totalOccurrences} total occurrence(s) in English — keep verbatim in EVERY matching location):\n  - ${matchingLines.join("\n  - ")}`,
      );
    }
  }

  return hints;
}

async function translateSinglePage({
  enPage,
  locale,
  apiKey,
  model,
  usageTracker,
}) {
  const localeMeta = LOCALE_INFO[locale];
  const bounds = getDescriptionBounds(locale);
  const protectedBlocks = protectMdxBlocks(enPage.body);
  const hasSidebarTitle =
    typeof enPage.data?.sidebarTitle === "string" &&
    enPage.data.sidebarTitle.trim() !== "";

  const userPayload = {
    targetLocale: locale,
    targetLanguage: `${localeMeta.englishName} (${localeMeta.nativeName})`,
    descriptionLengthBounds: bounds,
    title: enPage.data.title,
    sidebarTitle: hasSidebarTitle ? enPage.data.sidebarTitle : "",
    description: enPage.data.description,
    body: protectedBlocks.protectedMarkdown,
  };

  const baseMessages = [
    {
      role: "system",
      content: buildPageSystemPrompt(localeMeta, bounds, hasSidebarTitle),
    },
    { role: "user", content: JSON.stringify(userPayload) },
  ];

  const maxValidationRetries = 3;
  let lastErrors = [];
  let messages = [...baseMessages];

  for (let attempt = 0; attempt <= maxValidationRetries; attempt += 1) {
    const rawTranslated = await callOpenAiStructured({
      apiKey,
      model,
      schemaName: "mdx_page_translation",
      schema: PAGE_RESPONSE_SCHEMA,
      messages,
      usageTracker,
      reasoningEffort: attempt === 0 ? "none" : "low",
    });

    const restored = restoreMdxBlocks(rawTranslated.body ?? "", protectedBlocks);
    const candidate = {
      title: String(rawTranslated.title ?? "").trim(),
      sidebarTitle: hasSidebarTitle
        ? String(rawTranslated.sidebarTitle ?? "").trim()
        : "",
      description: String(rawTranslated.description ?? "").trim(),
      body: restored.markdown.trim(),
    };

    const validation = validateTranslatedPage({
      enData: enPage.data,
      enBody: enPage.body,
      translated: candidate,
      locale,
    });

    const combinedErrors = [...restored.errors, ...validation.errors];
    if (combinedErrors.length === 0) {
      return candidate;
    }

    lastErrors = combinedErrors;
    if (attempt < maxValidationRetries) {
      const hints = buildMissingTokenHints(
        enPage.data,
        enPage.body,
        validation.missingTokens,
      );
      messages = [
        ...baseMessages,
        { role: "assistant", content: JSON.stringify(rawTranslated) },
        {
          role: "user",
          content:
            "The previous JSON output failed automated validation. Fix EVERY issue below and return the complete corrected JSON object:\n" +
            combinedErrors.map((e, idx) => `${idx + 1}. ${e}`).join("\n") +
            (hints.length > 0 ? `\n\n${hints.join("\n\n")}` : ""),
        },
      ];
    }
  }

  throw new Error(
    `Validation failed for ${locale}/${enPage.relPath} after ${maxValidationRetries + 1} attempts:\n  - ${lastErrors.join("\n  - ")}`,
  );
}

async function translateUiSubset({
  locale,
  sourceSubset,
  apiKey,
  model,
  usageTracker,
}) {
  const localeMeta = LOCALE_INFO[locale];
  const inputItems = Object.entries(sourceSubset).map(([key, value]) => ({
    key,
    value,
  }));

  const baseMessages = [
    { role: "system", content: buildUiSystemPrompt(localeMeta) },
    {
      role: "user",
      content: JSON.stringify({
        targetLocale: locale,
        targetLanguage: `${localeMeta.englishName} (${localeMeta.nativeName})`,
        items: inputItems,
      }),
    },
  ];

  const maxValidationRetries = 3;
  let lastErrors = [];
  let messages = [...baseMessages];

  for (let attempt = 0; attempt <= maxValidationRetries; attempt += 1) {
    const raw = await callOpenAiStructured({
      apiKey,
      model,
      schemaName: "docs_ui_translation",
      schema: UI_RESPONSE_SCHEMA,
      messages,
      usageTracker,
      reasoningEffort: attempt === 0 ? "none" : "low",
    });

    const map = Object.create(null);
    const duplicateKeys = [];
    if (Array.isArray(raw?.items)) {
      for (const item of raw.items) {
        if (
          item &&
          typeof item.key === "string" &&
          typeof item.value === "string"
        ) {
          if (Object.prototype.hasOwnProperty.call(map, item.key)) {
            duplicateKeys.push(item.key);
          }
          map[item.key] = item.value.trim();
        }
      }
    }

    const validation = validateTranslatedUiEntries(sourceSubset, map, locale);
    const combinedErrors = [
      ...duplicateKeys.map((k) => `Duplicate UI key "${k}" in response`),
      ...validation.errors,
    ];
    if (combinedErrors.length === 0) {
      const filtered = {};
      for (const key of Object.keys(sourceSubset)) {
        filtered[key] = map[key];
      }
      return filtered;
    }

    lastErrors = combinedErrors;
    if (attempt < maxValidationRetries) {
      messages = [
        ...baseMessages,
        { role: "assistant", content: JSON.stringify(raw) },
        {
          role: "user",
          content:
            "The previous JSON output failed automated validation. Fix EVERY issue below and return the complete corrected JSON object:\n" +
            combinedErrors.map((e, idx) => `${idx + 1}. ${e}`).join("\n"),
        },
      ];
    }
  }

  throw new Error(
    `UI translation validation failed for ${locale} after ${maxValidationRetries + 1} attempts:\n  - ${lastErrors.join("\n  - ")}`,
  );
}

function normalizeFileArg(raw) {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/^\.?\//, "");
  if (!cleaned) return "";
  return cleaned.endsWith(".mdx") ? cleaned : `${cleaned}.mdx`;
}

export function parseCliArgs(argv) {
  const envConcurrency = Number.parseInt(
    process.env.OPENAI_TRANSLATION_CONCURRENCY ?? "",
    10,
  );
  const defaultConcurrency =
    Number.isFinite(envConcurrency) && envConcurrency >= 1 && envConcurrency <= 50
      ? envConcurrency
      : DEFAULT_CONCURRENCY;

  const opts = {
    locales: [...TARGET_LOCALES],
    files: null,
    concurrency: defaultConcurrency,
    cacheDir: DEFAULT_CACHE_DIR,
    docsRoot: REPO_ROOT,
    dryRun: false,
    check: false,
    uiOnly: false,
    pagesOnly: false,
    force: false,
  };

  for (const arg of argv) {
    if (arg.startsWith("--locales=")) {
      const list = arg
        .slice("--locales=".length)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const loc of list) {
        if (!LOCALE_INFO[loc]) {
          throw new Error(
            `Unknown target locale "${loc}". Valid target locales: ${TARGET_LOCALES.join(", ")}`,
          );
        }
      }
      opts.locales = [...new Set(list)];
    } else if (arg.startsWith("--file=")) {
      const list = arg
        .slice("--file=".length)
        .split(",")
        .map(normalizeFileArg)
        .filter(Boolean);
      opts.files = new Set(list);
    } else if (arg.startsWith("--concurrency=")) {
      const n = Number.parseInt(arg.slice("--concurrency=".length), 10);
      if (!Number.isFinite(n) || n < 1 || n > 50) {
        throw new Error("--concurrency must be an integer between 1 and 50");
      }
      opts.concurrency = n;
    } else if (arg.startsWith("--cache-dir=")) {
      const dir = arg.slice("--cache-dir=".length).trim();
      if (!dir) throw new Error("--cache-dir requires a non-empty path");
      opts.cacheDir = path.resolve(dir);
    } else if (arg.startsWith("--docs-root=")) {
      const dir = arg.slice("--docs-root=".length).trim();
      if (!dir) throw new Error("--docs-root requires a non-empty path");
      opts.docsRoot = path.resolve(dir);
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--check") {
      opts.check = true;
    } else if (arg === "--ui-only") {
      opts.uiOnly = true;
    } else if (arg === "--pages-only") {
      opts.pagesOnly = true;
    } else if (arg === "--force") {
      opts.force = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "Usage: node scripts/translate-docs.mjs [options]",
          "",
          "Options:",
          "  --locales=es,ja,zh-TW  Target locales (default: all 18 non-EN locales)",
          "  --file=f1,f2           Only process specific English MDX file(s) (e.g. quickstart.mdx,guides/models.mdx)",
          "  --cache-dir=.i18n-cache  Directory for cached translated MDX + manifest (default: .i18n-cache)",
          "  --docs-root=.          Root directory containing English docs.json and MDX files",
          "  --concurrency=20       Parallel OpenAI requests (default: 20, or OPENAI_TRANSLATION_CONCURRENCY)",
          "  --dry-run              Plan actions without calling OpenAI or writing files",
          "  --check                Exit 1 if any translation/prune is needed (no writes)",
          "  --ui-only              Only translate docs.json/table UI labels",
          "  --pages-only           Only translate MDX pages",
          "  --force                Retranslate even when SHA-256 hash matches",
        ].join("\n"),
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  if (opts.uiOnly && opts.pagesOnly) {
    throw new Error("Cannot combine --ui-only and --pages-only");
  }

  return opts;
}

function walkMdxFiles(dir, baseDir = dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith(".")) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      results.push(...walkMdxFiles(full, baseDir));
    } else if (ent.name.endsWith(".mdx")) {
      results.push(path.relative(baseDir, full).replace(/\\/g, "/"));
    }
  }
  return results.sort();
}

function removeEmptyParentDirs(filePath, stopDir) {
  let current = path.dirname(filePath);
  const resolvedStop = path.resolve(stopDir);
  while (path.resolve(current) !== resolvedStop && path.resolve(current).startsWith(resolvedStop + path.sep)) {
    if (fs.existsSync(current) && fs.readdirSync(current).length === 0) {
      fs.rmdirSync(current);
      current = path.dirname(current);
    } else {
      break;
    }
  }
}

function estimateCostUsd(usageTracker) {
  const inputRate = Number(process.env.OPENAI_INPUT_COST_PER_1M ?? 0.1);
  const cachedRate = Number(
    process.env.OPENAI_CACHED_INPUT_COST_PER_1M ?? 0.01,
  );
  const outputRate = Number(process.env.OPENAI_OUTPUT_COST_PER_1M ?? 0.5);
  const uncachedInput = Math.max(
    0,
    usageTracker.inputTokens - usageTracker.cachedTokens,
  );
  const cost =
    (uncachedInput / 1_000_000) * inputRate +
    (usageTracker.cachedTokens / 1_000_000) * cachedRate +
    (usageTracker.outputTokens / 1_000_000) * outputRate;
  return { cost, inputRate, cachedRate, outputRate };
}

function loadEnglishPages(docsRoot, pageKeys, fileFilter) {
  const pages = [];
  for (const pageKey of pageKeys) {
    const relPath = `${pageKey}.mdx`;
    if (fileFilter && !fileFilter.has(relPath)) continue;
    const filePath = path.join(docsRoot, relPath);
    if (!fs.existsSync(filePath)) {
      throw new Error(`English page referenced in docs.json not found: ${relPath}`);
    }
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = parseMdxDocument(raw);
    const sourceHash = computePageSourceHash(parsed.data, parsed.body);
    pages.push({
      pageKey,
      relPath,
      filePath,
      data: parsed.data,
      keyOrder: parsed.keyOrder,
      body: parsed.body,
      sourceHash,
    });
  }
  if (fileFilter) {
    const found = new Set(pages.map((p) => p.relPath));
    for (const req of fileFilter) {
      if (!found.has(req)) {
        throw new Error(
          `Requested --file "${req}" is not a translatable Docs page in docs.json`,
        );
      }
    }
  }
  return pages;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const model = process.env.OPENAI_TRANSLATION_MODEL || DEFAULT_MODEL;
  const readOnly = opts.dryRun || opts.check;

  const docsJsonPath = path.join(opts.docsRoot, "docs.json");
  const docsJson = JSON.parse(fs.readFileSync(docsJsonPath, "utf8"));
  const allPageKeys = extractTranslatablePages(docsJson);
  const allPageKeySet = new Set(allPageKeys);
  const allRelPathSet = new Set(allPageKeys.map((k) => `${k}.mdx`));
  const enUi = extractUiStrings(docsJson);

  const manifest = loadManifest(opts.cacheDir);

  const summary = {
    pagesTranslated: 0,
    pagesSkipped: 0,
    pagesMetadataSynced: 0,
    pagesPruned: 0,
    pagesFailed: 0,
    uiKeysTranslated: 0,
    uiKeysSkipped: 0,
    uiKeysPruned: 0,
    uiLocalesUpdated: 0,
    uiFailed: 0,
  };
  const usageTracker = {
    apiCalls: 0,
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
  };
  const failures = [];

  // 1. Plan UI label translations
  const uiPlans = [];
  if (!opts.pagesOnly) {
    for (const locale of opts.locales) {
      const existingUi = manifest.locales[locale]?.ui ?? {};
      const nextUi = {};
      const toTranslate = {};
      let prunedCount = 0;

      for (const existingKey of Object.keys(existingUi)) {
        if (!Object.prototype.hasOwnProperty.call(enUi, existingKey)) {
          prunedCount += 1;
        }
      }

      for (const [key, enVal] of Object.entries(enUi)) {
        const hash = sha256(enVal);
        const cached = existingUi[key];
        const hasValidCached =
          cached &&
          cached.hash === hash &&
          typeof cached.value === "string" &&
          cached.value.trim() !== "";
        if (!opts.force && hasValidCached) {
          nextUi[key] = { hash, value: cached.value };
          summary.uiKeysSkipped += 1;
        } else {
          toTranslate[key] = enVal;
        }
      }

      summary.uiKeysPruned += prunedCount;
      const translateCount = Object.keys(toTranslate).length;
      uiPlans.push({
        locale,
        nextUi,
        toTranslate,
        needsApi: translateCount > 0,
        needsWrite: translateCount > 0 || prunedCount > 0,
      });
    }
  }

  // 2. Plan MDX page translations & orphan pruning
  const enPages = !opts.uiOnly
    ? loadEnglishPages(opts.docsRoot, allPageKeys, opts.files)
    : [];
  const pageTasksToTranslate = [];
  const pageMetadataSyncs = [];
  const orphanFilesToPrune = [];
  const orphanManifestEntries = [];

  if (!opts.uiOnly) {
    for (const locale of opts.locales) {
      const langDir = getLocaleDir(locale);
      const localeCacheDir = path.join(opts.cacheDir, langDir);
      const existingPagesManifest = manifest.locales[locale]?.pages ?? {};

      // Orphan pruning only when not filtered by --file
      if (!opts.files) {
        for (const cachedRel of walkMdxFiles(localeCacheDir)) {
          if (!allRelPathSet.has(cachedRel)) {
            orphanFilesToPrune.push({
              locale,
              relPath: cachedRel,
              fullPath: path.join(localeCacheDir, cachedRel),
              localeCacheDir,
            });
          }
        }
        for (const relPath of Object.keys(existingPagesManifest)) {
          if (!allRelPathSet.has(relPath)) {
            orphanManifestEntries.push({ locale, relPath });
          }
        }
      }

      for (const enPage of enPages) {
        const targetPath = path.join(localeCacheDir, enPage.relPath);
        const cachedMeta = existingPagesManifest[enPage.relPath];
        const needsSidebarTitle =
          typeof enPage.data?.sidebarTitle === "string" &&
          enPage.data.sidebarTitle.trim() !== "";
        if (
          !opts.force &&
          cachedMeta?.sourceHash === enPage.sourceHash &&
          fs.existsSync(targetPath)
        ) {
          try {
            const existingRaw = fs.readFileSync(targetPath, "utf8");
            const parsed = parseMdxDocument(existingRaw);
            const hasSidebarOk =
              !needsSidebarTitle ||
              (typeof parsed.data.sidebarTitle === "string" &&
                parsed.data.sidebarTitle.trim() !== "");
            if (
              typeof parsed.data.title === "string" &&
              parsed.data.title.trim() &&
              typeof parsed.data.description === "string" &&
              parsed.data.description.trim() &&
              hasSidebarOk &&
              parsed.body.trim()
            ) {
              const synced = syncNonTranslatableFrontmatter(
                enPage.data,
                parsed.data,
                enPage.keyOrder,
                parsed.keyOrder,
              );
              if (synced.changed) {
                pageMetadataSyncs.push({
                  locale,
                  relPath: enPage.relPath,
                  targetPath,
                  data: synced.data,
                  keyOrder: enPage.keyOrder,
                  body: parsed.body,
                });
              } else {
                summary.pagesSkipped += 1;
              }
              continue;
            }
          } catch {
            // Corrupted/unparseable cached MDX -> retranslate
          }
        }

        pageTasksToTranslate.push({
          locale,
          langDir,
          enPage,
          targetPath,
        });
      }
    }
  }

  const uiPlansNeedingApi = uiPlans.filter((p) => p.needsApi);
  const uiPlansNeedingWriteOnly = uiPlans.filter(
    (p) => p.needsWrite && !p.needsApi,
  );
  const totalPendingChanges =
    uiPlansNeedingApi.length +
    uiPlansNeedingWriteOnly.length +
    pageTasksToTranslate.length +
    pageMetadataSyncs.length +
    orphanFilesToPrune.length +
    orphanManifestEntries.length;

  console.log(
    `Translation plan (model=${model}, locales=${opts.locales.length}, concurrency=${opts.concurrency}): ` +
      `${pageTasksToTranslate.length} page(s) to translate, ${summary.pagesSkipped} skipped, ` +
      `${pageMetadataSyncs.length} metadata sync(s), ${orphanFilesToPrune.length} orphan file(s) to prune; ` +
      `${uiPlansNeedingApi.reduce((acc, p) => acc + Object.keys(p.toTranslate).length, 0)} UI key(s) to translate across ${uiPlansNeedingApi.length} locale(s), ` +
      `${summary.uiKeysSkipped} UI key(s) skipped.`,
  );

  if (readOnly) {
    if (opts.check && totalPendingChanges > 0) {
      console.error(
        `Check failed: ${totalPendingChanges} translation/sync/prune operation(s) pending.`,
      );
      process.exit(1);
    }
    console.log(
      opts.check
        ? "Check passed: all translations are up to date (0 API calls needed)."
        : "Dry run complete (0 API calls made, 0 files written).",
    );
    return;
  }

  const needsOpenAi =
    uiPlansNeedingApi.length > 0 || pageTasksToTranslate.length > 0;
  const apiKey = process.env.OPENAI_API_KEY;
  if (needsOpenAi && !apiKey) {
    console.error(
      "ERROR: OPENAI_API_KEY environment variable is required to run translations.",
    );
    process.exit(1);
  }

  const ensureLocaleManifest = (locale) => {
    if (!manifest.locales[locale]) {
      manifest.locales[locale] = { pages: {}, ui: {} };
    }
    if (!manifest.locales[locale].pages) manifest.locales[locale].pages = {};
    if (!manifest.locales[locale].ui) manifest.locales[locale].ui = {};
    return manifest.locales[locale];
  };

  // 3. Apply zero-cost operations immediately (metadata syncs, orphan pruning & write-only UI pruning)
  for (const syncTask of pageMetadataSyncs) {
    const serialized = serializeMdxDocument(
      syncTask.data,
      syncTask.body,
      syncTask.keyOrder,
    );
    writeFileAtomic(syncTask.targetPath, serialized);
    summary.pagesMetadataSynced += 1;
  }
  let manifestDirty = false;
  for (const orphan of orphanFilesToPrune) {
    if (fs.existsSync(orphan.fullPath)) {
      fs.unlinkSync(orphan.fullPath);
      removeEmptyParentDirs(orphan.fullPath, orphan.localeCacheDir);
      summary.pagesPruned += 1;
    }
    if (manifest.locales[orphan.locale]?.pages?.[orphan.relPath]) {
      delete manifest.locales[orphan.locale].pages[orphan.relPath];
      manifestDirty = true;
    }
  }
  for (const entry of orphanManifestEntries) {
    if (manifest.locales[entry.locale]?.pages?.[entry.relPath]) {
      delete manifest.locales[entry.locale].pages[entry.relPath];
      manifestDirty = true;
    }
  }
  for (const plan of uiPlansNeedingWriteOnly) {
    const locManifest = ensureLocaleManifest(plan.locale);
    locManifest.ui = plan.nextUi;
    manifestDirty = true;
    summary.uiLocalesUpdated += 1;
  }
  if (manifestDirty) {
    saveManifest(opts.cacheDir, manifest);
  }

  // 4. Execute OpenAI UI label translations
  if (uiPlansNeedingApi.length > 0) {
    await runPool(uiPlansNeedingApi, opts.concurrency, async (plan) => {
      try {
        const translatedMap = await translateUiSubset({
          locale: plan.locale,
          sourceSubset: plan.toTranslate,
          apiKey,
          model,
          usageTracker,
        });
        const mergedUi = { ...plan.nextUi };
        for (const [key, enVal] of Object.entries(plan.toTranslate)) {
          if (Object.prototype.hasOwnProperty.call(translatedMap, key)) {
            mergedUi[key] = {
              hash: sha256(enVal),
              value: translatedMap[key],
            };
          }
        }
        const locManifest = ensureLocaleManifest(plan.locale);
        locManifest.ui = mergedUi;
        saveManifest(opts.cacheDir, manifest);
        const count = Object.keys(plan.toTranslate).length;
        summary.uiKeysTranslated += count;
        summary.uiLocalesUpdated += 1;
        console.log(`  [UI] ${plan.locale}: translated ${count} key(s)`);
      } catch (err) {
        summary.uiFailed += 1;
        failures.push(`UI ${plan.locale}: ${err.message}`);
        console.error(`  [UI FAIL] ${plan.locale}: ${err.message}`);
      }
    });
  }

  // 5. Execute OpenAI MDX page translations
  if (pageTasksToTranslate.length > 0) {
    let completed = 0;
    const total = pageTasksToTranslate.length;

    await runPool(pageTasksToTranslate, opts.concurrency, async (task) => {
      try {
        const translated = await translateSinglePage({
          enPage: task.enPage,
          locale: task.locale,
          apiKey,
          model,
          usageTracker,
        });

        // Pure Mintlify frontmatter: copy any non-translatable EN frontmatter fields,
        // replace title / sidebarTitle / description ONLY (never add sourceHash/locale).
        const outData = { ...task.enPage.data };
        outData.title = translated.title;
        if (
          typeof task.enPage.data?.sidebarTitle === "string" &&
          task.enPage.data.sidebarTitle.trim() !== ""
        ) {
          outData.sidebarTitle = translated.sidebarTitle;
        } else {
          delete outData.sidebarTitle;
        }
        outData.description = translated.description;

        // Deterministic post-translation link & snippet import rewriting
        const bodyWithLinks = rewriteInternalLinks(
          translated.body,
          task.langDir,
          allPageKeySet,
        );
        const finalBody = rewriteSnippetImports(bodyWithLinks, task.langDir);

        const serialized = serializeMdxDocument(
          outData,
          finalBody,
          task.enPage.keyOrder,
        );
        writeFileAtomic(task.targetPath, serialized);

        const locManifest = ensureLocaleManifest(task.locale);
        locManifest.pages[task.enPage.relPath] = {
          sourceHash: task.enPage.sourceHash,
        };
        saveManifest(opts.cacheDir, manifest);

        summary.pagesTranslated += 1;
        completed += 1;
        console.log(
          `  [${completed}/${total}] ${task.locale}/${task.enPage.relPath} OK`,
        );
      } catch (err) {
        summary.pagesFailed += 1;
        completed += 1;
        failures.push(`${task.locale}/${task.enPage.relPath}: ${err.message}`);
        console.error(
          `  [${completed}/${total}] FAIL ${task.locale}/${task.enPage.relPath}: ${err.message}`,
        );
      }
    });
  }

  // 6. Summary
  const est = estimateCostUsd(usageTracker);
  console.log("");
  console.log("=== Translation Summary ===");
  console.log(
    `Pages:   ${summary.pagesTranslated} translated, ${summary.pagesSkipped} skipped, ` +
      `${summary.pagesMetadataSynced} metadata-synced, ${summary.pagesPruned} pruned, ${summary.pagesFailed} failed`,
  );
  console.log(
    `UI keys: ${summary.uiKeysTranslated} translated, ${summary.uiKeysSkipped} skipped, ` +
      `${summary.uiKeysPruned} pruned, ${summary.uiLocalesUpdated} locale(s) updated, ${summary.uiFailed} failed`,
  );
  console.log(
    `OpenAI:  ${usageTracker.apiCalls} API call(s) | ` +
      `input=${usageTracker.inputTokens.toLocaleString()} (cached=${usageTracker.cachedTokens.toLocaleString()}) | ` +
      `output=${usageTracker.outputTokens.toLocaleString()} | ` +
      `est. $${est.cost.toFixed(4)} USD (at $${est.inputRate}/$${est.outputRate} per 1M tok)`,
  );

  if (failures.length > 0) {
    console.error(`\nTranslation completed with ${failures.length} failure(s):`);
    for (const msg of failures) {
      console.error(`  - ${msg}`);
    }
    process.exit(1);
  }
}

const isCliEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCliEntrypoint) {
  main().catch((err) => {
    console.error(`FATAL: ${err.message}`);
    process.exit(1);
  });
}
