"""令通「我的文件」服务 + OnlyOffice 文档服务对接。

职责（全部使用 Python 标准库，可离线部署）：
  1) 把聊天里收到的 Matrix 媒体文件（mxc://）转存为当前用户的「我的文件」；
  2) 提供我的文件列表 / 内容下载 / 删除；
  3) 为 OnlyOffice 生成编辑器配置（key / documentUrl / callbackUrl，口径参考
     coor-netdisk 的 DocumentManagerServiceImpl#getDocumentInfo）；
  4) 接收 OnlyOffice 保存回调，status=2/6 时下载新文件覆盖原文件；
  5) 聊天里的文档不转存也能只读预览（临时文件，不进入我的文件列表）。

鉴权：调用方自带 Matrix access_token，服务端用 /_matrix/client/v3/account/whoami
     换取 user_id；文件按 user_id 隔离。docservice 拉取文件与回调走集群内地址，
     用一次性 token 校验，不暴露给浏览器。

接口（前缀 /files-api）：
  GET    /files-api/health                       公开健康检查
  GET    /files-api/config                      前端配置（OnlyOffice api.js 同源前缀等）
  GET    /files-api/files                       我的文件列表
  POST   /files-api/files/save-from-chat         转存聊天文件
  POST   /files-api/files/upload                 上传已解密的聊天附件（E2EE 房间）
  GET    /files-api/files/{id}/content           浏览器下载文件内容
  DELETE /files-api/files/{id}                  删除
  POST   /files-api/office/preview-chat          聊天文件只读预览配置
  POST   /files-api/office/preview-data          加密附件（客户端解密后）只读预览配置
  POST   /files-api/office/chat-edit             聊天文件协同编辑配置（房间共享副本）
  POST   /files-api/office/chat-edit-data        加密附件协同编辑（客户端解密后上传）
  GET    /files-api/office/config/{id}?mode=     我的文件预览/编辑配置
  GET    /files-api/office/download/{key}/{token}   供 docservice 拉取原文
  POST   /files-api/office/callback/{key}/{token}   OnlyOffice 保存回调
"""

import base64
import hashlib
import hmac
import json
import logging
import mimetypes
import os
import re
import secrets
import sqlite3
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LOG_FORMAT = "%(asctime)s %(levelname)s %(name)s: %(message)s"
logging.basicConfig(level=logging.INFO, format=LOG_FORMAT)
log = logging.getLogger("office-files")


def env(name, default=""):
    value = os.environ.get(name)
    return default if value is None or value == "" else value


def env_bool(name, default=False):
    value = os.environ.get(name)
    if value is None or value == "":
        return default
    return value.strip().lower() in ("1", "true", "yes", "on")


def env_int(name, default):
    try:
        return int(env(name, str(default)))
    except ValueError:
        return default


PORT = env_int("PORT", 8090)
DATA_DIR = env("DATA_DIR", "/data")
MATRIX_HOMESERVER = env("MATRIX_HOMESERVER", "http://matrix-synapse:8008").rstrip("/")
# 文件服务在集群内可被 OnlyOffice docservice 直接访问的地址（不经过 Ingress/TLS）
SELF_INTERNAL_BASE = env("SELF_INTERNAL_BASE", "http://lt-office-files:8090").rstrip("/")
# OnlyOffice 服务在集群内的地址；回调里返回的下载 url 若是外部地址则改写到此处
OFFICE_INTERNAL_BASE = env("OFFICE_INTERNAL_BASE", "http://lt-onlyoffice:80").rstrip("/")
# OnlyOffice 对外暴露的完整前缀（含 /officeserver），用于把回调 url 改写回集群内
OFFICE_PUBLIC_BASE = env("OFFICE_PUBLIC_BASE", "").rstrip("/")
# 浏览器加载 DocsAPI 的同源前缀（Ingress 反代路径，避开 CSP script-src 'self'）
OFFICE_API_BASE = env("OFFICE_API_BASE", "/officeserver/")
OFFICE_JWT_ENABLED = env_bool("OFFICE_JWT_ENABLED", False)
OFFICE_JWT_SECRET = env("OFFICE_JWT_SECRET", "")
OFFICE_LANG = env("OFFICE_LANG", "zh-CN")
MAX_BODY = 1024 * 1024
MAX_FILE_SIZE = env_int("MAX_FILE_SIZE", 200 * 1024 * 1024)
DOWNLOAD_TIMEOUT = env_int("DOWNLOAD_TIMEOUT", 60)
SESSION_TTL = env_int("SESSION_TTL", 24 * 3600)
TOKEN_CACHE_TTL = 300
# 关闭编辑器后 docservice 才异步回调保存；预览/下载要等这次保存落盘，
# 否则「保存退出后立即预览」会读到保存前的旧文件。
SAVE_WAIT = env_int("SAVE_WAIT", 20)
# 配置已下发但编辑器一直没连上（用户立刻关掉）时，这段等待后不再阻塞预览
EDIT_OPENING_TTL = env_int("EDIT_OPENING_TTL", 60)

FILES_DIR = os.path.join(DATA_DIR, "files")
DB_PATH = os.path.join(DATA_DIR, "office-files.db")
API_PREFIX = "/files-api"
# 聊天文档共享副本的归属：不挂在某个用户下，而是挂在房间维度，
# 同一房间成员打开同一条文件消息时复用同一份文件，OnlyOffice 才能协同编辑。
ROOM_OWNER_PREFIX = "room:"

# OnlyOffice 9.3 支持的常见格式（编辑只开放 OOXML；其余只读打开）
DOCUMENT_TYPES = {
    "doc": "word", "docx": "word", "odt": "word", "rtf": "word", "txt": "word",
    "htm": "word", "html": "word", "epub": "word", "pdf": "pdf",
    "xls": "cell", "xlsx": "cell", "ods": "cell", "csv": "cell",
    "ppt": "slide", "pptx": "slide", "odp": "slide",
}
EDITABLE_EXTS = {"docx", "xlsx", "pptx"}
# 默认 MIME，避免 mimetypes 在不同系统上结果不一致
MIME_BY_EXT = {
    "doc": "application/msword",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xls": "application/vnd.ms-excel",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "ppt": "application/vnd.ms-powerpoint",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "pdf": "application/pdf",
    "txt": "text/plain", "csv": "text/csv", "rtf": "application/rtf",
    "odt": "application/vnd.oasis.opendocument.text",
    "ods": "application/vnd.oasis.opendocument.spreadsheet",
    "odp": "application/vnd.oasis.opendocument.presentation",
}

_token_cache = {}
# 正在编辑中的文档会话：key -> {file_id, user_id, since}
# OnlyOffice 关闭编辑器（destroyEditor / 断开连接）后才回调保存，回调落盘前
# 文件仍是旧内容。打开只读预览或下载时先等这些会话收尾，避免数据不一致。
_save_cv = threading.Condition()
_edit_sessions = {}
# 同一聊天文件的首个协作者正在下载原文件时，其余请求排队等待，
# 避免多个用户同时打开同一条消息时各自创建一份副本。
_chat_locks = {}
_chat_locks_guard = threading.Lock()


# ---------------------------------------------------------------- 存储

@contextmanager
def db():
    """autocommit 连接，退出时确保关闭。

    必须用 autocommit（isolation_level=None）：编辑器配置返回后，OnlyOffice
    docservice 会立刻回拉 document.url、保存时立刻触发 callback。若依赖
    `with` 退出时才 commit，响应已发出但事务未提交，新连接查不到刚写入的
    session，document.url 会 404（文档会话不存在）。同样地，显式关闭连接
    避免 sqlite3.Connection 作为上下文管理器时不 close 导致的连接泄漏。
    """
    conn = sqlite3.connect(DB_PATH, timeout=15, isolation_level=None)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        yield conn
    finally:
        conn.close()


def init_db():
    os.makedirs(FILES_DIR, exist_ok=True)
    with db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS files (
                id          TEXT PRIMARY KEY,
                user_id     TEXT NOT NULL,
                name        TEXT NOT NULL,
                size        INTEGER NOT NULL DEFAULT 0,
                mime        TEXT NOT NULL DEFAULT '',
                ext         TEXT NOT NULL DEFAULT '',
                source_mxc  TEXT NOT NULL DEFAULT '',
                room_id     TEXT NOT NULL DEFAULT '',
                event_id    TEXT NOT NULL DEFAULT '',
                is_temp     INTEGER NOT NULL DEFAULT 0,
                created_at  INTEGER NOT NULL,
                updated_at  INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_files_user ON files(user_id, is_temp, updated_at);
            CREATE TABLE IF NOT EXISTS sessions (
                key            TEXT PRIMARY KEY,
                file_id        TEXT NOT NULL,
                user_id        TEXT NOT NULL,
                mode           TEXT NOT NULL,
                download_token TEXT NOT NULL,
                created_at     INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_sessions_file ON sessions(file_id);
            -- 聊天文件消息 -> 房间共享可编辑副本。
            -- 同一条消息（room_id + event_id）只对应一份文件，房间成员打开后
            -- 使用相同的 OnlyOffice document.key，实现多人实时协同编辑。
            CREATE TABLE IF NOT EXISTS chat_docs (
                room_id    TEXT NOT NULL,
                event_id   TEXT NOT NULL,
                file_id    TEXT NOT NULL,
                name       TEXT NOT NULL DEFAULT '',
                created_by TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (room_id, event_id)
            );
            CREATE INDEX IF NOT EXISTS idx_chat_docs_file ON chat_docs(file_id);
            """
        )


def safe_name(name):
    name = os.path.basename(str(name or "").replace("\\", "/"))
    name = re.sub(r"[\x00-\x1f\x7f]", "", name).strip()
    return name[:180] or "document"


def ext_of(name):
    tail = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    return tail if re.fullmatch(r"[a-z0-9]{1,8}", tail or "") else ""


def can_edit_name(name):
    return ext_of(name) in EDITABLE_EXTS


def mime_of(name, declared=""):
    ext = ext_of(name)
    if declared and not declared.startswith("application/octet-stream"):
        return declared
    return MIME_BY_EXT.get(ext) or mimetypes.guess_type(name)[0] or "application/octet-stream"


def disk_path(file_id):
    return os.path.join(FILES_DIR, file_id)


def file_row(conn, file_id, user_id=None, allow_temp=False):
    row = conn.execute("SELECT * FROM files WHERE id=?", (file_id,)).fetchone()
    if not row:
        return None
    if user_id is not None and row["user_id"] != user_id:
        return None
    if not allow_temp and row["is_temp"]:
        return None
    return row


def insert_file(conn, user_id, name, size, mime, source_mxc="", room_id="", event_id="", is_temp=0):
    file_id = uuid.uuid4().hex
    now = int(time.time())
    conn.execute(
        "INSERT INTO files(id,user_id,name,size,mime,ext,source_mxc,room_id,event_id,is_temp,created_at,updated_at)"
        " VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        (file_id, user_id, safe_name(name), size, mime, ext_of(name), source_mxc,
         room_id, event_id, is_temp, now, now),
    )
    return file_id


def public_file(row):
    return {
        "id": row["id"],
        "name": row["name"],
        "size": row["size"],
        "mime": row["mime"],
        "ext": row["ext"],
        "roomId": row["room_id"],
        "eventId": row["event_id"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "editable": row["ext"] in EDITABLE_EXTS,
        "previewable": row["ext"] in DOCUMENT_TYPES,
    }


def chat_doc_row(conn, room_id, event_id):
    return conn.execute(
        "SELECT * FROM chat_docs WHERE room_id=? AND event_id=?", (room_id, event_id)
    ).fetchone()


def chat_doc_key(room_id, event_id):
    """聊天文档在 OnlyOffice 里的稳定 document.key。

    必须对同一条消息稳定：不同用户、不同时间打开都拿到同一个 key，
    docservice 才会把他们放进同一个协同编辑会话。同时加上 chat- 前缀，
    与「我的文件」里按会话随机生成的 key 区分开。
    """
    digest = hashlib.sha256((room_id + "\n" + event_id).encode("utf-8")).hexdigest()
    return "chat-" + digest[:40]


def chat_doc_lock(room_id, event_id):
    key = room_id + "\n" + event_id
    with _chat_locks_guard:
        return _chat_locks.setdefault(key, threading.Lock())


def room_joined(token, room_id, user_id):
    """用调用者自己的 access_token 校验是否仍在房间内。

    聊天附件只对房间成员可见；协同编辑会把文件落到服务端，
    必须确认调用者有该房间的访问权，不能只凭前端传入的 roomId。
    """
    if not token or not user_id or not room_id.startswith("!"):
        return False
    try:
        url = "%s/_matrix/client/v3/rooms/%s/joined_members" % (
            MATRIX_HOMESERVER, urllib.parse.quote(room_id, safe=""))
        status, _, body = http_request(url, token=token, timeout=10)
        if status != 200:
            return False
        joined = json.loads(body.decode("utf-8")).get("joined") or {}
        return user_id in joined
    except Exception as exc:  # noqa: BLE001
        log.warning("joined_members failed room=%s: %s", room_id, exc)
        return False


def purge_expired(conn):
    cutoff = int(time.time()) - SESSION_TTL
    stale = conn.execute("SELECT key,file_id FROM sessions WHERE created_at < ?", (cutoff,)).fetchall()
    for s in stale:
        conn.execute("DELETE FROM sessions WHERE key=?", (s["key"],))
    # 清理过期临时文件（聊天只读预览产生）
    temps = conn.execute(
        "SELECT id FROM files WHERE is_temp=1 AND created_at < ?", (cutoff,)
    ).fetchall()
    for t in temps:
        conn.execute("DELETE FROM files WHERE id=?", (t["id"],))
        try:
            os.remove(disk_path(t["id"]))
        except OSError:
            pass


# ---------------------------------------------------------------- Matrix 鉴权与媒体

def http_request(url, token=None, method="GET", data=None, headers=None, timeout=DOWNLOAD_TIMEOUT):
    req_headers = dict(headers or {})
    if token:
        req_headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(url, data=data, method=method, headers=req_headers)
    # 内网自签证书场景：OnlyOffice 回调 url 可能是 https 且证书不受信
    ctx = ssl._create_unverified_context()
    with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
        return resp.status, dict(resp.headers), resp.read()


def user_id_for_token(token):
    if not token:
        return None
    cached = _token_cache.get(token)
    if cached and cached[1] > time.time():
        return cached[0]
    try:
        status, _, body = http_request(
            MATRIX_HOMESERVER + "/_matrix/client/v3/account/whoami", token=token, timeout=10
        )
        if status != 200:
            return None
        user_id = json.loads(body.decode("utf-8")).get("user_id")
        if user_id:
            if len(_token_cache) > 1000:
                _token_cache.clear()
            _token_cache[token] = (user_id, time.time() + TOKEN_CACHE_TTL)
            return user_id
    except Exception as exc:  # noqa: BLE001 - 网络/解析失败一律视为未登录
        log.warning("whoami failed: %s", exc)
    return None


def bearer(handler):
    raw = handler.headers.get("Authorization") or ""
    if raw.lower().startswith("bearer "):
        return raw[7:].strip()
    return handler.headers.get("X-Matrix-Token") or ""


def download_mxc(mxc, token, dest):
    """下载 Matrix 媒体到 dest。优先认证媒体端点，回退到旧版媒体端点。"""
    parsed = urllib.parse.urlparse(mxc)
    if parsed.scheme != "mxc" or not parsed.netloc or not parsed.path.strip("/"):
        raise ValueError("不是合法的 mxc 地址")
    server, media_id = parsed.netloc, parsed.path.lstrip("/")
    media_id = urllib.parse.quote(media_id, safe="")
    server_q = urllib.parse.quote(server, safe="")
    urls = [
        "%s/_matrix/client/v1/media/download/%s/%s" % (MATRIX_HOMESERVER, server_q, media_id),
        "%s/_matrix/media/v3/download/%s/%s" % (MATRIX_HOMESERVER, server_q, media_id),
    ]
    last_error = None
    for url in urls:
        try:
            status, _, body = http_request(url, token=token, timeout=DOWNLOAD_TIMEOUT)
            if status == 200 and body:
                if len(body) > MAX_FILE_SIZE:
                    raise ValueError("文件超过大小限制")
                tmp = dest + ".part"
                with open(tmp, "wb") as fh:
                    fh.write(body)
                os.replace(tmp, dest)
                return len(body)
            last_error = "HTTP %s" % status
        except Exception as exc:  # noqa: BLE001
            last_error = str(exc)
            continue
    raise RuntimeError("下载 Matrix 媒体失败: %s" % last_error)


def ensure_chat_doc(room_id, event_id, user_id, token, name, mime, mxc="", data=None):
    """获取（必要时创建）聊天消息对应的房间共享副本。

    - 同一条消息只创建一次；后续打开直接复用，编辑保存也写回这份文件。
    - 加密房间附件由客户端解密后以 data 传入，避免服务端保存密文。
    - 文件归属为 room:<roomId>，不会出现在任何人的「我的文件」列表里。
    """
    lock = chat_doc_lock(room_id, event_id)
    with lock:
        with db() as conn:
            doc = chat_doc_row(conn, room_id, event_id)
            if doc:
                row = file_row(conn, doc["file_id"], allow_temp=True)
                if row:
                    return row
                # 数据卷被清理等异常情况下文件已丢失，删掉映射后按原消息重建。
                conn.execute("DELETE FROM chat_docs WHERE room_id=? AND event_id=?",
                             (room_id, event_id))
            file_id = insert_file(
                conn, ROOM_OWNER_PREFIX + room_id, name,
                len(data) if data is not None else 0, mime,
                source_mxc=mxc, room_id=room_id, event_id=event_id,
            )
        try:
            if data is not None:
                size = len(data)
                tmp = disk_path(file_id) + ".part"
                with open(tmp, "wb") as fh:
                    fh.write(data)
                os.replace(tmp, disk_path(file_id))
            else:
                size = download_mxc(mxc, token, disk_path(file_id))
        except Exception:
            with db() as conn:
                conn.execute("DELETE FROM files WHERE id=?", (file_id,))
            try:
                os.remove(disk_path(file_id))
            except OSError:
                pass
            raise
        now = int(time.time())
        with db() as conn:
            conn.execute("UPDATE files SET size=?, updated_at=? WHERE id=?",
                         (size, now, file_id))
            conn.execute(
                "INSERT OR REPLACE INTO chat_docs"
                "(room_id,event_id,file_id,name,created_by,created_at,updated_at)"
                " VALUES(?,?,?,?,?,?,?)",
                (room_id, event_id, file_id, name, user_id, now, now),
            )
            return file_row(conn, file_id, allow_temp=True)


# ---------------------------------------------------------------- OnlyOffice 配置

def _b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def jwt_sign(payload):
    header = _b64(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    body = _b64(json.dumps(payload, separators=(",", ":")).encode())
    signing = (header + "." + body).encode("ascii")
    sig = _b64(hmac.new(OFFICE_JWT_SECRET.encode(), signing, hashlib.sha256).digest())
    return header + "." + body + "." + sig


def jwt_payload(token):
    try:
        parts = token.split(".")
        if len(parts) != 3:
            return None
        signing = (parts[0] + "." + parts[1]).encode("ascii")
        expect = _b64(hmac.new(OFFICE_JWT_SECRET.encode(), signing, hashlib.sha256).digest())
        if not hmac.compare_digest(expect, parts[2]):
            return None
        raw = parts[1] + "=" * (-len(parts[1]) % 4)
        return json.loads(base64.urlsafe_b64decode(raw).decode("utf-8"))
    except Exception:  # noqa: BLE001
        return None


def display_name(user_id):
    local = (user_id or "").split(":", 1)[0].lstrip("@")
    return local or "user"


def make_session(conn, row, user_id, mode):
    key = uuid.uuid4().hex
    token = secrets.token_urlsafe(24)
    conn.execute(
        "INSERT INTO sessions(key,file_id,user_id,mode,download_token,created_at) VALUES(?,?,?,?,?,?)",
        (key, row["id"], user_id, mode, token, int(time.time())),
    )
    return key, token


def make_shared_session(conn, row, user_id, mode, key):
    """复用固定的 document.key 与下载令牌，让多次打开落到同一个协同会话。"""
    existing = conn.execute("SELECT * FROM sessions WHERE key=?", (key,)).fetchone()
    if existing and existing["file_id"] == row["id"]:
        if existing["mode"] != mode:
            conn.execute("UPDATE sessions SET mode=? WHERE key=?", (mode, key))
        return key, existing["download_token"]
    if existing:
        # 文件被重建（例如共享副本丢失后从聊天消息重新生成），旧会话作废。
        conn.execute("DELETE FROM sessions WHERE key=?", (key,))
        finish_edit_session(key)
    token = secrets.token_urlsafe(24)
    conn.execute(
        "INSERT INTO sessions(key,file_id,user_id,mode,download_token,created_at) VALUES(?,?,?,?,?,?)",
        (key, row["id"], user_id, mode, token, int(time.time())),
    )
    return key, token


def begin_edit_session(key, row, user_id, opening=False):
    """登记一个编辑会话，直到保存回调到达前都视为「可能正在保存」。

    opening=True 表示仅下发了编辑配置、编辑器还没连上（无任何回调）：
    超过 EDIT_OPENING_TTL 仍无回调就认为编辑器没打开，不再阻塞预览。
    docservice 回调 status=1/6 时改为 confirmed，持续等到收尾回调。
    """
    now = time.time()
    with _save_cv:
        state = _edit_sessions.get(key)
        if state:
            state["since"] = now
            if not opening:
                state["opening_until"] = 0
            return
        # 同一用户重新打开编辑：旧会话已失效，先移除，避免后续预览被永久阻塞
        for k in [k for k, s in _edit_sessions.items()
                  if s["file_id"] == row["id"] and s["user_id"] == user_id]:
            _edit_sessions.pop(k, None)
        _edit_sessions[key] = {
            "file_id": row["id"],
            "user_id": user_id,
            "since": now,
            "opening_until": now + EDIT_OPENING_TTL if opening else 0,
        }
        _save_cv.notify_all()


def finish_edit_session(key):
    with _save_cv:
        if _edit_sessions.pop(key, None) is not None:
            _save_cv.notify_all()


def drop_edit_sessions(file_id):
    with _save_cv:
        for k in [k for k, s in _edit_sessions.items() if s["file_id"] == file_id]:
            _edit_sessions.pop(k, None)
        _save_cv.notify_all()


def wait_for_pending_saves(file_id, user_id, timeout):
    """等待该文件未收尾的编辑保存落盘；返回是否已无待保存会话。"""
    deadline = time.time() + timeout
    with _save_cv:
        while True:
            now = time.time()
            # 下发配置后编辑器始终没连上的会话，按超时丢弃，避免一直阻塞预览
            for k in [k for k, s in _edit_sessions.items()
                      if s.get("opening_until") and now > s["opening_until"]]:
                _edit_sessions.pop(k, None)
            pending = [k for k, s in _edit_sessions.items()
                       if s["file_id"] == file_id and s["user_id"] == user_id]
            if not pending:
                return True
            remaining = deadline - now
            if remaining <= 0:
                return False
            _save_cv.wait(min(remaining, 0.25))


def editor_config(conn, row, user_id, mode, shared_key=None):
    ext = row["ext"]
    if ext not in DOCUMENT_TYPES:
        raise ValueError("不支持的文档格式: %s" % (ext or row["name"]))
    if mode == "edit" and ext not in EDITABLE_EXTS:
        mode = "view"
    if shared_key and mode == "edit":
        key, token = make_shared_session(conn, row, user_id, mode, shared_key)
    else:
        key, token = make_session(conn, row, user_id, mode)
    if mode == "edit":
        # 先登记为「编辑器可能正在打开」：配置下发到 docservice 回调之间有窗口，
        # 期间用户若立即预览，也要等这次编辑会话收尾（或按 opening 超时丢弃）。
        begin_edit_session(key, row, user_id, opening=True)
    document_url = "%s%s/office/download/%s/%s" % (SELF_INTERNAL_BASE, API_PREFIX, key, token)
    callback_url = "%s%s/office/callback/%s/%s" % (SELF_INTERNAL_BASE, API_PREFIX, key, token)
    display = display_name(user_id)
    config = {
        "type": "desktop",
        "width": "100%",
        "height": "100%",
        "documentType": DOCUMENT_TYPES[ext],
        "document": {
            "fileType": ext,
            "key": key,
            "title": row["name"],
            "url": document_url,
            "permissions": {
                "edit": mode == "edit",
                "download": True,
                "print": True,
                "review": False,
                "comment": False,
                "fillForms": mode == "edit",
            },
        },
        "editorConfig": {
            "mode": mode,
            # 明确使用 fast 协同模式：对方输入/光标实时可见，不等到保存才同步。
            "coEditing": {"mode": "fast", "change": True},
            "lang": OFFICE_LANG,
            "user": {"id": user_id, "name": display},
            "customization": {
                "autosave": True,
                "forcesave": False,
                "chat": False,
                "comments": False,
                "help": False,
                "compactToolbar": False,
                "about": False,
                "feedback": False,
            },
        },
    }
    if mode == "edit":
        config["editorConfig"]["callbackUrl"] = callback_url
    if OFFICE_JWT_ENABLED and OFFICE_JWT_SECRET:
        config["token"] = jwt_sign(config)
    return {"config": config, "key": key, "mode": mode, "fileId": row["id"]}


_chat_key_lock = threading.Lock()


def active_chat_key(file_id):
    """返回该共享文件当前仍在编辑的 document.key；没有活动编辑会话时返回 None。"""
    with _save_cv:
        for key, state in _edit_sessions.items():
            if state["file_id"] == file_id and key.startswith("chat-"):
                return key
    return None


def new_chat_key(room_id, doc_id):
    seed = "%s\n%s\n%s\n%s" % (room_id, doc_id, time.time_ns(), secrets.token_hex(8))
    return "chat-" + hashlib.sha256(seed.encode("utf-8")).hexdigest()[:40]


def chat_edit_config(conn, row, user_id, room_id, doc_id):
    """聊天文档协同编辑配置。

    同一份文档只在「已有用户正在编辑」时复用同一个 key；当所有人都已关闭
    编辑器后重新打开，生成新的 key，避免 OnlyOffice 继续命中上一次会话的
    缓存（旧内容/UpdateVersion expired），导致两端看起来不在同一会话。
    """
    with _chat_key_lock:
        key = active_chat_key(row["id"]) or new_chat_key(room_id, doc_id)
        return editor_config(conn, row, user_id, "edit", shared_key=key)


def shared_chat_view(conn, room_id, doc_id, user_id):
    """聊天文档已有协同副本时，预览直接读共享副本，而不是原始消息附件。

    协同编辑保存回调只覆盖 chat_docs 指向的共享副本；如果预览仍然从聊天
    原始 mxc 重新下载，就会看到编辑前的内容，表现为「编辑没有保存」。
    """
    if not room_id or not doc_id:
        return None
    doc = chat_doc_row(conn, room_id, doc_id)
    if not doc:
        return None
    row = file_row(conn, doc["file_id"], allow_temp=True)
    if not row or not os.path.exists(disk_path(row["id"])):
        return None
    # 刚关闭编辑器时保存回调可能还在路上，先等本次用户的编辑会话收尾。
    wait_for_pending_saves(row["id"], user_id, 10)
    result = editor_config(conn, row, user_id, "view")
    result["shared"] = True
    return result


def internalize_callback_url(url):
    """把 OnlyOffice 返回的外部保存地址改写成集群内可直连地址。

    X-Forwarded-Host 会让保存 url 带上 /officeserver 前缀和站点 host，
    也可能出现 http/https 与 ELEMENT_URL 不一致的情况，用正则统一兜底。
    """
    if not url:
        return url
    if OFFICE_PUBLIC_BASE and url.startswith(OFFICE_PUBLIC_BASE):
        return OFFICE_INTERNAL_BASE + url[len(OFFICE_PUBLIC_BASE):]
    match = re.match(r"^https?://[^/]+/officeserver(/.*)?$", url)
    if match:
        return OFFICE_INTERNAL_BASE + (match.group(1) or "/")
    return url


# ---------------------------------------------------------------- HTTP 处理

class Handler(BaseHTTPRequestHandler):
    server_version = "LingTongOfficeFiles/1.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        log.info("%s - %s", self.address_string(), fmt % args)

    # ---------- 基础响应 ----------

    def _cors(self):
        origin = self.headers.get("Origin") or ""
        self.send_header("Access-Control-Allow-Origin", origin or "*")
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Max-Age", "600")

    def _json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def _binary(self, status, data, content_type, filename=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        if filename:
            quoted = urllib.parse.quote(filename)
            self.send_header("Content-Disposition", "inline; filename*=UTF-8''%s" % quoted)
        self._cors()
        self.end_headers()
        self.wfile.write(data)

    def _error(self, status, message):
        self._json(status, {"error": message})

    def _body(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0:
            return {}
        if length > MAX_BODY:
            # 必须把 body 读完，否则 HTTP/1.1 持久连接上的后续请求会错乱
            self.rfile.read(length)
            return {}
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return {}

    def _user(self):
        return user_id_for_token(bearer(self))

    def _parts(self):
        path = urllib.parse.urlparse(self.path).path
        if not path.startswith(API_PREFIX):
            return []
        return [urllib.parse.unquote(p) for p in path[len(API_PREFIX):].split("/") if p]

    def _read_disk(self, file_id):
        with open(disk_path(file_id), "rb") as fh:
            return fh.read()

    # ---------- 路由 ----------

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        parts = self._parts()
        query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        try:
            if parts == ["health"]:
                return self._json(200, {"ok": True, "service": "office-files"})
            if parts == ["config"]:
                if not self._user():
                    return self._error(401, "未登录")
                return self._json(200, {
                    "officeApiBase": OFFICE_API_BASE,
                    "editableExts": sorted(EDITABLE_EXTS),
                    "previewableExts": sorted(DOCUMENT_TYPES.keys()),
                    "maxFileSize": MAX_FILE_SIZE,
                    "jwtEnabled": OFFICE_JWT_ENABLED,
                })
            if parts == ["files"]:
                user_id = self._user()
                if not user_id:
                    return self._error(401, "未登录")
                with db() as conn:
                    rows = conn.execute(
                        "SELECT * FROM files WHERE user_id=? AND is_temp=0 ORDER BY updated_at DESC",
                        (user_id,),
                    ).fetchall()
                return self._json(200, {"files": [public_file(r) for r in rows]})
            if len(parts) == 3 and parts[0] == "files" and parts[2] == "content":
                user_id = self._user()
                if not user_id:
                    return self._error(401, "未登录")
                with db() as conn:
                    row = file_row(conn, parts[1], user_id)
                if not row:
                    return self._error(404, "文件不存在")
                # 刚关闭编辑器时下载/发送到聊天也要读最新内容：等保存回调落盘（超时则返回当前文件）
                wait_for_pending_saves(row["id"], user_id, SAVE_WAIT)
                return self._binary(200, self._read_disk(row["id"]), row["mime"], row["name"])
            if len(parts) == 4 and parts[0] == "office" and parts[1] == "download":
                # 仅供 OnlyOffice docservice 拉取，校验一次性 token，不要求登录态
                key, token = parts[2], parts[3]
                with db() as conn:
                    session = conn.execute(
                        "SELECT * FROM sessions WHERE key=? AND download_token=?", (key, token)
                    ).fetchone()
                    row = file_row(conn, session["file_id"], allow_temp=True) if session else None
                if not session or not row:
                    return self._error(404, "文档会话不存在或已过期")
                try:
                    data = self._read_disk(row["id"])
                except OSError:
                    return self._error(404, "文件已丢失")
                return self._binary(200, data, row["mime"], row["name"])
            if len(parts) == 3 and parts[0] == "office" and parts[1] == "config":
                user_id = self._user()
                if not user_id:
                    return self._error(401, "未登录")
                mode = "edit" if (query.get("mode") or ["view"])[0] == "edit" else "view"
                with db() as conn:
                    row = file_row(conn, parts[2], user_id)
                if not row:
                    return self._error(404, "文件不存在")
                if mode == "view" and not wait_for_pending_saves(row["id"], user_id, SAVE_WAIT):
                    return self._error(409, "文档正在保存，请稍候重新预览")
                with db() as conn:
                    row = file_row(conn, parts[2], user_id)
                    if not row:
                        return self._error(404, "文件不存在")
                    return self._json(200, editor_config(conn, row, user_id, mode))
            return self._error(404, "接口不存在")
        except ValueError as exc:
            return self._error(400, str(exc))
        except Exception as exc:  # noqa: BLE001
            log.exception("GET %s failed", self.path)
            return self._error(500, "服务内部错误: %s" % exc)

    def do_POST(self):
        parts = self._parts()
        try:
            if parts == ["files", "upload"]:
                # 加密房间附件：客户端用 Matrix 的 file.key/iv 解密后，把明文直接传上来。
                # 请求体是原始字节（query 里带 name/mimetype/roomId/eventId），不经过 JSON base64。
                user_id = self._user()
                if not user_id:
                    return self._error(401, "未登录")
                query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                name = safe_name((query.get("name") or [""])[0])
                mimetype = (query.get("mimetype") or [""])[0]
                room_id = (query.get("roomId") or [""])[0]
                event_id = (query.get("eventId") or [""])[0]
                try:
                    length = int(self.headers.get("Content-Length") or 0)
                except ValueError:
                    length = 0
                if length <= 0:
                    return self._error(400, "缺少文件内容")
                if length > MAX_FILE_SIZE:
                    # 超限也要把 body 读完，否则 HTTP/1.1 长连接上的后续请求会错位
                    self.rfile.read(length)
                    return self._error(413, "文件超过大小限制")
                raw = self.rfile.read(length)
                with db() as conn:
                    file_id = insert_file(
                        conn, user_id, name, len(raw), mime_of(name, mimetype),
                        room_id=room_id, event_id=event_id,
                    )
                try:
                    with open(disk_path(file_id), "wb") as fh:
                        fh.write(raw)
                except OSError as exc:
                    with db() as conn:
                        conn.execute("DELETE FROM files WHERE id=?", (file_id,))
                    return self._error(500, "保存文件失败: %s" % exc)
                with db() as conn:
                    conn.execute("UPDATE files SET updated_at=? WHERE id=?",
                                 (int(time.time()), file_id))
                    row = file_row(conn, file_id, user_id)
                    return self._json(200, public_file(row))
            if parts == ["files", "save-from-chat"]:
                user_id = self._user()
                if not user_id:
                    return self._error(401, "未登录")
                payload = self._body()
                mxc = str(payload.get("mxc") or "")
                name = safe_name(payload.get("filename") or "")
                if not mxc.startswith("mxc://"):
                    return self._error(400, "缺少合法的 mxc 文件地址")
                with db() as conn:
                    file_id = insert_file(
                        conn, user_id, name, 0, mime_of(name, payload.get("mimetype") or ""),
                        source_mxc=mxc, room_id=str(payload.get("roomId") or ""),
                        event_id=str(payload.get("eventId") or ""),
                    )
                try:
                    size = download_mxc(mxc, bearer(self), disk_path(file_id))
                except Exception as exc:  # noqa: BLE001
                    with db() as conn:
                        conn.execute("DELETE FROM files WHERE id=?", (file_id,))
                    try:
                        os.remove(disk_path(file_id))
                    except OSError:
                        pass
                    return self._error(502, "转存失败: %s" % exc)
                with db() as conn:
                    conn.execute("UPDATE files SET size=?, updated_at=? WHERE id=?",
                                 (size, int(time.time()), file_id))
                    row = file_row(conn, file_id, user_id)
                    return self._json(200, public_file(row))
            if parts == ["office", "preview-chat"]:
                user_id = self._user()
                if not user_id:
                    return self._error(401, "未登录")
                payload = self._body()
                mxc = str(payload.get("mxc") or "")
                name = safe_name(payload.get("filename") or "")
                if not mxc.startswith("mxc://"):
                    return self._error(400, "缺少合法的 mxc 文件地址")
                room_id = str(payload.get("roomId") or "")
                doc_id = str(payload.get("docId") or payload.get("eventId") or "")
                with db() as conn:
                    # 已经协同编辑过的聊天文档：预览共享副本，保证看到最新保存内容。
                    shared = shared_chat_view(conn, room_id, doc_id, user_id)
                    if shared:
                        return self._json(200, shared)
                    file_id = insert_file(conn, user_id, name, 0,
                                          mime_of(name, payload.get("mimetype") or ""),
                                          source_mxc=mxc, is_temp=1)
                try:
                    size = download_mxc(mxc, bearer(self), disk_path(file_id))
                except Exception as exc:  # noqa: BLE001
                    with db() as conn:
                        conn.execute("DELETE FROM files WHERE id=?", (file_id,))
                    return self._error(502, "预览文件下载失败: %s" % exc)
                with db() as conn:
                    conn.execute("UPDATE files SET size=? WHERE id=?", (size, file_id))
                    row = file_row(conn, file_id, user_id, allow_temp=True)
                    return self._json(200, editor_config(conn, row, user_id, "view"))
            if parts == ["office", "preview-data"]:
                # 加密房间附件：客户端已用 file.key/iv 解密，这里接收明文并生成临时只读预览。
                # is_temp=1 不会出现在「我的文件」列表；预览关闭时前端删除，兜底由清理循环回收。
                user_id = self._user()
                if not user_id:
                    return self._error(401, "未登录")
                query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                name = safe_name((query.get("name") or [""])[0])
                mimetype = (query.get("mimetype") or [""])[0]
                room_id = (query.get("roomId") or [""])[0]
                event_id = (query.get("eventId") or [""])[0]
                doc_id = (query.get("docId") or [""])[0] or event_id
                try:
                    length = int(self.headers.get("Content-Length") or 0)
                except ValueError:
                    length = 0
                if length <= 0:
                    return self._error(400, "缺少文件内容")
                if length > MAX_FILE_SIZE:
                    self.rfile.read(length)
                    return self._error(413, "文件超过大小限制")
                raw = self.rfile.read(length)
                with db() as conn:
                    # 已协同编辑过的加密文档同样优先预览共享副本，避免显示旧内容。
                    shared = shared_chat_view(conn, room_id, doc_id, user_id)
                    if shared:
                        return self._json(200, shared)
                    file_id = insert_file(
                        conn, user_id, name, len(raw), mime_of(name, mimetype),
                        room_id=room_id, event_id=event_id, is_temp=1,
                    )
                try:
                    with open(disk_path(file_id), "wb") as fh:
                        fh.write(raw)
                except OSError as exc:
                    with db() as conn:
                        conn.execute("DELETE FROM files WHERE id=?", (file_id,))
                    return self._error(500, "保存文件失败: %s" % exc)
                with db() as conn:
                    row = file_row(conn, file_id, user_id, allow_temp=True)
                    return self._json(200, editor_config(conn, row, user_id, "view"))
            if parts == ["office", "chat-edit"]:
                # 聊天文件消息 -> 房间共享副本的协同编辑配置。
                # 同一条消息的所有成员共用 document.key，OnlyOffice 原生协同。
                user_id = self._user()
                if not user_id:
                    return self._error(401, "未登录")
                token = bearer(self)
                payload = self._body()
                room_id = str(payload.get("roomId") or "")
                event_id = str(payload.get("eventId") or "")
                mxc = str(payload.get("mxc") or "")
                name = safe_name(payload.get("filename") or "")
                if not room_id or not event_id:
                    return self._error(400, "缺少聊天消息标识")
                if not mxc.startswith("mxc://"):
                    return self._error(400, "缺少合法的 mxc 文件地址")
                if not room_joined(token, room_id, user_id):
                    return self._error(403, "无权编辑该会话中的文档")
                if not can_edit_name(name):
                    return self._error(400, "该格式不支持协同编辑，仅支持 docx / xlsx / pptx")
                row = ensure_chat_doc(
                    room_id, event_id, user_id, token, name,
                    mime_of(name, payload.get("mimetype") or ""), mxc=mxc,
                )
                with db() as conn:
                    return self._json(200, chat_edit_config(
                        conn, row, user_id, room_id, event_id,
                    ))
            if parts == ["office", "chat-edit-data"]:
                # 加密房间附件：客户端解密后上传明文，作为房间共享副本的初始内容。
                user_id = self._user()
                if not user_id:
                    return self._error(401, "未登录")
                token = bearer(self)
                query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                room_id = (query.get("roomId") or [""])[0]
                event_id = (query.get("eventId") or [""])[0]
                name = safe_name((query.get("name") or [""])[0])
                mimetype = (query.get("mimetype") or [""])[0]
                if not room_id or not event_id:
                    return self._error(400, "缺少聊天消息标识")
                if not room_joined(token, room_id, user_id):
                    return self._error(403, "无权编辑该会话中的文档")
                if not can_edit_name(name):
                    return self._error(400, "该格式不支持协同编辑，仅支持 docx / xlsx / pptx")
                try:
                    length = int(self.headers.get("Content-Length") or 0)
                except ValueError:
                    length = 0
                if length <= 0:
                    return self._error(400, "缺少文件内容")
                if length > MAX_FILE_SIZE:
                    self.rfile.read(length)
                    return self._error(413, "文件超过大小限制")
                raw = self.rfile.read(length)
                row = ensure_chat_doc(
                    room_id, event_id, user_id, token, name,
                    mime_of(name, mimetype), data=raw,
                )
                with db() as conn:
                    return self._json(200, chat_edit_config(
                        conn, row, user_id, room_id, event_id,
                    ))
            if len(parts) == 4 and parts[0] == "office" and parts[1] == "callback":
                return self._handle_callback(parts[2], parts[3])
            return self._error(404, "接口不存在")
        except ValueError as exc:
            return self._error(400, str(exc))
        except Exception as exc:  # noqa: BLE001
            log.exception("POST %s failed", self.path)
            return self._error(500, "服务内部错误: %s" % exc)

    def do_DELETE(self):
        parts = self._parts()
        try:
            if len(parts) == 2 and parts[0] == "files":
                user_id = self._user()
                if not user_id:
                    return self._error(401, "未登录")
                with db() as conn:
                    # allow_temp：临时预览文件（is_temp=1）也允许按 id 清理
                    row = file_row(conn, parts[1], user_id, allow_temp=True)
                    if not row:
                        return self._error(404, "文件不存在")
                    conn.execute("DELETE FROM files WHERE id=?", (row["id"],))
                    conn.execute("DELETE FROM sessions WHERE file_id=?", (row["id"],))
                    drop_edit_sessions(row["id"])
                try:
                    os.remove(disk_path(row["id"]))
                except OSError:
                    pass
                return self._json(200, {"ok": True})
            return self._error(404, "接口不存在")
        except Exception as exc:  # noqa: BLE001
            log.exception("DELETE %s failed", self.path)
            return self._error(500, "服务内部错误: %s" % exc)

    # ---------- OnlyOffice 保存回调 ----------

    def _handle_callback(self, key, token):
        payload = self._body()
        # 开启 JWT 时，OnlyOffice 在 Authorization 头里带整个回调体的签名
        if OFFICE_JWT_ENABLED and OFFICE_JWT_SECRET:
            raw = (self.headers.get("Authorization") or "").replace("Bearer ", "").strip()
            verified = jwt_payload(raw or payload.get("token") or "")
            # 不同版本的回调 JWT 可能把 body 平铺，也可能嵌在 payload 字段里；
            # 只要签名有效、且声明里的 key（若有）与 URL 一致就放行。
            if not verified:
                return self._error(403, "回调签名校验失败")
            claim = verified.get("payload") if isinstance(verified.get("payload"), dict) else verified
            claim_key = claim.get("key")
            if claim_key and claim_key != key:
                return self._error(403, "回调签名与文档会话不匹配")
        with db() as conn:
            session = conn.execute(
                "SELECT * FROM sessions WHERE key=? AND download_token=?", (key, token)
            ).fetchone()
            if not session:
                finish_edit_session(key)
                return self._json(200, {"error": 0})  # 已过期/已保存，保持幂等
            row = file_row(conn, session["file_id"], allow_temp=True)
            if not row or row["is_temp"] or session["mode"] != "edit":
                finish_edit_session(key)
                return self._json(200, {"error": 0})  # 只读预览不落盘
            status = payload.get("status")
            url = payload.get("url")
            log.info("office callback key=%s status=%s users=%s", key, status, payload.get("users"))
            try:
                # 2 = 已准备好保存；6 = 强制保存；均携带新文件 url
                if status in (2, 6) and url:
                    try:
                        _, _, data = http_request(internalize_callback_url(url), timeout=DOWNLOAD_TIMEOUT)
                        if not data or len(data) > MAX_FILE_SIZE:
                            raise ValueError("保存文件为空或超过大小限制")
                        target = disk_path(row["id"])
                        tmp = target + ".saving"
                        with open(tmp, "wb") as fh:
                            fh.write(data)
                        os.replace(tmp, target)
                        conn.execute(
                            "UPDATE files SET size=?, updated_at=? WHERE id=?",
                            (len(data), int(time.time()), row["id"]),
                        )
                        conn.execute(
                            "UPDATE chat_docs SET updated_at=? WHERE file_id=?",
                            (int(time.time()), row["id"]),
                        )
                        log.info("office saved file=%s size=%s", row["id"], len(data))
                    except Exception as exc:  # noqa: BLE001
                        log.exception("office save failed: %s", exc)
                        return self._json(200, {"error": 1})
                # status=4（关闭且无变化）不删除会话，避免后续到达的保存回调被拒
                return self._json(200, {"error": 0})
            finally:
                if status in (1, 6):
                    # 1 = 开始/继续编辑；6 = 编辑中强制保存（文件已更新但编辑器还开着）
                    begin_edit_session(key, row, session["user_id"])
                elif status in (2, 3, 4):
                    # 2 新文件已写入；3 保存出错；4 无改动关闭。均表示本次编辑收尾，
                    # 唤醒等待中的预览/下载请求。
                    finish_edit_session(key)


def cleanup_loop():
    """定期清理过期的编辑器会话与聊天预览临时文件。"""
    while True:
        time.sleep(3600)
        try:
            with db() as conn:
                purge_expired(conn)
            # 极小概率下 docservice 没发收尾回调：清掉一天前的编辑会话，避免永久阻塞预览
            with _save_cv:
                cutoff = time.time() - SESSION_TTL
                for k in [k for k, s in _edit_sessions.items() if s["since"] < cutoff]:
                    _edit_sessions.pop(k, None)
                _save_cv.notify_all()
        except Exception as exc:  # noqa: BLE001
            log.warning("periodic purge failed: %s", exc)


def main():
    if OFFICE_JWT_ENABLED and not OFFICE_JWT_SECRET:
        log.warning("OFFICE_JWT_ENABLED=true 但 OFFICE_JWT_SECRET 为空，回调签名将不可用")
    init_db()
    with db() as conn:
        purge_expired(conn)
    threading.Thread(target=cleanup_loop, daemon=True).start()
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    log.info("office-files listening on :%s, data=%s, matrix=%s", PORT, DATA_DIR, MATRIX_HOMESERVER)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
