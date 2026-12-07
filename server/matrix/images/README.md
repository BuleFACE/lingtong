# 镜像目录（tar.gz 不入 Git）

本目录只保留：

- `SHA256SUMS`：6 个镜像 tar.gz 的校验和；
- `镜像清单.md`：镜像名、tag、来源、Dockerfile、大小、架构；
- `arch-evidence.txt`：架构复核证据；
- 本说明。

## 需要的镜像

```text
dsh-matrix-synapse-1.166.0-arm64.tar.gz
dsh-matrix-element-web-lingtong-1.12.36-arm64.tar.gz
dsh-matrix-postgres-16-alpine-arm64.tar.gz
dsh-matrix-redis-7-alpine-arm64.tar.gz
dsh-matrix-coturn-4.19.2-r0-arm64.tar.gz
dsh-matrix-synapse-admin-0.11.4-arm64.tar.gz
```

实际文件名以 `镜像清单.md` 为准。

## 导入

```bash
cd server/matrix
sudo ./scripts/01-load-images.sh
```

脚本会先校验 `SHA256SUMS`，再 `ctr -n k8s.io images import`。

## 重新生成校验和

```bash
cd server/matrix
./scripts/04-checksum.sh
```

## 规则

- tar.gz 不进 Git，走制品库/离线包；
- 每次重打镜像必须更新 `SHA256SUMS` 和 `镜像清单.md`；
- 导入前先 `df -h`，根盘可用低于 15% 时 kubelet 会驱逐。
