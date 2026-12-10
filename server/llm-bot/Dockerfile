# 令通 AI 助手（Matrix 机器人）
#
# 复用现有 Synapse 镜像，内置 Python 标准库即可运行，离线环境无需拉取新基础镜像。
# 版本与 VERSION.lock 保持一致；如服务器上的 Synapse 镜像 tag 不同，改这里即可。
FROM ghcr.io/element-hq/synapse:v1.166.0

USER root
WORKDIR /opt/llm-bot

COPY app.py settings_store.py matrix_api.py llm_client.py admin_web.py ./

RUN mkdir -p /data
ENV PYTHONUNBUFFERED=1 \
    PORT=8099 \
    DATA_DIR=/data

EXPOSE 8099

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8099/api/health', timeout=3)" || exit 1

ENTRYPOINT ["python", "/opt/llm-bot/app.py"]
