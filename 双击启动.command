#!/bin/bash
# 双击这个文件即可启动 Claude Gateway 设置窗口。
# 第一次会自动安装依赖（需要几分钟），之后直接打开。

cd "$(dirname "$0")" || exit 1

echo "== Claude Gateway 启动器 =="

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "没有找到 Node.js。请先安装 Node.js 18.17 或更高版本："
  echo "  https://nodejs.org"
  echo ""
  read -n 1 -s -r -p "按任意键退出..."
  exit 1
fi

NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo ""
  echo "当前 Node.js 版本太低（$(node -v)），需要 18.17 或更高。"
  echo "请到 https://nodejs.org 安装新版本后重试。"
  echo ""
  read -n 1 -s -r -p "按任意键退出..."
  exit 1
fi

if [ ! -d node_modules ]; then
  echo ""
  echo "第一次运行，正在安装依赖（会下载 Electron，需要几分钟）..."
  npm install || {
    echo ""
    echo "依赖安装失败，请把上面的报错发给我。"
    read -n 1 -s -r -p "按任意键退出..."
    exit 1
  }
fi

echo ""
echo "正在打开设置窗口..."
npm run app
