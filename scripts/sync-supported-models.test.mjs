import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  writeFileSync,
  readFileSync,
  rmSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  renderSupportedModels,
  renderSupportedLlmModels,
} from "./sync-supported-models.mjs";

const model = {
  id: "openai/gpt-image-2",
  display_name: "GPT Image 2",
  available: true,
  output_modalities: ["image"],
  operations: { "image.generate": {} },
};

test("publishes inference identities and types without pricing or private fields", () => {
  const output = renderSupportedModels(
    [
      {
        ...model,
        pricing: { secret: "private-price" },
        private_route: "private-route",
      },
      {
        ...model,
        id: "example/realtime",
        operations: { "realtime.session": {} },
      },
      { ...model, id: "example/internal", internal_only: true },
      { ...model, id: "example/hidden", catalog_visible: false },
      { ...model, id: "example/unavailable", available: false },
    ],
    new Set(["openai"]),
  );
  assert.match(output, /GPT Image 2/);
  assert.match(output, /images\/providers\/openai\.png/);
  assert.match(output, /\| Image \|/);
  assert.doesNotMatch(
    output,
    /private-price|private-route|realtime|internal|hidden|unavailable/,
  );
});

test("escapes MDX table content and supports multiple output types", () => {
  const output = renderSupportedModels([
    {
      ...model,
      display_name: "Image | {video}",
      output_modalities: ["video", "image", "video"],
      operations: { "image.generate": {}, "video.generate": {} },
    },
  ]);
  assert.match(output, /Image &#124; &#123;video&#125;/);
  assert.match(output, /\| Image, Video \|/);
});

test("classifies video soundtracks separately from standalone audio operations", () => {
  const output = renderSupportedModels([
    {
      ...model,
      id: "example/video",
      output_modalities: ["video", "audio"],
      operations: { "video.general": {} },
    },
    {
      ...model,
      id: "example/music",
      output_modalities: ["audio"],
      operations: { "music.generate": {} },
    },
    {
      ...model,
      id: "example/speech",
      output_modalities: ["audio"],
      operations: { "speech.generate": {} },
    },
    {
      ...model,
      id: "example/audio",
      output_modalities: ["audio"],
      operations: { "audio.generate": {} },
    },
    {
      ...model,
      id: "example/3d",
      output_modalities: ["model.3d"],
      operations: { "3d.generate": {} },
    },
    {
      ...model,
      id: "example/mixed",
      output_modalities: ["video", "audio"],
      operations: { "video.general": {}, "audio.generate": {} },
    },
  ]);
  assert.match(output, /`example\/video`.*\| Video \|/);
  for (const id of ["music", "speech", "audio"])
    assert.match(output, new RegExp("`example/" + id + "`.*\\| Audio \\|"));
  assert.match(output, /`example\/3d`.*\| 3D \|/);
  assert.match(output, /`example\/mixed`.*\| Audio, Video \|/);
});

test("includes subtitle outputs alongside Seed Audio inference operations", () => {
  const output = renderSupportedModels([
    {
      ...model,
      id: "bytedance/seed-audio-1.5",
      display_name: "Seed Audio 1.5",
      output_modalities: ["audio", "text", "video"],
      operations: {
        "audio.generate": {},
        "audio.generate.from_image": {},
        "audio.generate.from_reference": {},
        "audio.separate": {},
        "audio.extract": {},
        "video.translate": {},
      },
    },
  ]);
  assert.match(
    output,
    /`bytedance\/seed-audio-1\.5`.*\| Audio, Text, Video \|/,
  );
});

test("adds text without classifying video soundtracks as standalone audio", () => {
  const output = renderSupportedModels([
    {
      ...model,
      id: "example/subtitled-video",
      output_modalities: ["video", "audio", "text", "text"],
      operations: { "video.generate": {} },
    },
    {
      ...model,
      id: "example/mixed-subtitles",
      output_modalities: ["video", "audio", "text"],
      operations: { "video.generate": {}, "audio.generate": {} },
    },
  ]);
  assert.match(output, /`example\/subtitled-video`.*\| Text, Video \|/);
  assert.match(output, /`example\/mixed-subtitles`.*\| Audio, Text, Video \|/);
});

test("refuses an empty, duplicate, or unknown output catalog", () => {
  assert.throws(
    () => renderSupportedModels([]),
    /No supported inference models/,
  );
  assert.throws(
    () => renderSupportedModels([model, model]),
    /Duplicate model ID/,
  );
  assert.throws(
    () => renderSupportedModels([{ ...model, output_modalities: ["unknown"] }]),
    /Unknown model output type/,
  );
});

const llm = {
  id: "deepseek/deepseek-v4.1-flash-1214",
  display_name: "DeepSeek V4.1 Flash 1214",
  available: true,
  context_length: 1048576,
  max_output_tokens: 65536,
  zdr: true,
  pricing: {
    currency: "USD",
    unit: "USD per 1M tokens",
    input: 0.044,
    cached_input: 0.0012,
    output: 0.16,
  },
  capabilities: {
    tool_calling: true,
    reasoning: true,
    vision: true,
    structured_outputs: true,
  },
};

test("LLM tables publish exact retail rates, token limits and capability flags", () => {
  const output = renderSupportedLlmModels(
    [
      {
        ...llm,
        private_route: "private-route",
        pricing: { ...llm.pricing, wholesale: "private-price" },
      },
      {
        ...llm,
        id: "z-ai/glm-5.3",
        display_name: "GLM 5.3",
        capabilities: { ...llm.capabilities, vision: false },
      },
      { ...llm, id: "x/hidden", catalog_visible: false },
      { ...llm, id: "x/unavailable", available: false },
      { ...llm, id: "x/internal", internal_only: true },
    ],
    new Set(["deepseek"]),
  );
  assert.match(output, /images\/providers\/deepseek\.png/);
  assert.match(
    output,
    /\\\$0\.044 \| \\\$0\.0012 \| \\\$0\.16 \| 1,048,576 \| Yes/,
  );
  assert.match(
    output,
    /DeepSeek V4\.1 Flash 1214 \| 65,536 \| Yes \| Yes \| Yes \| Yes/,
  );
  assert.match(output, /GLM 5\.3 \| 65,536 \| Yes \| No \| Yes \| Yes/);
  assert.doesNotMatch(
    output,
    /private-route|private-price|hidden|unavailable|internal/,
  );
  assert.ok(output.indexOf("DeepSeek") < output.indexOf("GLM"));
  assert.equal(
    output,
    renderSupportedLlmModels(
      [
        { ...llm, private_route: "private-route" },
        {
          ...llm,
          id: "z-ai/glm-5.3",
          display_name: "GLM 5.3",
          capabilities: { ...llm.capabilities, vision: false },
        },
      ],
      new Set(["deepseek"]),
    ),
  );
});

test("LLM generation rejects missing or malformed financial and capability fields", () => {
  assert.throws(() => renderSupportedLlmModels([]), /No supported LLMs/);
  assert.throws(() => renderSupportedLlmModels([llm, llm]), /Duplicate LLM/);
  for (const patch of [
    { id: "invalid" },
    { display_name: "" },
    { display_name: {} },
    { context_length: 0 },
    { max_output_tokens: 1.5 },
    { max_output_tokens: llm.context_length + 1 },
    { zdr: undefined },
    { capabilities: { ...llm.capabilities, vision: undefined } },
    { pricing: { ...llm.pricing, currency: "EUR" } },
    { pricing: { ...llm.pricing, unit: "tokens" } },
    { pricing: { ...llm.pricing, input: -1 } },
    { pricing: { ...llm.pricing, cached_input: undefined } },
    { pricing: { ...llm.pricing, output: "0.16" } },
    { pricing: { ...llm.pricing, output: Infinity } },
  ])
    assert.throws(() => renderSupportedLlmModels([{ ...llm, ...patch }]));
  assert.match(
    renderSupportedLlmModels([
      { ...llm, pricing: { ...llm.pricing, cached_input: 0 } },
    ]),
    /\\\$0\.00/,
  );
});

test("LLM generation escapes MDX and leaves the media renderer unchanged", () => {
  const media = renderSupportedModels([model]);
  const output = renderSupportedLlmModels([
    { ...llm, display_name: "Model | {v2}" },
  ]);
  assert.match(output, /Model &#124; &#123;v2&#125;/);
  assert.equal(
    renderSupportedModels([
      model,
      { ...llm, operations: { responses: {} }, output_modalities: ["text"] },
    ]),
    media,
  );
});

test("CLI syncs both snippets, checks drift and validates before writing", () => {
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "protoface-model-sync-")),
  );
  try {
    for (const dir of ["scripts", "snippets", "images/providers"])
      mkdirSync(join(root, dir), { recursive: true });
    copyFileSync(
      new URL("./sync-supported-models.mjs", import.meta.url),
      join(root, "scripts/sync-supported-models.mjs"),
    );
    writeFileSync(join(root, "media.json"), JSON.stringify({ data: [model] }));
    writeFileSync(join(root, "llm.json"), JSON.stringify({ data: [llm] }));
    const args = [
      join(root, "scripts/sync-supported-models.mjs"),
      "--catalog",
      join(root, "media.json"),
      "--llm-catalog",
      join(root, "llm.json"),
    ];
    execFileSync(process.execPath, args, { stdio: "pipe" });
    execFileSync(process.execPath, [...args, "--check"], { stdio: "pipe" });
    assert.equal(
      readFileSync(join(root, "snippets/supported-models.mdx"), "utf8"),
      renderSupportedModels([model]),
    );
    assert.equal(
      readFileSync(join(root, "snippets/supported-llm-models.mdx"), "utf8"),
      renderSupportedLlmModels([llm]),
    );
    writeFileSync(join(root, "snippets/supported-llm-models.mdx"), "stale");
    assert.throws(
      () =>
        execFileSync(process.execPath, [...args, "--check"], { stdio: "pipe" }),
      /out of date/,
    );
    writeFileSync(join(root, "snippets/supported-models.mdx"), "keep-media");
    writeFileSync(join(root, "llm.json"), JSON.stringify({ data: [] }));
    assert.throws(
      () => execFileSync(process.execPath, args, { stdio: "pipe" }),
      /No supported LLMs/,
    );
    assert.equal(
      readFileSync(join(root, "snippets/supported-models.mdx"), "utf8"),
      "keep-media",
    );
    assert.equal(
      readFileSync(join(root, "snippets/supported-llm-models.mdx"), "utf8"),
      "stale",
    );
    assert.throws(
      () =>
        execFileSync(process.execPath, [args[0], "--llm-catalog"], {
          stdio: "pipe",
        }),
      /requires a JSON file/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
