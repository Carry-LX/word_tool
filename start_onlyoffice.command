#!/bin/zsh
set -eu
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

if ! command -v colima >/dev/null 2>&1 || ! command -v docker >/dev/null 2>&1; then
  print "需要先安装 colima 和 docker CLI，OnlyOffice 文档服务才能启动。"
  exit 1
fi

if ! colima status >/dev/null 2>&1; then
  colima start
fi

if ! docker ps -a --format '{{.Names}}' | grep -qx 'word-tool-onlyoffice'; then
  docker volume create word_tool_onlyoffice_data >/dev/null
  docker volume create word_tool_onlyoffice_log >/dev/null
  docker run -d \
    --name word-tool-onlyoffice \
    --restart unless-stopped \
    -p 127.0.0.1:8088:80 \
    -e JWT_ENABLED=false \
    -v word_tool_onlyoffice_data:/var/www/onlyoffice/Data \
    -v word_tool_onlyoffice_log:/var/log/onlyoffice \
    onlyoffice/documentserver:latest >/dev/null
fi

if ! docker ps --format '{{.Names}}' | grep -qx 'word-tool-onlyoffice'; then
  docker start word-tool-onlyoffice >/dev/null
fi

# OnlyOffice 10 默认阻止访问私有网段；本机文档服务把 Flask 的 8776 当作私有地址访问。
# 仅绑定 127.0.0.1:8088 的本机服务开启该开关，使容器能读取报告并发送保存回调。
for _ in {1..90}; do
  if docker exec word-tool-onlyoffice test -f /etc/onlyoffice/documentserver/local.json 2>/dev/null; then break; fi
  sleep 2
done

config_file="$(mktemp -t onlyoffice-local)"
trap 'rm -f "$config_file"' EXIT
docker cp word-tool-onlyoffice:/etc/onlyoffice/documentserver/local.json "$config_file" >/dev/null
changed="$(python3 - "$config_file" <<'PY'
import json, sys
path = sys.argv[1]
with open(path, encoding="utf-8") as handle:
    payload = json.load(handle)
coauthoring = payload.setdefault("services", {}).setdefault("CoAuthoring", {})
wanted = {"allowPrivateIPAddress": True, "allowMetaIPAddress": False}
changed = coauthoring.get("request-filtering-agent") != wanted
coauthoring["request-filtering-agent"] = wanted
with open(path, "w", encoding="utf-8") as handle:
    json.dump(payload, handle, ensure_ascii=False, indent=2)
    handle.write("\n")
print("1" if changed else "0")
PY
)"
if [[ "$changed" == "1" ]]; then
  docker cp "$config_file" word-tool-onlyoffice:/etc/onlyoffice/documentserver/local.json >/dev/null
  docker restart word-tool-onlyoffice >/dev/null
fi

# 为右侧 AI 助手提供 OnlyOffice 当前选区桥接插件。插件随仓库分发，
# 每次启动同步到容器中，避免重建容器后丢失。
plugin_source="$PWD/tools/onlyoffice-plugin/ai-sidebar-bridge"
if [[ ! -f "$plugin_source/config.json" ]]; then
  print "缺少 OnlyOffice AI 选区插件：$plugin_source/config.json"
  exit 1
fi
plugin_dir="ai-sidebar-bridge-v3"
docker exec word-tool-onlyoffice rm -rf "/var/www/onlyoffice/documentserver/sdkjs-plugins/ai-sidebar-bridge" "/var/www/onlyoffice/documentserver/sdkjs-plugins/$plugin_dir" >/dev/null
docker exec word-tool-onlyoffice mkdir -p "/var/www/onlyoffice/documentserver/sdkjs-plugins/$plugin_dir" >/dev/null
docker cp "$plugin_source/." "word-tool-onlyoffice:/var/www/onlyoffice/documentserver/sdkjs-plugins/$plugin_dir/" >/dev/null

for _ in {1..60}; do
  if curl -fsS --max-time 2 http://127.0.0.1:8088/healthcheck 2>/dev/null | grep -qx 'true'; then
    print "OnlyOffice ready: http://127.0.0.1:8088"
    exit 0
  fi
  sleep 2
done
print "OnlyOffice 未在预期时间内就绪，请检查 docker logs word-tool-onlyoffice。"
exit 1
