# TURN / Coturn（可选）

本期不交付通话，`COTURN_ENABLED=false`。只有需要语音/视频时才部署这个目录。

> 目录里的 `192.168.66.10` 是早期测试 VM 的默认值，不是正式内网地址。正式部署时用 `TURN_HOST`、`TURN_REALM` 或直接改模板，换成实际 TURN 主机地址。

## 内容

- `docker-compose.yml`：单机 Coturn 编排；
- `config/turnserver.conf.template`：TURN 配置模板；
- `scripts/provision-coturn.sh`：生成配置并启动；
- `scripts/verify.sh`：TURN/STUN 验证；
- `scripts/stun-probe.js`：STUN 探测；
- `synapse/homeserver-turn-snippet.yaml.template`：Synapse 的 TURN 配置片段；
- `TURN-STUN-部署与验证.md`：完整说明；
- `secrets/turn-secret.example`：密钥占位。

## 使用

先读 `TURN-STUN-部署与验证.md`。不要把 `secrets/` 里的真实密钥提交到 Git。

## 与 Matrix 的关系

Coturn 只负责中继媒体，不存消息。Synapse 的 `turn_uris`、`turn_shared_secret` 要和 Coturn 的 `static-auth-secret` 一致。TLS 证书和 Matrix 入口证书可以复用同一套内网 CA。
