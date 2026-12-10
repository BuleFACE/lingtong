# Kubernetes 交付物说明

## 1. 选型：原生 Manifest（未用 Helm）

**选原生 Manifest，理由：**

1. 离线内网目标机只装 k3s + kubectl/ctr，不保证有 Helm 二进制；Helm v3 仍需在目标机或构建侧安装并维护 chart 仓库，air-gap 下多一层依赖。
2. 本套组件规模小（1 套 Homeserver + 前端 + 数据库，可选 Redis/Coturn/Admin），模板变量集中在 `config/env.example`，由部署脚本内置 awk 函数渲染（不依赖 `envsubst` / gettext-base）+ `kubectl apply -f` 即可闭环，避免 Helm values/chart 模板的额外抽象。
3. 原生 YAML 可直接 `kubectl apply --dry-run=client` 静态校验，便于交付期核对。

> 若后续团队已标准化 Helm，可在不改动 workload 语义的前提下，把本目录 YAML 包成 chart；本方案不锁定该演进。

## 2. 目录与交付顺序

```
manifests/
  00-namespace.yaml
  10-secret.template.yaml        # 密钥模板（不直接 apply）
  20-configmap-synapse.yaml      # homeserver.yaml
  21-configmap-postgres-init.yaml# 数据库初始化脚本
  30-postgres.yaml               # StatefulSet + Service
  31-synapse.yaml                # StatefulSet + Service
  32-element-web.yaml            # Deployment + Service
  33-redis.yaml                  # StatefulSet + Service（可选，默认关）
  34-coturn.yaml                 # Deployment + Service（可选，默认关）
  35-synapse-admin.yaml          # Deployment + Service（可选开）
  36-onlyoffice.yaml             # OnlyOffice 9.3 Deployment + Service + PVC（OFFICE_ENABLED）
  37-office-files.yaml           # 我的文件服务 Deployment + Service + PVC（OFFICE_ENABLED）
  38-office-ingress.yaml         # Middleware（StripPrefix / X-Forwarded-Host）+ 两个同源 Ingress
  40-ingress.yaml                # Ingress + TLS 两条路径
```

`38-office-ingress.yaml` 里 Middleware 的 CRD group 用 `${TRAEFIK_MIDDLEWARE_GROUP}` 占位，
`02-deploy.sh` 按集群实际注册的 CRD（`traefik.io` / `traefik.containo.us`）自动探测后渲染；
`OFFICE_FORWARDED_HOST` 留空时从 `ELEMENT_URL` 推导，保证 X-Forwarded-Host 带端口。

`36-onlyoffice.yaml` 依赖两个只读来源，均由 initContainer 复制进可写 emptyDir 后挂载
（对齐 compose 的 `:rw`）：`office-config` ConfigMap（来自 `config/office-default.json.tpl`，
由 `02-deploy.sh` 创建，只替换 redis host/port）与 `dsh-matrix/office-fonts:1.0.0`
（由 `05-build-office-fonts.sh` 从 `server/office-fonts/fonts/` 构建）。

渲染与应用顺序由 `scripts/02-deploy.sh` 完成：脚本内置 awk 渲染函数把模板渲染到 `render/`，再 `kubectl apply -f render/`；目标机无需安装 envsubst / gettext-base。

## 3. 存储方案（local-path 与 hostPath 两选一）

麒麟 V10 / k3s 单节点常见两种持久化方式：

| 方案 | StorageClass / 卷来源 | 适用 | 说明 |
|---|---|---|---|
| A. local-path（**推荐**） | k3s 内置 `local-path` StorageClass，PVC 自动落到节点本地目录（默认 `/var/lib/rancher/k3s/storage`） | 单节点、有 k3s 内置 local-path-provisioner | 无外部存储依赖；PV 绑定节点，重建 Pod 不跨节点迁移 |
| B. hostPath | 直接挂节点目录（如 `/data/matrix/...`），PVC 用 `local` 卷或 hostPath 卷 | 无 local-path-provisioner、或需固定宿主机目录/备份路径 | 目录需提前创建并授权；多节点下不提供调度亲和，仅单节点用 |

**选择建议**：默认 A（`STORAGE_CLASS=local-path`）。若麒麟镜像里未装 local-path-provisioner，改 B，并在手册 §存储 建目录、挂 hostPath。两套方案的 PVC 声明一致，只改 `STORAGE_CLASS` 与卷来源。

> 数据持久化关键目录：Synapse 的 `homeserver.yaml`、`signing.key`、`media_store/`；Postgres 数据目录。签名密钥丢失会导致房间状态校验失效，必须纳入备份。

## 4. 资源 requests/limits 档位（按鲲鹏 920 核数/内存）

| 档位 | 节点规格 | Synapse | Element Web | Postgres | Redis | Coturn |
|---|---|---|---|---|---|---|
| 小（≤50 人） | 2C / 8G | requests 100m/512Mi，limits 1C/1.5Gi | 50m/128Mi，200m/384Mi | 100m/256Mi，500m/1Gi | 50m/128Mi，200m/384Mi | 50m/64Mi，200m/256Mi |
| 中（50–300 人） | 4C / 16G | 250m/1Gi，2C/3Gi | 100m/256Mi，500m/768Mi | 200m/512Mi，1C/2Gi | 100m/256Mi，500m/768Mi | 100m/128Mi，500m/512Mi |
| 大（>300 人） | 8C / 32G | 500m/2Gi，4C/6Gi | 200m/512Mi，1C/1.5Gi | 500m/1Gi，2C/4Gi | 200m/512Mi，1C/1.5Gi | 200m/256Mi，1C/1Gi |

> 下列 workload 清单内默认取**中档**值；上线前按实际人数与档位调整。内存 limits 不要压到低于上述下限，避免 OOM 驱逐。

## 5. 网络与端口

| 组件 | 集群内 Service | 容器端口 | 对外（Ingress/NodePort） |
|---|---|---|---|
| Synapse | `matrix-synapse.matrix.svc` | 8008（client）、8448（联邦，未启用）、19090（metrics） | 8008 经 Ingress 或 NodePort |
| Element Web | `matrix-element.matrix.svc` | 8080 | 8080 / 443 经 Ingress |
| Postgres | `matrix-postgres.matrix.svc` | 5432 | 不对集群外暴露 |
| Redis | `matrix-redis.matrix.svc` | 6379 | 不对集群外暴露 |
| Coturn | `matrix-coturn.matrix.svc` | 3478 TCP/UDP、5349 | 3478 UDP/TCP 需节点放行 |
| Synapse Admin | `matrix-admin.matrix.svc` | 80 | 经 Ingress（建议限内网访问） |
| OnlyOffice | `lt-onlyoffice.matrix.svc` | 80 | 经 `/officeserver` 同源反代（StripPrefix + X-Forwarded-Host） |
| 我的文件服务 | `lt-office-files.matrix.svc` | 8090 | 经 `/files-api` 同源反代 |

## 6. 校验口径

- `kubectl apply --dry-run=client -f render/`：YAML 结构与引用静态校验（不连集群）。
- 清单内 Secret 为模板；真实 Secret 由部署脚本从 `.env` 生成，不把真实密钥写进仓库。
- 组件是否能在鲲鹏/麒麟真机启动，本轮**未验证**，见 `docs/未验证项与风险.md`。
