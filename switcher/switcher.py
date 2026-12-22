#!/usr/bin/env python3
"""Claude Desktop 3P 模型切换器.

一键把 Claude Desktop 的第三方（3P）模型配置切到某个预设：
  * 改写 Claude 的 configLibrary 配置：选择器里显示的名字 = 真实模型名
  * 改写网关的 channels.json：把选择器入口映射到真实上游模型
  * 重启 Claude 让它重新读取配置

用法:
  python3 switcher.py            # 打开窗口
  python3 switcher.py --list     # 列出预设
  python3 switcher.py --status   # 当前生效的预设
  python3 switcher.py --apply ID # 命令行走一遍（会重启 Claude）
  python3 switcher.py --selftest # 只构建界面，不显示
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

HOME = Path.home()
CLAUDE_3P = HOME / "Library/Application Support/Claude-3p"
CONFIG_LIB = CLAUDE_3P / "configLibrary"
GATEWAY_DIR = HOME / "Library/Application Support/claude-commandcode-gateway"
CHANNELS = GATEWAY_DIR / "channels.json"
GATEWAY_URL = "http://127.0.0.1:8787"

# 每个预设 = 选择器里的入口 -> 真实上游模型
# tier 决定 Claude UI 把它归到 Opus / Sonnet / Haiku 哪一档
PRESETS = [
    {
        "id": "mixed",
        "name": "混合（推荐）",
        "note": "Opus 档走 DeepSeek V4 Pro（不限 5 小时）· Sonnet 档走 Command Code · Haiku 档走 DeepSeek Flash",
        "entries": [
            {"name": "claude-opus-5", "label": "DeepSeek V4 Pro", "tier": "opus", "model": "deepseek-v4-pro"},
            {"name": "claude-sonnet-5-5", "label": "Claude Sonnet 5.5（Command Code）", "tier": "sonnet", "model": "claude-sonnet-5-5"},
            {"name": "claude-haiku-5-5", "label": "DeepSeek Flash", "tier": "haiku", "model": "deepseek-flash"},
        ],
    },
    {
        "id": "deepseek",
        "name": "DeepSeek 直连（不占 5 小时额度）",
        "note": "两个档位都走 api.deepseek.com，按量计费，不会被 Command Code 的 5 小时窗口挡住",
        "entries": [
            {"name": "claude-opus-5", "label": "DeepSeek V4 Pro", "tier": "opus", "model": "deepseek-v4-pro"},
            {"name": "claude-sonnet-5-5", "label": "DeepSeek Flash", "tier": "sonnet", "model": "deepseek-flash"},
        ],
    },
    {
        "id": "commandcode",
        "name": "Command Code 官方 Claude",
        "note": "走 api.commandcode.ai，受套餐 5 小时额度限制；额度内质量最接近官方",
        "entries": [
            {"name": "claude-sonnet-5-5", "label": "Claude Sonnet 5.5", "tier": "sonnet", "model": "claude-sonnet-5-5"},
            {"name": "claude-haiku-5-5", "label": "Claude Haiku 5.5", "tier": "haiku", "model": "claude-haiku-5-5"},
        ],
    },
    {
        "id": "openweight",
        "name": "开源模型（GLM / Kimi / Qwen）",
        "note": "都走 Command Code，同样吃 5 小时额度；这几家在你的套餐里实测可用",
        "entries": [
            {"name": "claude-opus-5", "label": "GLM-5.3", "tier": "opus", "model": "zai-org/GLM-5.3"},
            {"name": "claude-sonnet-5-5", "label": "Kimi K3", "tier": "sonnet", "model": "moonshotai/Kimi-K3"},
            {"name": "claude-haiku-5-5", "label": "Qwen3.8 Flash", "tier": "haiku", "model": "Qwen/Qwen3.8-Flash"},
        ],
    },
]


def log(msg: str) -> None:
    print(msg, flush=True)


def applied_config_path() -> Path:
    meta = json.loads((CONFIG_LIB / "_meta.json").read_text())
    return CONFIG_LIB / f"{meta['appliedId']}.json"


def read_json(path: Path, fallback):
    try:
        return json.loads(path.read_text())
    except Exception:
        return fallback


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n")
    os.chmod(tmp, 0o600)
    tmp.replace(path)


def current_entries() -> dict:
    """网关当前的路由表: 入口名 -> 真实模型."""
    data = read_json(CHANNELS, {})
    return {
        name: value.get("model")
        for name, value in data.items()
        if isinstance(value, dict) and isinstance(value.get("model"), str)
    }


def current_preset_id() -> str | None:
    active = current_entries()
    if not active:
        return None
    for preset in PRESETS:
        mapping = {e["name"]: e["model"] for e in preset["entries"]}
        if mapping == active:
            return preset["id"]
    return None


def claude_running() -> bool:
    return (
        subprocess.run(
            ["pgrep", "-f", "/Applications/Claude.app/Contents/MacOS/Claude$"],
            capture_output=True,
        ).returncode
        == 0
    )


def restart_claude(wait: float = 4.0) -> None:
    subprocess.run(
        ["osascript", "-e", 'tell application "Claude" to quit'],
        capture_output=True,
    )
    deadline = time.time() + 20
    while time.time() < deadline:
        if not claude_running():
            break
        time.sleep(0.4)
    time.sleep(1.0)
    subprocess.run(["open", "-a", "Claude"], capture_output=True)
    time.sleep(wait)


def gateway_ok() -> bool:
    try:
        out = subprocess.run(
            ["curl", "-s", "-m", "3", f"{GATEWAY_URL}/health"],
            capture_output=True,
            text=True,
        ).stdout
        return json.loads(out).get("ok") is True
    except Exception:
        return False


def apply_preset(preset_id: str, restart: bool = True) -> bool:
    preset = next((p for p in PRESETS if p["id"] == preset_id), None)
    if preset is None:
        log(f"未知预设: {preset_id}")
        return False

    config_path = applied_config_path()
    config = read_json(config_path, None)
    if config is None:
        log(f"读不到 Claude 配置: {config_path}")
        return False

    backup = config_path.with_name(config_path.name + ".bak-" + time.strftime("%Y%m%d-%H%M%S"))
    backup.write_text(config_path.read_text())

    config["inferenceProvider"] = "gateway"
    config["inferenceGatewayBaseUrl"] = GATEWAY_URL
    config["inferenceModels"] = [
        {
            "name": entry["name"],
            "labelOverride": entry["label"],
            "anthropicFamilyTier": entry["tier"],
            "isFamilyDefault": True,
        }
        for entry in preset["entries"]
    ]
    write_json(config_path, config)

    channels = {
        entry["name"]: {"label": entry["label"], "model": entry["model"]}
        for entry in preset["entries"]
    }
    write_json(CHANNELS, channels)

    log(f"预设: {preset['name']} ({preset['id']})")
    for entry in preset["entries"]:
        log(f"  {entry['label']:<28} -> {entry['model']}  [{entry['tier']} 档]")
    log(f"备份: {backup.name}")

    if restart:
        log("重启 Claude ...")
        restart_claude()
        log("完成" if claude_running() else "Claude 未启动，请手动打开")
    return True


def status_text() -> str:
    active = current_preset_id()
    if active:
        name = next(p["name"] for p in PRESETS if p["id"] == active)
        head = f"当前预设：{name}"
    else:
        head = "当前预设：自定义 / 未匹配"
    lines = [head]
    for name, model in sorted(current_entries().items()):
        lines.append(f"  {name} → {model}")
    lines.append(f"网关 {'正常' if gateway_ok() else '不可用'}")
    return "\n".join(lines)


# ---------------------------------------------------------------- GUI


def run_gui(selftest: bool = False) -> int:
    import tkinter as tk
    from tkinter import messagebox, ttk

    root = tk.Tk()
    root.title("Claude 模型切换器")
    root.geometry("520x560")
    root.minsize(460, 480)

    style = ttk.Style(root)
    try:
        style.theme_use("aqua")
    except tk.TclError:
        pass

    header = ttk.Frame(root, padding=(16, 14, 16, 6))
    header.pack(fill="x")
    ttk.Label(header, text="Claude 模型切换器", font=("Helvetica", 16, "bold")).pack(anchor="w")
    status_var = tk.StringVar(value="读取中…")
    ttk.Label(header, textvariable=status_var, foreground="#666", justify="left").pack(anchor="w", pady=(4, 0))

    body = ttk.Frame(root, padding=(16, 6, 16, 6))
    body.pack(fill="both", expand=True)

    buttons: list[tuple[str, ttk.Button]] = []

    def refresh() -> None:
        status_var.set(status_text())
        active = current_preset_id()
        for preset_id, button in buttons:
            button.state(["disabled"] if preset_id == active else ["!disabled"])

    def do_apply(preset_id: str) -> None:
        for _, button in buttons:
            button.state(["disabled"])
        status_var.set("正在应用并重启 Claude…")
        root.update_idletasks()
        try:
            ok = apply_preset(preset_id, restart=True)
        except Exception as exc:  # pragma: no cover - GUI safety net
            messagebox.showerror("切换失败", str(exc))
            ok = False
        refresh()
        if ok:
            status_var.set(status_text())

    for preset in PRESETS:
        card = ttk.LabelFrame(body, text=preset["name"], padding=(12, 8))
        card.pack(fill="x", pady=6)
        ttk.Label(
            card,
            text=preset["note"],
            wraplength=440,
            justify="left",
            foreground="#555",
        ).pack(anchor="w")
        mapping = "   ".join(f"{e['label']} → {e['model']}" for e in preset["entries"])
        ttk.Label(card, text=mapping, wraplength=440, justify="left", foreground="#0a7").pack(
            anchor="w", pady=(4, 6)
        )
        button = ttk.Button(card, text="切换到这一套", command=lambda pid=preset["id"]: do_apply(pid))
        button.pack(anchor="e")
        buttons.append((preset["id"], button))

    footer = ttk.Frame(root, padding=(16, 6, 16, 12))
    footer.pack(fill="x")
    ttk.Button(footer, text="刷新状态", command=refresh).pack(side="left")
    ttk.Button(
        footer,
        text="只重启 Claude",
        command=lambda: (restart_claude(), refresh()),
    ).pack(side="left", padx=8)

    refresh()

    if selftest:
        root.update_idletasks()
        root.destroy()
        return 0

    root.mainloop()
    return 0


def main(argv: list[str]) -> int:
    if "--list" in argv:
        for preset in PRESETS:
            log(f"{preset['id']:<14} {preset['name']}")
        return 0
    if "--status" in argv:
        log(status_text())
        return 0
    if "--apply" in argv:
        index = argv.index("--apply")
        if index + 1 >= len(argv):
            log("用法: --apply <预设id>")
            return 2
        return 0 if apply_preset(argv[index + 1]) else 1
    return run_gui(selftest="--selftest" in argv)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
