# 运行时二进制（不入库）

这个目录只放说明。k3s、kubectl、helm、Node.js 等二进制体积大、平台相关，走离线交付包或制品库。

## 离线交付包期望文件

```text
06-运行时/
├─ k3s-arm64
├─ k3s-airgap-images-arm64.tar.zst
├─ kubectl-arm64
└─ helm-arm64
```

## 版本

以 `VERSION.lock` 为准：

- k3s `v1.30.6+k3s1`
- kubectl `v1.30.6`
- helm `v3.16.4`
- Node.js `22.23.2`

## 校验

交付前至少核对：

```bash
sha256sum k3s-arm64 k3s-airgap-images-arm64.tar.zst
```

把校验和写进离线包的 `SHA256SUMS`。

## 为什么不在 Git

- 单个 k3s 二进制约 60–80 MB，airgap 镜像 tar 约 50–100 MB；
- Git 不适合存大二进制；
- 运行时和内核/架构强相关，跟源码版本解耦更清晰。
