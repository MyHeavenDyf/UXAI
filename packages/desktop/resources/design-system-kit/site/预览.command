#!/bin/bash
# 双击启动设计系统预览：在本机起一个只有自己能访问的预览服务，并用默认浏览器打开。
# 修改 data/ 里的文件后，刷新浏览器即可看到变化。关闭这个窗口即停止预览。
cd "$(dirname "$0")" || exit 1
if ! command -v python3 >/dev/null 2>&1 || ! python3 -c "" >/dev/null 2>&1; then
  echo "没有找到 python3。请先在「终端」里运行 xcode-select --install 安装命令行工具，装好后再双击本文件。"
  read -r -p "按回车关闭"; exit 1
fi
PORT=8780
while lsof -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1; do PORT=$((PORT+1)); done
URL="http://127.0.0.1:$PORT/"
echo "设计系统预览：$URL"
echo "修改 data/ 里的文件后刷新浏览器即可看到变化；关闭此窗口即停止预览。"
(sleep 1; open "$URL") &
# 每次都让浏览器重新取文件（no-store）：不同的包都用这个端口时，浏览器不会把上一个包缓存的
# preview.css / token.css 套到这个包上；改了 data/ 刷新也一定生效。
exec python3 -c '
import sys, http.server
class H(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()
    def log_message(self, *a):
        pass
class S(http.server.ThreadingHTTPServer):
    request_queue_size = 128
    daemon_threads = True
S(("127.0.0.1", int(sys.argv[1])), H).serve_forever()
' "$PORT"
