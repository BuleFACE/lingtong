"""设置与健康检查 HTTP API。

接口（供 Element 设置面板调用）：
  GET  /api/health     公开，返回机器人与模型配置概况
  GET  /api/config     需 Matrix 登录令牌，返回脱敏配置
  PUT  /api/config     需 Matrix 管理员令牌，保存配置
  POST /api/test       需 Matrix 管理员令牌，测试大模型连通性

鉴权：使用调用方自己的 Matrix access_token；通过 Synapse
/_synapse/admin/v1/whoami 判断是否为服务器管理员。
"""

import json
import logging
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import llm_client
from matrix_api import MatrixError

log = logging.getLogger("llm-bot.api")

MAX_BODY = 64 * 1024


class AdminServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, settings, matrix, bot_user_id, allow_all=False,
                 allowed_origin="*"):
        super().__init__(address, AdminHandler)
        self.settings = settings
        self.matrix = matrix
        self.bot_user_id = bot_user_id
        self.allow_all = allow_all
        self.allowed_origin = allowed_origin


class AdminHandler(BaseHTTPRequestHandler):
    server_version = "LingTongLLMBot/1.0"

    # ---------- 基础响应 ----------

    def log_message(self, fmt, *args):
        log.info("%s - %s", self.address_string(), fmt % args)

    def _cors(self):
        origin = self.headers.get("Origin") or ""
        allowed = self.server.allowed_origin
        if allowed == "*":
            value = origin or "*"
        else:
            value = origin if origin in [o.strip() for o in allowed.split(",")] else allowed
        if value:
            self.send_header("Access-Control-Allow-Origin", value)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, PUT, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Max-Age", "600")

    def _send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def _send_empty(self, status):
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self._cors()
        self.end_headers()

    # ---------- 请求解析 ----------

    def _read_json(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            raise ValueError("Content-Length 无效")
        if length <= 0:
            return {}
        if length > MAX_BODY:
            raise ValueError("请求体过大")
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            raise ValueError("请求体不是合法 JSON")
        if not isinstance(data, dict):
            raise ValueError("请求体必须是 JSON 对象")
        return data

    def _auth(self):
        header = self.headers.get("Authorization") or ""
        if not header.lower().startswith("bearer "):
            return None
        token = header[7:].strip()
        if not token:
            return None
        try:
            info = self.server.matrix.whoami(token)
        except MatrixError:
            return None
        user_id = info.get("user_id") or ""
        if not user_id:
            return None
        is_admin = False
        try:
            admin_info = self.server.matrix.synapse_admin_whoami(token)
            is_admin = bool(admin_info.get("is_admin"))
        except MatrixError:
            is_admin = False
        if self.server.allow_all:
            is_admin = True
        return {"user_id": user_id, "is_admin": is_admin}

    # ---------- 路由 ----------

    def do_OPTIONS(self):
        self._send_empty(204)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/health":
            cfg = self.server.settings.raw()
            return self._send_json(
                200,
                {
                    "ok": True,
                    "botUserId": self.server.bot_user_id,
                    "model": cfg.get("model") or "",
                    "hasApiKey": bool(cfg.get("apiKey")),
                    "configured": bool(cfg.get("baseUrl") and cfg.get("model")),
                },
            )
        if path == "/api/config":
            auth = self._auth()
            if not auth:
                return self._send_json(401, {"ok": False, "error": "未登录或令牌无效"})
            return self._send_json(
                200,
                {
                    "ok": True,
                    "config": self.server.settings.public(),
                    "isAdmin": auth["is_admin"],
                    "botUserId": self.server.bot_user_id,
                },
            )
        return self._send_json(404, {"ok": False, "error": "接口不存在"})

    def do_PUT(self):
        path = self.path.split("?", 1)[0]
        if path != "/api/config":
            return self._send_json(404, {"ok": False, "error": "接口不存在"})
        auth = self._auth()
        if not auth:
            return self._send_json(401, {"ok": False, "error": "未登录或令牌无效"})
        if not auth["is_admin"]:
            return self._send_json(403, {"ok": False, "error": "只有服务器管理员可以修改配置"})
        try:
            body = self._read_json()
            public = self.server.settings.update(body)
        except ValueError as exc:
            return self._send_json(400, {"ok": False, "error": str(exc)})
        except Exception as exc:  # noqa: BLE001
            log.exception("保存大模型配置失败")
            return self._send_json(500, {"ok": False, "error": "保存失败：%s" % exc})
        log.info("用户 %s 更新了大模型配置", auth["user_id"])
        return self._send_json(
            200,
            {
                "ok": True,
                "config": public,
                "isAdmin": True,
                "botUserId": self.server.bot_user_id,
            },
        )

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path != "/api/test":
            return self._send_json(404, {"ok": False, "error": "接口不存在"})
        auth = self._auth()
        if not auth:
            return self._send_json(401, {"ok": False, "error": "未登录或令牌无效"})
        if not auth["is_admin"]:
            return self._send_json(403, {"ok": False, "error": "只有服务器管理员可以测试配置"})
        try:
            body = self._read_json()
        except ValueError as exc:
            return self._send_json(400, {"ok": False, "error": str(exc)})
        stored = self.server.settings.raw()
        override = dict(stored)
        for key in ("baseUrl", "model", "temperature", "maxTokens", "apiKey"):
            if key not in body:
                continue
            value = body[key]
            if key == "apiKey" and (value is None or "****" in str(value)):
                continue
            override[key] = value
        if not override.get("baseUrl"):
            return self._send_json(400, {"ok": False, "error": "请先填写接口地址"})
        if not override.get("model"):
            return self._send_json(400, {"ok": False, "error": "请先填写模型名称"})
        try:
            reply, latency = llm_client.test_connection(override)
        except llm_client.LLMError as exc:
            return self._send_json(400, {"ok": False, "error": str(exc)})
        except Exception as exc:  # noqa: BLE001
            log.exception("测试大模型连接失败")
            return self._send_json(500, {"ok": False, "error": "测试失败：%s" % exc})
        return self._send_json(
            200,
            {
                "ok": True,
                "latencyMs": latency,
                "reply": reply,
                "model": override.get("model"),
            },
        )
