const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const { writeMedia, exportTracks } = require("./export-media.cjs");
const { parseEBU128 } = require("./loudness.cjs");

const { TRACKS, trackDepth, wavHeader, inspectHandle, inspectTake, copyAudio } = require("./take-files.cjs");
const safeName = (value) =>
  String(value || "Untitled session")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "")
    .replace(/[. ]+$/, "")
    .slice(0, 70) || "Untitled session";

async function repairWav(file, channels, rate, bits = 32) {
  const stat = await fsp.stat(file),
    size = Math.max(0, stat.size - 80);
  const bytes = size - (size % (channels * bits / 8));
  const h = await fsp.open(file, "r+");
  try {
    await h.truncate(bytes + 80 + (bytes % 2));
    if (bytes % 2) await h.write(Buffer.from([0]), 0, 1, 80 + bytes);
    await h.write(wavHeader(bytes, channels, rate, bits), 0, 80, 0);
  } finally {
    await h.close();
  }
  return bytes / (channels * bits / 8);
}
// Healthy originals need only a header read, even for a multi-hour take.
async function prepareWav(file, channels, rate, bits) {
  const h = await fsp.open(file, "r");
  try {
    const entry = await inspectHandle(h, channels, rate, bits);
    if (entry.state === "unrecognized") throw Error("This is not a recognized Latitude audio original.");
    if (entry.state === "ready" || entry.state === "empty") return entry.frames;
  } finally { await h.close(); }
  return repairWav(file, channels, rate, bits);
}

function runFFmpeg(binary, args, onProgress, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Error("Export canceled."));
    const child = spawn(binary, ["-hide_banner", "-nostdin", ...args], {
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let killTimer;
    const abort = () => {
      child.kill();
      // Some static Linux encoder builds ignore an early SIGTERM. Keep cancel
      // bounded, but wait for close before removing any partial export files.
      killTimer = setTimeout(() => child.kill("SIGKILL"), 2000);
      killTimer.unref();
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    let log = "";
    child.stderr.on("data", (d) => {
      log = (log + d.toString()).slice(-12000);
      if (onProgress) onProgress(d.toString());
    });
    child.on("error", (error) => {
      clearTimeout(killTimer);
      signal?.removeEventListener("abort", abort);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(killTimer);
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted) return reject(Error("Export canceled."));
      code === 0
        ? resolve(log)
        : reject(
            new Error(
              `Audio/video export failed (${code}). ${log.slice(-1600)}`,
            ),
          );
    });
  });
}
function parseLoudness(text) {
  const match = text.match(/\{\s*"input_i"[\s\S]*?\}/g);
  if (!match) return null;
  try {
    return JSON.parse(match.at(-1));
  } catch {
    return null;
  }
}

class RecordingStore {
  constructor(root) {
    this.root = root;
    this.active = null;
    this.exporting = false;
  }
  async begin(options) {
    if (this.active || this.beginning)
      throw Error("A session is already recording.");
    if (this.exporting)
      throw Error("Finish or cancel the export before recording.");
    this.beginning = true;
    try {
      return await this.beginSession(options);
    } finally {
      this.beginning = false;
    }
  }
  async beginSession(options) {
    const { recordingName } = await import("../src/session-names.js");
    await fsp.mkdir(this.root, { recursive: true });
    const stat = await fsp.statfs(this.root);
    if (Number(stat.bavail) * Number(stat.bsize) < 1024 ** 3)
      throw Error("Less than 1 GB is free. Choose another recording folder.");
    const name = recordingName(options.name);
    const id = randomUUID(),
      stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const dir = path.join(
      this.root,
      `${stamp.slice(0, 19)} ${safeName(name)} ${id.slice(0, 6)}`,
    );
    await fsp.mkdir(dir, { recursive: true });
    const manifest = {
      ...options,
      id,
      name,
      created: new Date().toISOString(),
      status: "recording",
      sampleRate: options.sampleRate || 48000,
      markers: [],
      scenes: [],
      version: 1,
      audioBitDepth: options.audioBitDepth === 24 ? 24 : 32,
      keepRaw: options.keepRaw !== false,
    };
    this.active = {
      dir,
      manifest,
      handles: {},
      bytes: {},
      chain: Promise.resolve(),
      metaChain: Promise.resolve(),
      error: null,
    };
    try {
      for (const t of TRACKS) {
        const h = await fsp.open(path.join(dir, `${t.id}.wav`), "wx");
        this.active.handles[t.id] = h;
        await h.writeFile(wavHeader(0, t.channels, manifest.sampleRate, trackDepth(manifest, t.id)));
        this.active.bytes[t.id] = 0;
      }
      manifest.videoFile = /h264|avc1/i.test(manifest.captureMime || "")
        ? "capture.mkv"
        : "capture.webm";
      this.active.handles.video = await fsp.open(
        path.join(dir, manifest.videoFile),
        "wx",
      );
      this.active.bytes.video = 0;
      await this.saveManifest();
      return { id, dir, name };
    } catch (e) {
      await this.end({ error: e.message }).catch(() => {});
      throw e;
    }
  }
  async saveManifest() {
    const a = this.active;
    if (!a) return;
    const snapshot = JSON.stringify(a.manifest, null, 2);
    const write = a.metaChain.then(async () => {
      const temp = path.join(a.dir, "session.json.tmp");
      await fsp.writeFile(temp, snapshot);
      await fsp.rename(temp, path.join(a.dir, "session.json"));
    });
    // Return this error to its caller without blocking the next complete snapshot.
    a.metaChain = write.catch(() => {});
    await write;
  }
  append(id, key, bytes) {
    const a = this.active;
    if (!a || a.closing || a.manifest.id !== id || !Object.hasOwn(a.handles, key))
      return Promise.reject(Error("The recording is no longer active."));
    let data = Buffer.from(bytes);
    if (data.length > 16 * 1024 * 1024)
      return Promise.reject(Error("Recording chunk is too large."));
    if (key !== "video" && data.length % (TRACKS.find(t => t.id === key).channels * 4))
      return Promise.reject(Error("Audio chunk must contain whole sample frames."));
    if (key !== "video" && trackDepth(a.manifest, key) === 24) {
      const packed = Buffer.allocUnsafe(data.length / 4 * 3);
      for (let i = 0; i < data.length / 4; i++) {
        const value = data.readFloatLE(i * 4);
        packed.writeIntLE(Number.isFinite(value) ? Math.max(-8388608, Math.min(8388607, Math.round(value * 8388608))) : 0, i * 3, 3);
      }
      data = packed;
    }
    a.chain = a.chain
      .then(async () => {
        if (a.error) throw a.error;
        let offset = 0;
        while (offset < data.length) {
          const { bytesWritten } = await a.handles[key].write(
            data,
            offset,
            data.length - offset,
          );
          if (!bytesWritten) throw Error("Storage stopped accepting data.");
          offset += bytesWritten;
        }
        a.bytes[key] += data.length;
      })
      .catch((e) => {
        a.error = e;
        throw e;
      });
    return a.chain;
  }
  async event(id, event) {
    if (!this.active || this.active.closing || this.active.manifest.id !== id) return;
    if (event.type === "marker")
      this.active.manifest.markers.push({
        time: event.time,
        label: String(event.label || "Marker").slice(0, 100),
      });
    if (event.type === "scene")
      this.active.manifest.scenes.push({
        time: event.time,
        scene: String(event.scene).slice(0, 100),
      });
    await this.saveManifest();
  }
  end(extra = {}) {
    if (!this.ending)
      this.ending = this.endSession(extra).finally(() => {
        this.ending = null;
      });
    return this.ending;
  }
  async endSession(extra = {}) {
    const a = this.active;
    if (!a) return null;
    // Seal input synchronously: everything already acknowledged is drained before closing.
    a.closing = true;
    await a.chain.catch(() => {});
    const failures = [];
    await Promise.all(Object.entries(a.handles).map(async ([key, handle]) => {
      try { await handle.close(); }
      catch (error) { failures.push(`Could not close ${key}: ${error.message}`); }
    }));
    await Promise.all(TRACKS.map(async t => {
      try {
        const bits = trackDepth(a.manifest, t.id);
        const frames = await repairWav(path.join(a.dir, `${t.id}.wav`), t.channels, a.manifest.sampleRate, bits);
        if (frames * t.channels * bits / 8 !== a.bytes[t.id])
          throw Error("The saved sample count differs from the accepted audio.");
      } catch (error) { failures.push(`${t.name}: ${error.message}`); }
    }));
    const frames = (a.bytes.mix || 0) / (2 * trackDepth(a.manifest, "mix") / 8);
    Object.assign(a.manifest, extra, {
      duration: frames / a.manifest.sampleRate,
      status: a.error || extra.error || failures.length ? "interrupted" : "recorded",
      ended: new Date().toISOString(),
    });
    const errors = [extra.error, a.error?.message, ...failures].filter(Boolean);
    if (errors.length) a.manifest.error = errors.join(" · ");
    try {
      await this.saveManifest();
      return { dir: a.dir, ...a.manifest };
    } finally {
      this.active = null;
    }
  }
  async list() {
    await fsp.mkdir(this.root, { recursive: true });
    const root = this.root;
    const entries = (await fsp.readdir(root, { withFileTypes: true })).filter(e => e.isDirectory());
    const items = [], paths = new Map();
    let next = 0;
    // A bounded number of parallel metadata reads, never probes or media decodes.
    await Promise.all(Array.from({ length: Math.min(6, entries.length) }, async () => {
      while (next < entries.length) {
        const dir = path.join(root, entries[next++].name);
        try {
          const m = await this.readSession(dir);
          items.push(m); paths.set(m.id, dir);
        } catch {}
      }
    }));
    if (this.root === root) this.index = { root, paths };
    return items.sort((a,b) => b.created.localeCompare(a.created) || a.id.localeCompare(b.id));
  }
  async readSession(dir) {
    const file = path.join(dir,"session.json"), m = JSON.parse(await fsp.readFile(file,"utf8"));
    if (typeof m?.id !== "string" || !m.id.trim()) throw Error("Invalid session");
    const created = typeof m.created === "string" && Number.isFinite(Date.parse(m.created))
      ? m.created : (await fsp.stat(file)).mtime.toISOString();
    const interrupted = m.status === "recording" && m.id !== this.active?.manifest.id || m.status === "exported" && !!m.error;
    return { ...m, created, dir, status: interrupted ? "interrupted" : m.status };
  }
  async resolve(id) {
    const dir = this.index?.root === this.root && this.index.paths.get(id);
    if (dir) {
      try {
        if ((await fsp.lstat(dir)).isDirectory()) {
          const m = await this.readSession(dir);
          if (m.id === id) return m;
        }
      } catch {}
    }
    const m = (await this.list()).find(s => s.id === id);
    if (!m) throw Error("This recording could not be found in the selected folder.");
    return m;
  }
  async inspectTake(id) {
    const m = await this.resolve(id);
    if (m.status === "recording") throw Error("Stop the take before checking its files.");
    return inspectTake(m);
  }
  async recoverAudio(id, track, progress = () => {}) {
    if (this.active || this.beginning || this.exporting) throw Error("Finish the current recording or export first.");
    this.exporting = true;
    this.exportController = new AbortController();
    try { return await copyAudio(await this.resolve(id), track, this.exportController.signal, progress); }
    finally { this.exporting = false; this.exportController = null; }
  }
  // Serialize saved-take metadata edits with export completion. Never move a
  // recording folder: existing editor projects and exports refer to its paths.
  updateSession(id, change) {
    const update = (this.metadataChain || Promise.resolve()).then(async () => {
      if (this.ending) await this.ending;
      const active = this.active?.manifest.id === id ? this.active : null;
      if (active) {
        Object.assign(active.manifest, change({ ...active.manifest }));
        await this.saveManifest();
        return { ...active.manifest, dir: active.dir };
      }
      const { dir, ...manifest } = await this.resolve(id);
      const next = change(manifest);
      const temp = path.join(dir, `session.${randomUUID()}.tmp`);
      try {
        await fsp.writeFile(temp, JSON.stringify(next, null, 2));
        await fsp.rename(temp, path.join(dir, "session.json"));
      } finally {
        await fsp.unlink(temp).catch(() => {});
      }
      return { ...next, dir };
    });
    this.metadataChain = update.catch(() => {});
    return update;
  }
  async rename(id, value) {
    const { sessionName } = await import("../src/session-names.js");
    const name = sessionName(value);
    if (!name) throw Error("Enter a name for this take.");
    return this.updateSession(id, (m) => ({ ...m, name }));
  }
  async playbackPath(id) {
    const m = await this.resolve(id);
    if (this.active?.manifest.id === id)
      throw Error("Stop this take before playback.");
    const latest = m.exports?.at(-1);
    const target = latest?.path
      ? path.join(latest.path, latest.file || "Recording.mp4")
      : path.join(m.dir, m.videoFile || "capture.webm");
    if (!path.resolve(target).startsWith(path.resolve(m.dir) + path.sep))
      throw Error("Invalid recording path.");
    return target;
  }
  async export(id, options, binary, progress = () => {}) {
    if (this.exporting) throw Error("An export is already running.");
    if (this.active || this.beginning)
      throw Error("Stop the recording before exporting.");
    this.exporting = true;
    this.exportController = new AbortController();
    const signal = this.exportController.signal;
    let exportDuration = 0,
      stage = "Preparing export",
      stageStart = 0,
      stageEnd = 0,
      lastPercent = -1;
    const notify = (update) => {
      stage = update.stage;
      stageStart = lastPercent = update.percent;
      stageEnd =
        update.end ??
        (stageStart === 8
          ? 18
          : stageStart === 20
            ? 29
            : stageStart === 65
              ? 84
              : stageStart === 85
                ? 92
                : stageStart === 94
                  ? 99
                  : stageStart + 4);
      if (!signal.aborted) progress(update);
    };
    const encode = (args) => {
      let pending = "";
      return runFFmpeg(
        binary,
        [
          "-filter_threads",
          "1",
          "-filter_complex_threads",
          "1",
          "-progress",
          "pipe:2",
          "-nostats",
          ...args,
        ],
        (chunk) => {
          pending += chunk;
          const lines = pending.split("\n");
          pending = lines.pop().slice(-1000);
          for (const line of lines) {
            const match = line.match(/^out_time_us=(\d+)$/);
            if (!match || !exportDuration || signal.aborted) continue;
            const fraction = Math.min(
              1,
              Number(match[1]) / 1e6 / exportDuration,
            );
            const percent = Math.floor(
              stageStart + fraction * (stageEnd - stageStart),
            );
            if (percent > lastPercent) {
              lastPercent = percent;
              progress({ stage, percent });
            }
          }
        },
        signal,
      );
    };
    let output;
    try {
      const { exportOptions, exportFormat } = await import(
        "../src/export-formats.js"
      );
      options = exportOptions(options);
      const format = exportFormat(options.format);
      const m = await this.resolve(id),
        dir = m.dir;
      const { tracks, originals } = exportTracks(m, options, format.kind === "video");
      let frames = 0;
      for (const { id, name } of [...tracks, ...originals]) {
        const t = TRACKS.find(track => track.id === id);
        try {
          const count = await prepareWav(path.join(dir, id + ".wav"), t.channels, m.sampleRate, trackDepth(m, id));
          if (id === "mix") frames = count;
          else if (count !== frames) throw Error("Its sample count does not match the full mix.");
        } catch (error) { throw Error(`Could not prepare ${name}: ${error.message}`); }
      }
      const duration = frames / m.sampleRate;
      exportDuration = duration;
      if (duration < 0.1)
        throw Error("This session has no recorded audio frames.");
      output = path.join(dir, "Export");
      for (let n = 2; fs.existsSync(output); n++)
        output = path.join(dir, `Export ${n}`);
      await fsp.mkdir(output);
      await fsp.writeFile(
        path.join(output, "INCOMPLETE.txt"),
        "This export has not finished. Your original recording is in the parent folder.\n",
      );
      const target = options.target;
      let analysis = null,
        report = null;
      let filter = "anull";
      if (options.normalize !== false) {
        notify({ stage: "Measuring loudness", percent: 8, end: 14 });
        analysis = parseLoudness(
          await encode([
            "-i",
            path.join(dir, "mix.wav"),
            "-af",
            `loudnorm=I=${target}:TP=-1.5:LRA=11:print_format=json`,
            "-f",
            "null",
            "-",
          ]),
        );
        if (
          analysis &&
          [
            "input_i",
            "input_tp",
            "input_lra",
            "input_thresh",
            "target_offset",
          ].every((k) => Number.isFinite(Number(analysis[k])))
        )
          filter = `loudnorm=I=${target}:TP=-1.5:LRA=11:measured_I=${analysis.input_i}:measured_TP=${analysis.input_tp}:measured_LRA=${analysis.input_lra}:measured_thresh=${analysis.input_thresh}:offset=${analysis.target_offset}:linear=true:print_format=json`;
        else notify({ stage: "Silent mix · preserving silence", percent: 15 });
      }
      const media = await writeMedia({
        manifest: { ...m, duration },
        output,
        options,
        filter,
        encode,
        notify,
        signal,
      });
      report = parseLoudness(media.mixLog);
      notify({ stage: "Measuring the exported mix", percent: 94 });
      // Measure the delivered mix, since lossy encoding can alter true peaks.
      const verifyArgs = ["-i", path.join(output, media.file), "-map", "0:a:0", "-af"];
      let verified, measurement = "ebur128";
      try {
        verified = parseEBU128(await encode([
          ...verifyArgs, "ebur128=peak=true:framelog=verbose", "-f", "null", "-",
        ]));
      } catch (error) {
        if (signal.aborted) throw error;
        // Keep compatibility with custom encoders that lack the EBU scanner.
      }
      if (!verified) {
        measurement = "loudnorm";
        verified = parseLoudness(await encode([
          ...verifyArgs, `loudnorm=I=${target}:TP=-1.5:LRA=11:print_format=json`, "-f", "null", "-",
        ]));
      }
      if (!verified) throw Error("The exported mix could not be verified. Your originals are safe.");
      const mediaSizes = await Promise.all(
        [media.file, ...media.sidecars].map(
          async (file) => (await fsp.stat(path.join(output, file))).size,
        ),
      );
      const exportReport = {
        fileBytes: mediaSizes[0],
        mediaBytes: mediaSizes.reduce((sum, size) => sum + size, 0),
        format: format.id,
        file: media.file,
        codecs: format.codecs,
        videoMode: media.videoMode,
        separateTracks: options.separateTracks,
        embeddedAudioTracks: format.kind === "video" ? media.tracks.length : 1,
        editingFiles: media.sidecars,
        exportOptions: options,
        targetLUFS: options.normalize === false ? null : target,
        measuredLUFS: verified?.input_i ?? null,
        truePeakDBTP: verified?.input_tp ?? null,
        loudnessRangeLU: verified?.input_lra ?? null,
        loudnessMeasurement: measurement,
        normalization: report?.normalization_type ?? "off or silent",
        duration,
        sampleRate: m.sampleRate,
        tracks: media.tracks,
        markers: m.markers || [],
        sourceAnalysis: analysis,
      };
      await fsp.writeFile(
        path.join(output, "Audio report.json"),
        JSON.stringify(exportReport, null, 2),
      );
      await fsp.writeFile(
        path.join(output, "Markers.csv"),
        "seconds,label\n" +
          (m.markers || [])
            .map(
              (x) =>
                `${Number(x.time).toFixed(3)},"${String(x.label).replaceAll('"', '""')}"`,
            )
            .join("\n"),
      );
      await fsp.writeFile(
        path.join(output, "START HERE.txt"),
        [
          "LATITUDE — YOUR EDITING PACK",
          "",
          `${media.file}: ${format.codecs}. ${format.kind === "video" ? `Full mix is the default audio stream. ${options.separateTracks ? "Isolated microphone and desktop streams follow for each recorded source." : "This export contains only the full mix."}` : `The mix is in this file. ${options.separateTracks ? "Each recorded source has its own audio file." : "This export contains only the full mix."}`}`,
          `Format guidance: ${format.compatibility} ${format.size}`,
          format.kind === "video"
            ? "For CapCut, MP4 is the recommended format. Some versions do not expose alternate embedded audio streams. Use aligned editing audio files (WAV has the widest support) or per-source video copies."
            : "For sample-aligned editing, choose WAV or FLAC. MP3/AAC decoder handling of encoder delay can vary between editors.",
          options.editingFiles && options.separateTracks
            ? `Put the video and Voice / Desktop ${(options.stemFormat || "wav").toUpperCase()} files at the same timeline start, mute the video audio, then group/link clips before cutting.`
            : "Your original voice, desktop, and mix recordings remain in the parent session folder. Re-export with separate sources and editing files whenever needed.",
          m.keepRaw !== false
            ? "Raw mic safety copies, when recorded, are pre-processing float WAVs in the parent session folder. A WAV editing pack includes them; FLAC packs leave them in the original folder. Input mute is respected."
            : "Raw mic safety copies were disabled for this recording. Processed source tracks remain in the parent session folder.",
          options.editorClips
            ? `The “only.${format.extension}” clips each contain the same video and one isolated audio track. They preserve the selected format and use extra disk space.`
            : "For video, enable separate sources and per-source video copies if you need to choose a mic-only or desktop-only file for individual clip instances.",
          "Only the full mix is loudness-normalized. Isolated sources retain their relative recording levels and live processing.",
          "Audio stems share one sample clock. Check lip sync with a clap on your hardware before a long session; input driver and webcam latency vary.",
          "Audio report.json contains measured export loudness and encoded true peak. Markers.csv lists your recording markers.",
          "Keep the parent session folder until you are done editing; it contains recoverable originals.",
        ].join("\n"),
      );
      if (signal.aborted) throw Error("Export canceled.");
      // Commit point: finish metadata atomically instead of canceling halfway
      // through it and leaving a manifest that references a deleted export.
      this.exportController = null;
      await this.updateSession(id, (latest) => ({
        ...latest,
        status: latest.status === "interrupted" ? "interrupted" : "exported",
        duration: latest.status === "interrupted" ? Math.max(Number(latest.duration) || 0, duration) : duration,
        exports: [...(latest.exports || []), {
          path: output, file: media.file, date: new Date().toISOString(), report: exportReport,
        }],
      }));
      await fsp.unlink(path.join(output, "INCOMPLETE.txt"));
      notify({ stage: "Ready to edit", percent: 100 });
      return { dir: output, file: media.file, report: exportReport };
    } catch (error) {
      // Remove only this attempt's incomplete export, never originals or earlier exports.
      if (signal.aborted && output)
        await fsp.rm(output, { recursive: true, force: true }).catch(() => {});
      throw error;
    } finally {
      this.exporting = false;
      this.exportController = null;
    }
  }
  cancelExport() {
    this.exportController?.abort();
  }
}
module.exports = {
  RecordingStore,
  TRACKS,
  wavHeader,
  repairWav,
  runFFmpeg,
  parseLoudness,
  safeName,
};
