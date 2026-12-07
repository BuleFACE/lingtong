# syntax=docker/dockerfile:1
# 令通 Element Web 品牌镜像（linux/arm64）
#
# 基础镜像：官方多架构 element-web（nginx；站点根 /app，
# /usr/share/nginx/html 软链到 /app，已在 evidence/08 核实）。
# 构建期由 buildx 按 --platform 拉取对应 arm64 变体；镜像运行期零联网。
#
# 本 Dockerfile 不出现 curl/wget/npm/pip/git；品牌资源全部来自 context/ 随包文件。

FROM ghcr.io/element-hq/element-web:v1.12.36

# 令通品牌静态资源（随包文件）：
#   branding.css 品牌换色 / patch.js 页面补丁 / translations-zh.json 中文文案覆盖
#   多尺寸 PNG / favicon.ico / logo.svg / welcome.svg
COPY context/branding/ /app/branding/

# 替换后的多尺寸站点图标（保留官方哈希文件名，避免改 HTML 引用）
COPY context/branding/vector-icons/ /app/vector-icons/

# config.json / index.html / manifest.json 为环境相关（含内网域名或 IP），
# 不固化进镜像；部署时由 ConfigMap 挂载覆盖：
#   /app/config.json
#   /app/index.html
#   /app/manifest.json

# 容器内 nginx 监听 8080（官方 default.conf）。
HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:8080/" >/dev/null 2>&1 || exit 1

EXPOSE 8080
