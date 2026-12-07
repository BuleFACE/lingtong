# 令通 Matrix · ARM64 离线部署交付包

> 仓库说明：本文件是原始交付包 README，目录树里的 `deliver/arm64/` 对应本仓库的 `server/matrix/`；仓库级上手和部署教程见根目录 `README.md` 与 `docs/DEPLOYMENT.md`。

目标环境：鲲鹏 920 / 麒麟 V10（4.19 内核）/ k3s，cgroup v1，**k3s ≤ v1.30**。
交付口径：部署过程零外网依赖；随包文件覆盖所有原本需要 curl/wget/npm/pip/git 拉取的内容。

> **状态提示**：6 个组件的 arm64 镜像已在联网构建机（x86_64 Debian13，Docker 26.1.5）实际拉取/构建并归档为 `.tar.gz`，归档内 config 已复核 `arm64/linux`、sha256 回填（见 `images/镜像清单.md`、`images/arch-evidence.txt`、`images/SHA256SUMS`）。**尚未在鲲鹏/麒麟真机导入与启动**；未能真机验证的项登记在 `docs/未验证项与风险.md`。

## 目录

```
deliver/arm64/
├── 00-资源与现状盘点.md          # 第一步：资源/现状盘点结论与证据索引
├── images/镜像清单.md            # 全量镜像：名:tag、来源、Dockerfile、tar 名/大小/sha256/架构复核
├── images/*.tar.gz               # 6 个离线镜像包（arm64，gzip -9）+ SHA256SUMS + arch-evidence.txt
├── dockerfiles/                  # 各组件 Dockerfile 与 Element Web 品牌上下文/模板
├── manifests/                    # k3s 原生 YAML（namespace/工作负载/Service/PVC/ConfigMap/Ingress）
├── config/env.example            # 全部可替换变量样例（域名/IP/存储/密钥，无真实密钥）
├── scripts/                      # 导入/部署/升级/回滚/巡检/备份/离线自检/构建打包/校验和
├── docs/
│   ├── ARM64离线部署手册.md       # 裸机 k3s → 可登录 Element 完整步骤 + 验证命令/预期输出
│   ├── 版本与许可证清单.md
│   └── 未验证项与风险.md
└── evidence/                     # 盘点原始命令输出（01..09）
```

## 快速路径

1. 镜像已随包提供（`images/*.tar.gz`，arm64）；如需重打，按 `images/镜像清单.md` §3 在联网构建机拉取 arm64、构建品牌镜像、save gzip，再跑 `scripts/04-checksum.sh` 重算 `SHA256SUMS`。
2. 目标内网机：拷贝本目录，填 `config/.env`，先 `scripts/02-deploy.sh --dry-run` 静态校验。
3. `scripts/01-load-images.sh` 导入镜像；`scripts/02-deploy.sh` 部署；`scripts/05-healthcheck.sh` 巡检。
4. 备份/升级/回滚见 `scripts/06-backup.sh`、`03-upgrade.sh`、`04-rollback.sh`；交付前跑 `scripts/07-airgap-check.sh`。

## 关键约束（不可改）

- 生产 k3s 必须 ≤ v1.30；麒麟 4.19 内核须 cgroup v1（v1.36 在该内核上因缺 cpuset v2 起不来）。
- 镜像以 `ctr -n k8s.io images import` 导入；不假设 Harbor/私有 registry 在线。
- 真实密钥不入库；Secret 由 `.env` 渲染生成。
- PostgreSQL 初始化 locale 必须为 C（Synapse 启动硬校验）。
