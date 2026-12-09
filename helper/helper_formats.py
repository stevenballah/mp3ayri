"""
Turns yt-dlp's format list (-J output) into the quality menu MP3ayri shows.

For every available video height it reports what the download will actually
be, mirroring the format selection the helper uses
(-f "bv*+ba/b" -S "res:H,fps,vcodec:h264,acodec:m4a,ext:mp4:m4a"):
highest frame rate at that height, H.264 when the site offers it, else VP9/AV1,
plus the best audio, and an estimated total size.
Pure functions; no I/O. Plain ASCII on purpose.
"""

CODEC_RANK = {"h264": 0, "vp9": 1, "av1": 2, "other": 3}


def codec_family(vcodec):
    v = (vcodec or "").lower()
    if v.startswith(("avc", "h264")):
        return "h264"
    if v.startswith(("vp09", "vp9")):
        return "vp9"
    if v.startswith(("av01", "av1")):
        return "av1"
    return "other"


def has_video(f):
    return f.get("vcodec") not in (None, "none") and bool(f.get("height"))


def has_audio(f):
    return f.get("acodec") not in (None, "none")


def estimate_size(f, duration):
    size = f.get("filesize") or f.get("filesize_approx")
    if size:
        return int(size)
    tbr = f.get("tbr") or f.get("vbr") or f.get("abr")
    if tbr and duration:
        return int(float(tbr) * 1000 / 8 * float(duration))
    return 0


def best_audio(formats, duration):
    """The audio-only stream yt-dlp will pick (prefers m4a, then bitrate)."""
    audio = [f for f in formats if has_audio(f) and f.get("vcodec") in (None, "none")]
    if not audio:
        return None
    audio.sort(key=lambda f: (f.get("ext") == "m4a", f.get("abr") or f.get("tbr") or 0), reverse=True)
    a = audio[0]
    return {"ext": a.get("ext") or "", "abr": a.get("abr") or a.get("tbr") or 0, "size": estimate_size(a, duration), "codec": (a.get("acodec") or "").split(".")[0]}


def derived_duration(formats):
    """Duration from DASH/HLS fragment lists when the site reports none."""
    best = 0.0
    for f in formats:
        frags = f.get("fragments") or []
        total = sum(float(fr.get("duration") or 0) for fr in frags if isinstance(fr, dict))
        best = max(best, total)
    return best


def summarize(data):
    """Return {heights, qualities, sizes, hasAudio, audio} for an info dict."""
    formats = data.get("formats") or []
    if not formats and data.get("url"):
        formats = [data]
    duration = data.get("duration") or derived_duration(formats)
    audio = best_audio(formats, duration)
    by_height = {}
    for f in formats:
        if not has_video(f):
            continue
        h = int(f["height"])
        by_height.setdefault(h, []).append(f)

    qualities = []
    for h in sorted(by_height, reverse=True):
        cands = by_height[h]
        top_fps = max((c.get("fps") or 0) for c in cands)
        cands = [c for c in cands if (c.get("fps") or 0) == top_fps] or cands
        cands.sort(key=lambda c: (CODEC_RANK[codec_family(c.get("vcodec"))], -(c.get("tbr") or 0)))
        chosen = cands[0]
        muxed = has_audio(chosen)
        video_size = estimate_size(chosen, duration)
        total = video_size + (0 if muxed or not audio else audio["size"])
        family = codec_family(chosen.get("vcodec"))
        qualities.append({
            "height": h,
            "width": int(chosen.get("width") or 0),
            "fps": int(round(top_fps)) if top_fps else 0,
            "hdr": (chosen.get("dynamic_range") or "SDR").upper() not in ("SDR", ""),
            "codec": {"h264": "H.264", "vp9": "VP9", "av1": "AV1"}.get(family, (chosen.get("vcodec") or "").split(".")[0].upper()),
            "container": "MP4" if family in ("h264", "vp9", "av1") else "MKV",
            "size": total,
        })
    return {
        "heights": [q["height"] for q in qualities],
        "qualities": qualities[:14],
        "sizes": {str(q["height"]): q["size"] for q in qualities},
        "hasAudio": bool(audio) or any(has_audio(f) for f in formats),
        "audio": audio,
    }


def quality_label(q):
    h = q["height"]
    name = "4K" if h >= 2160 and h < 4320 else ("8K" if h >= 4320 else f"{h}p")
    if q.get("fps", 0) > 30:
        name += str(q["fps"])
    return name
