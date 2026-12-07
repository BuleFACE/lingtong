# 密钥保管说明

本目录存放 TURN/STUN 中继的共享密钥（coturn `static-auth-secret`，与 Synapse
`turn_shared_secret` 必须一致）。**真实密钥禁止写入 git 追踪文件，禁止随交付包分发。**

## 文件清单

| 文件 | 是否入库 | 说明 |
| --- | --- | --- |
| `turn-secret` | **否**（已被 `.gitignore` 忽略） | 部署时在 VM 本地生成的 64 位 hex 强随机值；权限 600，属主 raticat |
| `turn-secret.example` | 是 | 占位示例，仅说明格式，不含真实值 |

## 部署时生成（在 VM 上执行）

```bash
mkdir -p /home/raticat/matrix/coturn/secrets && chmod 700 $_
openssl rand -hex 32 > /home/raticat/matrix/coturn/secrets/turn-secret
chmod 600 /home/raticat/matrix/coturn/secrets/turn-secret
```

## 交付/迁移时替换

1. 在目标环境生成新的 `turn-secret`（不要复用旧环境密钥）。
2. 重新渲染 `config/turnserver.conf` 与 Synapse 配置片段中的占位符。
3. 重启 `matrix-coturn` 与 `matrix-synapse`。
4. 旧密钥随旧环境一并作废，不要在文档、日志、工单、镜像层中留存。

## 本次实测环境的密钥位置（不随包交付）

- VM 文件：`/home/raticat/matrix/coturn/secrets/turn-secret`（权限 600）
- Synapse 引用：`homeserver.yaml` 的 `turn_shared_secret`（与上值一致）
- 两份配置中的明文密钥均由 provision 脚本在 VM 本地注入，交付仓内只保留占位符模板。
