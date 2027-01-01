#!/bin/zsh
cd "$(dirname "$0")"
PORT=8765
while lsof -iTCP:$PORT -sTCP:LISTEN -t >/dev/null 2>&1; do
  PORT=$((PORT + 1))
done
echo "啟動港灣金融模擬對話練習系統（含本地離線語音辨識 + 客戶真人朗讀）：http://localhost:$PORT/index.html"
echo "（關閉此視窗即可停止本地伺服器）"
(sleep 1 && open "http://localhost:$PORT/index.html") &
python3 server.py --port $PORT
