const { test } = require("node:test");
const assert = require("node:assert/strict");
test("source border defaults preserve old scenes, and scene packs carry bounded editable borders", async () => {
  const { layer } = await import("../src/scene-model.js");
  const { validatePack } = await import("../src/design.js");
  const { borderSettings, BORDER_STYLES } = await import(
    "../src/source-border.js"
  );
  assert.equal(layer({}).border, undefined);
  assert.equal(layer({ border: { style: "missing" } }).border, undefined);
  for (const [style] of BORDER_STYLES) {
    const source = layer({
      type: "image",
      id: "logo",
      border: { style, color: "#a100fc", accent: "#01fe55", width: 3.25 },
    });
    const pack = validatePack({
      version: 1,
      name: "Show frame",
      templates: [
        {
          name: "Show",
          scene: "screen",
          preset: "natural",
          composition: [source],
        },
      ],
    });
    const b = pack.templates[0].composition[0].border;
    assert.deepEqual(b, source.border);
    assert.notEqual(b, source.border);
  }
  const b = borderSettings({
    style: "orbit",
    color: "url(untrusted)",
    accent: 123,
    width: 1000,
    extra: "ignored",
  });
  assert.deepEqual(b, {
    style: "orbit",
    color: "#d1ff4a",
    accent: "#69d9cc",
    width: 8,
  });
  assert.equal(borderSettings({ style: "solid", width: -1 }).width, 0.25);
});
