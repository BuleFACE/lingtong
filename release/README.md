# 制品目录（不入 Git）

`release/` 只保留本说明。实际制品走制品库、网盘或离线包。

## 命名约定

```text
release/
├─ LingTong-0.1.0-x64-setup-<host>.exe
├─ LingTong-0.1.0-x64-setup-<host>.exe.sha256
├─ LingTong-Offline-Suite-<date>-r<N>.7z
├─ LingTong-Offline-Suite-<date>-r<N>.7z.sha256
├─ lingtong-source-<date>.zip
├─ lingtong-<date>.bundle
└─ images/
   ├─ dsh-matrix-synapse-1.166.0-arm64.tar.gz
   ├─ dsh-matrix-element-web-lingtong-1.12.36-arm64.tar.gz
   └─ ...
```

## 规则

- 安装器必须写清目标地址，例如 `192.168.11.37`；
- 每个 exe/7z 必须有 `.sha256`；
- 离线包必须能独立解压，不依赖公网；
- 旧包（已被替代的）移到 `release/archive/` 或删除，不要和当前包混在一起；
- 不要把 `app-build/stage`、`node_modules`、`images/*.tar.gz` 提交到 Git。

## 当前基线

- 浏览器下载版 Windows x64 安装器：`LingTong-Windows-x64.exe`。随 Docker 和 K3s 离线安装目录发布，部署后通过 `/downloads/` 下载。服务地址在安装向导中填写。
- 正式安装器：`LingTong-0.1.0-x64-setup-192.168.11.37.exe`
- 离线总包：`LingTong-Offline-Suite-20261206-r2.7z`
- 源码快照：`lingtong-source-20261207.zip`（git archive，无历史）
- Git bundle：`lingtong-20261207.bundle`（含提交历史，可离线 clone）
- 旧包：`LingTong-Offline-Suite-20261206.7z`（作废，不再分发）
