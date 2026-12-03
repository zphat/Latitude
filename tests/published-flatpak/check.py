"""Inspect decoded output; media labels alone do not prove independent tracks."""
import json, sys, shutil, subprocess
from pathlib import Path
import numpy as np

TONES = (431, 809, 1249)  # Voice, desktop left, desktop right
RATE = 48000

def require(ok, reason):
    if not ok:
        raise ValueError(reason)

def probe(path):
    return json.loads(subprocess.check_output(["ffprobe","-v","error","-show_streams","-of","json",str(path)]))["streams"]

def raw(path, *args):
    return subprocess.check_output(["ffmpeg","-nostdin","-v","error","-threads","2","-i",str(path),*args,"pipe:1"])

def levels(data):
    # A small band around each tone accommodates independent device clocks.
    channels = data.shape[1]
    blocks = data[:len(data)//RATE*RATE].reshape(-1,RATE,channels)
    require(len(blocks) >= 2, "insufficient decoded sound")
    window = np.hanning(RATE)
    fft = 2*np.abs(np.fft.rfft(blocks*window[None,:,None],axis=1))/sum(window)
    amps = np.stack([np.max(fft[:,f-4:f+5,:],axis=1) for f in TONES],axis=-1)
    return np.median(20*np.log10(np.maximum(amps,1e-8)),axis=0)

def audio_check(path, stream, label):
    channels = stream["channels"]
    require(int(stream["sample_rate"])==RATE, f"{label}: sample rate")
    expected = {"Voice 1":[[0]],"Desktop":[[1],[2]],"Full mix":[[0,1],[0,2]]}[label]
    require(len(expected)==channels,f"{label}: channels={channels}")
    data = np.frombuffer(raw(path,"-map",f"0:{stream['index']}","-ss","1","-t","4","-f","f32le","-c:a","pcm_f32le"),dtype="<f4").reshape(-1,channels)
    powers = levels(data)
    for ch, required in enumerate(expected):
        for index in required:
            require(powers[ch,index]>-45, f"{label}, channel {ch}: missing {TONES[index]} Hz: {powers}")
        if label!="Full mix":
            for other in set(range(len(TONES))) - set(required):
                require(powers[ch,required[0]]-powers[ch,other]>24, f"{label}: leaked or swapped tone: {powers}")
    return powers.round(1).tolist()

def picture(path):
    pix=np.frombuffer(raw(path,"-map","0:v:0","-ss","1","-t","4","-vf","fps=4,scale=160:90","-threads","1","-pix_fmt","rgb24","-f","rawvideo"),dtype=np.uint8).reshape(-1,90,160,3)
    require(len(pix)>=12,"clip did not decode enough frames")
    counts, markers = [], []
    for frame in pix:
        r,g,b=frame.astype(int).transpose(2,0,1)
        cyan=(r<75)&(g>118)&(b>120)
        orange=(r>158)&(g>72)&(g<163)&(b<125)
        pink=(r>160)&(g<94)&(b>135)
        require(cyan.mean()>.12 and orange.mean()>.12,"recording does not show both halves of the separate X11 test window")
        require(pink.mean()>.015 and pink[:14].any() and pink[-14:].any(),"source border absent from encoded picture")
        white=np.all(frame[37:54]>210,axis=2)
        ys,xs=np.nonzero(white)
        require(len(xs)>10,"moving marker missing from the middle of the card")
        markers.append(float(np.median(xs)))
        counts.append(round(float(pink.mean()),3))
    require(np.ptp(markers)>35,"frozen or wrong picture: "+str(markers))
    return dict(sampled_frames=len(pix),marker_span_at_160px=float(np.ptp(markers)),min_border_fraction=min(counts))

def main(root, out):
    files=list(root.rglob("Recording.mp4"))
    require(len(files)==1,f"expected one test MP4 in the fresh account; found {len(files)}")
    mp4=files[0]
    streams=probe(mp4)
    video=[s for s in streams if s["codec_type"]=="video"]
    aud=[s for s in streams if s["codec_type"]=="audio"]
    names=[s.get("tags",{}).get("handler_name") for s in aud]
    require(names==["Full mix","Voice 1","Desktop"],f"wrong streams: {names}")
    require([s["disposition"]["default"] for s in aud]==[1,0,0],"incorrect default audio stream")
    require(len(video)==1 and (video[0]["width"],video[0]["height"])==(1280,720),"wrong output shape")
    starts=[float(s["start_time"]) for s in streams]
    ends=[float(s["start_time"])+float(s["duration"]) for s in streams]
    require(min(ends)>7 and max(ends)<60,"unexpected recording length")
    require(max(starts)-min(starts)<.30 and max(ends)-min(ends)<.45,f"stream timing mismatch: {starts}, {ends}")
    movie={name:audio_check(mp4,s,name) for name,s in zip(names,aud)}
    stems={}
    for label,filename in [("Full mix","Mix.wav"),("Voice 1","Voice 1.wav"),("Desktop","Desktop.wav")]:
        stem=mp4.parent/filename
        [s]=probe(stem)
        stems[label]=audio_check(stem,s,label)
    result=dict(media=mp4.name,bytes=mp4.stat().st_size,stream_order=names,stream_starts_s=starts,stream_ends_s=ends,
                frequencies_hz=TONES,mp4_tone_dbfs=movie,wav_tone_dbfs=stems,frame_check=picture(mp4))
    (out/"measured.json").write_text(json.dumps(result,indent=2)+"\n")
    shutil.copyfile(mp4,out/"sample-0.9.11.mp4")
    print(json.dumps(result,indent=2))

if __name__=="__main__":
    main(Path(sys.argv[1]),Path(sys.argv[2]))
