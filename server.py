"""StarCut backend: скачивание YouTube-видео (yt-dlp) + склейка (ffmpeg)."""
import os, re, uuid, subprocess, threading, json
from concurrent.futures import ThreadPoolExecutor
from fastapi import FastAPI, HTTPException, BackgroundTasks
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

BASE = os.path.dirname(os.path.abspath(__file__))
SAMPLES = BASE  # демо-ролики лежат в корне: demo1.mp4 ... demo4.mp4
DL = os.path.join(BASE, "downloads"); OUT = os.path.join(BASE, "output")
os.makedirs(DL, exist_ok=True); os.makedirs(OUT, exist_ok=True)
os.makedirs(SAMPLES, exist_ok=True)
POOL = ThreadPoolExecutor(max_workers=4)  # 4 параллельных скачивания

app = FastAPI(title="StarCut")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


jobs = {}      # job_id -> {"status":..., "progress":..., "id": video_id}
merges = {}    # job_id -> {"status":..., "progress":..., "file":...}

class UrlReq(BaseModel):
    url: str
    key: str = ""
    quality: str = "720"

ALLOWED_HOSTS = ("youtube.com", "youtu.be", "youtube-nocookie.com",
                 "twitch.tv", "clips.twitch.tv",
                 "vk.com", "vkvideo.ru", "vkvideo.live",
                 "rutube.ru", "tiktok.com", "www.tiktok.com",
                 "vimeo.com", "dzen.ru", "zen.yandex.ru", "coub.com")

FORMATS = {"1080": "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b",
           "720": "bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/b",
           "480": "bv*[height<=480][ext=mp4]+ba[ext=m4a]/b[height<=480][ext=mp4]/b",
           "360": "bv*[height<=360][ext=mp4]+ba[ext=m4a]/b[height<=360][ext=mp4]/b"}

class MergeReq(BaseModel):
    ids: list
    fast: bool = False

@app.get("/api/ping")
def ping():
    return {"ok": True}

def ytid(url):
    m = re.search(r"(?:v=|youtu\.be/|shorts/)([A-Za-z0-9_-]{11})", url)
    return m.group(1) if m else None

def run(cmd):
    return subprocess.run(cmd, capture_output=True, text=True)

def safe_key(key):
    return re.sub(r"[^A-Za-z0-9_.-]", "_", key)[:120]

def host_allowed(url):
    host = re.sub(r"^https?://", "", url).split("/")[0].lower()
    return any(host == h or host.endswith("." + h) for h in ALLOWED_HOSTS)

@app.post("/api/download")
def download(req: UrlReq):
    if not host_allowed(req.url):
        raise HTTPException(400, "Платформа не поддерживается. Разрешены: YouTube, Twitch, VK, Rutube.")
    vid = safe_key(req.key) if req.key else (ytid(req.url) or "video")
    is_yt = ytid(req.url) is not None
    path = os.path.join(DL, vid + ".mp4")
    if os.path.exists(path) and os.path.getsize(path) > 0:
        return {"job_id": "cached-" + vid}
    job_id = uuid.uuid4().hex
    jobs[job_id] = {"status": "downloading", "progress": 0, "id": vid}
    fmt = FORMATS.get(req.quality, FORMATS["720"]) if is_yt else "bv*+ba/b"

    def work():
      try:
        p = subprocess.Popen(
            ["yt-dlp", "-f", fmt, "--merge-output-format", "mp4",
             "-o", os.path.join(DL, vid + ".%(ext)s"), "--no-playlist", "--quiet", req.url],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        for line in p.stdout:
            m = re.search(r"\[download\]\s+([\d.]+)%", line)
            if m:
                jobs[job_id]["progress"] = float(m.group(1))
        p.wait()
        ok = os.path.exists(path) and os.path.getsize(path) > 0
        jobs[job_id]["status"] = "finished" if ok else "error"
      except Exception:
        jobs[job_id]["status"] = "error"

    POOL.submit(work)
    return {"job_id": job_id}

@app.get("/api/jobs")
def get_jobs():
    out = {}
    for k, v in jobs.items():
        entry = {"status": v["status"], "progress": v["progress"]}
        p = os.path.join(DL, v.get("id", "") + ".mp4")
        if os.path.exists(p):
            entry["size"] = os.path.getsize(p)
        out[k] = entry
    for vid in os.listdir(DL):
        if vid.endswith(".mp4"):
            p = os.path.join(DL, vid)
            out["cached-" + vid[:-4]] = {"status": "finished", "progress": 100,
                                         "size": os.path.getsize(p)}
    return out

@app.get("/api/samples")
def list_samples():
    return [{"id": f[:-4], "size": os.path.getsize(os.path.join(SAMPLES, f))}
            for f in sorted(os.listdir(SAMPLES)) if f.startswith("demo") and f.endswith(".mp4")]

@app.get("/api/sample/{sid}")
def get_sample(sid: str):
    p = os.path.join(SAMPLES, sid + ".mp4")
    if not os.path.exists(p):
        raise HTTPException(404, "sample not found")
    return FileResponse(p, media_type="video/mp4")

@app.post("/api/merge")
def merge(req: MergeReq):
    def vid_path(vid):
        p = os.path.join(DL, vid + ".mp4")
        return p if os.path.exists(p) else os.path.join(BASE, vid + ".mp4")

    missing = [i for i in req.ids if not os.path.exists(vid_path(i))]
    if missing:
        raise HTTPException(400, f"Не скачаны на сервере: {missing[:5]}...")
    job_id = uuid.uuid4().hex
    merges[job_id] = {"status": "working", "progress": 0, "file": None, "ids": list(req.ids)}

    req_fast = req.fast
    def work():
        lst = os.path.join(OUT, job_id + ".txt")
        with open(lst, "w") as f:
            for i in req.ids:
                f.write(f"file '{vid_path(i)}'\n")
        out_file = os.path.join(OUT, job_id + ".mp4")
        if req_fast:
            # быстрый режим: копирование потоков (~в 20 раз быстрее).
            # Работает надёжно только если все ролики одного формата!
            cmd = ["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", lst,
                   "-c", "copy", "-movflags", "+faststart", out_file]
        else:
            # перекодирование + приведение всех роликов к 1920x1080 30fps:
            # можно миксовать YouTube (16:9) с TikTok (9:16) — вертикальные
            # ролики встанут с чёрными полосами по бокам
            cmd = ["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", lst,
                   "-vf", "scale=1920:1080:force_original_aspect_ratio=decrease,"
                          "pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30",
                   "-af", "aformat=sample_rates=48000:channel_layouts=stereo",
                   "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
                   "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", out_file]
        p = subprocess.Popen(cmd,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        dur = None
        for line in p.stdout:
            m = re.search(r"Duration: (\d+):(\d+):([\d.]+)", line)
            if m and dur is None:
                dur = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
            t = re.search(r"time=(\d+):(\d+):([\d.]+)", line)
            if t and dur:
                cur = int(t.group(1)) * 3600 + int(t.group(2)) * 60 + float(t.group(3))
                merges[job_id]["progress"] = min(99, cur / dur * 100)
        p.wait()
        if p.returncode == 0 and os.path.exists(out_file):
            merges[job_id].update(status="finished", progress=100, file=out_file)
        else:
            merges[job_id]["status"] = "error"
        os.remove(lst)

    POOL.submit(work)
    return {"job_id": job_id}

@app.get("/api/merge/{job_id}/status")
def merge_status(job_id: str):
    if job_id not in merges:
        raise HTTPException(404, "job not found")
    m = merges[job_id]
    return {"status": m["status"], "progress": m["progress"]}

@app.get("/api/result/{job_id}")
def result(job_id: str, background: BackgroundTasks):
    m = merges.get(job_id)
    if not m or m["status"] != "finished":
        raise HTTPException(404, "not ready")
    # после отправки файла клиенту — освобождаем диск
    background.add_task(cleanup_downloads, m.get("ids", []))
    return FileResponse(m["file"], media_type="video/mp4", filename="starcut-result.mp4")

def cleanup_downloads(ids):
    for vid in ids:
        try:
            os.remove(os.path.join(DL, vid + ".mp4"))
        except OSError:
            pass

app.mount("/", StaticFiles(directory=BASE, html=True), name="root")
