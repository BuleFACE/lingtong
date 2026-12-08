"""极简 Matrix 客户端（仅标准库）。

只实现机器人需要的接口：登录/注册、同步、发消息、房间成员、账号数据。
"""

import json
import os
import time
import uuid
from urllib import error as urlerror
from urllib import parse as urlparse
from urllib import request as urlrequest

SYNC_FILTER = {
    "presence": {"types": []},
    "room": {
        "timeline": {"limit": 50},
        "state": {"lazy_load_members": True},
    },
}


class MatrixError(Exception):
    def __init__(self, status, errcode, message, body=None):
        super().__init__(message or errcode or "Matrix 请求失败")
        self.status = status
        self.errcode = errcode or ""
        self.message = message or ""
        self.body = body


def _quote(value):
    return urlparse.quote(str(value), safe="")


def _txn(prefix):
    return "%s-%d-%s" % (prefix, int(time.time() * 1000), uuid.uuid4().hex[:8])


class MatrixClient:
    def __init__(
        self,
        homeserver,
        server_name,
        username,
        password,
        data_dir,
        access_token=None,
        allow_registration=True,
        logger=print,
    ):
        self.homeserver = homeserver.rstrip("/")
        self.server_name = server_name
        self.username = username
        self.password = password
        self.data_dir = data_dir
        self.access_token = access_token or ""
        self.allow_registration = allow_registration
        self.log = logger
        self.user_id = ""
        self.device_id = ""
        self._session_path = os.path.join(data_dir, "bot-session.json")
        os.makedirs(data_dir, exist_ok=True)

    # ---------- HTTP ----------

    def request(self, method, path, body=None, params=None, token=None, timeout=60):
        url = self.homeserver + path
        if params:
            url += "?" + urlparse.urlencode(params)
        data = None
        headers = {"Accept": "application/json"}
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json; charset=utf-8"
        auth = token if token is not None else self.access_token
        if auth:
            headers["Authorization"] = "Bearer " + auth
        req = urlrequest.Request(url, data=data, headers=headers, method=method)
        try:
            with urlrequest.urlopen(req, timeout=timeout) as resp:
                raw = resp.read()
                if not raw:
                    return {}
                return json.loads(raw.decode("utf-8"))
        except urlerror.HTTPError as exc:
            raw = b""
            try:
                raw = exc.read()
            except Exception:
                pass
            payload = {}
            try:
                payload = json.loads(raw.decode("utf-8")) if raw else {}
            except ValueError:
                payload = {}
            raise MatrixError(
                exc.code,
                payload.get("errcode"),
                payload.get("error") or ("HTTP %s" % exc.code),
                payload,
            )
        except urlerror.URLError as exc:
            raise MatrixError(0, "NETWORK_ERROR", "无法连接 Matrix 服务器：%s" % exc.reason)

    # ---------- 身份 ----------

    def login(self):
        if self.access_token:
            info = self.whoami(self.access_token)
            self.user_id = info.get("user_id", "")
            self.device_id = info.get("device_id", "")
            self.log("使用配置的访问令牌登录：%s" % self.user_id)
            return self

        session = self._read_session()
        if session:
            try:
                info = self.whoami(session["accessToken"])
                self.access_token = session["accessToken"]
                self.user_id = info.get("user_id") or session.get("userId", "")
                self.device_id = info.get("device_id") or session.get("deviceId", "")
                self.log("复用已保存的机器人会话：%s" % self.user_id)
                return self
            except MatrixError:
                self.log("已保存的机器人会话失效，重新登录")

        try:
            return self._login_with_password()
        except MatrixError as exc:
            if exc.status in (400, 403) and self.allow_registration:
                self.log("机器人账号登录失败（%s），尝试自助注册" % exc.message)
                return self._register()
            raise

    def _login_with_password(self):
        body = {
            "type": "m.login.password",
            "identifier": {"type": "m.id.user", "user": self.username},
            "password": self.password,
            "initial_device_display_name": "令通 AI 助手",
        }
        data = self.request("POST", "/_matrix/client/v3/login", body=body)
        self.access_token = data.get("access_token", "")
        self.user_id = data.get("user_id", "")
        self.device_id = data.get("device_id", "")
        if not self.access_token:
            raise MatrixError(0, "LOGIN_FAILED", "登录响应中没有 access_token")
        self._save_session()
        self.log("机器人登录成功：%s" % self.user_id)
        return self

    def _register(self):
        body = {
            "username": self.username,
            "password": self.password,
            "auth": {"type": "m.login.dummy"},
            "initial_device_display_name": "令通 AI 助手",
            "inhibit_login": False,
        }
        try:
            data = self.request(
                "POST", "/_matrix/client/v3/register?kind=user", body=body
            )
        except MatrixError as exc:
            if exc.errcode in ("M_USER_IN_USE", "M_EXCLUSIVE"):
                return self._login_with_password()
            if exc.status == 401:
                raise MatrixError(
                    exc.status,
                    exc.errcode,
                    "自助注册需要验证步骤（如验证码/邮箱），请先在服务端创建机器人账号",
                )
            raise
        self.access_token = data.get("access_token", "")
        self.user_id = data.get("user_id", "")
        self.device_id = data.get("device_id", "")
        if not self.access_token:
            raise MatrixError(0, "REGISTER_FAILED", "注册响应中没有 access_token")
        self._save_session()
        self.log("机器人自助注册成功：%s" % self.user_id)
        return self

    def whoami(self, token):
        return self.request("GET", "/_matrix/client/v3/account/whoami", token=token)

    def synapse_admin_whoami(self, token):
        return self.request("GET", "/_synapse/admin/v1/whoami", token=token)

    def set_display_name(self, name):
        path = "/_matrix/client/v3/profile/%s/displayname" % _quote(self.user_id)
        return self.request("PUT", path, body={"displayname": name})

    # ---------- 会话持久化 ----------

    def _read_session(self):
        try:
            with open(self._session_path, "r", encoding="utf-8") as fh:
                data = json.load(fh)
            if data.get("accessToken"):
                return data
        except (OSError, ValueError):
            pass
        return None

    def _save_session(self):
        payload = {
            "accessToken": self.access_token,
            "userId": self.user_id,
            "deviceId": self.device_id,
            "homeserver": self.homeserver,
        }
        tmp = self._session_path + ".tmp"
        try:
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump(payload, fh)
            try:
                os.chmod(tmp, 0o600)
            except OSError:
                pass
            os.replace(tmp, self._session_path)
        except OSError as exc:
            self.log("保存机器人会话失败：%s" % exc)

    # ---------- 同步与房间 ----------

    def sync(self, since=None, timeout_ms=30000):
        params = {
            "timeout": str(timeout_ms),
            "filter": json.dumps(SYNC_FILTER, ensure_ascii=False),
        }
        if since:
            params["since"] = since
        return self.request(
            "GET",
            "/_matrix/client/v3/sync",
            params=params,
            timeout=(timeout_ms / 1000.0) + 20,
        )

    def join_room(self, room_id_or_alias):
        path = "/_matrix/client/v3/join/%s" % _quote(room_id_or_alias)
        return self.request("POST", path, body={})

    def get_joined_members(self, room_id):
        path = "/_matrix/client/v3/rooms/%s/joined_members" % _quote(room_id)
        return self.request("GET", path).get("joined", {})

    def get_room_messages(self, room_id, limit=30):
        path = "/_matrix/client/v3/rooms/%s/messages" % _quote(room_id)
        data = self.request(
            "GET", path, params={"dir": "b", "limit": str(limit)}, timeout=45
        )
        return data.get("chunk", [])

    def send_text(self, room_id, text, msgtype="m.text"):
        path = "/_matrix/client/v3/rooms/%s/send/m.room.message/%s" % (
            _quote(room_id),
            _txn("lt-bot"),
        )
        return self.request(
            "PUT", path, body={"msgtype": msgtype, "body": text}, timeout=30
        )

    def send_typing(self, room_id, typing, timeout_ms=30000):
        path = "/_matrix/client/v3/rooms/%s/typing/%s" % (
            _quote(room_id),
            _quote(self.user_id),
        )
        try:
            self.request(
                "PUT",
                path,
                body={"typing": bool(typing), "timeout": timeout_ms},
                timeout=10,
            )
        except MatrixError:
            pass
