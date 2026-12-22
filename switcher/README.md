# Claude 模型切换器

一键切换 Claude Desktop 第三方（3P）模式用的模型配置。

## 为什么需要它

Claude Desktop 的 3P 选择器只认 `claude-*` 命名的模型，第三方模型（DeepSeek / GLM / Kimi / Qwen…）直接写进去不会显示。
所以这里用「入口名 + 显示标签」的方式：

- 选择器里的名字（`claude-opus-5`）只是一个**槽位**；
- 你看到的**标签**（如 `DeepSeek V4 Pro`）才是真实模型；
- 网关的 `channels.json` 负责把槽位映射到真实上游模型。

点一次预设 = 同时改写这两处 → 界面显示和实际路由保证一致。

## 三种用法

```bash
# 图形窗口（双击 ~/Applications/Claude Switcher.app 等价）
python3 switcher.py

# 看当前生效的预设与映射
python3 switcher.py --status

# 命令行切换（会重启 Claude）
python3 switcher.py --apply mixed
python3 switcher.py --list
```

## 预设

| id | 说明 |
|---|---|
| `mixed` | Opus 档→DeepSeek V4 Pro、Sonnet 档→Command Code、Haiku 档→DeepSeek Flash |
| `deepseek` | 全部走 DeepSeek 直连，不占 Command Code 的 5 小时额度 |
| `commandcode` | 全部走 Command Code 官方 Claude（受 5 小时额度限制） |
| `openweight` | GLM-5.3 / Kimi K3 / Qwen3.8 Flash（走 Command Code） |

## 改预设

编辑 `switcher.py` 顶部的 `PRESETS`，每条 `entries` 里：

```python
{"name": "claude-opus-5",      # 槽位（必须是 claude-*，否则选择器不显示）
 "label": "DeepSeek V4 Pro",   # 选择器里显示的名字
 "tier": "opus",               # 归到哪一档：opus / sonnet / haiku / fable
 "model": "deepseek-v4-pro"}   # 实际打给上游的模型 id
```

## 涉及的文件

- Claude 配置：`~/Library/Application Support/Claude-3p/configLibrary/<appliedId>.json`（每次切换前自动备份）
- 网关路由：`~/Library/Application Support/claude-commandcode-gateway/channels.json`
- 网关地址：`http://127.0.0.1:8787`（Claude 的 base URL 始终指向这里，切换不动它）

## 注意

- 切换会**重启 Claude**（配置只在启动时读取），大约 5 秒。
- 网关进程由 launchd 守护：`launchctl kickstart -k gui/$(id -u)/dev.claudedesktop.commandcode-gateway`
- 日志：`~/Library/Logs/claude-commandcode-gateway.log`、`~/Library/Logs/claude-model-switcher.log`

## 图标

图标由 `make-icon.py` 生成（暖色渐变圆角底 + 深色双向箭头 ⇄，表示在两个模型来源之间切换）：

```bash
python3 make-icon.py .                 # 生成 icon.png / icon.iconset
iconutil -c icns icon.iconset -o app.icns
cp app.icns ~/Applications/Claude\ Switcher.app/Contents/Resources/
touch ~/Applications/Claude\ Switcher.app && killall Dock
```

兼容 Launchpad 图标缓存：若仍显示旧图标，执行
`defaults write com.apple.dock ResetLaunchPad -bool true && killall Dock`。
