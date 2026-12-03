// A real source inspector, compositor and recording. Compare pixels, not just saved settings.
const { _electron: electron } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os");
const { execFileSync } = require("node:child_process");
const binary = process.env.TAKE_FFMPEG || require("ffmpeg-static");
(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "latitude-borders-ui-"));
  const profile = path.join(root, "profile"),
    takes = path.join(root, "takes");
  await fs.mkdir(profile);
  await fs.writeFile(
    path.join(profile, "settings.json"),
    JSON.stringify({ root: takes }),
  );
  let app, page;
  try {
    app = await electron.launch({
      executablePath: process.env.TAKE_TEST_ELECTRON || require("electron"),
      args: [
        "--no-sandbox",
        "--disable-gpu",
        ...(process.platform === "linux" ? ["--ozone-platform=headless"] : []),
        path.resolve(__dirname, ".."),
      ],
      env: {
        ...process.env,
        TAKE_STUDIO_TEST: "1",
        LATITUDE_TEST_PROFILE: profile,
        TAKE_FFMPEG: binary,
      },
    });
    page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 890 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.waitForURL("take://app/src/index.html", { waitUntil: "load" });
    await page.waitForFunction(
      () => localStorage.getItem("latitude-v2") !== null,
    );
    await page.addInitScript(() => {
      if (sessionStorage.getItem("border-test-initialized")) return;
      localStorage.setItem(
        "latitude-v2",
        JSON.stringify({
          onboarded: true,
          reconnectMic: false,
          countdown: false,
          autoExport: false,
          scene: "screen",
        }),
      );
      sessionStorage.setItem("border-test-initialized", "1");
    });
    await page.goto("take://app/src/index.html?test");
    await page.waitForSelector('[data-scene="screen"]');
    await page.locator("#modal").waitFor({ state: "hidden" });
    await page.waitForFunction(() => !!window.__studio);
    await page.click('[data-scene="screen"]');
    await page.click('[data-inspector-tab="source"]');
    await page.evaluate(async () => {
      const { engine, compositor: c, config } = window.__studio;
      await engine.init();
      config.countdown = false;
      config.autoExport = false;
      config.width = 640;
      config.height = 360;
      config.fps = 30;
      const pic = document.createElement("canvas");
      pic.width = pic.height = 240;
      const g = pic.getContext("2d");
      const paint = () => {
        g.fillStyle = "#10cede";
        g.fillRect(0, 0, 240, 240);
        g.fillStyle = "#104550";
        g.fillRect(45, 85, 150, 65);
        g.fillStyle = "white";
        g.font = "bold 22px sans-serif";
        g.textAlign = "center";
        g.fillText("On the mic", 120, 125);
      };
      paint();
      window.sourceTimer = setInterval(paint, 40);
      const stream = pic.captureStream(30);
      engine.streams.screen = stream;
      c.setScreen(stream);
      engine.emit("sources", engine.sourceState());
      window.colorAt = (x, y) => {
        c.draw();
        const cv = c.canvas;
        return Array.from(
          cv
            .getContext("2d")
            .getImageData(
              Math.floor(x * cv.width),
              Math.floor(y * cv.height),
              1,
              1,
            ).data,
        ).slice(0, 3);
      };
    });
    await page.waitForFunction(() =>
      window.__studio.compositor.ready(window.__studio.compositor.screen),
    );
    await page.locator(".layer-select").first().click();
    await page.selectOption("#source-fit", "contain");
    const pixel = async (x, y) =>
      page.evaluate(([x, y]) => window.colorAt(x, y), [x, y]);
    const near = (rgb, v, t = 8) =>
      Math.max(...rgb.map((x, i) => Math.abs(x - v[i]))) < t;
    const magenta = [255, 22, 136],
      cyan = [16, 206, 222],
      bg = [9, 11, 13];
    assert.ok(near(await pixel(0.225, 0.36), cyan));
    await page.selectOption("#source-border-style", "solid");
    await page.locator("#source-border-color").fill("#ff1688");
    await page.locator("#source-border-color").dispatchEvent("change");
    await page.locator("#source-border-width").evaluate((el) => {
      el.value = "6";
      el.dispatchEvent(new Event("input"));
      el.dispatchEvent(new Event("change"));
    });
    assert.ok(
      near(await pixel(0.225, 0.36), magenta),
      "outline hugs fitted square",
    );
    assert.ok(
      near(await pixel(0.15, 0.36), bg),
      "no border across the letterbox",
    );
    assert.ok(near(await pixel(0.3, 0.36), cyan));
    const sampleAt = async () =>
      page.evaluate(() => {
        const s = window.__studio.compositor.getLayers()[0];
        return s.border;
      });
    for (const style of ["gradient", "double", "corners", "orbit"]) {
      await page.selectOption("#source-border-style", style);
      assert.equal((await sampleAt()).style, style);
      assert.equal(
        await page.locator("#source-border-accent-label").isVisible(),
        style !== "corners",
      );
      if (style === "corners") {
        assert.ok(near(await pixel(0.5, 0.015), cyan));
        assert.ok(near(await pixel(0.24, 0.019), magenta));
      }
      if (style === "gradient") {
        const a = await pixel(0.24, 0.012),
          b = await pixel(0.76, 0.982);
        assert.ok(a[0] > b[0] + 60 && b[1] > a[1] + 60);
      }
    }
    await page.click("#source-duplicate");
    assert.equal(await page.locator(".layer-select").count(), 2);
    assert.equal((await sampleAt()).style, "orbit");
    await page.click("#undo-edit");
    assert.equal(await page.locator(".layer-select").count(), 1);
    await page.locator(".layer-select").first().click();
    await page.selectOption("#source-border-style", "solid");
    await page.check("#source-mirror");
    assert.ok(near(await pixel(0.225, 0.36), magenta));
    // A narrower cropped image must bring its border inward in Fit; Fill uses the box.
    await page.evaluate(() => {
      const s = window.__studio.compositor.getLayers()[0];
      s.crop = { x: 0, y: 0, w: 0.5, h: 1 };
    });
    assert.ok(near(await pixel(0.365, 0.35), magenta));
    assert.ok(near(await pixel(0.225, 0.35), bg));
    await page.selectOption("#source-fit", "cover");
    assert.ok(near(await pixel(0.015, 0.35), magenta));
    await page.selectOption("#source-shape", "circle");
    const circle = await page.evaluate(() => {
      const l = window.__studio.compositor.getLayers()[0];
      return { x: l.x, y: l.y, w: l.w, h: l.h };
    });
    assert.ok(
      near(
        await pixel(circle.x + circle.w * 0.5, circle.y + circle.h * 0.02),
        magenta,
      ),
    );
    assert.ok(
      near(
        await pixel(circle.x + circle.w * 0.025, circle.y + circle.h * 0.025),
        bg,
      ),
    );
    await page.selectOption("#source-shape", "rectangle");
    await page.click("#source-fill");
    await page.selectOption("#source-fit", "contain");
    await page.evaluate(() => {
      const s = window.__studio.compositor.getLayers()[0];
      s.crop = { x: 0, y: 0, w: 1, h: 1 };
    });
    await page.uncheck("#source-mirror");
    // Resizing both dimensions must halve the line in output pixels without
    // changing the chosen width percentage, selected layer or saved style.
    await page.check("#source-aspect");
    await page.fill("#source-w", "320");
    await page.press("#source-w", "Enter");
    assert.ok(
      near(await pixel(0.116, 0.2), magenta),
      "scaled source keeps its border",
    );
    assert.ok(
      near(await pixel(0.14, 0.2), cyan),
      "scaled border does not keep the old pixel width",
    );
    assert.ok(near(await pixel(0.08, 0.2), bg));
    await page.click("#source-fill");
    await page.setViewportSize({ width: 960, height: 640 });
    await page.click("#compact-inspector-toggle");
    await page.waitForSelector("#inspector:popover-open");
    assert.equal(
      await page.locator("#source-border-style").inputValue(),
      "solid",
    );
    await page.locator("#source-border-style").focus();
    await page.keyboard.press("Escape");
    await page.waitForSelector("#inspector:popover-open", { state: "hidden" });
    await page.click("#compact-inspector-toggle");
    await page.locator("#source-border-style").scrollIntoViewIfNeeded();
    await page.screenshot({
      path: path.join(root, "source-border-compact.png"),
    });
    await page.setViewportSize({ width: 1440, height: 890 });
    await page.waitForFunction(
      () => !document.getElementById("inspector").hasAttribute("popover"),
    );
    assert.equal(await page.locator("#source-border-width").inputValue(), "6");
    await page.locator("#source-border-style").scrollIntoViewIfNeeded();
    await page.screenshot({
      path: path.join(root, "source-border-studio.png"),
    });
    await page.click("#record-button");
    await page.waitForFunction(() => window.__studio.engine.recording);
    await page.waitForFunction(() => window.__studio.engine.time() > 1.15);
    await page.click("#record-button");
    await page.waitForSelector(".take-card");
    const [take] = await page.evaluate(() => window.take.sessions());
    const frame = execFileSync(
      binary,
      [
        "-v",
        "error",
        "-i",
        path.join(take.dir, take.videoFile),
        "-ss",
        "0.4",
        "-frames:v",
        "1",
        "-vf",
        "scale=640:360",
        "-pix_fmt",
        "rgb24",
        "-f",
        "rawvideo",
        "pipe:1",
      ],
      { maxBuffer: 2e6 },
    );
    const sample = (x, y) =>
      Array.from(
        frame.subarray(
          (Math.floor(y * 360) * 640 + Math.floor(x * 640)) * 3,
          (Math.floor(y * 360) * 640 + Math.floor(x * 640)) * 3 + 3,
        ),
      );
    assert.equal(frame.length, 640 * 360 * 3);
    assert.ok(near(sample(0.225, 0.36), magenta, 32));
    assert.ok(near(sample(0.15, 0.36), bg, 25));
    assert.ok(near(sample(0.3, 0.36), cyan, 32));
    const exported = await page.evaluate(
      (id) =>
        window.take.export(id, {
          format: "mp4",
          separateTracks: true,
          editingFiles: false,
          normalize: false,
        }),
      take.id,
    );
    const ex = execFileSync(binary, [
      "-v",
      "error",
      "-i",
      path.join(exported.dir, exported.file),
      "-ss",
      "0.4",
      "-frames:v",
      "1",
      "-vf",
      "scale=640:360,format=rgb24,crop=1:1:144:130",
      "-f",
      "rawvideo",
      "pipe:1",
    ]);
    assert.ok(near(Array.from(ex), magenta, 34));
    assert.deepEqual(errors, []);
    await page.reload();
    await page.waitForFunction(() => !!window.__studio);
    assert.equal(
      await page.evaluate(
        () => window.__studio.compositor.documents.screen[0].border.style,
      ),
      "solid",
    );
    console.log(
      JSON.stringify({
        result: "passed",
        fittedPixels: true,
        originalAndExportPixels: true,
        root,
      }),
    );
  } catch (e) {
    if (page && !page.isClosed())
      await page
        .screenshot({ path: path.join(root, "failure.png") })
        .catch(() => {});
    console.error(root);
    throw e;
  } finally {
    await app?.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
