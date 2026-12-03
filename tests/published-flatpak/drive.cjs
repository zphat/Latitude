const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const out = process.env.QA_OUT;
async function main() {
  const url = "http://127.0.0.1:9286";
  let available = false;
  for (const end = Date.now() + 60000; Date.now() < end; ) {
    try { available = (await fetch(url + "/json/version")).ok; } catch {}
    if (available) break;
    await wait(300);
  }
  assert.ok(available, "installed Flatpak did not open its test control port");
  const browser = await chromium.connectOverCDP(url);
  let page;
  try {
    const ctx = browser.contexts()[0];
    for (const end = Date.now() + 30000; Date.now() < end; ) {
      page = ctx.pages().find(p => p.url().startsWith("take://app/"));
      if (page) break;
      await wait(200);
    }
    assert.ok(page, "installed Studio window did not load");
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const pick = s => page.locator(s);
    const shot = file => page.screenshot({ path: path.join(out,file) });
    await pick("#onboard-next").waitFor();
    assert.equal(await page.evaluate(() => !!window.__studio || !!window.take.nativeQa), false);
    await pick("#onboard-mic").selectOption("");
    await pick("#onboard-next").click();
    await pick("#modal").waitFor({ state:"hidden" });
    await pick(".beta").filter({ hasText:"0.9.11" }).waitFor({ state:"attached" });

    await pick('[data-view="settings"]').click();
    await pick("#video-size").selectOption("720");
    await pick("#video-fps").selectOption("30");
    await pick('[data-view="studio"]').click();
    await pick('[data-scene="screen"]').click();
    await pick("#audio-setup").click();
    const voice = await pick("#setup-mic1 option").evaluateAll(opts =>
      opts.find(o=> /latitude[ _]qa[ _]voice/i.test(o.text) && !["", "default"].includes(o.value))?.value);
    assert.ok(voice, "private voice input is not selectable in the installed app");
    await pick("#setup-mic1").selectOption(voice);
    await pick("#setup-mic2").selectOption("off");
    await pick("#setup-desktop").selectOption("linux:qa_speakers");
    await pick("#apply-devices").click();
    await pick("#modal").waitFor({state:"hidden"});
    await pick("#screen-source").click();
    const target = pick(".source-option").filter({hasText:"Latitude QA moving card"});
    await target.click();
    await page.waitForFunction(() => document.querySelector("#screen-state").textContent === "Connected");
    await pick('[data-inspector-tab="source"]').click();
    await pick(".layer-select").first().click();
    await pick("#source-fit").selectOption("contain");
    await pick("#source-border-style").selectOption("solid");
    await pick("#source-border-color").fill("#f318cb");
    await pick("#source-border-color").dispatchEvent("change");
    await pick("#source-border-width").evaluate(el => {
      el.value = "3";
      for (const type of ["input","change"]) el.dispatchEvent(new Event(type,{bubbles:true}));
    });
    await pick("#studio-session-name").fill("Published Flatpak sound and picture check");
    await pick("#studio-session-name").press("Tab");
    await pick("#after-recording").selectOption("export");
    await pick("#record-button").click();
    await page.waitForFunction(() => document.querySelector("#record-label").textContent === "Stop recording");
    await shot("studio-recording.png");
    await page.waitForFunction(() => {
      const t=document.querySelector("#timer").textContent.trim().split(":").map(Number);
      return t.reduce((n,s)=>60*n+s,0)>=8;
    }, null, {timeout:30000});
    await pick("#record-button").click();
    const ready=pick(".take-card").filter({hasText:"Published Flatpak sound and picture check"}).filter({hasText:"Ready to edit"});
    await ready.waitFor({timeout:180000});
    assert.match(await ready.innerText(), /3 audio tracks/i);
    await shot("exported-take.png");
    await ready.locator("[data-check-take]").click();
    await shot("take-files.png");
    assert.deepEqual(errors, []);
  } catch (e) {
    if (page) {
      await page.screenshot({path:path.join(out,"failed-step.png"),timeout:5000}).catch(()=>{});
      await fs.writeFile(path.join(out,"failed-step.txt"),(await page.locator("body").innerText({timeout:3000}).catch(()=>"")).slice(0,5000));
    }
    throw e;
  } finally { await browser.close().catch(()=>{}); }
}
main().catch(e => {console.error(e);process.exitCode=1;});
