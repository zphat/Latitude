#!/usr/bin/env bash
# Run only on a fresh CI account: this creates test devices and sets the default microphone/speakers.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && -n ${RUNNER_TEMP:-} && -n ${QA_OUT:-} ]]
cd "$GITHUB_WORKSPACE"
export XDG_SESSION_TYPE=x11
mkdir -p "$HOME/Videos"
xdg-user-dirs-update --set VIDEOS "$HOME/Videos"
openbox --sm-disable >"$QA_OUT/window-manager.log" 2>&1 &
wm=$!
pulseaudio --start --exit-idle-time=-1
pids=(); modules=()
cleanup() {
  set +e
  flatpak kill studio.latitude.recorder 2>/dev/null
  for p in "${pids[@]}" "$wm"; do kill "$p" 2>/dev/null; done
  for ((i=${#modules[@]}-1; i>=0; i--)); do pactl unload-module "${modules[i]}" 2>/dev/null; done
  pulseaudio --kill 2>/dev/null
  return 0
}
trap cleanup EXIT
for sink in qa_speakers qa_micfeed; do
  modules+=("$(pactl load-module module-null-sink sink_name="$sink" rate=48000 channels=2)")
done
modules+=("$(pactl load-module module-remap-source source_name=qa_voice master=qa_micfeed.monitor source_properties=device.description=Latitude_QA_Voice)")
pactl set-default-sink qa_speakers
pactl set-default-source qa_voice
# The mic cannot hear the speaker feed. Desktop L/R have different pitches, exposing accidental mono or swapped channels.
ffmpeg -v error -y -f lavfi -i 'sine=f=431:r=48000' -t 2 -c:a pcm_s16le "$RUNNER_TEMP/qa-voice.wav"
ffmpeg -v error -y -f lavfi -i 'aevalsrc=0.10*sin(2*PI*809*t)|0.09*sin(2*PI*1249*t):s=48000' -t 2 -c:a pcm_s16le "$RUNNER_TEMP/qa-desk.wav"
for pair in 'qa_micfeed voice' 'qa_speakers desk'; do
  read -r sink sound <<<"$pair"
  # FFmpeg streams continuously; paplay paces to the private sound server.
  (set -o pipefail; ffmpeg -v error -stream_loop -1 -i "$RUNNER_TEMP/qa-$sound.wav" -ac 2 -ar 48000 -f s16le - |
    paplay --device="$sink" --raw --format=s16le --rate=48000 --channels=2) >"$RUNNER_TEMP/feed-$sound.log" 2>&1 &
  pids+=("$!")
done
/usr/bin/python3 tests/published-flatpak/card.py >"$QA_OUT/card.log" 2>&1 &
pids+=("$!")
# Standard installed launcher, normal Flatpak and Chromium sandboxes. Loopback debugging is for the disposable QA driver only.
flatpak run --user --env=XDG_SESSION_TYPE=x11 studio.latitude.recorder --remote-debugging-address=127.0.0.1 --remote-debugging-port=9286 >"$QA_OUT/latitude.log" 2>&1 &
pids+=("$!")
node tests/published-flatpak/drive.cjs
/usr/bin/python3 tests/published-flatpak/check.py "$HOME/Videos/Latitude" "$QA_OUT"
