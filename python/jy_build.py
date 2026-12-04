"""
把 dyops 的时间轴写成剪映草稿（draft）。

为什么走草稿而不是调 API：剪映没有对外 API。
草稿是剪映自己的工程格式，写进去后打开剪映就能看到完整时间轴，
再用它的模板、特效、曲库、导出——这才是"用剪辑软件"的正确姿势。

用法：python jy_build.py <spec.json>
spec 见 src/jianying.js 里的 buildSpec()。
"""
import json
import sys
import os

import pyJianYingDraft as draft
from pyJianYingDraft import TrackType, TrackSpec, Timerange


def us(seconds: float) -> int:
    """秒 -> 微秒（剪映内部单位）"""
    return int(round(seconds * 1_000_000))


def main():
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        spec = json.load(f)

    folder = spec["draftDir"]
    os.makedirs(folder, exist_ok=True)

    df = draft.DraftFolder(folder)
    script = df.create_draft(
        spec["name"],
        spec.get("width", 1080),
        spec.get("height", 1920),
        spec.get("fps", 30),
        allow_replace=True,
    )

    # ── 视频轨 ──
    video = spec.get("video")
    if video and os.path.exists(video["path"]):
        (track,) = script.append_tracks([TrackSpec(TrackType.video, "main_video")])
        for seg in video.get("segments", []):
            vseg = draft.VideoSegment(
                video["path"],
                Timerange(us(seg["start"]), us(seg["duration"])),
            )
            if seg.get("sourceStart") is not None:
                vseg.source_timerange = Timerange(us(seg["sourceStart"]), us(seg["duration"]))
            script.add_segment(vseg, track)

    # ── 文本轨：标题和副标题分成两条，避免同轨重叠 ──
    texts = spec.get("texts") or []
    if texts:
        groups = {}
        for t in texts:
            groups.setdefault(t.get("role", "title"), []).append(t)
        for role, items in groups.items():
            (ttrack,) = script.append_tracks([TrackSpec(TrackType.text, f"text_{role}")])
            for t in items:
                style = draft.TextStyle(
                    size=t.get("size", 9.0),
                    bold=t.get("bold", True),
                    align=t.get("align", 0),
                    color=tuple(t.get("color", (1.0, 1.0, 1.0))),
                    auto_wrapping=True,
                    max_line_width=t.get("maxWidth", 0.82),
                    letter_spacing=t.get("letterSpacing", 0),
                )
                clip = draft.ClipSettings(transform_y=t.get("y", 0.0))
                seg = draft.TextSegment(
                    t["text"],
                    Timerange(us(t["start"]), us(t["duration"])),
                    style=style,
                    clip_settings=clip,
                )
                script.add_segment(seg, ttrack)

    # ── 音频轨（人声 / BGM 分开，方便用户单独调）──
    for i, a in enumerate(spec.get("audios") or []):
        if not os.path.exists(a["path"]):
            continue
        (atrack,) = script.append_tracks([TrackSpec(TrackType.audio, f"audio_{i}")])
        aseg = draft.AudioSegment(
            a["path"],
            Timerange(us(a["start"]), us(a["duration"])),
        )
        aseg.volume = a.get("volume", 1.0)
        script.add_segment(aseg, atrack)

    script.save()

    out = os.path.join(folder, spec["name"])

    # pyJianYingDraft 只写 draft_content.json，draft_meta_info.json 还是空模板。
    # 剪映的草稿箱是按 meta 里的路径和名字索引的，所以这里补全。
    meta_path = os.path.join(out, "draft_meta_info.json")
    if os.path.exists(meta_path):
        with open(meta_path, "r", encoding="utf-8") as f:
            meta = json.load(f)
        total_us = int(round(sum(spec.get("durations") or []) * 1_000_000)) if spec.get("durations") else 0
        meta["draft_name"] = spec["name"]
        meta["draft_fold_path"] = out
        meta["draft_root_path"] = folder
        meta["draft_removable_storage_device"] = ""
        meta["draft_new_version"] = spec.get("appVersion", "")
        meta["tm_duration"] = total_us
        if spec.get("cover") and os.path.exists(spec["cover"]):
            meta["draft_cover"] = spec["cover"]
        with open(meta_path, "w", encoding="utf-8") as f:
            json.dump(meta, f, ensure_ascii=False, indent=4)

    files = sorted(os.listdir(out)) if os.path.isdir(out) else []
    print(json.dumps({"ok": True, "draft": out, "files": files}, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False))
        sys.exit(1)
