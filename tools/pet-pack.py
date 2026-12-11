"""把现有小鱼素材打成第一个 .dshpet 示例包（桌宠形象库第 1 步的验收物）。

用法：
    python tools/pet-pack.py [输出路径]

默认输出：<DESKPET_HOME>/infp-xiaoyu.dshpet；读不到 DESKPET_HOME 就放仓库根目录。
包里只放白名单文件：manifest.json / model.psd / layers/*.png / preview.png /
rig.json / expressions.json / sfx-*.wav —— 跟 lib/pet-skin.mjs 的 installAllowed 一致。
"""
import json
import os
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SPRITE = ROOT / "assets" / "pet" / "sprite"
PSD_CANDIDATES = [
    ROOT / "assets" / "pet" / "psd" / "model.psd",
    SPRITE / "model.psd",
]


def main() -> int:
    if not (SPRITE / "manifest.json").exists():
        print("找不到 assets/pet/sprite/manifest.json —— 先跑 python tools/pet-build.py", file=sys.stderr)
        return 1
    psd = next((p for p in PSD_CANDIDATES if p.exists()), None)
    if psd is None:
        print("找不到 model.psd（assets/pet/psd/ 或 assets/pet/sprite/）", file=sys.stderr)
        return 1

    base = json.loads((SPRITE / "manifest.json").read_text(encoding="utf-8"))
    manifest = {
        "schema": "deskpet-skin/v1",
        "id": "infp-xiaoyu",
        "name": "INFP 小鱼",
        "author": "主人",
        "version": "1.0.0",
        "canvas": int(base.get("canvas", 320)),
        "layers": list(base.get("layers", [])),
        "preview": "preview.png",
        "expressions": "expressions.json",
        "rig": "rig.json",
    }

    out = Path(sys.argv[1]) if len(sys.argv) > 1 else None
    if out is None:
        home = os.environ.get("DESKPET_HOME")
        out = Path(home) / "infp-xiaoyu.dshpet" if home else ROOT / "infp-xiaoyu.dshpet"
    out.parent.mkdir(parents=True, exist_ok=True)

    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
        z.write(psd, "model.psd")
        layers = SPRITE / "layers"
        if layers.is_dir():
            for f in sorted(layers.glob("*.png")):
                z.write(f, "layers/" + f.name)
        for name, src in (("preview.png", SPRITE / "preview.png"),
                          ("sfx-pop.wav", SPRITE / "sfx-pop.wav"),
                          ("sfx-gulp.wav", SPRITE / "sfx-gulp.wav")):
            if src.exists():
                z.write(src, name)
        z.writestr("rig.json", "{}")
        z.writestr("expressions.json", "[]")

    print(f"打出示例包：{out}（{out.stat().st_size} 字节，{len(manifest['layers'])} 层）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
