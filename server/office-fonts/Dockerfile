# 令通 OnlyOffice 中文字体包（linux/arm64）
#
# 字体来源：172.28.0.245:/opt/CoorServices/service/office/core-fonts/
# 对应 docker-compose.yml 中 ./office/core-fonts/ -> /var/www/onlyoffice/documentserver/core-fonts/ 的挂载。
#
# 纯 COPY，无 RUN / 无联网命令；复用已导入的 arm64 Synapse 基础镜像即可离线构建。
# 运行期由 36-onlyoffice.yaml 的 initContainer 把 /opt/office-fonts 复制进可写
# emptyDir，再挂给 docservice，保持 compose 的 :rw 语义（OnlyOffice 会写字体缓存）。
ARG BASE_IMAGE=ghcr.io/element-hq/synapse:v1.166.0
FROM ${BASE_IMAGE}

COPY fonts/ /opt/office-fonts/
