import shutil
import subprocess
import sys
import tempfile
import re
import unicodedata
import json
import logging
import math
import hashlib
from difflib import SequenceMatcher
from pathlib import Path

from fastapi import Request, Response, BackgroundTasks, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

app = FastAPI(title="Pulse Audio AI", version="6.3.2")
whisper_model = None
MV_EXPORT_LYRIC_LEAD_SECONDS = 1.0
UVR_INSTRUMENTAL_MODEL = "UVR-MDX-NET-Inst_HQ_3.onnx"
WEB_ORIGINS = [
    "https://pulse-charts-asia.minqbuiphoto.chatgpt.site",
    "https://pulse-charts-asia.vercel.app",
    "http://localhost:3000",
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=WEB_ORIGINS,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
    allow_private_network=True,
    expose_headers=["Content-Disposition", "X-Pulse-Separation-Engine", "X-Pulse-Mix-Engine", "X-Pulse-Platform-Safe"],
)


@app.get("/health")
def health():
    return {"ok": True, "engine": "large-v3-turbo lyric-prompted forced alignment + Demucs", "version": app.version, "mvPacketTailTolerance": True, "privateNetworkAccess": True, "alignment": True, "forcedAlignmentV2": True, "alignmentConfidence": True, "lyricPromptRecognition": True, "whisperTurbo": True, "lineStartAlignment": True, "fastLyricAlignment": True, "alignmentFallback": True, "alignmentCache": True, "safeDenseLineAlignment": True, "multilingualLyricAlignment": True, "acousticPhraseAlignment": True, "syncedReferenceAlignment": True, "mixEnhance": True, "stemMix": True, "mixTargetLufs": -14, "mixTruePeak": -1, "mvImageScale": True, "mvImageScaleDown": True, "mvImageScaleContinuous": True, "mvImageEnhance": True, "mvRender": True, "mvIntroSeparate": True, "mvExactAudioIntro": True, "mvAudioHeadPreserved": True, "mvAudioPtsReset": True, "mvPhysicalAudioLead": True, "mvVideoTrim": True, "mvTrackAwareTrim": True, "mvTrimThumbnail": True, "mvPlatformSafeExport": True, "mvNoEditLists": True, "mvMatchedTracks": True, "mvLandscapeAudioZeroStart": True, "mvAudioHeadPadding": True, "mvFullPreviewTimeline": True, "mvExactTextSize": True, "mvPreviewParity": True, "mvVietnameseTextRepair": True, "mvUnifiedFont": True, "mvExtendedFontFamilies": True, "mvFontWeightStyleParity": True, "mvDynamicLineGap": True, "mvVerticalMotion": True, "mvVerticalLyricLayout": True, "mvManualLyricPositions": True, "mvSmartLyricWrap": True, "mvUnifiedTimeline": True, "mvExactCutTimeline": True, "mvPreviewExportSameTimeline": True, "mvExportLyricLead": True, "mvFormatSpecificLyricLead": True, "mvFormatLyricOffset": True, "mvIntroLabelSync": True, "mvLiteralAlways": True, "mvLiteralLabelIntent": True, "mvKaraokeAlternatingEdges": True, "mvSubtitleOutlineToggle": True, "mvKaraokeFinalHold": True, "mvKaraokeHold": True, "mvKaraokeCountdown": True, "mvKaraokeSoftSwap": True, "mvKaraokeTwoLines": True, "mvKaraokeSweep": True, "mvKaraokeReadableSweep": True, "mvAutoKaraokeBeat": True, "mvDirectKaraokeBeat": True, "mvKaraokeIntroClean": True, "uvrInstrumental": True, "uvrModel": UVR_INSTRUMENTAL_MODEL, "mvExportLyricLeadSeconds": 0.0}


def ffmpeg_executable() -> str:
    try:
        from imageio_ffmpeg import get_ffmpeg_exe
        return get_ffmpeg_exe()
    except ImportError as error:
        raise RuntimeError("Missing imageio-ffmpeg. Run the Pulse Audio AI installer again.") from error


def ass_time(seconds: float) -> str:
    value = max(0.0, seconds)
    hours = int(value // 3600)
    minutes = int(value % 3600 // 60)
    remaining = value % 60
    return f"{hours}:{minutes:02d}:{remaining:05.2f}"


def clean_lyric_text(value: str) -> str:
    text = re.sub(r"[\u200B-\u200D\u2060\uFEFF]", "", str(value or ""))
    text = re.sub(r"[\u00A0\u2000-\u200A\u202F\u205F\u3000]", " ", text)
    text = re.sub(r"\s+([\u0300-\u036f])", r"\1", text)
    text = unicodedata.normalize("NFC", text)
    return re.sub(
        r"([AĂÂEÊIOÔƠUƯYĐaăâeêioôơuưyđÀ-ỹ])\s+(ng|nh|ch|[nmtcp])(?=[,.;:!?…\)\]}\"'’”]|\s|$)",
        r"\1\2", text, flags=re.IGNORECASE,
    )


def ass_escape(value: str) -> str:
    return clean_lyric_text(value).replace("\\", "\\\\").replace("{", "\\{").replace("}", "\\}").replace("\n", "\\N")


def ass_color(value: str, fallback: str) -> str:
    match = re.fullmatch(r"#?([0-9a-fA-F]{6})", str(value or ""))
    rgb = match.group(1) if match else fallback.replace("#", "")
    return f"&H00{rgb[4:6]}{rgb[2:4]}{rgb[0:2]}"


def readable_karaoke_color(value: str) -> str:
    match = re.fullmatch(r"#?([0-9a-fA-F]{6})", str(value or ""))
    if not match:
        return "#3B82F6"
    rgb = match.group(1)
    red, green, blue = (int(rgb[index:index + 2], 16) for index in (0, 2, 4))
    # Very dark selected colours become indistinguishable from the subtitle outline.
    return "#3B82F6" if (red * 299 + green * 587 + blue * 114) / 1000 < 105 else f"#{rgb.upper()}"


def safe_font(value: str, fallback: str) -> str:
    clean = re.sub(r"[^\w .-]+", "", str(value or ""), flags=re.UNICODE).strip()
    # Georgia and Trebuchet shipped on this Windows machine omit many Vietnamese
    # precomposed glyphs, causing libass to switch font for accented characters only.
    # Map every accepted family to one verified to contain the full Vietnamese set.
    verified = {
        "arial narrow": "Arial Narrow", "arial": "Arial", "tahoma": "Tahoma", "times new roman": "Times New Roman",
        "verdana": "Verdana", "courier new": "Courier New",
        "georgia": "Times New Roman", "trebuchet ms": "Tahoma",
        "segoe ui": "Segoe UI", "segoe ui variable display": "Segoe UI Variable Display",
        "aptos": "Aptos", "aptos display": "Aptos Display", "bahnschrift": "Bahnschrift",
        "calibri": "Calibri", "cambria": "Cambria", "constantia": "Constantia",
        "palatino linotype": "Palatino Linotype", "sitka display": "Sitka Display",
        "sitka text": "Sitka Text", "candara": "Candara", "corbel": "Corbel",
        "century gothic": "Century Gothic", "franklin gothic medium": "Franklin Gothic Medium",
        "arial nova": "Arial Nova", "nirmala ui": "Nirmala UI",
        "microsoft yahei ui": "Microsoft YaHei UI", "malgun gothic": "Malgun Gothic",
    }
    return verified.get(clean.casefold(), verified.get(str(fallback).casefold(), "Arial"))


def dual_karaoke_text(parts, durations, waiting_outline, sung_outline):
    """Time each glyph's border independently of libass's word-fill sweep."""
    result = []
    elapsed = 0
    for part, duration in zip(parts, durations):
        result.append(f"{{\\kf{duration}}}")
        word = part.rstrip()
        glyphs = []
        for ch in word:
            if glyphs and unicodedata.combining(ch):
                glyphs[-1] += ch
            else:
                glyphs.append(ch)
        for index, glyph in enumerate(glyphs):
            begin = elapsed + round(duration * 10 * index / len(glyphs))
            end = elapsed + round(duration * 10 * (index + 1) / len(glyphs))
            result.append(f"{{\\3c{waiting_outline}&\\t({begin},{max(begin+1,end)},\\3c{sung_outline}&)}}{ass_escape(glyph)}")
        result.append(part[len(word):])
        elapsed += duration * 10
    return "".join(result)


def write_ass_subtitles(target: Path, rows: list[dict], styles: dict, positions: dict, mode: str, width: int, height: int,
                        clip_start: float, clip_end: float, intro_duration: float, timeline_space: str = "source",
                        exact_timeline: bool = False):
    original = styles.get("original", {})
    literal = styles.get("literal", {})
    vietnamese = styles.get("vietnamese", {})
    appearance = positions.get("karaoke") or {}
    def setting(key, default, low, high):
        try:
            return max(low, min(high, float(appearance.get(key, default))))
        except (ValueError, TypeError):
            return default
    waiting_color = ass_color(appearance.get("waitingColor"), "#ffffff")
    outline_color = ass_color(appearance.get("outlineColor"), "#11116b")
    sung_outline = ass_color(appearance.get("highlightOutlineColor"), "#ffffff")
    shadow_color = ass_color(appearance.get("shadowColor"), "#000000")
    if mode == "karaoke":
        vietnamese = {**vietnamese, "color": readable_karaoke_color(vietnamese.get("color"))}
    if mode == "karaoke":
        vietnamese = {**vietnamese, "fontFamily": appearance.get("fontFamily", "Arial Narrow"), "fontSize": setting("fontSize", 48, 12, 80), "fontWeight": 700, "fontStyle": "normal", "letterSpacing": "0", "color": appearance.get("highlightColor", "#ff1616")}
    defaults = {"original": 48 if height > width else 6, "literal": 60 if height > width else 13, "vietnamese": 72 if height > width else 82}
    def position_margin(key: str) -> int:
        try:
            percent = max(3.0, min(92.0, float(positions.get(key, defaults[key]))))
        except (TypeError, ValueError):
            percent = defaults[key]
        return round(height * percent / 100)
    def style_line(name: str, data: dict, fallback_font: str, fallback_size: int, fallback_color: str,
                   alignment: int, margin_v: int):
        font = safe_font(data.get("fontFamily"), fallback_font)
        # ASS PlayRes already matches the output resolution. Fontsize must therefore use the
        # exact value selected in MV Studio; scaling it again made 1080p text 1.5x larger and
        # vertical 1920p text 2.67x larger than the preview.
        size = max(12, min(96, round(float(data.get("fontSize", fallback_size)))))
        color = ass_color(data.get("color"), fallback_color)
        bold = -1 if int(data.get("fontWeight", 400)) >= 600 else 0
        italic = -1 if data.get("fontStyle") == "italic" else 0
        spacing_value = str(data.get("letterSpacing", "0") or "0").strip().lower()
        try:
            spacing = float(spacing_value[:-2]) * size if spacing_value.endswith("em") else float(spacing_value.removesuffix("px"))
        except ValueError:
            spacing = 0
        spacing = max(-10, min(20, spacing))
        outline = max(1, min(3, size * .07)) if data.get("outlineShadow", True) else 0
        shadow = max(1, outline * .8) if outline else 0
        if name == "Vietnamese" and mode == "karaoke":
            return f"Style: {name},{font},{size},{color},{waiting_color},{outline_color},{shadow_color},-1,0,0,0,100,100,0,0,1,{setting('outlineWidth', 2.5, 0, 6)/2:g},{setting('shadowSize', 3, 0, 10):g},{alignment},{round(width*.08)},{round(width*.08)},{margin_v},1"
        # SecondaryColour is the not-yet-sung karaoke colour. Normal MV text does
        # not use it, while ASS \kf fills it progressively with PrimaryColour.
        return f"Style: {name},{font},{size},{color},&H00C8C8C8,&H00101010,&H33000000,{bold},{italic},0,0,100,100,{spacing:.2f},0,1,{outline:g},{shadow:g},{alignment},45,45,{margin_v},1"
    header = [
        "[Script Info]", "ScriptType: v4.00+", f"PlayResX: {width}", f"PlayResY: {height}",
        # WrapStyle 0 makes libass wrap long lyrics within MarginL/MarginR. WrapStyle 2
        # disables automatic wrapping and caused vertical lyrics to be clipped off-screen.
        "ScaledBorderAndShadow: yes", "WrapStyle: 0", "", "[V4+ Styles]",
        "Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding",
        style_line("Original", original, "Arial", 25, "#FFFFFF", 8, position_margin("original")),
        style_line("Literal", literal, "Arial", 19, "#BFE7FF", 8, position_margin("literal")),
        style_line("Vietnamese", vietnamese, "Arial", 36, "#D6FF4B", 8, position_margin("vietnamese")),
        "", "[Events]", "Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text",
    ]
    events = []
    output_timeline = timeline_space == "output"
    audio_head_padding = max(0.0, min(3.0, float(positions.get("audioHeadPadding", 0.0))))
    output_end = intro_duration + audio_head_padding + clip_end - clip_start
    # FFmpeg/ASS rendering can start subtitles slightly later than the browser preview.
    # Keep a separately saved, user-adjustable offset for each output format.
    try:
        export_lyric_lead = float(positions.get("exportLyricLead", MV_EXPORT_LYRIC_LEAD_SECONDS))
    except (TypeError, ValueError):
        export_lyric_lead = MV_EXPORT_LYRIC_LEAD_SECONDS
    export_lyric_lead = 0.0 if exact_timeline else max(-2.0, min(2.0, export_lyric_lead))
    visible_rows = ([row for row in rows if float(row.get("end", 0)) > 0 and float(row.get("time", 0)) < output_end]
                    if output_timeline else
                    [row for row in rows if float(row.get("end", 0)) > clip_start and float(row.get("time", 0)) < clip_end])
    if visible_rows:
        first_start = (max(0.0, float(visible_rows[0].get("time", 0))) if output_timeline else
                       max(0.0, float(visible_rows[0].get("time", 0)) - clip_start + intro_duration))
        # The opening labels must disappear at the compensated first lyric start,
        # otherwise both the labels and the first lyric overlap for one second.
        first_start = max(intro_duration, first_start - export_lyric_lead)
        label_start = intro_duration
        if first_start > label_start + .15:
            if mode == "music":
                events.append(f"Dialogue: 0,{ass_time(label_start)},{ass_time(first_start)},Original,,0,0,0,,Lời gốc")
            if mode == "music" and any(str(row.get("literal", "")).strip() for row in visible_rows):
                events.append(f"Dialogue: 0,{ass_time(label_start)},{ass_time(first_start)},Literal,,0,0,0,,Nghĩa dịch sát ý")
            if mode == "music":
                events.append(f"Dialogue: 0,{ass_time(label_start)},{ass_time(first_start)},Vietnamese,,0,0,0,,Lời Việt")
    two_lines = mode == "karaoke"
    def row_time(row, key):
        return max(intro_duration, float(row.get(key, 0)) - (0 if output_timeline else clip_start - intro_duration) - export_lyric_lead)
    gap = setting("gap", 64, 20, 240) / height * 100
    top = min(position_margin("vietnamese") / height * 100, 90 - gap)
    cues = {}
    if mode == "karaoke":
        for i, row in enumerate(visible_rows):
            start = row_time(row, "time")
            previous_end = row_time(visible_rows[i-1], "end") if i else 0
            cue_start = max(0, start-3, previous_end)
            if row.get("countdown") and cue_start < start:
                cues[i] = cue_start
    starts_verse = [i == 0 or (not visible_rows[i-1].get("holdUntilNext") and
                   (i in cues or row_time(row, "time") - row_time(visible_rows[i-1], "end") >= 3))
                   for i, row in enumerate(visible_rows)]
    transitions = []
    for index, row in enumerate(visible_rows):
        other = visible_rows[index + 1] if index + 1 < len(visible_rows) else None
        trigger = (row_time(other, "time") + min(.2, max(0, row_time(other, "end") - row_time(other, "time")) * .1)
                   if other and not starts_verse[index+1] else row_time(row, "end"))
        fade_start = max(row_time(row, "end"), trigger)
        phrase_end = math.inf
        if not other or starts_verse[index+1]:
            phrase_end = row_time(row, "end")
        elif index+2 >= len(visible_rows) or starts_verse[index+2]:
            phrase_end = row_time(other, "end")
        show_end = min(phrase_end, fade_start + .35, output_end, math.inf if row.get("holdUntilNext") else cues.get(index+1, math.inf), cues.get(index+2, math.inf),
                       row_time(visible_rows[index + 2], "time") if index + 2 < len(visible_rows) else float("inf"))
        if two_lines and row.get("holdUntilNext"):
            extra = row.get("finalHoldSeconds", 0)
            extra = max(0, extra) if isinstance(extra, (int, float)) and math.isfinite(extra) else 0
            hold_end = min(output_end, row_time(other, "time") if other else row_time(row, "end") + extra)
            show_end = max(show_end, hold_end)
            fade_start = max(fade_start, hold_end)
        transitions.append((min(fade_start, show_end), show_end))
    verse_start = 0
    for row_index, row in enumerate(visible_rows):
        start = (max(0.0, float(row.get("time", 0))) if output_timeline else
                 max(0.0, float(row.get("time", 0)) - clip_start + intro_duration))
        end = (min(output_end, float(row.get("end", 0))) if output_timeline else
               min(output_end, float(row.get("end", 0)) - clip_start + intro_duration))
        # On the Windows FFmpeg/libass path used by the local renderer, burned-in
        # subtitles appear about one second later than the matching browser preview.
        # Compensate only while writing the MP4 subtitle track; the saved timeline
        # and preview remain unchanged. Never let a lyric overlap the thumbnail intro.
        start = max(intro_duration, start - export_lyric_lead)
        end = max(start + .05, end - export_lyric_lead)
        if end <= start:
            continue
        sweep_end = end
        placement = ""
        if two_lines:
            if starts_verse[row_index]:
                verse_start = row_index
            display_start = (row_time(visible_rows[verse_start], "time") if row_index-verse_start < 2
                             else min(start, max(row_time(visible_rows[row_index-1], "time"), transitions[row_index-2][1])))
            fade_start, end = transitions[row_index]
            y = height * (top + (row_index % 2) * gap) / 100
            alignment = 7 if row_index % 2 == 0 else 9
            x = width * (0.08 if row_index % 2 == 0 else 0.92)
            placement = f"{{\\an{alignment}\\pos({x:.2f},{y:.2f})}}"
            waiting_text = ass_escape(row.get("vietnamese", ""))
            if row_index-1 in cues:
                display_start = max(display_start, row_time(visible_rows[row_index-1], "time"))
            wait_end = cues.get(row_index, start)
            if waiting_text and display_start < wait_end:
                fade_in = round(min(.2, wait_end - display_start) * 1000)
                events.append(f"Dialogue: 0,{ass_time(display_start)},{ass_time(wait_end)},Vietnamese,,0,0,0,,{placement}{{\\1c{waiting_color}&\\fad({fade_in},0)}}{waiting_text}")
        original_text = ass_escape(row.get("original", ""))
        literal_text = ass_escape(row.get("literal", ""))
        vietnamese_text = ass_escape(row.get("vietnamese", ""))
        if row_index in cues and vietnamese_text:
            for digit in (3, 2, 1):
                begin = max(cues[row_index], start-digit)
                finish = start-digit+1
                if ass_time(begin) != ass_time(finish) and begin < finish:
                    events.append(f"Dialogue: 1,{ass_time(begin)},{ass_time(finish)},Vietnamese,,0,0,0,,{placement}{{\\1c{waiting_color}&}}{digit} · {vietnamese_text}")
        if mode == "music" and original_text:
            events.append(f"Dialogue: 0,{ass_time(start)},{ass_time(end)},Original,,0,0,0,,{original_text}")
        if mode == "music" and literal_text:
            events.append(f"Dialogue: 0,{ass_time(start)},{ass_time(end)},Literal,,0,0,0,,{literal_text}")
        if vietnamese_text:
            if mode == "karaoke":
                sweep_cs = max(1, round((sweep_end - start) * 100))
                # A single tag sweeps every wrapped screen line at once. Give
                # each word its own sequential timing so later lines stay idle.
                lyric = clean_lyric_text(row.get("vietnamese", "")) if two_lines else vietnamese_text
                parts = re.findall(r"\S+\s*", lyric) or [lyric]
                weights = [max(1, len(part.strip())) for part in parts]
                total_weight = sum(weights)
                boundaries = [round(sweep_cs * sum(weights[:index]) / total_weight)
                              for index in range(len(parts) + 1)]
                word_times = [max(1, boundaries[index + 1] - boundaries[index])
                              for index in range(len(parts))]
                word_times[-1] = max(1, word_times[-1] + sweep_cs - sum(word_times))
                vietnamese_text = dual_karaoke_text(parts, word_times, outline_color, sung_outline) if two_lines else "".join(
                    f"{{\\kf{duration}}}{part}" for duration, part in zip(word_times, parts)
                )
            singing_outline = f"{{\\fad(0,{round((end - fade_start) * 1000)})}}" if two_lines else ""
            events.append(f"Dialogue: 0,{ass_time(start)},{ass_time(end)},Vietnamese,,0,0,0,,{placement}{singing_outline}{vietnamese_text}")
    target.write_text("\n".join(header + events), encoding="utf-8-sig")


def get_whisper_model():
    global whisper_model
    if whisper_model is None:
        from faster_whisper import WhisperModel
        whisper_model = WhisperModel("large-v3-turbo", device="cpu", compute_type="int8")
    return whisper_model


def save_upload(file: UploadFile, work: Path) -> Path:
    suffix = Path(file.filename or "song.wav").suffix or ".wav"
    return work / f"input{suffix}"


async def write_upload(file: UploadFile, target: Path):
    with target.open("wb") as output:
        while chunk := await file.read(1024 * 1024):
            output.write(chunk)
    if target.stat().st_size > 500 * 1024 * 1024:
        raise HTTPException(413, "File exceeds 500 MB")


def isolate_vocals(source: Path, work: Path) -> Path:
    command = [
        sys.executable, "-m", "demucs.separate", "-n", "htdemucs",
        "--two-stems", "vocals", "-o", str(work / "separated"), str(source),
    ]
    subprocess.run(command, check=True, timeout=60 * 60)
    vocal = work / "separated" / "htdemucs" / source.stem / "vocals.wav"
    if not vocal.exists():
        raise RuntimeError("Demucs did not create the vocal stem")
    return vocal


def prepare_alignment_audio(source: Path, work: Path) -> Path:
    """Create a speech-focused mono WAV without running a full stem separation.

    Demucs is useful for exporting stems, but running it before every lyric edit
    adds several minutes and can exhaust memory on 24-bit masters. Whisper only
    needs a clean, consistently decoded signal; FFmpeg can prepare that quickly.
    """
    target = work / "alignment-voice.wav"
    subprocess.run([
        ffmpeg_executable(), "-y", "-hide_banner", "-loglevel", "error",
        "-i", str(source), "-vn", "-ac", "1", "-ar", "16000",
        "-af", "highpass=f=80,lowpass=f=9000,dynaudnorm=f=150:g=7:p=0.8:m=8",
        "-c:a", "pcm_s16le", str(target),
    ], check=True, timeout=60 * 15, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    if not target.exists() or target.stat().st_size < 1024:
        raise RuntimeError("Could not prepare audio for lyric alignment")
    return target


def alignment_cache_path(source: Path, language: str = "auto", lyric_key: str = "") -> Path:
    digest = hashlib.sha256()
    digest.update(b"forced-alignment-v4-turbo\0")
    digest.update(language.encode("utf-8"))
    digest.update(unicodedata.normalize("NFKC", lyric_key).encode("utf-8"))
    with source.open("rb") as stream:
        while chunk := stream.read(4 * 1024 * 1024):
            digest.update(chunk)
    directory = Path(__file__).resolve().parent / "alignment-cache"
    directory.mkdir(parents=True, exist_ok=True)
    return directory / f"{digest.hexdigest()}.json"


def collect_transcription(segments, info) -> tuple[list[dict], list[str], float]:
    heard = []
    transcript = []
    last_end = 0.0
    for segment in segments:
        transcript.append(segment.text.strip())
        last_end = max(last_end, float(segment.end))
        for word_index, word in enumerate(segment.words or []):
            heard.append({"word": word.word.strip(), "start": float(word.start), "end": float(word.end), "segment_start": word_index == 0})
    duration = float(getattr(info, "duration", 0.0) or last_end)
    return heard, transcript, duration


def uvr_model_directory() -> Path:
    cache = Path(__file__).resolve().parent / "models"
    cache.mkdir(parents=True, exist_ok=True)
    cached_model = cache / UVR_INSTRUMENTAL_MODEL
    if cached_model.exists():
        return cache
    candidates = [
        Path.home() / "AppData" / "Local" / "Programs" / "Ultimate Vocal Remover" / "models" / "MDX_Net_Models" / UVR_INSTRUMENTAL_MODEL,
        Path.home() / "Ultimate Vocal Remover" / "models" / "MDX_Net_Models" / UVR_INSTRUMENTAL_MODEL,
    ]
    for candidate in candidates:
        if candidate.exists():
            return candidate.parent
    return cache


def separate_instrumental(source: Path, work: Path) -> tuple[Path, str]:
    """Prefer UVR's instrumental model; retain Demucs as an automatic fallback."""
    output_dir = work / "uvr-separated"
    output_dir.mkdir(parents=True, exist_ok=True)
    try:
        from audio_separator.separator import Separator
        separator = Separator(
            log_level=logging.WARNING,
            model_file_dir=str(uvr_model_directory()),
            output_dir=str(output_dir),
            output_format="WAV",
            output_single_stem="Instrumental",
            mdx_params={"hop_length": 1024, "segment_size": 256, "overlap": 0.5, "batch_size": 1, "enable_denoise": True},
        )
        separator.load_model(model_filename=UVR_INSTRUMENTAL_MODEL)
        outputs = separator.separate(str(source))
        for output_name in outputs:
            candidate = Path(output_name)
            if not candidate.is_absolute():
                candidate = output_dir / candidate
            if candidate.exists() and candidate.suffix.casefold() == ".wav":
                return candidate, f"Ultimate Vocal Remover · {UVR_INSTRUMENTAL_MODEL}"
        candidates = sorted(output_dir.glob("*.wav"), key=lambda path: path.stat().st_mtime, reverse=True)
        if candidates:
            return candidates[0], f"Ultimate Vocal Remover · {UVR_INSTRUMENTAL_MODEL}"
        raise RuntimeError("UVR did not create an instrumental WAV")
    except Exception:
        logging.getLogger(__name__).warning(
            "UVR separation failed; using Demucs fallback.", exc_info=True
        )
        demucs_dir = work / "demucs-separated"
        command = [
            sys.executable, "-m", "demucs.separate", "-n", "htdemucs",
            "--two-stems", "vocals", "-o", str(demucs_dir), str(source),
        ]
        subprocess.run(command, check=True, timeout=60 * 60)
        beat = demucs_dir / "htdemucs" / source.stem / "no_vocals.wav"
        if not beat.exists():
            raise RuntimeError("Neither UVR nor Demucs created an instrumental stem")
        return beat, "Demucs fallback · htdemucs"


def normalize_word(value: str) -> str:
    decomposed = unicodedata.normalize("NFKD", value.casefold())
    without_marks = "".join(char for char in decomposed if not unicodedata.combining(char))
    return re.sub(r"[_\W]+", "", without_marks, flags=re.UNICODE)


def word_units(value: str) -> list[str]:
    """Keep Korean/Latin words together and split unspaced Han/Kana into matchable characters."""
    return re.findall(r"[\u3400-\u9fff\u3040-\u30ff]|[^\W_]+", value, flags=re.UNICODE)


def lyric_tokens(lines: list[str]):
    tokens = []
    starts = []
    for line_index, line in enumerate(lines):
        starts.append(len(tokens))
        for raw in word_units(line):
            word = normalize_word(raw)
            if word:
                tokens.append((word, line_index))
    return tokens, starts


def token_similarity(left: str, right: str) -> float:
    if left == right:
        return 1.0
    if len(left) <= 2 or len(right) <= 2:
        return 0.0
    return SequenceMatcher(None, left, right).ratio()


def alignment_units(value: str, language: str = "auto") -> list[str]:
    """Convert supplied and recognized text to comparable acoustic units.

    Chinese characters are compared by pinyin when the optional lightweight
    pypinyin dependency is available. This lets homophonic ASR substitutions
    still anchor the correct sung phrase instead of destroying the timeline.
    """
    raw_units = word_units(value)
    if language != "zh":
        return [unit for raw in raw_units if (unit := normalize_word(raw))]
    try:
        from pypinyin import Style, lazy_pinyin
        output = []
        for raw in raw_units:
            if re.fullmatch(r"[\u3400-\u9fff]", raw):
                output.extend(lazy_pinyin(raw, style=Style.NORMAL, neutral_tone_with_five=False, errors="default"))
            else:
                output.append(raw)
        return [unit for raw in output if (unit := normalize_word(raw))]
    except ImportError:
        return [unit for raw in raw_units if (unit := normalize_word(raw))]


def recognized_alignment_units(heard: list[dict], language: str) -> list[dict]:
    output = []
    for item in heard:
        units = alignment_units(str(item.get("word", "")), language)
        start = float(item.get("start", 0.0))
        end = float(item.get("end", start))
        span = max(0.0, end - start)
        for index, unit in enumerate(units):
            output.append({
                "unit": unit,
                "start": start + span * index / max(len(units), 1),
                "end": start + span * (index + 1) / max(len(units), 1),
                "segment_start": bool(item.get("segment_start")) and index == 0,
            })
    return output


def interpolate_unmatched_lines(lines: list[str], times: list[float | None],
                                confidences: list[float], heard: list[dict],
                                duration: float) -> list[float]:
    audible_start = min((float(item.get("start", 0.0)) for item in heard), default=0.0)
    audible_end = max((float(item.get("end", 0.0)) for item in heard), default=max(duration, 0.0))
    audible_end = min(max(duration - .1, audible_start), max(audible_end, audible_start))
    anchors = [index for index, value in enumerate(times) if value is not None]
    if not anchors:
        return proportional_line_times([alignment_units(line) for line in lines], [], duration)
    boundaries = [-1] + anchors + [len(lines)]
    boundary_times = [audible_start] + [float(times[index]) for index in anchors] + [audible_end]
    for block in range(len(boundaries) - 1):
        left_index, right_index = boundaries[block], boundaries[block + 1]
        missing = list(range(left_index + 1, right_index))
        if not missing:
            continue
        start, end = boundary_times[block], boundary_times[block + 1]
        weights = [max(1.0, len(alignment_units(lines[index])) ** .72) for index in missing]
        total = sum(weights) + (weights[-1] if weights else 1.0)
        consumed = 0.0
        for index, weight in zip(missing, weights):
            consumed += weight
            times[index] = start + (end - start) * consumed / max(total, 1.0)
            confidences[index] = min(confidences[index], .18)
    phrase_starts = sorted(set(round(float(item.get("start", 0.0)), 3) for item in heard if item.get("segment_start")))
    used = {round(float(times[index]), 3) for index in anchors}
    for index, confidence in enumerate(confidences):
        if confidence >= .35 or not phrase_starts:
            continue
        lower = float(times[index - 1]) + .12 if index else 0.0
        upper = float(times[index + 1]) - .12 if index + 1 < len(times) and times[index + 1] is not None else duration
        candidates = [value for value in phrase_starts if lower <= value <= upper and value not in used]
        if candidates:
            chosen = min(candidates, key=lambda value: abs(value - float(times[index])))
            if abs(chosen - float(times[index])) <= 4.0:
                times[index] = chosen
                used.add(chosen)
                confidences[index] = max(confidences[index], .28)
    ceiling = max(duration - .1, 0.0)
    resolved = [min(max(float(value or 0.0), 0.0), ceiling) for value in times]
    for index in range(1, len(resolved)):
        resolved[index] = min(ceiling, max(resolved[index], resolved[index - 1] + .12))
    return [round(value, 3) for value in resolved]


def forced_align_line_times(lines: list[str], heard: list[dict], duration: float,
                            language: str = "auto") -> tuple[list[float], list[float]]:
    """Globally align known lyric units to recognized sung units.

    Unlike the old proportional mapper, this preserves sequence across the
    entire song and reports low confidence instead of pretending every line was
    recognized successfully.
    """
    line_units = [alignment_units(line, language) for line in lines]
    lyric_units = [(unit, line_index) for line_index, units in enumerate(line_units) for unit in units]
    recognized = recognized_alignment_units(heard, language)
    if not lyric_units or not recognized:
        times = proportional_line_times(line_units, [], duration)
        return times, [0.0] * len(lines)
    lyric_count, heard_count = len(lyric_units), len(recognized)
    scores = [[float("-inf")] * (heard_count + 1) for _ in range(lyric_count + 1)]
    paths = [[""] * (heard_count + 1) for _ in range(lyric_count + 1)]
    scores[0] = [0.0] * (heard_count + 1)
    for lyric_index in range(1, lyric_count + 1):
        scores[lyric_index][0] = scores[lyric_index - 1][0] - .58
        paths[lyric_index][0] = "U"
    for lyric_index in range(1, lyric_count + 1):
        wanted = lyric_units[lyric_index - 1][0]
        for heard_index in range(1, heard_count + 1):
            similarity = token_similarity(wanted, recognized[heard_index - 1]["unit"])
            match_reward = 2.5 * similarity - (.72 if similarity >= .45 else 1.18)
            options = (
                (scores[lyric_index - 1][heard_index - 1] + match_reward, "D"),
                (scores[lyric_index - 1][heard_index] - .58, "U"),
                (scores[lyric_index][heard_index - 1] - .30, "L"),
            )
            scores[lyric_index][heard_index], paths[lyric_index][heard_index] = max(options, key=lambda item: item[0])
    heard_index = max(range(heard_count + 1), key=lambda index: scores[lyric_count][index])
    lyric_index = lyric_count
    matches = []
    while lyric_index > 0:
        direction = paths[lyric_index][heard_index]
        if direction == "D" and heard_index > 0:
            similarity = token_similarity(lyric_units[lyric_index - 1][0], recognized[heard_index - 1]["unit"])
            if similarity >= .68:
                matches.append((lyric_index - 1, heard_index - 1, similarity))
            lyric_index -= 1
            heard_index -= 1
        elif direction == "L" and heard_index > 0:
            heard_index -= 1
        else:
            lyric_index -= 1
    matches.reverse()
    by_line = [[] for _ in lines]
    for lyric_position, recognized_position, similarity in matches:
        line_index = lyric_units[lyric_position][1]
        by_line[line_index].append((recognized_position, similarity))
    times: list[float | None] = [None] * len(lines)
    confidences = [0.0] * len(lines)
    for line_index, line_matches in enumerate(by_line):
        if not line_matches:
            continue
        positions = [position for position, _ in line_matches]
        similarities = [similarity for _, similarity in line_matches]
        first_position = min(positions)
        start = float(recognized[first_position]["start"])
        for candidate in range(first_position, max(-1, first_position - 5), -1):
            candidate_start = float(recognized[candidate]["start"])
            if start - candidate_start > 2.2:
                break
            if recognized[candidate]["segment_start"]:
                start = candidate_start
                break
        coverage = min(1.0, len(line_matches) / max(len(line_units[line_index]), 1))
        accuracy = sum(similarities) / max(len(similarities), 1)
        confidences[line_index] = round(min(1.0, coverage * .72 + accuracy * .28), 3)
        times[line_index] = start
    resolved = interpolate_unmatched_lines(lines, times, confidences, heard, duration)
    return resolved, confidences


def recognition_quality(lines: list[str], heard: list[dict], duration: float,
                        language: str) -> tuple[float, list[float], list[float]]:
    times, confidences = forced_align_line_times(lines, heard, duration, language)
    reliable = sum(1 for value in confidences if value >= .50) / max(len(confidences), 1)
    average = sum(confidences) / max(len(confidences), 1)
    return round(average * .60 + reliable * .40, 4), times, confidences


def transcribe_for_alignment(model, source: Path, lines: list[str], language: str | None,
                             beam_size: int = 5) -> tuple[list[dict], list[str], float]:
    # Whisper has a 448-token text context. Keep the acoustic hint deliberately
    # compact; the full lyric is still used by the global forced aligner below.
    prompt = "\n".join(lines)[:240]
    hotwords = " ".join(dict.fromkeys(unit for line in lines for unit in word_units(line)))[:140]
    segments, info = model.transcribe(
        str(source), language=language, beam_size=beam_size,
        word_timestamps=True, vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 220},
        initial_prompt=prompt, hotwords=hotwords,
        condition_on_previous_text=False,
    )
    return collect_transcription(list(segments), info)


def proportional_line_times(line_words: list[list[str]], recognized: list[tuple], duration: float) -> list[float]:
    """Create a safe, speech-weighted timeline when word-level matching is too sparse."""
    if not line_words:
        return []
    audible_start = max(0.0, float(recognized[0][1])) if recognized else 0.0
    audible_end = float(recognized[-1][1]) if recognized else max(duration - .1, audible_start)
    audible_end = min(max(duration - .1, 0.0), max(audible_end, audible_start))
    weights = [max(1.0, len(words) ** .72) for words in line_words]
    total_weight = sum(weights)
    consumed_weight = 0.0
    times = []
    for weight in weights:
        ratio = consumed_weight / max(total_weight, 1.0)
        times.append(audible_start + ratio * max(audible_end - audible_start, 0.0))
        consumed_weight += weight
    ceiling = max(duration - .1, 0.0)
    for index in range(1, len(times)):
        times[index] = min(ceiling, max(times[index], times[index - 1] + .12))
    return [round(min(max(value, 0.0), ceiling), 3) for value in times]


def align_line_times(lines: list[str], heard: list[dict], duration: float) -> list[float]:
    line_words = [
        [normalize_word(raw) for raw in word_units(line) if normalize_word(raw)]
        for line in lines
    ]
    recognized = []
    for item in heard:
        units = [normalize_word(raw) for raw in word_units(str(item["word"]))]
        units = [unit for unit in units if unit]
        start, end = float(item["start"]), float(item.get("end", item["start"]))
        span = max(0.0, end - start)
        for unit_index, unit in enumerate(units):
            recognized.append((unit, start + span * unit_index / max(len(units), 1), bool(item.get("segment_start")) and unit_index == 0))
    recognized = [item for item in recognized if item[0]]
    if not any(line_words) or not recognized:
        step = max(duration, len(lines) * 4) / max(len(lines), 1)
        return [round(index * step, 3) for index in range(len(lines))]
    if len(recognized) < len(line_words):
        return proportional_line_times(line_words, recognized, duration)

    total_words = sum(max(len(words), 1) for words in line_words)
    consumed_words = 0
    previous_word = -1
    times = []
    for line_index, words in enumerate(line_words):
        expected = round(consumed_words / max(total_words, 1) * (len(recognized) - 1))
        radius = max(14, round(len(recognized) / max(len(lines), 1) * 2.3))
        # Reserve at least one recognized word for every remaining lyric line.
        # Without this guard a strong match near the end can consume the final
        # word and leave the next line with an impossible (low > high) range.
        remaining_lines = len(line_words) - line_index - 1
        max_candidate = len(recognized) - remaining_lines - 1
        low = max(previous_word + 1, expected - radius)
        high = min(max_candidate, expected + radius)
        if high < low:
            return proportional_line_times(line_words, recognized, duration)
        best_index = max(low, min(expected, high))
        best_score = float("-inf")
        for candidate in range(low, high + 1):
            window = [item[0] for item in recognized[candidate:candidate + max(len(words) + 3, 6)]]
            hits = sum(max((token_similarity(word, heard_word) for heard_word in window), default=0.0) for word in words)
            score = hits / max(len(words), 1) - abs(candidate - expected) / max(radius, 1) * .22
            lead = max((
                token_similarity(words[word_index], window[heard_index]) - .10 * heard_index - .04 * word_index
                for word_index in range(min(3, len(words)))
                for heard_index in range(min(4, len(window)))
            ), default=0.0)
            score += max(0.0, lead) * .48
            if score > best_score:
                best_score = score
                best_index = candidate
        # The whole-line score can land on a well-recognized word near the end of a
        # sung phrase. Walk back to the earliest plausible leading word so the lyric
        # appears when the singer starts the sentence, not several seconds later.
        leading_candidates = []
        for candidate in range(max(previous_word + 1, best_index - 6), min(max_candidate + 1, best_index + 4)):
            leading_score = max((token_similarity(word, recognized[candidate][0]) for word in words[:3]), default=0.0)
            if leading_score >= .72:
                leading_candidates.append((leading_score, candidate))
        if leading_candidates:
            strongest = max(score for score, _ in leading_candidates)
            best_index = min(candidate for score, candidate in leading_candidates if score >= strongest - .02)
        segment_starts = [
            candidate for candidate in range(max(previous_word + 1, best_index - 4), min(max_candidate + 1, best_index + 5))
            if recognized[candidate][2]
        ]
        if segment_starts:
            best_index = min(segment_starts, key=lambda candidate: abs(candidate - best_index))
        best_index = max(previous_word + 1, min(best_index, max_candidate))
        times.append(recognized[best_index][1])
        previous_word = best_index
        consumed_words += max(len(words), 1)
    for index in range(1, len(times)):
        times[index] = max(times[index], times[index - 1] + .12)
    return [round(min(max(value, 0.0), max(duration - .1, 0.0)), 3) for value in times]


def acoustic_phrase_times(lines: list[str], heard: list[dict], duration: float,
                          reference_times: list[float] | None = None) -> list[float]:
    """Map lyric lines to sung phrase onsets without requiring a correct ASR transcript.

    This is essential for Cantonese and stylised singing: Whisper can locate phrase
    boundaries reliably while transcribing different Han characters from the supplied lyric.
    A synced LRCLIB timeline, when available, supplies the song's relative pause/rhythm shape.
    """
    phrase_starts = [float(item["start"]) for item in heard if item.get("segment_start")]
    if len(phrase_starts) < 2 or not lines:
        return []
    phrase_starts = sorted(set(round(value, 3) for value in phrase_starts if value >= 0))
    if len(phrase_starts) < 2:
        return []

    if reference_times and len(reference_times) == len(lines):
        ref_first, ref_last = reference_times[0], reference_times[-1]
        if ref_last > ref_first + .5:
            targets = [(value - ref_first) / (ref_last - ref_first) for value in reference_times]
        else:
            targets = [index / max(len(lines) - 1, 1) for index in range(len(lines))]
    else:
        weights = [max(1, len(word_units(line))) for line in lines]
        total = max(sum(weights), 1)
        consumed = 0
        targets = []
        for weight in weights:
            targets.append(consumed / total)
            consumed += weight
        if len(targets) > 1:
            targets[-1] = 1.0

    observed_first, observed_last = phrase_starts[0], phrase_starts[-1]
    observed_span = max(observed_last - observed_first, .1)
    observed_positions = [(value - observed_first) / observed_span for value in phrase_starts]
    selected = []
    previous = -1
    phrase_count = len(phrase_starts)
    line_count = len(lines)
    for line_index, target in enumerate(targets):
        remaining_lines = line_count - line_index - 1
        low = previous + 1 if phrase_count >= line_count else max(0, previous)
        high = phrase_count - remaining_lines - 1 if phrase_count >= line_count else phrase_count - 1
        if high < low:
            high = low = min(phrase_count - 1, max(0, previous + 1))
        best = min(range(low, high + 1), key=lambda index: abs(observed_positions[index] - target))
        selected.append(phrase_starts[best])
        previous = best

    ceiling = max(duration - .1, 0.0)
    for index in range(1, len(selected)):
        selected[index] = max(selected[index], selected[index - 1] + .12)
    return [round(min(max(value, 0.0), ceiling), 3) for value in selected]


def align_line_ends(lines: list[str], times: list[float], heard: list[dict], duration: float) -> list[float]:
    """Find when each sung line ends so instrumental gaps remain lyric-free."""
    ends = []
    for index, start in enumerate(times):
        next_start = times[index + 1] if index + 1 < len(times) else duration
        ceiling = max(start + .18, next_start - .12) if index + 1 < len(times) else max(start + .18, duration)
        word_ends = [
            float(item["end"])
            for item in heard
            if float(item["start"]) >= start - .12 and float(item["start"]) < ceiling
        ]
        word_count = max(1, len(word_units(lines[index])))
        estimated = start + min(7.5, max(1.2, word_count * .46))
        detected = max(word_ends) if word_ends else estimated
        end = min(ceiling, max(start + .18, detected + .08))
        ends.append(round(end, 3))
    return ends


@app.post("/align-lyrics")
async def align_lyrics(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    lyrics: str = Form(...),
    language: str = Form("auto"),
    reference_times: str = Form(""),
):
    lines = [line.strip() for line in lyrics.splitlines() if line.strip()]
    if not lines:
        raise HTTPException(400, "Lyrics are required, one sentence per line")
    requested_language = language.casefold().strip()
    whisper_language = requested_language if requested_language in {"vi", "zh", "ko", "ja", "en"} else None
    cache_language = whisper_language or "auto"
    parsed_reference = None
    if reference_times.strip():
        try:
            candidate = [float(value) for value in json.loads(reference_times)]
            if len(candidate) == len(lines) and all(math.isfinite(value) and value >= 0 for value in candidate) and candidate == sorted(candidate):
                parsed_reference = candidate
        except (TypeError, ValueError, json.JSONDecodeError):
            parsed_reference = None
    work = Path(tempfile.mkdtemp(prefix="pulse-lyric-align-"))
    source = save_upload(file, work)
    try:
        await write_upload(file, source)
        alignment_log = logging.getLogger("uvicorn.error")
        alignment_log.info("Lyric alignment started: file=%s lines=%s bytes=%s", file.filename, len(lines), source.stat().st_size)
        cache = alignment_cache_path(source, cache_language, "\n".join(lines))
        heard, transcript, duration, preparation = [], [], 0.0, ""
        if cache.exists():
            try:
                cached = json.loads(cache.read_text(encoding="utf-8"))
                heard = cached["heard"]
                transcript = cached["transcript"]
                duration = float(cached["duration"])
                preparation = f"cached {cached.get('preparation', 'recognition')}"
            except (OSError, ValueError, KeyError, TypeError):
                heard, transcript, duration = [], [], 0.0
        if not heard:
            model = get_whisper_model()
            candidates = []
            try:
                audio_for_alignment = prepare_alignment_audio(source, work)
                candidate_heard, candidate_transcript, candidate_duration = transcribe_for_alignment(
                    model, audio_for_alignment, lines, whisper_language, beam_size=5
                )
                candidate_quality, candidate_times, candidate_confidences = recognition_quality(
                    lines, candidate_heard, candidate_duration, cache_language
                )
                candidates.append({
                    "quality": candidate_quality, "heard": candidate_heard,
                    "transcript": candidate_transcript, "duration": candidate_duration,
                    "times": candidate_times, "confidences": candidate_confidences,
                    "preparation": "lyric-prompted voice-focus recognition",
                })
                alignment_log.info("Voice-focus recognition quality: %.3f", candidate_quality)
            except Exception as focused_error:
                alignment_log.warning("Voice-focus recognition failed: %s", focused_error, exc_info=True)
            def candidate_selection_score(item):
                candidate_confidences = list(item.get("confidences") or [])
                if not candidate_confidences:
                    return float(item.get("quality") or 0.0) - 1.0
                candidate_review_ratio = sum(1 for value in candidate_confidences if value < .50) / len(candidate_confidences)
                weak_edge_count = sum(
                    1 for value in (
                        candidate_confidences[:min(3, len(candidate_confidences))]
                        + candidate_confidences[-min(2, len(candidate_confidences)):]
                    ) if value < .50
                )
                return float(item.get("quality") or 0.0) - candidate_review_ratio * .24 - weak_edge_count * .035

            best_candidate = max(candidates, key=candidate_selection_score, default=None)
            best_quality = float(best_candidate["quality"]) if best_candidate else 0.0
            best_confidences = list(best_candidate["confidences"]) if best_candidate else []
            review_ratio = sum(1 for value in best_confidences if value < .50) / max(len(best_confidences), 1)
            edge_is_weak = bool(best_confidences) and (
                any(value < .50 for value in best_confidences[:min(3, len(best_confidences))])
                or any(value < .35 for value in best_confidences[-min(2, len(best_confidences)):])
            )
            if best_quality < .78 or review_ratio > .12 or edge_is_weak:
                try:
                    alignment_log.info("Recognition requires a vocal pass: quality=%.3f review=%.1f%% weak_edge=%s", best_quality, review_ratio * 100, edge_is_weak)
                    vocal = isolate_vocals(source, work)
                    vocal_heard, vocal_transcript, vocal_duration = transcribe_for_alignment(
                        model, vocal, lines, whisper_language, beam_size=6
                    )
                    vocal_quality, vocal_times, vocal_confidences = recognition_quality(
                        lines, vocal_heard, vocal_duration, cache_language
                    )
                    candidates.append({
                        "quality": vocal_quality, "heard": vocal_heard,
                        "transcript": vocal_transcript, "duration": vocal_duration,
                        "times": vocal_times, "confidences": vocal_confidences,
                        "preparation": "Demucs vocals + lyric-prompted recognition",
                    })
                    alignment_log.info("Isolated-vocal recognition quality: %.3f", vocal_quality)
                except Exception as vocal_error:
                    alignment_log.warning("Vocal isolation failed; retaining best available pass: %s", vocal_error, exc_info=True)
            if not candidates:
                raise RuntimeError("The recognition engine could not decode this audio")
            selected = max(candidates, key=candidate_selection_score)
            alignment_log.info(
                "Selected recognition pass: %s quality=%.3f score=%.3f",
                selected["preparation"], selected["quality"], candidate_selection_score(selected)
            )
            heard = selected["heard"]
            transcript = selected["transcript"]
            duration = selected["duration"]
            preparation = selected["preparation"]
            try:
                cache.write_text(json.dumps({"heard": heard, "transcript": transcript, "duration": duration, "preparation": preparation}, ensure_ascii=False), encoding="utf-8")
            except OSError as cache_error:
                alignment_log.warning("Could not save alignment cache: %s", cache_error)
        quality, times, confidences = recognition_quality(lines, heard, duration, cache_language)
        if parsed_reference is not None:
            phrase_times = acoustic_phrase_times(lines, heard, duration, parsed_reference)
            if phrase_times:
                reference_confidence = min(.92, max(.62, quality + .18))
                times = phrase_times
                confidences = [round(max(value, reference_confidence), 3) for value in confidences]
                quality = round(sum(confidences) / max(len(confidences), 1), 4)
                alignment_strategy = "synced reference + acoustic phrase onsets"
            else:
                alignment_strategy = "global lyric forced alignment"
        else:
            alignment_strategy = "global lyric forced alignment"
        ends = align_line_ends(lines, times, heard, duration)
        needs_review = [index for index, value in enumerate(confidences) if value < .50]
        alignment_log.info("Lyric alignment completed: file=%s lines=%s words=%s quality=%.3f review=%s method=%s", file.filename, len(lines), len(heard), quality, len(needs_review), preparation)
        background_tasks.add_task(shutil.rmtree, work, True)
        return {
            "ok": True,
            "method": f"{preparation} + faster-whisper-large-v3-turbo + {alignment_strategy}",
            "times": times,
            "ends": ends,
            "confidences": confidences,
            "needsReview": needs_review,
            "quality": quality,
            "lineCount": len(lines),
            "recognizedWords": len(heard),
            "recognizedPhrases": sum(1 for item in heard if item.get("segment_start")),
            "transcript": " ".join(part for part in transcript if part),
        }
    except HTTPException:
        shutil.rmtree(work, ignore_errors=True)
        raise
    except Exception as error:
        logging.getLogger("uvicorn.error").exception("Lyric alignment failed for %s", file.filename)
        shutil.rmtree(work, ignore_errors=True)
        raise HTTPException(500, f"Lyric alignment failed: {error}") from error


@app.post("/separate")
async def separate(background_tasks: BackgroundTasks, file: UploadFile = File(...)):
    work = Path(tempfile.mkdtemp(prefix="pulse-audio-ai-"))
    source = save_upload(file, work)
    try:
        await write_upload(file, source)
    except HTTPException:
        shutil.rmtree(work, ignore_errors=True)
        raise
    try:
        beat, separation_engine = separate_instrumental(source, work)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, RuntimeError) as error:
        shutil.rmtree(work, ignore_errors=True)
        raise HTTPException(500, f"UVR and Demucs separation failed: {error}") from error
    background_tasks.add_task(shutil.rmtree, work, True)
    return FileResponse(
        beat,
        media_type="audio/wav",
        filename=f"{source.stem}_instrumental.wav",
        headers={"X-Pulse-Separation-Engine": separation_engine},
    )


def karaoke_model_assets(hyperace):
    import urllib.request
    if hyperace:
        folder = "karaoke-hyperace-v2"
        base = "https://huggingface.co/pcunwa/BS-Roformer-HyperACE/resolve/5b1f8283125d5e4a3614d0e3635a636e09c84059/v2_inst/"
        files = {
            "bs_roformer_inst_hyperacev2.ckpt": "4d61178ef966d2b4e9ad456ffbbc6fd5b2828df07a7af32931142c1a5ff1fe6f",
            "bs_roformer.py": "48571e20d70ea8f245cffc6afbfa279f62042e7ba16fbaa3fe43dd2cbc25e1db",
            "config.yaml": "85d10906007df21ee48dbb86faa09205609274eb38ea224dce767e2844d0a934",
        }
    else:
        folder = "karaoke-large-v2"
        base = "https://huggingface.co/pcunwa/BS-Roformer-Large-Inst/resolve/94ea5d723ef7aceeeb211472a7bb42ad6ce4ee0d/"
        files = {
            "bs_large_v2_inst.ckpt": "09251ab8b5bb892414a6ab8aa80a1be30c17852d5e7f4e76943610de049e4bc4",
            "bs_roformer.py": "fc4a907999e151bc8272b62e7829757ac4384bfccd4aae7dff6ff961a9d1af57",
            "config.yaml": "85d10906007df21ee48dbb86faa09205609274eb38ea224dce767e2844d0a934",
        }
    directory = Path(__file__).resolve().parent / "models" / folder
    directory.mkdir(parents=True, exist_ok=True)
    for name, checksum in files.items():
        target = directory / name
        def valid(path):
            if not path.is_file():
                return False
            with path.open("rb") as stream:
                digest = hashlib.sha256()
                for block in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(block)
                return digest.hexdigest() == checksum
        if valid(target):
            continue
        with tempfile.NamedTemporaryFile(dir=directory, delete=False) as stream:
            partial = Path(stream.name)
        try:
            with urllib.request.urlopen(base + name, timeout=120) as response, partial.open("wb") as output:
                shutil.copyfileobj(response, output)
            if not valid(partial):
                raise RuntimeError("Model tải chưa đầy đủ.")
            partial.replace(target)
        finally:
            partial.unlink(missing_ok=True)
    return directory


def karaoke_primary(mix, rate, *, hyperace=False):
    import numpy as np
    import torch
    import yaml
    directory = karaoke_model_assets(hyperace)
    config = yaml.safe_load((directory / "config.yaml").read_text().replace("!!python/tuple", ""))["model"]
    source = (directory / "bs_roformer.py").read_text(encoding="utf8").replace(
        "from models.bs_roformer.attend import Attend",
        "from audio_separator.separator.uvr_lib_v5.roformer.attend import Attend")
    if hyperace:
        # This upstream import is unused during inference.
        source = source.replace("import torchaudio\n", "")
    namespace = {"__name__": __name__}
    exec(compile(source, str(directory / "bs_roformer.py"), "exec"), namespace)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    for key in ("freqs_per_bands", "multi_stft_resolutions_window_sizes"):
        config[key] = tuple(config[key])
    net = namespace["BSRoformer"](**config)
    checkpoint = "bs_roformer_inst_hyperacev2.ckpt" if hyperace else "bs_large_v2_inst.ckpt"
    state = torch.load(directory / checkpoint, map_location="cpu", weights_only=True)
    net.load_state_dict(state.get("state_dict", state))
    del state
    net.to(device).eval()
    # Overlap and taper both ends to avoid discontinuities between estimates.
    chunk = 18 * rate if hyperace else 441344
    if hyperace and len(mix) <= chunk:
        audio = np.pad(mix, ((0, max(0, 2*rate-len(mix))), (0, 0)), mode="reflect")
        with torch.inference_mode():
            prediction = net(torch.from_numpy(audio.T.copy())[None].to(device))
            return prediction.reshape(2, -1).T.cpu().numpy()[:len(mix)]
    hop = chunk // 2
    pad = hop
    padded = np.pad(mix, ((pad, pad), (0, 0)), mode="reflect")
    output = np.zeros_like(padded)
    weights = np.zeros(len(padded), np.float32)
    window = np.hanning(chunk).astype(np.float32)
    with torch.inference_mode():
        for start in range(0, len(padded)-pad, hop):
            part = padded[start:start+chunk]
            audio = np.pad(part, ((0, chunk-len(part)), (0, 0))).T.copy()
            pred = net(torch.from_numpy(audio)[None].to(device)).squeeze(0).cpu().numpy().reshape(2,-1).T
            length = min(len(part), len(pred))
            output[start:start+length] += pred[:length] * window[:length,None]
            weights[start:start+length] += window[:length]
    return output[pad:pad+len(mix)] / np.maximum(weights[pad:pad+len(mix),None], 1e-7)


def restore_karaoke_backing(mix, base, alternate):
    """Lift shared instrumental detail with a stereo-linked time-frequency mask."""
    import numpy as np
    from scipy.fft import rfft, irfft
    from scipy.ndimage import uniform_filter
    size, hop = 2048, 512
    # sqrt-Hann analysis/synthesis with four overlapping windows sums to two.
    window = np.sqrt(np.hanning(size + 1)[:-1]).astype(np.float32)
    restored = base.copy()
    for first in range(-size + hop, len(base), 64 * hop):
        starts = np.arange(first, min(first + 64 * hop, len(base)), hop)
        left, right = max(0, first), min(len(base), starts[-1] + size)

        def spectrum(track):
            section = np.pad(track[left:right], ((left-first, starts[-1]+size-right), (0, 0)))
            frames = np.lib.stride_tricks.sliding_window_view(section, size, axis=0)[::hop]
            return rfft(frames * window, axis=-1)

        backing, other, original = map(spectrum, (base, alternate, mix))
        def power(z):
            return np.sum(np.abs(z)**2, axis=1)
        quiet = 1e-10
        b, a, m = (np.sqrt(power(z) + quiet) for z in (backing, other, original))
        agreement = np.real((backing.conj()*other).sum(axis=1)) / (b*a)
        # Limit recovery where the primary detects little backing relative to the mix.
        support = np.clip((b/m - .04)/.24, 0, 1)
        gain = np.clip(np.minimum(a, m)/b - 1, 0, 1.5)
        gain *= support * np.clip((agreement-.55)/.45, 0, 1)
        gain = uniform_filter(gain, size=(3, 3), mode="nearest") * .8
        delta = irfft(backing * gain[:, None, :], axis=-1) * window * .5
        for start, frame in zip(starts, delta):
            lo, hi = max(0, start), min(len(base), start + size)
            restored[lo:hi] += frame[:, lo-start:hi-start].T
    return restored


def karaoke_finish(mix, base, alternate, rate, target):
    import numpy as np
    import soundfile as sf
    from scipy.signal import resample_poly
    step = rate // 2
    anchors = []
    for start in range(0, len(base), step):
        m, b = mix[start:start+step], base[start:start+step]
        norm = lambda x: float(np.sqrt(np.mean(x*x) + 1e-12))
        if norm(b) > .02 and norm(m-b) < .18*norm(m):
            anchors.append(norm(m)/norm(b))
    if alternate is not None:
        base = restore_karaoke_backing(mix, base, alternate)
    peak = 0.
    for start in range(0,len(base),rate):
        region = base[max(0,start-128):min(len(base),start+rate+128)]
        peak = max(peak,float(np.max(np.abs(resample_poly(region,4,1,axis=0)))))
    gain = min(np.clip(np.median(anchors), .8, 1.4) if anchors else 1., 10**(-1/20)/max(peak,1e-8))
    sf.write(target, base*gain, rate, subtype="PCM_24")


def karaoke_secondary(decoded, work):
    import os
    # UVR probes "ffmpeg" by name. Scope the bundled binary and its PATH to
    # this child so other local-engine requests retain their environment.
    binary = Path(ffmpeg_executable())
    tools_dir = work / "karaoke-tools"
    tools_dir.mkdir()
    alias = tools_dir / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
    try:
        os.link(binary, alias)
    except OSError:
        shutil.copy2(binary, alias)
    env = dict(os.environ, PATH=str(tools_dir) + os.pathsep + os.environ.get("PATH", ""))
    script = ("import runpy,sys,json,inspect,librosa;from pathlib import Path;"
              "duration=librosa.get_duration;"
              "librosa.get_duration=(lambda *a,filename=None,**kw: duration(*a,**({'path':filename} if filename else {}),**kw)) "
              "if 'filename' not in inspect.signature(duration).parameters else duration;"
              "module=runpy.run_path(sys.argv[1]);"
              "path,name=module['separate_instrumental'](Path(sys.argv[2]),Path(sys.argv[3]));"
              "Path(sys.argv[4]).write_text(json.dumps([str(path),name]),encoding='utf8')")
    result = work / "karaoke-secondary.json"
    subprocess.run([sys.executable,"-c",script,str(Path(__file__).resolve()),str(decoded),str(work),str(result)],
                   env=env,check=True,timeout=7200)
    path, name = json.loads(result.read_text(encoding="utf8"))
    return Path(path), name


def render_karaoke(source, work):
    import numpy as np
    import soundfile as sf
    rate = 44100
    decoded = work / "karaoke-input.wav"
    def decode(path, output):
        subprocess.run([ffmpeg_executable(), "-y", "-loglevel", "error", "-i", str(path), "-vn",
                        "-ar", str(rate), "-ac", "2", "-c:a", "pcm_f32le", str(output)], check=True)
        return sf.read(output, dtype="float32", always_2d=True)[0]
    mix = decode(source, decoded)
    if len(mix)<512:
        raise ValueError("File nhạc quá ngắn.")
    target = work / "karaoke-beat.wav"
    try:
        backing = karaoke_primary(mix, rate, hyperace=True)
        if backing.shape != mix.shape or not np.isfinite(backing).all():
            raise ValueError("Invalid HyperACE output")
    except Exception:
        logging.exception("HyperACE unavailable, using the previous Audio Lab separator")
    else:
        karaoke_finish(mix, backing, None, rate, target)
        return target, "HyperACE v2 Inst"
    base = karaoke_primary(mix,rate)
    alternate = None
    engine = "BS-RoFormer Large Inst"
    try:
        path, name = karaoke_secondary(decoded,work)
        candidate = decode(path,work/"karaoke-alt.wav")
        if len(candidate)>=len(mix) and np.isfinite(candidate).all():
            alternate = candidate[:len(mix)]
            engine += " + " + ("Demucs" if "Demucs" in name else "UVR HQ3")
    except Exception:
        logging.exception("Audio Lab: secondary estimate unavailable")
    karaoke_finish(mix,base,alternate,rate,target)
    return target, engine


@app.post("/audio-lab/pick-beat-source")
def pick_beat_source(request: Request):
    import os
    from urllib.parse import quote
    if request.headers.get("origin") not in WEB_ORIGINS or request.headers.get("x-pulse-picker") != "beat":
        raise HTTPException(403, "Yêu cầu chọn file không hợp lệ.")
    folder = Path(r"F:\MinqCa Studio\Cover song")
    if os.name != "nt" or not folder.is_dir():
        raise HTTPException(404, "Thư mục Cover song chưa sẵn sàng.")
    # Run the native chooser on its own GUI thread/process; only the selected file is returned.
    script = """
import json, sys, tkinter as tk
from tkinter import filedialog
root = tk.Tk()
root.withdraw()
root.attributes("-topmost", True)
try:
    selected = filedialog.askopenfilename(parent=root, title="Chọn bài nhạc để tạo beat",
        initialdir=sys.argv[1], filetypes=[("Audio", "*.mp3 *.wav *.m4a *.aac *.ogg *.flac *.webm")])
    print(json.dumps(selected))
finally:
    root.destroy()
"""
    result = subprocess.run([sys.executable, "-c", script, str(folder)], capture_output=True,
                            creationflags=subprocess.CREATE_NO_WINDOW, check=True)
    selected = json.loads(result.stdout)
    if not selected:
        return Response(status_code=204)
    path = Path(selected)
    if not path.is_file() or path.suffix.lower() not in {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac", ".webm"}:
        raise HTTPException(400, "Hãy chọn một file nhạc.")
    if path.stat().st_size > 500 * 1024 * 1024:
        raise HTTPException(413, "File vượt 500 MB.")
    return FileResponse(path, headers={"Content-Disposition": "attachment; filename*=UTF-8''" + quote(path.name)})


@app.post("/audio-lab/karaoke-beat")
async def audio_lab_karaoke(background_tasks: BackgroundTasks, file: UploadFile = File(...)):
    import asyncio
    work = Path(tempfile.mkdtemp(prefix="pulse-karaoke-"))
    try:
        source = save_upload(file,work)
        await write_upload(file,source)
        beat, engine = await asyncio.to_thread(render_karaoke, source, work)
        background_tasks.add_task(shutil.rmtree,work,True)
        return FileResponse(beat,media_type="audio/wav",filename="karaoke-beat.wav",
                            headers={"X-Pulse-Separation-Engine":engine},background=background_tasks)
    except Exception as error:
        shutil.rmtree(work,ignore_errors=True)
        if isinstance(error,HTTPException):
            raise
        logging.exception("Audio Lab karaoke failed")
        raise HTTPException(500,"Chưa tạo được beat. Kiểm tra kết nối tải model, bộ nhớ và nhật ký bộ xử lý.") from error


def reduce_guide_phrase(audio, rate, strength):
    """Follow a prominent pitched line and attenuate its centered harmonics."""
    import numpy as np
    from scipy.ndimage import median_filter, gaussian_filter
    from scipy.signal import stft, istft
    size, hop = 4096, 512
    frames = len(audio)
    if frames < size:
        audio = np.pad(audio, ((0, size-frames), (0, 0)))
    def spectrum(values):
        return stft(values, rate, nperseg=size, noverlap=size-hop)[2]
    center = spectrum(audio.mean(axis=1))
    sides = spectrum((audio[:, 0]-audio[:, 1])*.5)
    magnitude = np.abs(center)
    floor = median_filter(magnitude, (13, 1))
    tone = np.maximum(magnitude-floor, 0) * np.clip(1-np.abs(sides)/(magnitude+1e-8), 0, 1)
    notes = np.arange(47, 91, .5)
    pitch = 440 * 2**((notes-69)/12)
    scores = np.zeros((len(notes), center.shape[1]))
    for harmonic in range(1, 8):
        bins = np.rint(pitch*harmonic*size/rate).astype(int)
        scores += np.maximum.reduce([tone[bins+i] for i in (-1, 0, 1)]) / np.sqrt(harmonic)
    root = tone[np.rint(pitch*size/rate).astype(int)]
    scores *= np.clip(6*root/(scores+1e-8), .2, 1)
    scores /= np.maximum(scores.max(axis=0), .25*scores.max(axis=0).mean())+1e-8
    cost = np.minimum(abs(notes[:, None]-notes), 10)*.2
    previous = scores[:, 0]
    parents = np.zeros(scores.shape, dtype=np.int16)
    for i in range(1, scores.shape[1]):
        transitions = previous[:, None]-cost
        parents[:, i] = transitions.argmax(axis=0)
        previous = transitions.max(axis=0)+scores[:, i]
    path = np.empty(scores.shape[1], dtype=int)
    path[-1] = previous.argmax()
    for i in range(len(path)-1, 0, -1):
        path[i-1] = parents[path[i], i]
    frequencies = np.arange(len(center))[:, None]*rate/size
    mask = np.zeros_like(magnitude)
    for harmonic in range(1, 14):
        line = pitch[path]*harmonic
        offset = (frequencies-line)/np.maximum(15, line*.021)
        np.maximum(mask, np.exp(-.5*offset**2), out=mask)
    mask *= scores[path, np.arange(len(path))]*tone/(magnitude+1e-8)
    cut = center*gaussian_filter(mask, (.4, .8))*strength
    removed = istft(cut, rate, nperseg=size, noverlap=size-hop)[1][:frames]
    return audio[:frames]-removed[:, None]


def render_guide_beat(source, work, start, strength, preview):
    import numpy as np
    import soundfile as sf
    rate = 44100
    decoded, target = work/"guide-input.wav", work/"guide-result.wav"
    subprocess.run([ffmpeg_executable(), "-y", "-loglevel", "error", "-i", str(source), "-vn",
                    "-ar", str(rate), "-ac", "2", "-c:a", "pcm_f32le", str(decoded)], check=True)
    with sf.SoundFile(decoded) as track:
        first = round(start*rate)
        if first >= len(track):
            raise HTTPException(400, "Mốc bắt đầu nằm ngoài thời lượng bài.")
        end = min(first+12*rate, len(track)) if preview else len(track)
        with sf.SoundFile(target, "w", rate, 2, subtype="PCM_24") as out:
            if not preview:
                while track.tell() < first:
                    out.write(track.read(min(rate*8, first-track.tell()), dtype="float32"))
            for pos in range(first, end, 8*rate):
                lo = max(0, pos-rate)
                hi = min(end, pos+8*rate)
                track.seek(lo)
                raw = track.read(min(len(track), pos+9*rate)-lo, dtype="float32")
                y = reduce_guide_phrase(raw, rate, strength/100)[pos-lo:hi-lo]
                dry = raw[pos-lo:hi-lo]
                # Ramp at entry and constrain the subtraction to available PCM headroom.
                delta = y-dry
                ramp = np.minimum((np.arange(hi-pos)+pos-first)/(rate*.04), 1)[:, None]
                room = np.where(delta > 0, 1-2**-23-dry, 1+dry)
                scale = np.clip(room/(abs(delta)+1e-12), 0, 1).min(axis=1, keepdims=True)
                out.write(dry+delta*np.minimum(scale, ramp))
    return target


@app.post("/audio-lab/guide-beat")
async def audio_lab_guide_beat(background_tasks: BackgroundTasks, file: UploadFile = File(...),
                               start: float = Form(0, ge=0, le=86400),
                               strength: int = Form(55, ge=0, le=100), preview: bool = Form(False)):
    import asyncio
    work = Path(tempfile.mkdtemp(prefix="pulse-guide-"))
    try:
        source = save_upload(file, work)
        await write_upload(file, source)
        target = await asyncio.to_thread(render_guide_beat, source, work, start, strength, preview)
        background_tasks.add_task(shutil.rmtree, work, True)
        return FileResponse(target, media_type="audio/wav", filename="guide-beat.wav", background=background_tasks)
    except Exception as error:
        shutil.rmtree(work, ignore_errors=True)
        if isinstance(error, HTTPException):
            raise
        logging.exception("Audio Lab guide-beat failed")
        raise HTTPException(500, "Không xử lý được beat có nhạc cụ dẫn.") from error



def clamp_mix_value(value: float, minimum: float, maximum: float) -> float:
    try:
        return max(minimum, min(maximum, float(value)))
    except (TypeError, ValueError):
        return minimum


def run_mix_render(command: list[str], work: Path):
    try:
        subprocess.run(command, check=True, timeout=60 * 30, capture_output=True, text=True)
    except subprocess.TimeoutExpired as error:
        raise HTTPException(504, "Mix Enhance exceeded the 30 minute local limit") from error
    except subprocess.CalledProcessError as error:
        detail = (error.stderr or error.stdout or "FFmpeg mix failed")[-1200:]
        raise HTTPException(500, detail) from error


def render_loudness_master(source: Path, output: Path):
    """Two-pass EBU R128 normalization keeps streaming loudness and true peak predictable."""
    analysis = subprocess.run([
        ffmpeg_executable(), "-hide_banner", "-i", str(source),
        "-af", "loudnorm=I=-14:TP=-1:LRA=7:print_format=json", "-f", "null", "NUL",
    ], check=True, timeout=60 * 30, capture_output=True, text=True)
    matches = re.findall(r"\{\s*\"input_i\".*?\}", analysis.stderr or "", flags=re.DOTALL)
    if not matches:
        raise HTTPException(500, "Could not measure mix loudness")
    measured = json.loads(matches[-1])
    loudnorm = (
        "loudnorm=I=-14:TP=-1:LRA=7:"
        f"measured_I={measured['input_i']}:measured_TP={measured['input_tp']}:"
        f"measured_LRA={measured['input_lra']}:measured_thresh={measured['input_thresh']}:"
        f"offset={measured['target_offset']}:linear=true:print_format=summary,"
        "alimiter=limit=0.891:level=false:attack=5:release=80"
    )
    run_mix_render([
        ffmpeg_executable(), "-y", "-hide_banner", "-loglevel", "error", "-i", str(source),
        "-af", loudnorm, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s24le", str(output),
    ], output.parent)


@app.post("/enhance-mix")
async def enhance_mix(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    brightness: float = Form(1.3),
    glue: float = Form(55.0),
    space: float = Form(2.0),
):
    """Conservative enhancement for a finished stereo mix; avoids widening an already wide master."""
    work = Path(tempfile.mkdtemp(prefix="pulse-mix-enhance-"))
    source = save_upload(file, work)
    processed = work / "mix-processed-float.wav"
    output = work / "mix-enhanced-24bit.wav"
    try:
        await write_upload(file, source)
        bright = clamp_mix_value(brightness, 0.0, 3.0)
        glue_amount = clamp_mix_value(glue, 0.0, 100.0)
        space_amount = clamp_mix_value(space, 0.0, 8.0)
        ratio = 1.2 + glue_amount * 0.008
        echo_a = space_amount / 100.0
        echo_b = echo_a * 0.45
        filters = [
            "highpass=f=28",
            "equalizer=f=220:t=q:w=1:g=-1.4",
            f"equalizer=f=7500:t=q:w=0.8:g={bright:.3f}",
        ]
        if space_amount > 0.05:
            filters.append(f"aecho=0.82:0.72:45|95:{echo_a:.4f}|{echo_b:.4f}")
        filters.extend([
            f"acompressor=threshold=0.16:ratio={ratio:.3f}:attack=25:release=140:makeup=1.05:knee=2.5",
        ])
        run_mix_render([
            ffmpeg_executable(), "-y", "-hide_banner", "-loglevel", "error", "-i", str(source),
            "-af", ",".join(filters), "-ar", "48000", "-ac", "2", "-c:a", "pcm_f32le", str(processed),
        ], work)
        render_loudness_master(processed, output)
    except HTTPException:
        shutil.rmtree(work, ignore_errors=True)
        raise
    except Exception as error:
        shutil.rmtree(work, ignore_errors=True)
        raise HTTPException(500, f"Mix Enhance failed: {error}") from error
    background_tasks.add_task(shutil.rmtree, work, True)
    return FileResponse(
        output,
        media_type="audio/wav",
        filename=f"{source.stem}_mix_enhanced_24bit.wav",
        headers={"X-Pulse-Mix-Engine": "Finished Mix Enhance - FFmpeg DSP - -14 LUFS - -1 dBTP"},
    )


@app.post("/mix-stems")
async def mix_stems(
    background_tasks: BackgroundTasks,
    beat: UploadFile = File(...),
    vocal: UploadFile = File(...),
    vocal_gain: float = Form(0.0),
    brightness: float = Form(1.5),
    reverb: float = Form(12.0),
):
    """Mix vocal and beat separately so ambience is applied to the vocal rather than muddying the instrumental."""
    work = Path(tempfile.mkdtemp(prefix="pulse-stem-mix-"))
    beat_suffix = Path(beat.filename or "beat.wav").suffix or ".wav"
    vocal_suffix = Path(vocal.filename or "vocal.wav").suffix or ".wav"
    beat_path = work / f"beat{beat_suffix}"
    vocal_path = work / f"vocal{vocal_suffix}"
    processed = work / "stem-mix-processed-float.wav"
    output = work / "vocal-beat-mix-24bit.wav"
    try:
        await write_upload(beat, beat_path)
        await write_upload(vocal, vocal_path)
        gain_db = clamp_mix_value(vocal_gain, -6.0, 6.0)
        bright = clamp_mix_value(brightness, 0.0, 3.0)
        wet = clamp_mix_value(reverb, 0.0, 25.0) / 100.0
        vocal_gain_linear = math.pow(10.0, gain_db / 20.0)
        echo_a = 0.08 + wet * 0.8
        echo_b = 0.035 + wet * 0.38
        wet_mix = 0.32 + wet * 1.8
        graph = (
            f"[1:a]highpass=f=80,equalizer=f=220:t=q:w=1:g=-1.5,"
            f"equalizer=f=5500:t=q:w=0.8:g={bright:.3f},"
            "acompressor=threshold=0.12:ratio=2.2:attack=12:release=120:makeup=1.2:knee=2.5,"
            "asplit=2[vocaldry][vocalwet];"
            f"[vocalwet]aecho=0.6:0.65:55|110:{echo_a:.4f}|{echo_b:.4f}[vocalroom];"
            f"[vocaldry]volume={vocal_gain_linear:.6f}[vocallevel];"
            f"[vocallevel][vocalroom]amix=inputs=2:weights='1 {wet_mix:.4f}':normalize=0[vocalfx];"
            "[0:a]volume=0.92[beatlevel];"
            "[beatlevel][vocalfx]amix=inputs=2:weights='1 1':duration=longest:normalize=0,"
            "equalizer=f=220:t=q:w=1:g=-1,equalizer=f=7500:t=q:w=0.8:g=1,"
            "acompressor=threshold=0.18:ratio=1.45:attack=25:release=140:makeup=1.02:knee=2.5[out]"
        )
        run_mix_render([
            ffmpeg_executable(), "-y", "-hide_banner", "-loglevel", "error",
            "-i", str(beat_path), "-i", str(vocal_path), "-filter_complex", graph,
            "-map", "[out]", "-ar", "48000", "-ac", "2", "-c:a", "pcm_f32le", str(processed),
        ], work)
        render_loudness_master(processed, output)
    except HTTPException:
        shutil.rmtree(work, ignore_errors=True)
        raise
    except Exception as error:
        shutil.rmtree(work, ignore_errors=True)
        raise HTTPException(500, f"Stem mix failed: {error}") from error
    background_tasks.add_task(shutil.rmtree, work, True)
    return FileResponse(
        output,
        media_type="audio/wav",
        filename=f"{Path(vocal.filename or 'vocal').stem}_with_{Path(beat.filename or 'beat').stem}_mix_24bit.wav",
        headers={"X-Pulse-Mix-Engine": "Vocal + Beat Mix - vocal ambience - FFmpeg DSP - -14 LUFS - -1 dBTP"},
    )


def video_dimensions(path: Path) -> tuple[int, int]:
    """Read the first video stream dimensions without requiring a separate ffprobe install."""
    probe = subprocess.run(
        [ffmpeg_executable(), "-hide_banner", "-i", str(path)],
        check=False, timeout=60, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
    )
    detail = probe.stderr.decode("utf-8", errors="ignore")
    match = re.search(r"Video:.*?\b(\d{2,5})x(\d{2,5})\b", detail)
    if not match:
        raise RuntimeError("Could not read video dimensions")
    width, height = int(match.group(1)), int(match.group(2))
    return max(2, width // 2 * 2), max(2, height // 2 * 2)


def platform_track_duration_tolerance() -> float:
    # Every render/trim output is CFR 30 fps with AAC-LC at 48 kHz. Video
    # frames and 1024-sample AAC packets end on different grids; the final
    # packet can extend past the requested end. Allow only their combined
    # tail quantization (54.7 ms), not a shift of the start or lyric clock.
    return 1.0 / 30.0 + 1024.0 / 48000.0 + 0.00001


def validate_platform_safe_mp4(path: Path) -> None:
    """Reject files that YouTube/TikTok can reinterpret with shifted A/V timestamps."""
    probe = subprocess.run(
        [ffmpeg_executable(), "-loglevel", "trace", "-i", str(path), "-t", "0", "-f", "null", "NUL"],
        check=False, timeout=120, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
    )
    detail = probe.stderr.decode("utf-8", errors="ignore")
    if "type:'elst'" in detail:
        raise RuntimeError("Platform safety check found an MP4 edit list")
    streams = {
        int(index): (float(start), float(duration))
        for index, start, duration in re.findall(
            r"stream (\d+): start_time: ([\-0-9.]+) duration: ([0-9.]+)", detail
        )
    }
    if 0 not in streams or 1 not in streams:
        raise RuntimeError("Platform safety check could not read both video and audio tracks")
    video_start, video_duration = streams[0]
    audio_start, audio_duration = streams[1]
    if abs(video_start) > 0.001 or abs(audio_start) > 0.001:
        raise RuntimeError(f"Platform safety check found non-zero track starts: {video_start}, {audio_start}")
    if abs(video_duration - audio_duration) > platform_track_duration_tolerance():
        raise RuntimeError(
            f"Platform safety check found mismatched track durations: {video_duration}, {audio_duration}"
        )


def platform_safe_video_args() -> list[str]:
    # B-frame reordering normally creates negative DTS and forces FFmpeg to write
    # an edit list. YouTube explicitly warns against edit lists. Disabling B-frames
    # keeps both streams at timestamp zero through every re-encode.
    return [
        "-r", "30", "-fps_mode", "cfr", "-profile:v", "high", "-level", "4.1",
        "-g", "15", "-keyint_min", "15", "-sc_threshold", "0", "-bf", "0",
        "-video_track_timescale", "90000", "-avoid_negative_ts", "make_zero",
        "-use_editlist", "0", "-movflags", "+faststart",
    ]


@app.post("/trim-video")
async def trim_video(
    background_tasks: BackgroundTasks,
    video: UploadFile = File(...),
    start: float = Form(...),
    end: float = Form(...),
    thumbnail: UploadFile | None = File(None),
    thumbnail_duration: float = Form(3.0),
):
    """Frame-accurately cut a completed MP4 and optionally prepend a still thumbnail."""
    start = max(0.0, float(start))
    end = float(end)
    if not math.isfinite(start) or not math.isfinite(end) or end <= start:
        raise HTTPException(400, "The end time must be after the start time")
    if end - start > 60 * 60 * 8:
        raise HTTPException(400, "The selected video segment is too long")
    thumbnail_duration = max(0.5, min(15.0, float(thumbnail_duration))) if thumbnail else 0.0
    work = Path(tempfile.mkdtemp(prefix="pulse-mv-trim-"))
    try:
        source_suffix = Path(video.filename or "video.mp4").suffix or ".mp4"
        source = work / f"source{source_suffix}"
        await write_upload(video, source)
        width, height = video_dimensions(source)
        ffmpeg = ffmpeg_executable()
        selected_duration = end - start
        cut = work / "cut.mp4"
        # Trim inside each decoded stream instead of seeking the demuxer. Some MP4s
        # carry different internal video/audio timestamps; output-side -ss then drops
        # the requested offset twice from audio and creates a shorter audio track.
        # Per-stream trim keeps the requested content and resets both tracks to zero.
        subprocess.run([
            ffmpeg, "-y", "-i", str(source),
            "-map", "0:v:0", "-map", "0:a:0",
            "-vf", f"trim=start={start:.3f}:end={end:.3f},setpts=PTS-STARTPTS,"
                   f"scale={width}:{height},setsar=1,format=yuv420p",
            "-af", f"atrim=start={start:.3f}:end={end:.3f},asetpts=PTS-STARTPTS,"
                   f"aresample=48000:async=1:first_pts=0,"
                   f"apad=whole_dur={selected_duration:.3f},atrim=duration={selected_duration:.3f}",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
            "-c:a", "aac", "-b:a", "320k", "-ar", "48000", "-ac", "2",
            *platform_safe_video_args(), "-t", f"{selected_duration:.3f}", str(cut),
        ], check=True, timeout=60 * 60, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        output = cut
        if thumbnail:
            thumb_suffix = Path(thumbnail.filename or "thumbnail.jpg").suffix or ".jpg"
            thumb = work / f"thumbnail{thumb_suffix}"
            await write_upload(thumbnail, thumb)
            intro = work / "intro.mp4"
            intro_filter = (
                f"scale={width}:{height}:force_original_aspect_ratio=increase,"
                f"crop={width}:{height},setsar=1,format=yuv420p"
            )
            subprocess.run([
                ffmpeg, "-y", "-loop", "1", "-i", str(thumb),
                "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", f"{thumbnail_duration:.3f}",
                "-vf", intro_filter, "-r", "30", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
                "-c:a", "aac", "-b:a", "320k", "-ar", "48000", "-ac", "2", "-shortest",
                *platform_safe_video_args(), str(intro),
            ], check=True, timeout=60 * 20, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            concat_list = work / "concat.txt"
            concat_list.write_text(f"file '{intro.as_posix()}'\nfile '{cut.as_posix()}'\n", encoding="utf-8")
            output = work / "trimmed-with-thumbnail.mp4"
            subprocess.run([
                ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", str(concat_list),
                "-c", "copy", "-avoid_negative_ts", "make_zero", "-use_editlist", "0",
                "-movflags", "+faststart", str(output),
            ], check=True, timeout=60 * 20, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        if not output.exists() or output.stat().st_size < 1024:
            raise RuntimeError("FFmpeg did not create a valid trimmed video")
        validate_platform_safe_mp4(output)
        base = re.sub(r"[^a-zA-Z0-9._-]+", "-", Path(video.filename or "video").stem).strip("-") or "video"
        background_tasks.add_task(shutil.rmtree, work, True)
        return FileResponse(
            output, media_type="video/mp4", filename=f"{base}-cut.mp4",
            headers={"X-Pulse-Platform-Safe": "youtube-tiktok"},
        )
    except HTTPException:
        shutil.rmtree(work, ignore_errors=True)
        raise
    except subprocess.CalledProcessError as error:
        detail = error.stderr.decode("utf-8", errors="ignore")[-1200:] if error.stderr else str(error)
        shutil.rmtree(work, ignore_errors=True)
        raise HTTPException(500, f"FFmpeg video cut failed: {detail}") from error
    except Exception as error:
        shutil.rmtree(work, ignore_errors=True)
        raise HTTPException(500, f"Video cut failed: {error}") from error


@app.post("/render-mv")
async def render_mv(
    background_tasks: BackgroundTasks,
    audio: UploadFile = File(...),
    images: list[UploadFile] = File(...),
    motion_clips: list[UploadFile] | None = File(None),
    thumbnail: UploadFile | None = File(None),
    rows_json: str = Form(...),
    styles_json: str = Form("{}"),
    positions_json: str = Form("{}"),
    mode: str = Form("music"),
    video_format: str = Form("landscape"),
    clip_start: float = Form(0.0),
    clip_end: float = Form(0.0),
    intro_duration: float = Form(0.0),
    timeline_space: str = Form("source"),
    exact_timeline: bool = Form(False),
):
    """Render a finished MP4 locally. This never records the browser or waits for real-time playback."""
    if not images:
        raise HTTPException(400, "At least one artwork image is required")
    try:
        rows = json.loads(rows_json)
        styles = json.loads(styles_json)
        positions = json.loads(positions_json)
        if not isinstance(rows, list) or not isinstance(styles, dict) or not isinstance(positions, dict):
            raise ValueError()
    except (json.JSONDecodeError, ValueError):
        raise HTTPException(400, "Invalid timeline or text style data")
    clip_start = max(0.0, float(clip_start))
    # A landscape MV always uses the complete song. Ignore any stale short-video
    # start value that a restored browser project may accidentally submit.
    if video_format != "vertical":
        clip_start = 0.0
    clip_end = float(clip_end)
    if clip_end <= clip_start:
        raise HTTPException(400, "The end time must be after the start time")
    intro_duration = max(0.0, min(15.0, float(intro_duration if thumbnail else 0.0)))
    audio_head_padding = max(0.0, min(3.0, float(positions.get("audioHeadPadding", 0.0))))
    if audio_head_padding > 0 and timeline_space == "output" and not exact_timeline:
        rows = [
            {
                **row,
                "time": float(row.get("time", 0.0)) + audio_head_padding,
                "end": float(row.get("end", row.get("time", 0.0))) + audio_head_padding,
            }
            for row in rows
        ]
    work = Path(tempfile.mkdtemp(prefix="pulse-mv-render-"))
    try:
        audio_path = work / f"audio{Path(audio.filename or 'song.wav').suffix or '.wav'}"
        await write_upload(audio, audio_path)
        image_paths = []
        for index, upload in enumerate(images):
            suffix = Path(upload.filename or "image.jpg").suffix or ".jpg"
            path = work / f"art-{index:03d}{suffix}"
            await write_upload(upload, path)
            image_paths.append(path)
        motion_paths = []
        for index, upload in enumerate(motion_clips or []):
            suffix = Path(upload.filename or "motion.webm").suffix or ".webm"
            path = work / f"motion-{index:03d}{suffix}"
            await write_upload(upload, path)
            motion_paths.append(path)
        thumbnail_path = None
        if thumbnail:
            suffix = Path(thumbnail.filename or "thumbnail.jpg").suffix or ".jpg"
            thumbnail_path = work / f"thumbnail{suffix}"
            await write_upload(thumbnail, thumbnail_path)

        width, height = (1080, 1920) if video_format == "vertical" else (1920, 1080)
        image_scale = max(0.5, min(1.8, float(positions.get("imageScale", 100)) / 100.0))
        image_brightness = max(70.0, min(160.0, float(positions.get("imageBrightness", 110))))
        image_sharpness = max(0.0, min(100.0, float(positions.get("imageSharpness", 25))))
        ffmpeg_brightness = (image_brightness - 100.0) / 200.0
        ffmpeg_contrast = 1.0 + image_sharpness / 800.0
        ffmpeg_saturation = 1.0 + image_sharpness / 1600.0
        unsharp_amount = image_sharpness / 20.0
        image_enhance_filter = (
            f"eq=brightness={ffmpeg_brightness:.4f}:contrast={ffmpeg_contrast:.4f}:"
            f"saturation={ffmpeg_saturation:.4f},unsharp=5:5:{unsharp_amount:.3f}:5:5:0"
        )
        scaled_width = int(math.ceil(width * image_scale / 2.0) * 2)
        scaled_height = int(math.ceil(height * image_scale / 2.0) * 2)
        fps = 30
        song_duration = clip_end - clip_start
        artwork_duration = (song_duration + audio_head_padding) / len(image_paths)
        ffmpeg = ffmpeg_executable()
        segment_paths = []
        source_segments: list[tuple[Path, float, bool]] = []
        if thumbnail_path and intro_duration > 0:
            source_segments.append((thumbnail_path, intro_duration, False))
        source_segments.extend((motion_paths[index] if index < len(motion_paths) else path, artwork_duration, index < len(motion_paths)) for index, path in enumerate(image_paths))
        for index, (media_path, segment_duration, is_video) in enumerate(source_segments):
            segment = work / f"segment-{index:03d}.mp4"
            input_args = ["-stream_loop", "-1", "-i", str(media_path)] if is_video else ["-loop", "1", "-i", str(media_path)]
            if image_scale >= 1.0:
                video_filter = f"scale={scaled_width}:{scaled_height}:force_original_aspect_ratio=increase,crop={width}:{height},{image_enhance_filter},setsar=1,format=yuv420p"
            else:
                video_filter = (
                    f"split=2[background][foreground];"
                    f"[background]scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},"
                    f"boxblur=20:1,eq=brightness=-0.18[blurred];"
                    f"[foreground]scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},"
                    f"scale={scaled_width}:{scaled_height}[smaller];"
                    f"[blurred][smaller]overlay=(W-w)/2:(H-h)/2,{image_enhance_filter},setsar=1,format=yuv420p"
                )
            command = [
                ffmpeg, "-y", *input_args, "-t", f"{segment_duration:.3f}",
                "-vf", video_filter,
                "-r", str(fps), "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
                "-movflags", "+faststart", str(segment),
            ]
            subprocess.run(command, check=True, timeout=60 * 30, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            segment_paths.append(segment)
        concat_file = work / "segments.txt"
        concat_file.write_text("\n".join(f"file '{path.as_posix()}'" for path in segment_paths), encoding="utf-8")
        silent_video = work / "visuals.mp4"
        subprocess.run([
            ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", str(concat_file),
            "-c", "copy", "-movflags", "+faststart", str(silent_video),
        ], check=True, timeout=60 * 20, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

        subtitle_path = work / "lyrics.ass"
        subtitle_intro = intro_duration if timeline_space == "output" else intro_duration + audio_head_padding
        write_ass_subtitles(subtitle_path, rows, styles, positions, mode, width, height, clip_start, clip_end, subtitle_intro, timeline_space, exact_timeline)
        output = work / "pulse-mv.mp4"
        total_duration = intro_duration + audio_head_padding + song_duration
        subtitle_filter = str(subtitle_path).replace("\\", "/").replace(":", "\\:").replace("'", "\\'")
        # Some uploaded WAV files expose no usable STARTPTS after atrim. Using
        # PTS-STARTPTS then yields NOPTS and makes FFmpeg discard the thumbnail
        # delay. Rebuild timestamps from decoded sample count so every cut starts
        # at zero before the real silence/thumbnail delay is inserted.
        song_filter = (
            f"[1:a]atrim=start={clip_start:.3f}:end={clip_end:.3f},asetpts=N/SR/TB,"
            "aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[song]"
        )
        if intro_duration > 0 or audio_head_padding > 0:
            intro_delay_seconds = max(0.0, intro_duration + audio_head_padding)
            audio_filter = (
                # A timestamp-only delay can be dropped by MP4/AAC edit lists.
                # Concatenate real silent samples so every player keeps the song
                # behind the thumbnail and the cut lyric timeline stays exact.
                f"{song_filter};anullsrc=r=48000:cl=stereo:d={intro_delay_seconds:.3f}[lead];"
                "[lead][song]concat=n=2:v=0:a=1,"
                f"apad=whole_dur={total_duration:.3f},atrim=duration={total_duration:.3f},"
                "asetpts=N/SR/TB[a]"
            )
        else:
            audio_filter = (
                f"{song_filter};[song]apad=whole_dur={total_duration:.3f},"
                f"atrim=duration={total_duration:.3f},asetpts=N/SR/TB[a]"
            )
        filter_complex = f"[0:v]subtitles='{subtitle_filter}'[v];{audio_filter}"
        subprocess.run([
            ffmpeg, "-y", "-i", str(silent_video), "-i", str(audio_path),
            "-filter_complex", filter_complex, "-map", "[v]", "-map", "[a]", "-t", f"{total_duration:.3f}",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "320k", "-ar", "48000", "-ac", "2",
            *platform_safe_video_args(), str(output),
        ], check=True, timeout=60 * 60, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        if not output.exists() or output.stat().st_size < 1024:
            raise RuntimeError("FFmpeg did not create a valid video")
        validate_platform_safe_mp4(output)
        safe_name = re.sub(r"[^a-zA-Z0-9._-]+", "-", Path(audio.filename or "pulse-mv").stem).strip("-") or "pulse-mv"
        suffix = "-vertical" if video_format == "vertical" else ""
        background_tasks.add_task(shutil.rmtree, work, True)
        return FileResponse(
            output, media_type="video/mp4", filename=f"{safe_name}{suffix}.mp4",
            headers={"X-Pulse-Platform-Safe": "youtube-tiktok"},
        )
    except HTTPException:
        shutil.rmtree(work, ignore_errors=True)
        raise
    except subprocess.CalledProcessError as error:
        detail = error.stderr.decode("utf-8", errors="ignore")[-1200:] if error.stderr else str(error)
        shutil.rmtree(work, ignore_errors=True)
        raise HTTPException(500, f"FFmpeg render failed: {detail}") from error
    except Exception as error:
        shutil.rmtree(work, ignore_errors=True)
        raise HTTPException(500, f"MV render failed: {error}") from error


@app.post("/matchering")
def master_with_reference(background_tasks: BackgroundTasks, file: UploadFile = File(...), reference: UploadFile = File(...)):
    """Run GPL Matchering as a separate local process with its own dependencies."""
    runner = Path(__file__).resolve().parent / "matchering-venv" / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
    if not runner.exists():
        raise HTTPException(503, "Hãy cập nhật bộ xử lý để cài Matchering một lần.")
    work = Path(tempfile.mkdtemp(prefix="pulse-matchering-"))
    try:
        for name, upload in (("target", file), ("reference", reference)):
            source = work / (name + ".input")
            size = 0
            with source.open("wb") as stream:
                while chunk := upload.file.read(1024 * 1024):
                    size += len(chunk)
                    if size > 200 * 1024 * 1024:
                        raise HTTPException(413, "Mỗi file tối đa 200 MB.")
                    stream.write(chunk)
            if not size:
                raise HTTPException(400, "File âm thanh trống.")
            # Decode at most 901 seconds; the worker rejects over-length tracks.
            subprocess.run([ffmpeg_executable(), "-nostdin", "-y", "-v", "error", "-i", str(source),
                            "-t", "901", "-vn", "-ar", "44100", "-ac", "2", "-c:a", "pcm_f32le",
                            str(work / (name + ".wav"))], check=True, capture_output=True, timeout=180)
        worker = """
import sys
import soundfile as sf
import matchering as mg
from pathlib import Path
p = Path(sys.argv[1])
for name in ('target', 'reference'):
    info = sf.info(str(p / (name + '.wav')))
    if not 3 <= info.duration <= 900:
        sys.exit(4)
mg.process(target=str(p / 'target.wav'), reference=str(p / 'reference.wav'),
           results=[mg.pcm24(str(p / 'master.wav'))])
"""
        completed = subprocess.run([str(runner), "-c", worker, str(work)], capture_output=True, timeout=1100)
        if completed.returncode == 4:
            raise HTTPException(400, "Bài gốc và bài mẫu phải dài từ 3 giây đến 15 phút.")
        if completed.returncode:
            logging.error("Matchering failed: %s", completed.stderr.decode(errors="replace")[-2000:])
            raise HTTPException(422, "Không master được hai file này. Hãy dùng WAV có âm thanh rõ và bài mẫu cùng thể loại.")
        output = work / "master.wav"
        if not output.exists() or output.stat().st_size < 44:
            raise HTTPException(500, "Matchering chưa tạo được file WAV.")
        background_tasks.add_task(shutil.rmtree, work, True)
        return FileResponse(output, media_type="audio/wav", filename="matchering-master-24bit.wav")
    except HTTPException:
        shutil.rmtree(work, ignore_errors=True)
        raise
    except subprocess.TimeoutExpired:
        shutil.rmtree(work, ignore_errors=True)
        raise HTTPException(504, "Xử lý quá lâu. Hãy thử file ngắn hơn.")
    except Exception:
        shutil.rmtree(work, ignore_errors=True)
        raise HTTPException(422, "Không đọc được âm thanh. Hãy thử file WAV hoặc MP3 khác.")


# Audio Lab pitch/tempo tools. Analyse a vocal stem, render the original mix.
def tempo_tool():
    import urllib.request
    import zipfile

    directory = Path(__file__).resolve().parent / "rubberband-4.0.0"
    executable = directory / "rubberband.exe"
    with tempo_tool_lock:
        if executable.is_file():
            return executable
        url = "https://breakfastquay.com/files/releases/rubberband-4.0.0-gpl-executable-windows.zip"
        with tempfile.TemporaryDirectory(dir=directory.parent) as temp:
            archive = Path(temp) / "download.zip"
            with urllib.request.urlopen(url, timeout=60) as src, archive.open("wb") as dst:
                shutil.copyfileobj(src, dst)
            if hashlib.sha256(archive.read_bytes()).hexdigest() != "f2d47fc64dbb42f6cc62edf7933ac4fa89d8f0ef8b9cf97b6aFC263a7fe05644".lower():
                raise RuntimeError("Rubber Band archive checksum mismatch")
            with zipfile.ZipFile(archive) as bundle:
                root = "rubberband-4.0.0-gpl-executable-windows"
                target = Path(temp) / root
                for name in ["rubberband.exe", "sndfile.dll", "COPYING.txt", "README.txt"]:
                    bundle.extract(root + "/" + name, temp)
                target.rename(directory)
    return executable


from threading import Lock
tempo_tool_lock = Lock()
vocal_analysis_lock = Lock()


def tempo_decode(file, work, options):
    source = save_upload(file, work)
    with source.open("wb") as dest:
        shutil.copyfileobj(file.file, dest)
    wave = work / "decoded.wav"
    subprocess.run([ffmpeg_executable(), "-nostdin", "-y", "-v", "error", "-i", str(source),
                    "-map", "0:a:0", "-vn", *options, "-c:a", "pcm_f32le", str(wave)],
                   check=True, timeout=900, capture_output=True)
    return wave


def analyse_singing_range(wave):
    import numpy as np
    import soundfile as sf
    import torch
    from scipy.signal import resample_poly
    import librosa
    from demucs.apply import apply_model
    from demucs.pretrained import get_model

    with sf.SoundFile(wave) as audio:
        rate = audio.samplerate
        duration = len(audio) / rate
        count = min(len(audio), 8 * rate)
        if count < rate:
            return {"duration": duration, "suggestions": None}
        offsets = sorted(set(int(f * (len(audio) - count)) for f in (.18, .48, .76)))
        samples = []
        for start in offsets:
            audio.seek(start)
            samples.append(audio.read(count, dtype="float32", always_2d=True))
    mix = np.concatenate(samples)
    with vocal_analysis_lock, torch.inference_mode():
        model = get_model("htdemucs").eval()
        tensor = torch.from_numpy(mix.T.copy())
        mono = tensor.mean(0)
        level = mono.std().clamp_min(1e-6)
        stems = apply_model(model, ((tensor-mono.mean())/level)[None], shifts=0, split=True,
                            device="cpu", progress=False)
        vocals = stems[0, model.sources.index("vocals")].mean(0).numpy() * float(level)
    notes = []
    best = (0, 0)
    for i, start in enumerate(offsets):
        clip = vocals[i*count:(i+1)*count]
        original = mix[i*count:(i+1)*count]
        energy = np.sqrt(np.mean(clip**2))
        if energy < max(.0008, .08 * np.sqrt(np.mean(original**2))):
            continue
        signal = resample_poly(clip, 1, 4)
        f0, voiced, prob = librosa.pyin(signal, sr=rate//4, fmin=65, fmax=990,
                                        frame_length=1024, hop_length=128)
        rms = librosa.feature.rms(y=signal, frame_length=1024, hop_length=128)[0]
        valid = voiced & np.isfinite(f0) & (prob >= .55) & (rms > max(.0008, energy*.15))
        notes.extend(librosa.hz_to_midi(f0[valid]).tolist())
        if valid.sum() > best[0]:
            best = (int(valid.sum()), start/rate)
    if len(notes) < 100:
        return {"duration": duration, "suggestions": None}
    low, middle, high = np.percentile(notes, [10, 50, 90])
    def fit(bottom, centre, top):
        def cost(shift):
            return (2 * max(0, bottom-low-shift)**2 + 2 * max(0, high+shift-top)**2
                    + .35*(middle+shift-centre)**2 + .12*shift**2)
        return min(range(-12, 13), key=cost)
    return {"duration": duration, "previewStart": best[1], "low": round(low), "high": round(high),
            "suggestions": {"male": fit(45, 53, 62), "female": fit(52, 60, 69)}}


@app.post("/audio-lab/tone-analysis")
def tone_analysis(file: UploadFile = File(...)):
    with tempfile.TemporaryDirectory() as temp:
        try:
            wave = tempo_decode(file, Path(temp), ["-ar", "44100", "-ac", "2"])
        except (subprocess.SubprocessError, OSError):
            raise HTTPException(422, "Không đọc được file âm thanh.")
        try:
            return analyse_singing_range(wave)
        except Exception:
            logging.exception("Audio Lab vocal analysis unavailable")
            raise HTTPException(503, "Chưa phân tích được giọng. Bạn vẫn có thể chỉnh tông thủ công.")


@app.post("/audio-lab/tone-render")
def tone_render(background_tasks: BackgroundTasks, file: UploadFile = File(...),
                semitones: int = Form(0, ge=-12, le=12), tempo: float = Form(100, ge=50, le=150),
                preview: bool = Form(False), start: float = Form(0, ge=0), formants: bool = Form(False)):
    work = Path(tempfile.mkdtemp())
    try:
        options = ["-ss", str(start), "-t", "20"] if preview else []
        wave = tempo_decode(file, work, options)
        audio = wave
        if semitones or tempo != 100:
            audio = work / "shifted.wav"
            cmd = [str(tempo_tool()), "-3", "--tempo", str(tempo/100), "--pitch", str(semitones)]
            if formants and semitones:
                cmd.append("--formant")
            subprocess.run([*cmd, str(wave), str(audio)], check=True, timeout=1800, capture_output=True)
        output = work / "tone.wav"
        subprocess.run([ffmpeg_executable(), "-nostdin", "-y", "-v", "error", "-i", str(audio),
                        "-c:a", "pcm_s24le", str(output)], check=True, timeout=900, capture_output=True)
        background_tasks.add_task(shutil.rmtree, work, True)
        return FileResponse(output, media_type="audio/wav", filename="tone.wav", background=background_tasks)
    except Exception:
        shutil.rmtree(work, ignore_errors=True)
        logging.exception("Audio Lab tone render failed")
        raise HTTPException(422, "Chưa xuất được WAV. Kiểm tra file và kết nối Internet cho lần tải Rubber Band đầu tiên.")


def suno_song_url(value):
    from urllib.parse import urlsplit
    try:
        url = urlsplit(value.strip())
        if (url.scheme == "https" and url.netloc.lower() in ("suno.com", "www.suno.com")
                and re.fullmatch(r"/(?:song/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|s/[a-z0-9_-]{1,128})/?", url.path, re.I)):
            return "https://suno.com" + url.path
    except ValueError:
        pass
    raise HTTPException(400, "Hãy dán link bài hát suno.com/song/... hoặc suno.com/s/...")


def public_suno_get(url, media=False):
    import requests
    from urllib.parse import urljoin, urlsplit

    hosts = {"suno.com", "www.suno.com"} if not media else {
        "cdn1.suno.ai", "cdn1.suno.com", "cdn-o.suno.com", "d2lwuy8qc234o3.cloudfront.net",
    }
    for _ in range(5):
        parts = urlsplit(url)
        if parts.scheme != "https" or parts.netloc.lower() not in hosts:
            raise HTTPException(422, "Nguồn tải không thuộc máy chủ Suno được hỗ trợ.")
        response = requests.get(url, stream=True, allow_redirects=False, timeout=(10, 35))
        if response.is_redirect:
            url = urljoin(url, response.headers["Location"])
            response.close()
            continue
        if not response.ok:
            response.close()
            raise HTTPException(422, "Suno chưa cung cấp bản phát công khai cho link này.")
        return response
    raise HTTPException(422, "Link Suno chuyển hướng quá nhiều lần.")


def suno_public_track(link):
    from urllib.parse import urlsplit
    decoder = json.JSONDecoder()
    with public_suno_get(link) as response:
        canonical = suno_song_url(response.url)
        song_id = urlsplit(canonical).path.rstrip("/").split("/")[-1]
        page = bytearray()
        for chunk in response.iter_content(65536):
            page.extend(chunk)
            if len(page) > 8 * 1024 * 1024:
                raise HTTPException(422, "Trang bài hát vượt kích thước hỗ trợ.")
    html = page.decode("utf-8", errors="replace")
    fragments = []
    for match in re.finditer(r'self\.__next_f\.push\(', html):
        try:
            item, _ = decoder.raw_decode(html, match.end())
            if isinstance(item, list) and len(item) == 2 and isinstance(item[1], str):
                fragments.append(item[1])
        except ValueError:
            continue
    for content in ("".join(fragments), html):
        for match in re.finditer(r'"data"\s*:\s*(?=\{)', content):
            try:
                track, _ = decoder.raw_decode(content, match.end())
            except ValueError:
                continue
            if track.get("id") != song_id:
                continue
            sources = [m["url"] for m in track.get("media_urls") or []
                       if isinstance(m, dict) and m.get("delivery") in (None, "progressive") and isinstance(m.get("url"), str)]
            if isinstance(track.get("audio_url"), str):
                sources.append(track["audio_url"])
            def rank(address):
                path = urlsplit(address).path.lower()
                return next((i for i, ext in enumerate((".wav", ".flac", ".m4a", ".ogg", ".mp3")) if path.endswith(ext)), 99)
            available = sorted((address for address in sources if rank(address) < 99), key=rank)
            if available:
                return str(track.get("title") or song_id), song_id, available
    raise HTTPException(422, "Không tìm thấy nguồn nhạc công khai của đúng bài hát này.")


def save_public_player_audio(song_id, path):
    from playwright.sync_api import sync_playwright, Error as BrowserError

    if not re.fullmatch(r"[0-9a-f-]{36}", song_id, re.I):
        raise HTTPException(422, "Không xác định được mã bài Suno.")
    with sync_playwright() as driver:
        for channel in ("msedge", "chrome"):
            try:
                browser = driver.chromium.launch(channel=channel, headless=True)
                break
            except BrowserError:
                if channel == "chrome":
                    raise HTTPException(503, "Cần Edge hoặc Chrome để đọc bản phát công khai.")
        try:
            page = browser.new_page(accept_downloads=True)
            page.goto("https://suno.com/embed/" + song_id, wait_until="domcontentloaded", timeout=30000)
            page.wait_for_function("!!document.querySelector('audio')?.currentSrc", timeout=30000)
            button = page.get_by_role("button").first
            button.click(timeout=20000)
            ready = """() => {const a=document.querySelector('audio');
                return a && !a.mediaKeys && a.readyState >= 2 && Number.isFinite(a.duration) && a.duration > 0;}"""
            try:
                page.wait_for_function(ready, timeout=6000)
            except BrowserError:
                button.click(timeout=10000)
                page.wait_for_function(ready, timeout=30000)
            duration = page.locator("audio").first.evaluate("a=>a.duration")
            if duration > 1800:
                raise HTTPException(422, "Bản phát dài hơn 30 phút.")
            with page.expect_download(timeout=(duration + 90)*1000) as download:
                page.evaluate("""async () => {
                    const a=document.querySelector('audio');
                    if(a.mediaKeys || !MediaRecorder.isTypeSupported('audio/webm;codecs=pcm')) throw Error('PCM unavailable');
                    a.pause();
                    if(a.currentTime>0) {
                        const seek=new Promise(resolve=>a.addEventListener('seeked', resolve,{once:true}));
                        a.currentTime=0; await Promise.race([seek,new Promise(r=>setTimeout(r,4000))]);
                    }
                    const stream=a.captureStream();
                    if(!stream.getAudioTracks().length) throw Error('No public audio');
                    const rec=new MediaRecorder(stream,{mimeType:'audio/webm;codecs=pcm'});
                    const chunks=[];
                    rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
                    const ended=new Promise((resolve,reject)=>{
                        a.onended=resolve;a.onerror=()=>reject(Error('Playback error'));
                        rec.onerror=()=>reject(Error('Recording error'));
                    });
                    const stopped=new Promise(resolve=>{rec.onstop=resolve});
                    rec.start(1000);
                    const timeout=new Promise((_,reject)=>setTimeout(()=>reject(Error('Playback timeout')),(a.duration+60)*1000));
                    await a.play(); await Promise.race([ended,timeout]);rec.stop();await stopped;
                    const file=document.createElement('a');file.href=URL.createObjectURL(new Blob(chunks,{type:rec.mimeType}));
                    file.download='public-playback.webm';file.click();
                }""")
            download.value.save_as(path)
            return duration
        finally:
            browser.close()


def suno_cache_files(song_id, sources):
    from urllib.parse import urlsplit
    directory = Path(__file__).resolve().parent / "suno-wav-cache"
    directory.mkdir(exist_ok=True)
    identity = [song_id, *[urlsplit(s)._replace(query="", fragment="").geturl() for s in sources]]
    key = hashlib.sha256(json.dumps(identity).encode()).hexdigest()
    return directory / (key + "_original.wav"), directory / (key + "_public-audio.wav")


def cache_suno_result(target, destination):
    pending = None
    try:
        with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False, suffix=".part") as out:
            pending = Path(out.name)
            with target.open("rb") as source:
                shutil.copyfileobj(source, out)
        pending.replace(destination)
        total = 0
        for entry in sorted(destination.parent.glob("*.wav"), key=lambda p: p.stat().st_mtime, reverse=True):
            total += entry.stat().st_size
            if total > 1024**3 and entry != destination:
                entry.unlink(missing_ok=True)
    except OSError:
        logging.warning("Could not update local Suno WAV cache")
    finally:
        if pending:
            pending.unlink(missing_ok=True)


@app.post("/audio-lab/suno-public-wav")
def suno_public_wav(request: Request, background_tasks: BackgroundTasks, url: str = Form(...)):
    import soundfile as sf
    import requests
    if request.headers.get("origin") not in WEB_ORIGINS or request.headers.get("x-pulse-suno") != "wav":
        raise HTTPException(403, "Mở công cụ từ Audio Lab.")
    link = suno_song_url(url)
    work = Path(tempfile.mkdtemp())
    try:
        title, song_id, sources = suno_public_track(link)
        clean = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", title).strip(". ")[:140] or "Suno"
        original_cache, decoded_cache = suno_cache_files(song_id, sources)
        target = work / "result.wav"
        for entry in (original_cache, decoded_cache):
            try:
                shutil.copyfile(entry, target)
            except FileNotFoundError:
                continue
            suffix = "_original.wav" if entry == original_cache else "_public-audio.wav"
            background_tasks.add_task(shutil.rmtree, work, True)
            return FileResponse(target, media_type="audio/wav", filename=clean + suffix, background=background_tasks)
        source = work / "source"
        pcm = False
        command = [ffmpeg_executable(), "-nostdin", "-y", "-v", "error", "-protocol_whitelist", "file,pipe",
                   "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,mp3,wav,flac,ogg,matroska,webm", "-i", str(source),
                   "-map", "0:a:0", "-vn", "-c:a", "pcm_s24le", str(target)]
        for address in sources:
            try:
                with public_suno_get(address, media=True) as response, source.open("wb") as output:
                    for chunk in response.iter_content(262144):
                        output.write(chunk)
                        if output.tell() > 500 * 1024 * 1024:
                            raise HTTPException(413, "Nguồn âm thanh vượt quá 500 MB.")
                try:
                    info = sf.info(str(source))
                    pcm = info.format in ("WAV", "WAVEX", "RF64") and info.frames > 0 and (
                        info.subtype.startswith("PCM_") or info.subtype in ("FLOAT", "DOUBLE"))
                except RuntimeError:
                    pcm = False
                if pcm:
                    source.replace(target)
                else:
                    subprocess.run(command, check=True, capture_output=True, timeout=600)
                break
            except HTTPException as error:
                if error.status_code == 413:
                    raise
            except (requests.RequestException, subprocess.CalledProcessError):
                continue
        else:
            duration = save_public_player_audio(song_id, source)
            subprocess.run(command, check=True, capture_output=True, timeout=600)
            if abs(sf.info(str(target)).duration - duration) > 2:
                raise HTTPException(422, "Bản phát bị gián đoạn, chưa tạo được WAV đủ bài.")
        cache_suno_result(target, original_cache if pcm else decoded_cache)
        filename = clean + ("_original.wav" if pcm else "_public-audio.wav")
        result = FileResponse(target, media_type="audio/wav", filename=filename, background=background_tasks)
        background_tasks.add_task(shutil.rmtree, work, True)
        return result
    except HTTPException:
        shutil.rmtree(work, ignore_errors=True)
        raise
    except Exception:
        shutil.rmtree(work, ignore_errors=True)
        logging.exception("Suno public audio download failed")
        raise HTTPException(422, "Không tải hoặc giải mã được nguồn nhạc công khai. Hãy thử lại.")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8765)
