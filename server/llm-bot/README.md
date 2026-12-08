# 令通内置 AI 助手（Matrix 机器人）

机器人本质上是 Matrix 里的一个普通用户（默认 `@ai-assistant:<server>`），
只是这个用户的消息由 OpenAI 兼容的大模型接口来回答。用户像给同事发消息一样，
在 Element「开始聊天」里搜索机器人账号即可对话；也可以由管理员把机器人拉进群聊。

```
Element 用户  ──私聊/群聊消息──▶  llm-bot 容器（普通 Matrix 用户）
                                      │
                                      ├─ 调用 OpenAI 兼容 /chat/completions
                                      └─ 把回复发回会话
Element 设置 → 偏好 → AI 助手（大模型）
                                      │  Bearer Matrix token
                                      ▼
                              /api/config（管理员保存大模型参数）
```

## 1. 文件

| 文件 | 说明 |
|---|---|
| `app.py` | 机器人主程序：同步消息、调用大模型、回复 |
| `matrix_api.py` | 极简 Matrix Client-Server API 客户端 |
| `llm_client.py` | OpenAI 兼容 `/chat/completions` 客户端 |
| `settings_store.py` | 大模型参数默认值、校验、脱敏与持久化 |
| `admin_web.py` | 设置与健康检查 HTTP API |
| `Dockerfile` | 基于现有 Synapse 镜像，离线环境无需拉新基础镜像 |
| `docker-compose.snippet.yml` | 追加到现有 `docker-compose.yml` 的服务片段 |

## 2. 部署（Docker Compose）

```bash
# 1) 放到服务器
cp -a server/llm-bot /opt/lingtong/llm-bot
mkdir -p /opt/lingtong/data/llm-bot

# 2) 把 docker-compose.snippet.yml 中的 llm-bot 服务合并进
#    /opt/lingtong/docker-compose.yml

# 3) 构建机器人镜像并启动
docker build -t lingtong/llm-bot:1.0.0 /opt/lingtong/llm-bot
cd /opt/lingtong
docker compose up -d llm-bot
docker compose logs -f llm-bot
```

也可以构建独立镜像：`docker build -t lingtong/llm-bot:1.0.0 .`

## 3. 机器人账号

默认用户名 `ai-assistant`，完整 ID 为 `@ai-assistant:192.168.11.37`。

- 自助注册开启时（`enable_registration: true`），首次启动会自动注册；
- 自助注册关闭时，先在服务端建号：

```bash
docker exec -it lingtong-synapse register_new_matrix_user \
  -c /data/homeserver.yaml \
  -u ai-assistant -p '换成强密码' \
  http://127.0.0.1:8008
```

然后把密码填到 compose 的 `MATRIX_BOT_PASSWORD`；不填时机器人会在
`data/llm-bot/bot-credentials.json` 生成并复用随机密码。

机器人启动后会尝试加入 `#default:<server_name>`。如果房间是公开的，机器人就和
所有用户共享房间，用户可以在「开始聊天 → 搜索用户」里搜到它；如果房间不公开，
请管理员邀请机器人，或在「开始聊天」里直接输入机器人 ID 发起会话。

## 4. 配置大模型

1. 用 Element 账号登录；
2. 打开 设置 → 偏好 → **AI 助手（大模型）**；
3. 填写接口地址、模型名称、API Key，点「保存」；可点「测试连接」验证。

配置写入 `data/llm-bot/llm-config.json`，保存后立即生效。默认只允许 Synapse
服务器管理员（`users.admin=1`）修改；compose 片段里为了方便内网使用，默认
`SETTINGS_ALLOW_ALL=true`，即所有登录用户都能改。需要收紧时把它改为 `false`，
并确保配置账号是服务器管理员：

```sql
UPDATE users SET admin = 1 WHERE name = '@admin:192.168.11.37';
```

也可以通过 compose 环境变量 `LLM_BASE_URL` / `LLM_MODEL` / `LLM_API_KEY` 提供首次
启动的默认值。

常见接口地址：

| 服务 | 接口地址 | 模型示例 |
|---|---|---|
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| 通义千问兼容模式 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| vLLM / Ollama | `http://内网地址:端口/v1` | 按实际部署 |

### 清空上下文

与 AI 助手的私聊输入框旁有「清空上下文」按钮，也可以直接发送「清空上下文」
（或 `/clear`）。清空后新的提问只参考该指令之后的消息，聊天记录本身仍保留；
群聊里需要 @机器人 再发送该指令。

## 5. 客户端

需要把以下文件随 Element 品牌镜像一起发布：

- `context/branding/ai-assistant.js`
- `context/branding/ai-assistant.css`
- `context/branding/patch.js`（新增加载入口）

重新构建 Element 镜像并重启 `lingtong-element`。客户端默认访问
`http://<当前页面主机>:30181`；如使用 HTTPS 或反向代理，可在页面里设置
`window.LT_AI_API_BASE = '/llm-api'`，并把该路径反代到机器人 8099 端口。

## 6. 接口

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/health` | 无 | 健康检查、机器人 ID、模型概况 |
| GET | `/api/config` | Matrix 登录令牌 | 脱敏配置 + 是否管理员 |
| PUT | `/api/config` | Matrix 管理员令牌 | 保存配置 |
| POST | `/api/test` | Matrix 管理员令牌 | 测试大模型连通性 |

管理员判定通过 Synapse `/_synapse/admin/v1/whoami` 完成；需要放开给所有登录用户时
设置 `SETTINGS_ALLOW_ALL=true`。

## 7. 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `MATRIX_HOMESERVER` | `http://127.0.0.1:8008` | 容器内 Synapse 地址 |
| `MATRIX_SERVER_NAME` | 从地址推导 | Matrix 身份域，如 `192.168.11.37` |
| `MATRIX_BOT_USERNAME` | `ai-assistant` | 机器人用户名 |
| `MATRIX_BOT_PASSWORD` | 自动生成 | 机器人密码 |
| `MATRIX_ACCESS_TOKEN` | 空 | 也可直接提供访问令牌 |
| `MATRIX_ALLOW_REGISTRATION` | `true` | 登录失败时是否尝试自助注册 |
| `BOT_DISPLAY_NAME` | `AI 助手` | 机器人昵称 |
| `DEFAULT_ROOM_ALIAS` | `#default:<server>` | 可选：启动时加入的公共房间，便于被搜到 |
| `WELCOME_ENABLED` | `true` | 被邀请进会话时是否发送欢迎语 |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | 空 | 大模型默认配置 |
| `LLM_TEMPERATURE` / `LLM_MAX_TOKENS` / `LLM_CONTEXT_MESSAGES` | `0.7` / `2048` / `20` | 生成参数 |
| `ELEMENT_ORIGIN` | `*` | 设置 API 允许的来源，建议填 Element 地址 |
| `SETTINGS_ALLOW_ALL` | `false` | 是否允许非管理员修改配置 |
| `DATA_DIR` | `/data` | 配置与会话持久化目录 |
| `PORT` | `8099` | 设置 API 端口 |

## 8. 注意

- **端到端加密**：机器人不实现 Olm/Megolm，无法读取加密房间的消息。请使用未加密的
  私聊/群聊；遇到加密会话时机器人会提示一次。
- **端口**：设置 API 默认映射到宿主机 `30181`，客户端需要能访问。
- **安全**：API Key 只保存在服务端，接口返回脱敏值；修改配置要求 Synapse 管理员。
