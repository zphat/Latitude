# Changelog

## 0.9.11 — 2026-12-03

Five source borders follow the actual cropped picture. Studio controls remain accessible at 960px. Takes can find markers, inspect originals, and save a surviving audio track independently. The editor avoids opening audio for silent scrubbing and fixes an exact-frame seek after playback. [Full notes](docs/releases/0.9.11.md).

## 0.9.10 — 2026-11-27

Recording errors identify affected stems; valid original audio is no longer rewritten on export. Compact studio controls stay within reach, silent mixes have readable labels, and Creative library → Options hides premium content by default. No checkout or change to the audio processing chain.

## 0.9.9 — 2026-11-16

Creative library destinations, creator/collection search, larger previews and remembered browsing make styles easier to find; offscreen cards avoid unnecessary painting and font loading. Conflicting keyboard commands no longer alter a held preview drag. Timeline scrolling reuses buffered rows and waveforms, and resizing refreshes newly visible clips while preserving edit state. [Full notes](docs/releases/0.9.9.md).

## 0.9.8 — 2026-11-14

Offline Creative library with editable packs, 12 transitions, 12 color looks, 12 title styles and 16 font choices. Matches color preview/export math, preserves selection through Undo/Redo, remembers open inspector sections and adds clip naming/media search. [Full notes](docs/releases/0.9.8.md).

## 0.9.7 — 2026-11-07

Live first/last-frame trim previews, linked-source trim bounds, snapping at both clip edges with a visible guide, cancelable drags, cursor-centered zoom, cut navigation and edge scrolling. Fixes disabled clip actions after Undo, a zoomed end-trim scroll jump, and keeps Save/Export visible in short windows. [Full notes](docs/releases/0.9.7.md).

## 0.9.6 — 2026-11-07

Responsive ruler/playhead and clip scrubbing, decoded-frame preview synchronization, raw-take indexing, mixed-frame-rate cut alignment, precise timecode and Fit controls, and more usable small-window preview space. Recording/export size controls, 24-bit processed originals, optional raw mic backups, and FLAC editing stems preserve isolated audio without unnecessary copies. [Full notes](docs/releases/0.9.6.md).

## 0.9.5 — 2026-10-31

Session names beside Record, clickable take titles and explicit rename controls, date/time defaults, and an accessible export-later choice. Shared video/editing-WAV processing and a lighter final loudness scan reduce redundant export work without changing capture quality or isolated tracks. [Full notes](docs/releases/0.9.5.md).

## 0.9.4 — 2026-10-28

Adjustable editor workspace, collapsible/reopenable panels, remembered layout and reset, and small-window/scaling regression coverage. Normalized editor exports explicitly retain stereo after resampling. Mac remains a separate unsigned development preview. [Full notes](docs/releases/0.9.4.md).

## 0.9.3 — 2026-10-26

Focused de-essing and restrained voice presets; live de-esser reduction, Reapply preset, encoded streaming FPS, on-demand performance diagnostics, long audio-clock QA and updated setup/contributor guidance. [Full notes](docs/releases/0.9.3.md).

Recent releases: [0.9.2 branding](docs/releases/0.9.2.md), [0.9.1 updater](docs/releases/0.9.1.md), [0.9.0 editor](docs/releases/0.9.0.md), [0.8.0 streaming](docs/releases/0.8.0.md).

## 0.4.0 — desktop beta

- Windows installer, desktop/Start menu shortcuts, and uninstall support; recordings and preferences retained.
- Suspend unused audio contexts, stop static/hidden preview timers, bypass unused DSP/filter work, and debounce preferences.
- Preserve sync-delay buffers, crossfade processing bypass, and protect headphone monitoring peaks.
- Serialize initialization/start/finalization, bound capture-stop waits, and detect stalled writes.
- Cancelable exports, live progress, atomic metadata, bounded video encoding threads, and no export/record overlap.
- Explicit frame requests after drawing, held clip warnings, Save and close, shortcut fallback, smaller windows, and local diagnostics.
- Audio/worklet/lifecycle regression tests, browser QA, installer CI, beta feedback templates, and Linux roadmap.

## 0.3.0 — early beta

- Direct source dragging and resizing, snap guides, layer ordering and locking, and independent crops.
- Text with solid or gradient colors, local images, color panels, and composition undo/redo.
- Microphone-only onboarding, optional scene templates, and five interface themes.
- Two independently processed voice lanes, desktop audio, sample-aligned stems, and optional original voice backups.
- Optional Rich clarity processing, soundcheck guidance, clipping warnings, and measured export loudness.
- Pause, markers, scene transitions and hotkeys, recovery export, and CapCut-friendly per-track video copies.
- Resolution and bitrate choices through 4K/60, shared capture streams, lower-resolution idle previews, and H.264 stream-copy export when available.
- MIT application source, portable scene packs, and an experimental output-provider interface for source forks.

The build is unsigned. Windows hardware and long-session testing remain outstanding. 4K/60 is a selectable setting, not a verified performance guarantee. See BUILD-REPORT.md for measured results and limitations.
