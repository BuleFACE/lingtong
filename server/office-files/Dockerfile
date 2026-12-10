# 令通「我的文件」服务（linux/arm64）
#
# 复用已导入的 Synapse 基础镜像（内置 Python 3），仅 COPY 一个标准库写的 app.py，
# 无 RUN / 无联网命令，离线构建即可产出 arm64 镜像。
# 构建脚本 scripts/build-only/04-build-office-files.sh 会传入 BASE_IMAGE，
# 指向 01-load-images.sh 导入后重打 tag 的 dsh-matrix/synapse:1.166.0。

ARG BASE_IMAGE=ghcr.io/element-hq/synapse:v1.166.0
FROM ${BASE_IMAGE}

USER root
WORKDIR /opt/office-files

COPY app.py ./

# 不写 RUN：纯 COPY 镜像在 x86 构建机上直接复用 arm64 基础镜像层，无需 QEMU。
# /data 由 PVC 挂载自动创建；app.py 启动时 os.makedirs 兜底。
ENV PYTHONUNBUFFERED=1 \
    PORT=8090 \
    DATA_DIR=/data

EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8090/files-api/health', timeout=3)" || exit 1

ENTRYPOINT ["python", "/opt/office-files/app.py"]
