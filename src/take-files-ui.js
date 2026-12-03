// Installed only when a user opens a saved take. Checking never decodes or writes media.
export function reviewTake(
  take,
  { modal, close, bridge, save, canSave, formatTime, escape },
) {
  modal(
    "Check original files",
    '<section class="take-check" id="take-check"><p role="status">Checking the original files…</p></section>',
    "TAKE DETAILS",
  );
  const host = document.querySelector("#take-check");
  const current = () =>
    host.isConnected && document.querySelector("#modal").open;
  const sizes = (n) =>
    n < 1e6
      ? (n / 1000).toFixed(1) + " KB"
      : n < 1e9
        ? (n / 1e6).toFixed(1) + " MB"
        : (n / 1e9).toFixed(2) + " GB";
  const pretty = {
    ready: "Saved",
    missing: "File missing",
    empty: "No samples",
    unreadable: "Cannot read file",
    unrecognized: "Unrecognized WAV",
    unfinished: "Unfinished header",
  };
  return bridge
    .inspectTake(take.id)
    .then((r) => {
      if (!current()) return;
      const interrupted = r.status === "interrupted";
      const hasSamples = r.tracks.some((t) => t.frames > 0);
      host.innerHTML =
        '<h3></h3><p class="check-summary"></p><p class="take-check-error" hidden></p><ul class="check-tracks"></ul><p class="fine-print">Save WAV copy keeps every complete sample, at its recorded level. Each copy goes in a new folder inside this take. Your originals stay untouched.</p><div class="modal-footer"><button class="button" data-originals>Open originals folder</button><button class="button" data-done>Done</button></div>';
      host.querySelector("h3").textContent = r.name;
      host.querySelector(".check-summary").textContent = interrupted
        ? hasSamples
          ? "Recording was interrupted. You can save the audio that survived, even without a picture or full mix."
          : "Recording was interrupted. No readable audio samples were found in the selected tracks."
        : "These are the original picture and audio files, before any export.";
      if (r.error) {
        const e = host.querySelector(".take-check-error");
        e.hidden = false;
        e.textContent = r.error;
      }
      const list = host.querySelector("ul");
      const size = r.video.size ? " · " + sizes(r.video.size) : "";
      list.innerHTML =
        "<li><div><b>Screen / scene video</b><small>" +
        (r.video.state === "present"
          ? "File present · playback not tested"
          : r.video.state === "empty"
            ? "Empty picture file"
            : r.video.state === "missing"
              ? "Picture file missing"
              : "Cannot read picture file") +
        size +
        "</small></div></li>";
      for (const t of r.tracks) {
        const li = document.createElement("li");
        const info = [pretty[t.state] || "Unavailable"];
        if (t.shorter) info.push("Shorter than the take");
        if (t.frames)
          info.push(
            (t.seconds < 0.1
              ? "<0.1 s"
              : t.seconds < 1
                ? t.seconds.toFixed(1) + " s"
                : formatTime(t.seconds)) +
              " · " +
              sizes(t.size),
            r.sampleRate / 1000 +
              " kHz · " +
              t.bits +
              "-bit " +
              (t.channels === 1 ? "mono" : "stereo"),
          );
        li.innerHTML =
          "<div><b>" +
          escape(t.name) +
          "</b><small>" +
          escape(info.join(" · ")) +
          "</small></div>";
        if (t.frames) {
          const b = document.createElement("button");
          b.className = "button small";
          b.textContent = "Save WAV copy";
          b.setAttribute("aria-label", "Save WAV copy of " + t.name);
          b.dataset.recoverTrack = t.id;
          b.disabled = !canSave();
          b.onclick = () => {
            if (!canSave()) return;
            close();
            void save(take.id, t.id);
          };
          li.append(b);
        }
        list.append(li);
      }
      host.querySelector("[data-originals]").onclick = async () => {
        try {
          await bridge.openOriginals(take.id);
        } catch (e) {
          if (current()) {
            const msg = host.querySelector(".take-check-error");
            msg.hidden = false;
            msg.textContent = e.message;
          }
        }
      };
      host.querySelector("[data-done]").onclick = close;
    })
    .catch((e) => {
      if (current()) {
        const p = document.createElement("p");
        p.setAttribute("role", "status");
        p.textContent = "Could not check the take: " + e.message;
        host.replaceChildren(p);
      }
    });
}
