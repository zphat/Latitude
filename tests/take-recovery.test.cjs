const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { RecordingStore, wavHeader } = require("../electron/recording.cjs");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "latitude-recovery-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new RecordingStore(root);
  const take = await store.begin({
    name: "Guest interview",
    voice1: true,
    desktop: true,
    keepRaw: false,
    sampleRate: 48000,
    audioBitDepth: 24,
  });
  const frames = 6001,
    voice = new Float32Array(frames).fill(0.25);
  await store.append(take.id, "voice1", voice.buffer);
  await store.append(take.id, "mix", new Float32Array(frames * 2).buffer);
  await store.end({ error: "Picture capture stopped." });
  return { store, take, frames };
}
test("an interrupted take stays visibly interrupted after a successful audio-only export", async (t) => {
  const { store, take } = await fixture(t);
  const binary = process.env.TAKE_FFMPEG || require("ffmpeg-static");
  await store.updateSession(take.id, (m) => ({ ...m, duration: 7 }));
  await store.export(
    take.id,
    { format: "wav", separateTracks: false, normalize: false },
    binary,
  );
  const saved = await store.resolve(take.id);
  assert.equal(
    saved.duration,
    7,
    "an audio-only export must not erase the duration of the interrupted take",
  );
  assert.equal(saved.exports.length, 1);
  assert.equal(saved.status, "interrupted");
  assert.match(saved.error, /Picture/);
  const m = JSON.parse(await fs.readFile(path.join(take.dir, "session.json")));
  m.status = "exported";
  await fs.writeFile(path.join(take.dir, "session.json"), JSON.stringify(m));
  assert.equal(
    (await store.resolve(take.id)).status,
    "interrupted",
    "older exported manifests retain the original error",
  );
});
test("inspect without modifying originals; recover a mono stem even when the mix is gone", async (t) => {
  const { store, take, frames } = await fixture(t);
  await fs.unlink(path.join(take.dir, "mix.wav"));
  const src = path.join(take.dir, "voice1.wav");
  const good = await fs.readFile(src);
  const partial = Buffer.concat([
    wavHeader(0, 1, 48000, 24),
    good.subarray(80, 80 + frames * 3),
    Buffer.from([123]),
  ]);
  await fs.writeFile(src, partial);
  const before = await fs.stat(src);
  const report = await store.inspectTake(take.id);
  assert.deepEqual(
    report.tracks.map((t) => t.id),
    ["mix", "voice1", "desktop"],
  );
  const mic = report.tracks.find((x) => x.id === "voice1");
  assert.equal(mic.frames, frames);
  assert.equal(mic.state, "unfinished");
  assert.equal(report.tracks[0].state, "missing");
  assert.equal(report.video.state, "empty");
  assert.equal((await fs.stat(src)).mtimeMs, before.mtimeMs);
  for (let i = 0; i < 2; i++) {
    const copy = await store.recoverAudio(take.id, "voice1");
    assert.deepEqual(await fs.readFile(path.join(copy.dir, copy.file)), good);
    if (i === 0) t.first = copy.dir;
    else assert.notEqual(copy.dir, t.first);
  }
  assert.deepEqual(await fs.readFile(src), partial);
  assert.equal((await fs.stat(src)).mtimeMs, before.mtimeMs);
  assert.equal((await store.resolve(take.id)).exports?.length || 0, 0);
  await assert.rejects(store.recoverAudio(take.id, "voice2"), /not recorded/i);
});
test("a shortened aligned stem is labeled, and unknown audio is never rewritten or offered as PCM", async (t) => {
  const { store, take } = await fixture(t);
  const f = path.join(take.dir, "voice1.wav");
  await fs.truncate(f, 80 + 1200 * 3);
  let mic = (await store.inspectTake(take.id)).tracks.find(
    (t) => t.id === "voice1",
  );
  assert.equal(mic.frames, 1200);
  assert.equal(mic.shorter, true);
  const foreign = Buffer.alloc(400, 0xab);
  await fs.writeFile(f, foreign);
  mic = (await store.inspectTake(take.id)).tracks.find(
    (t) => t.id === "voice1",
  );
  assert.equal(mic.state, "unrecognized");
  assert.equal(mic.frames, 0);
  await assert.rejects(store.recoverAudio(take.id, "voice1"));
  await assert.rejects(
    store.export(
      take.id,
      { format: "wav", separateTracks: true, normalize: false },
      "ffmpeg",
    ),
    /Voice 1/,
  );
  assert.deepEqual(await fs.readFile(f), foreign);
});
test("canceling a recovery removes the unfinished copy and leaves the source intact", async (t) => {
  const { store, take } = await fixture(t);
  const f = path.join(take.dir, "voice1.wav");
  const original = await fs.readFile(f);
  const dirs = await fs.readdir(take.dir);
  await assert.rejects(
    store.recoverAudio(take.id, "voice1", () => store.cancelExport()),
    /cancel/i,
  );
  assert.deepEqual(await fs.readdir(take.dir), dirs);
  assert.deepEqual(await fs.readFile(f), original);
  assert.equal(store.exporting, false);
});
