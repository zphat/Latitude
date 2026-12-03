const fs = require("node:fs/promises");
const path = require("node:path");
const TRACKS = [
  { id: "voice1", name: "Voice 1", channels: 1 },
  { id: "voice2", name: "Voice 2", channels: 1 },
  { id: "desktop", name: "Desktop", channels: 2 },
  { id: "mix", name: "Full mix", channels: 2 },
  { id: "raw1", name: "Voice 1 original", channels: 1 },
  { id: "raw2", name: "Voice 2 original", channels: 1 },
];
const trackDepth = (manifest, id) =>
  id.startsWith("raw") ? 32 : manifest.audioBitDepth === 24 ? 24 : 32;
function wavHeader(bytes, channels, sampleRate = 48000, bits = 32) {
  const sampleBytes = bits / 8;
  const b = Buffer.alloc(80),
    large = bytes > 0xffffff00,
    riffSize = bytes + (bytes % 2) + 72;
  b.write(large ? "RF64" : "RIFF", 0);
  b.writeUInt32LE(large ? 0xffffffff : riffSize, 4);
  b.write("WAVE", 8);
  b.write(large ? "ds64" : "JUNK", 12);
  b.writeUInt32LE(28, 16);
  if (large) {
    b.writeBigUInt64LE(BigInt(riffSize), 20);
    b.writeBigUInt64LE(BigInt(bytes), 28);
    b.writeBigUInt64LE(BigInt(bytes / channels / sampleBytes), 36);
  }
  b.write("fmt ", 48);
  b.writeUInt32LE(16, 52);
  b.writeUInt16LE(bits === 24 ? 1 : 3, 56);
  b.writeUInt16LE(channels, 58);
  b.writeUInt32LE(sampleRate, 60);
  b.writeUInt32LE(sampleRate * channels * sampleBytes, 64);
  b.writeUInt16LE(channels * sampleBytes, 68);
  b.writeUInt16LE(bits, 70);
  b.write("data", 72);
  b.writeUInt32LE(large ? 0xffffffff : bytes, 76);
  return b;
}

const visibleTracks = (m) =>
  ["mix", "voice1", "voice2", "desktop", "raw1", "raw2"]
    .filter(
      (id) =>
        id === "mix" ||
        (id.startsWith("raw")
          ? m.keepRaw !== false && m["voice" + id.at(-1)]
          : m[id]),
    )
    .map((id) => TRACKS.find((t) => t.id === id));

// Latitude takes have a fixed 80-byte PCM/RF64 prefix. Trust the physical whole
// sample frames for recovery, but never interpret unrelated files as recorded PCM.
async function inspectHandle(h, channels, rate, bits) {
  const { size } = await h.stat(),
    block = (channels * bits) / 8,
    header = Buffer.alloc(80);
  const blank = { size, frames: 0, bytes: 0 };
  if (!size) return { ...blank, state: "empty" };
  const expected = wavHeader(0, channels, rate, bits);
  if (
    (await h.read(header, 0, 80, 0)).bytesRead !== 80 ||
    !(
      (header.toString("ascii", 0, 4) === "RIFF" &&
        header.toString("ascii", 12, 16) === "JUNK") ||
      (header.toString("ascii", 0, 4) === "RF64" &&
        header.toString("ascii", 12, 16) === "ds64")
    ) ||
    !header.subarray(8, 12).equals(expected.subarray(8, 12)) ||
    !header.subarray(16, 20).equals(expected.subarray(16, 20)) ||
    !header.subarray(48, 76).equals(expected.subarray(48, 76))
  )
    return { ...blank, state: "unrecognized" };
  const frames = Math.floor((size - 80) / block),
    bytes = frames * block;
  if (!frames) return { ...blank, state: "empty" };
  let final =
    size === 80 + bytes + (bytes % 2) &&
    header.equals(wavHeader(bytes, channels, rate, bits));
  if (final && bytes % 2) {
    const pad = Buffer.alloc(1);
    final = (await h.read(pad, 0, 1, size - 1)).bytesRead === 1 && pad[0] === 0;
  }
  return { size, frames, bytes, state: final ? "ready" : "unfinished" };
}

async function inspectTrack(m, t) {
  const file = path.join(m.dir, t.id + ".wav"),
    bits = trackDepth(m, t.id);
  let detail = { state: "unreadable", size: 0, frames: 0, bytes: 0 },
    h;
  try {
    if ((await fs.lstat(file)).isFile()) {
      h = await fs.open(file, "r");
      detail = await inspectHandle(h, t.channels, m.sampleRate, bits);
    }
  } catch (e) {
    if (e.code === "ENOENT") detail.state = "missing";
  } finally {
    await h?.close();
  }
  return {
    ...detail,
    id: t.id,
    name: t.name,
    channels: t.channels,
    bits,
    seconds: detail.frames / m.sampleRate,
  };
}
async function inspectTake(m) {
  const tracks = await Promise.all(
    visibleTracks(m).map((t) => inspectTrack(m, t)),
  );
  const mix = tracks[0],
    expected = Math.max(
      mix.frames,
      Math.round((Number(m.duration) || 0) * m.sampleRate),
    );
  for (const t of tracks)
    t.shorter = t.frames > 0 && expected > 0 && t.frames < expected;
  // A picture file being present does not establish that its final frame decodes.
  const video = { state: "unreadable", size: 0 };
  if (["capture.webm", "capture.mkv"].includes(m.videoFile || "capture.webm")) {
    try {
      const st = await fs.lstat(
        path.join(m.dir, m.videoFile || "capture.webm"),
      );
      if (st.isFile()) {
        video.size = st.size;
        video.state = st.size ? "present" : "empty";
      }
    } catch (e) {
      if (e.code === "ENOENT") video.state = "missing";
    }
  }
  return {
    id: m.id,
    name: m.name,
    status: m.status,
    error: m.error || "",
    sampleRate: m.sampleRate,
    tracks,
    video,
  };
}

async function copyAudio(m, id, signal, progress) {
  const t = visibleTracks(m).find((t) => t.id === id);
  if (!t) throw Error("That track was not recorded in this take.");
  const source = path.join(m.dir, t.id + ".wav");
  const guard = () => {
    if (signal.aborted) throw Error("Recovery canceled.");
  };
  if (!(await fs.lstat(source)).isFile())
    throw Error("This original is not a regular audio file.");
  const src = await fs.open(source, "r");
  let out,
    dir,
    complete = false;
  try {
    const before = await src.stat();
    const bits = trackDepth(m, id),
      audio = await inspectHandle(src, t.channels, m.sampleRate, bits);
    if (!audio.frames)
      throw Error("No recognized audio samples are available in this track.");
    guard();
    for (let n = 1; !dir; n++) {
      const candidate = path.join(
        m.dir,
        n === 1 ? "Recovered audio" : "Recovered audio " + n,
      );
      try {
        await fs.mkdir(candidate);
        dir = candidate;
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
      }
    }
    const file = t.name + ".wav",
      temp = path.join(dir, "Copy in progress.partial");
    out = await fs.open(temp, "wx");
    await out.writeFile(wavHeader(audio.bytes, t.channels, m.sampleRate, bits));
    const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, audio.bytes));
    let done = 0,
      shown = -1;
    while (done < audio.bytes) {
      const pct = Math.floor((100 * done) / audio.bytes);
      if (pct !== shown) {
        shown = pct;
        progress({ stage: "Saving " + t.name + " as WAV", percent: pct });
      }
      guard();
      const { bytesRead } = await src.read(
        buffer,
        0,
        Math.min(buffer.length, audio.bytes - done),
        80 + done,
      );
      if (!bytesRead)
        throw Error("The original changed while it was being copied.");
      await out.writeFile(buffer.subarray(0, bytesRead));
      done += bytesRead;
    }
    if (audio.bytes % 2) await out.writeFile(Buffer.from([0]));
    const after = await src.stat();
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs)
      throw Error("The original changed while it was being copied.");
    await out.sync();
    await out.close();
    out = null;
    guard();
    await fs.rename(temp, path.join(dir, file));
    complete = true;
    return {
      dir,
      file,
      folder: path.basename(dir),
      frames: audio.frames,
      sampleRate: m.sampleRate,
    };
  } finally {
    await Promise.allSettled([src.close(), out?.close()]);
    if (dir && !complete)
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
module.exports = {
  TRACKS,
  trackDepth,
  wavHeader,
  inspectHandle,
  inspectTake,
  copyAudio,
};
