"""令通内置 AI 助手机器人。

把机器人当成一个普通 Matrix 用户：登录后接收私聊/群聊消息，调用管理员配置的
OpenAI 兼容大模型接口，再把结果回复到会话里。

不自动创建私聊、不改 Element 通讯录 DOM；用户像给普通同事发消息一样，
在「开始聊天」里搜索机器人账号，或由管理员邀请即可对话。

只使用 Python 标准库，可直接复用 Synapse 镜像运行，适合离线内网部署。
"""

import collections
import json
import logging
import os
import signal
import sys
import threading
import time

import llm_client
from admin_web import AdminServer
from matrix_api import MatrixClient, MatrixError
from settings_store import SettingsStore

LOG_FORMAT = "%(asctime)s %(levelname)s %(name)s: %(message)s"
logging.basicConfig(level=logging.INFO, format=LOG_FORMAT)
log = logging.getLogger("llm-bot")

MAX_MESSAGE_CHARS = 18000

# 用户在会话里发送这些指令时，清空此前提供给大模型的上下文（聊天记录本身保留）
CLEAR_CONTEXT_COMMANDS = {
    "清空上下文",
    "清除上下文",
    "清空对话",
    "重置上下文",
    "/clear",
    "/reset",
}


def env(name, default=""):
    value = os.environ.get(name)
    return default if value is None or value == "" else value


def env_bool(name, default):
    value = os.environ.get(name)
    if value is None or value == "":
        return default
    return value.strip().lower() in ("1", "true", "yes", "on")


def env_int(name, default):
    try:
        return int(env(name, str(default)))
    except ValueError:
        return default


def load_password(data_dir):
    """密码优先取环境变量；否则在数据目录生成并复用随机密码。"""
    password = env("MATRIX_BOT_PASSWORD", "")
    if password:
        return password
    path = os.path.join(data_dir, "bot-credentials.json")
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        if data.get("password"):
            return str(data["password"])
    except (OSError, ValueError):
        pass
    import secrets

    password = "lt-" + secrets.token_urlsafe(18)
    try:
        with open(path, "w", encoding="utf-8") as fh:
            json.dump({"password": password}, fh)
        os.chmod(path, 0o600)
    except OSError:
        pass
    return password


class LlmBot:
    def __init__(self, matrix, settings, display_name, default_room_alias,
                 welcome_enabled=True):
        self.matrix = matrix
        self.settings = settings
        self.display_name = display_name
        self.default_room_alias = default_room_alias
        self.welcome_enabled = welcome_enabled
        self.bot_user_id = matrix.user_id
        self.stop_event = threading.Event()

        self._seen = collections.OrderedDict()
        self._seen_lock = threading.Lock()
        self._room_locks = {}
        self._room_locks_lock = threading.Lock()
        self._pending = {}
        self._pending_timers = {}
        self._pending_lock = threading.Lock()
        self._dm_cache = {}
        self._dm_cache_lock = threading.Lock()
        self._enc_notified = set()
        self._welcome_text = ""

    # ---------- 生命周期 ----------

    def start(self):
        try:
            self.matrix.set_display_name(self.display_name)
        except MatrixError as exc:
            log.warning("设置机器人昵称失败：%s", exc)

        self._join_default_room()
        self._welcome_text = self._build_welcome()

        log.info("AI 助手已启动：%s", self.bot_user_id)
        since = None
        first_sync = True
        while not self.stop_event.is_set():
            try:
                data = self.matrix.sync(since=since, timeout_ms=30000)
            except MatrixError as exc:
                if self.stop_event.is_set():
                    break
                log.warning("同步失败：%s，5 秒后重试", exc)
                time.sleep(5)
                continue
            except Exception:  # noqa: BLE001
                log.exception("同步出现未知异常，5 秒后重试")
                time.sleep(5)
                continue

            since = data.get("next_batch") or since
            rooms = data.get("rooms") or {}
            self._handle_invites(rooms.get("invite") or {})
            if first_sync:
                first_sync = False
                # 首次同步里的历史消息不回复，避免重启后刷屏
                continue
            self._handle_rooms(rooms.get("join") or {})

    def stop(self):
        self.stop_event.set()

    def _join_default_room(self):
        """加入公共房间，让机器人和其他用户共享房间，便于在用户目录中被搜到。"""
        alias = self.default_room_alias
        room_id = env("DEFAULT_ROOM_ID", "")
        if room_id:
            try:
                self.matrix.join_room(room_id)
                log.info("已加入默认房间：%s", room_id)
                return
            except MatrixError as exc:
                log.warning("加入 DEFAULT_ROOM_ID 失败：%s", exc)
        if not alias:
            return
        try:
            result = self.matrix.join_room(alias)
            log.info("已加入默认房间：%s（%s）", alias, result.get("room_id", ""))
        except MatrixError as exc:
            log.warning(
                "加入默认房间 %s 失败：%s。若房间非公开，请管理员邀请机器人。",
                alias,
                exc,
            )

    def _build_welcome(self):
        cfg = self.settings.raw()
        model = cfg.get("model") or "尚未配置"
        return (
            "你好，我是「令通 AI 助手」。\n"
            "直接在这里输入问题，我就会调用大模型回答。\n\n"
            "我可以：\n"
            "- 回答日常问题、写作、翻译、总结\n"
            "- 用表格整理信息\n"
            "- 生成柱状图 / 折线图 / 饼图\n"
            "- 生成可填写并回传的交互表单\n"
            "- 展示代码卡片\n\n"
            "当前模型：%s\n"
            "管理员可在「设置 → 偏好 → AI 助手（大模型）」中修改接口地址、模型和 API Key。"
            % model
        )

    # ---------- 事件处理 ----------

    def _mark_seen(self, event_id):
        if not event_id:
            return True
        with self._seen_lock:
            if event_id in self._seen:
                return False
            self._seen[event_id] = True
            while len(self._seen) > 4000:
                self._seen.popitem(last=False)
        return True

    def _handle_invites(self, invites):
        for room_id in invites:
            if self.stop_event.is_set():
                return
            try:
                self.matrix.join_room(room_id)
                log.info("已接受邀请并加入房间：%s", room_id)
                if self.welcome_enabled and not self._has_bot_message(room_id):
                    self._send_welcome(room_id)
            except MatrixError as exc:
                log.warning("接受邀请失败 %s：%s", room_id, exc)

    def _has_bot_message(self, room_id):
        try:
            chunk = self.matrix.get_room_messages(room_id, limit=30)
        except MatrixError:
            return False
        for event in chunk:
            if event.get("type") == "m.room.message" and event.get("sender") == self.bot_user_id:
                return True
        return False

    def _send_welcome(self, room_id):
        try:
            self.matrix.send_text(room_id, self._welcome_text)
        except MatrixError as exc:
            log.warning("发送欢迎消息失败：%s", exc)

    def _handle_rooms(self, rooms):
        for room_id, room_data in rooms.items():
            events = ((room_data.get("timeline") or {}).get("events")) or []
            for event in events:
                event_id = event.get("event_id")
                if not self._mark_seen(event_id):
                    continue
                etype = event.get("type")
                sender = event.get("sender") or ""
                if etype == "m.room.message" and sender != self.bot_user_id:
                    self._handle_message(room_id, event)
                elif etype == "m.room.encrypted" and sender != self.bot_user_id:
                    self._notify_encrypted(room_id)

    def _handle_message(self, room_id, event):
        content = event.get("content") or {}
        msgtype = content.get("msgtype")
        body = content.get("body")
        if msgtype not in ("m.text", "m.notice", "m.emote"):
            return
        if not isinstance(body, str) or not body.strip():
            return
        is_dm = self._is_dm(room_id)
        if not is_dm and not self._is_mentioned(body):
            return
        if self._is_clear_command(body):
            self._clear_context(room_id)
            return
        item = {
            "event_id": event.get("event_id"),
            "sender": event.get("sender") or "",
            "body": body,
        }
        with self._pending_lock:
            self._pending.setdefault(room_id, []).append((item, is_dm))
            timer = self._pending_timers.get(room_id)
            if timer is None:
                timer = threading.Timer(0.9, self._flush_room, args=(room_id,))
                timer.daemon = True
                self._pending_timers[room_id] = timer
                timer.start()

    def _flush_room(self, room_id):
        with self._pending_lock:
            items = self._pending.pop(room_id, [])
            self._pending_timers.pop(room_id, None)
        if not items:
            return
        lock = self._room_lock(room_id)
        with lock:
            try:
                self._respond(room_id, items)
            except Exception:  # noqa: BLE001
                log.exception("回复房间 %s 失败", room_id)

    def _room_lock(self, room_id):
        with self._room_locks_lock:
            lock = self._room_locks.get(room_id)
            if lock is None:
                lock = threading.Lock()
                self._room_locks[room_id] = lock
            return lock

    def _respond(self, room_id, items):
        is_dm = items[-1][1]
        cfg = self.settings.raw()
        if not cfg.get("baseUrl") or not cfg.get("model"):
            self._safe_send(
                room_id,
                "AI 助手还没有配置大模型。\n"
                "请联系管理员在「设置 → 偏好 → AI 助手（大模型）」中填写接口地址和模型名称。",
                msgtype="m.notice",
            )
            return

        self.matrix.send_typing(room_id, True)
        try:
            messages = self._build_messages(room_id, cfg, items, is_dm)
            reply, _latency = llm_client.chat(cfg, messages)
        except llm_client.LLMError as exc:
            log.warning("调用大模型失败：%s", exc)
            self._safe_send(room_id, "调用大模型失败：%s" % exc, msgtype="m.notice")
            return
        finally:
            self.matrix.send_typing(room_id, False)
        for chunk in split_text(reply):
            self._safe_send(room_id, chunk)

    def _build_messages(self, room_id, cfg, items, is_dm):
        limit = max(4, int(cfg.get("contextMessages", 20)))
        pending_ids = {item["event_id"] for item, _ in items if item.get("event_id")}
        history = []
        try:
            chunk = self.matrix.get_room_messages(room_id, limit=limit)
            history = list(reversed(chunk))
        except MatrixError as exc:
            log.warning("读取房间历史失败 %s：%s", room_id, exc)

        # 只使用最近一次「清空上下文」之后的消息
        history = self._after_last_clear(history, is_dm)

        messages = []
        for event in history:
            converted = self._convert_event(event, is_dm)
            if converted:
                messages.append(converted)

        # 极端情况下历史接口还没返回刚发的消息，把待处理消息补到末尾
        for item, _ in items:
            if item.get("event_id") in pending_ids and not any(
                m.get("_event_id") == item.get("event_id") for m in messages
            ):
                messages.append(
                    {
                        "role": "user",
                        "content": self._format_user_text(item["sender"], item["body"], is_dm),
                        "_event_id": item.get("event_id"),
                    }
                )

        if cfg.get("contextMessages", 20) > 0:
            messages = messages[-limit:]
        for message in messages:
            message.pop("_event_id", None)

        system_prompt = cfg.get("systemPrompt") or ""
        system_prompt += "\n当前时间：%s" % time.strftime("%Y-%m-%d %H:%M")
        system_prompt += "\n当前会话：%s" % ("私聊" if is_dm else "群聊（请只回答与提问相关的内容）")
        return [{"role": "system", "content": system_prompt}] + messages

    def _convert_event(self, event, is_dm):
        if event.get("type") != "m.room.message":
            return None
        sender = event.get("sender") or ""
        content = event.get("content") or {}
        msgtype = content.get("msgtype")
        if msgtype not in ("m.text", "m.notice", "m.emote"):
            return None
        body = content.get("body")
        if isinstance(content.get("m.new_content"), dict):
            body = content["m.new_content"].get("body") or body
        if not isinstance(body, str) or not body.strip():
            return None
        event_id = event.get("event_id")
        if sender == self.bot_user_id:
            # 机器人的提示类消息（清空确认、错误提示）不算对话内容
            if msgtype == "m.notice":
                return None
            return {"role": "assistant", "content": body, "_event_id": event_id}
        return {
            "role": "user",
            "content": self._format_user_text(sender, body, is_dm),
            "_event_id": event_id,
        }

    def _format_user_text(self, sender, body, is_dm):
        if is_dm:
            return body
        return "[%s] %s" % (sender, body)

    def _is_clear_command(self, body):
        """判断消息是否为「清空上下文」指令，允许 @机器人 前缀与结尾标点。"""
        text = (body or "").strip().lower().replace("／", "/")
        if not text:
            return False
        for marker in (
            self.bot_user_id.lower(),
            "@" + self.matrix.username.lower(),
            (self.display_name or "").lower(),
        ):
            if marker:
                text = text.replace(marker, " ")
        text = text.strip(" \t\r\n。.!！,，:：;；")
        return text in CLEAR_CONTEXT_COMMANDS

    def _clear_context(self, room_id):
        self._safe_send(
            room_id,
            "已清空当前会话的上下文：接下来的回答不再参考这之前的消息，聊天记录本身不受影响。",
            msgtype="m.notice",
        )

    def _after_last_clear(self, history, is_dm):
        """截断到最近一次「清空上下文」指令之后。"""
        cut = -1
        for index, event in enumerate(history):
            if self._is_clear_event(event, is_dm):
                cut = index
        return history[cut + 1:] if cut >= 0 else history

    def _is_clear_event(self, event, is_dm):
        if event.get("type") != "m.room.message":
            return False
        if (event.get("sender") or "") == self.bot_user_id:
            return False
        content = event.get("content") or {}
        if content.get("msgtype") not in ("m.text", "m.notice", "m.emote"):
            return False
        body = content.get("body")
        if isinstance(content.get("m.new_content"), dict):
            body = content["m.new_content"].get("body") or body
        if not isinstance(body, str) or not self._is_clear_command(body):
            return False
        # 群聊里只有点名机器人的清空指令才生效，避免误伤其他成员
        return is_dm or self._is_mentioned(body)

    def _safe_send(self, room_id, text, msgtype="m.text"):
        try:
            self.matrix.send_text(room_id, text, msgtype=msgtype)
        except MatrixError as exc:
            log.warning("发送消息失败 %s：%s", room_id, exc)

    # ---------- 判定与提示 ----------

    def _is_dm(self, room_id):
        now = time.time()
        with self._dm_cache_lock:
            cached = self._dm_cache.get(room_id)
            if cached and now - cached[0] < 300:
                return cached[1]
        is_dm = False
        try:
            members = self.matrix.get_joined_members(room_id)
            is_dm = len(members) == 2 and self.bot_user_id in members
        except MatrixError as exc:
            log.debug("读取房间成员失败 %s：%s", room_id, exc)
        with self._dm_cache_lock:
            self._dm_cache[room_id] = (now, is_dm)
        return is_dm

    def _is_mentioned(self, body):
        markers = [self.bot_user_id, "@" + self.matrix.username, self.display_name]
        lowered = body.lower()
        return any(marker and marker.lower() in lowered for marker in markers)

    def _notify_encrypted(self, room_id):
        if room_id in self._enc_notified:
            return
        self._enc_notified.add(room_id)
        self._safe_send(
            room_id,
            "当前会话开启了端到端加密，AI 助手暂时无法读取加密消息。\n"
            "请新建一个未加密会话，或联系管理员。",
            msgtype="m.notice",
        )


def split_text(text, limit=MAX_MESSAGE_CHARS):
    text = (text or "").strip()
    if not text:
        return []
    if len(text) <= limit:
        return [text]
    chunks = []
    current = []
    size = 0
    for line in text.splitlines(keepends=True):
        if size + len(line) > limit and current:
            chunks.append("".join(current).rstrip())
            current = []
            size = 0
        while len(line) > limit:
            chunks.append(line[:limit])
            line = line[limit:]
        current.append(line)
        size += len(line)
    if current:
        chunks.append("".join(current).rstrip())
    return [chunk for chunk in chunks if chunk]


def main():
    data_dir = env("DATA_DIR", "/data")
    homeserver = env("MATRIX_HOMESERVER", "http://127.0.0.1:8008").rstrip("/")
    parsed = homeserver.split("://", 1)[-1]
    server_name = env("MATRIX_SERVER_NAME", parsed.split("/")[0].split(":")[0])
    username = env("MATRIX_BOT_USERNAME", "ai-assistant")
    display_name = env("BOT_DISPLAY_NAME", "AI 助手")
    port = env_int("PORT", 8099)
    host = env("HOST", "0.0.0.0")
    allowed_origin = env("ELEMENT_ORIGIN", "*")
    allow_all = env_bool("SETTINGS_ALLOW_ALL", False)
    welcome_enabled = env_bool("WELCOME_ENABLED", True)
    default_alias = env("DEFAULT_ROOM_ALIAS", "#default:%s" % server_name)

    settings = SettingsStore(data_dir)
    matrix = MatrixClient(
        homeserver=homeserver,
        server_name=server_name,
        username=username,
        password=load_password(data_dir),
        data_dir=data_dir,
        access_token=env("MATRIX_ACCESS_TOKEN", ""),
        allow_registration=env_bool("MATRIX_ALLOW_REGISTRATION", True),
        logger=lambda msg: log.info(msg),
    )
    try:
        matrix.login()
    except MatrixError as exc:
        log.error("机器人登录失败：%s", exc)
        log.error("请先创建机器人账号，或开启 MATRIX_ALLOW_REGISTRATION 后重启。")
        return 1

    bot = LlmBot(
        matrix=matrix,
        settings=settings,
        display_name=display_name,
        default_room_alias=default_alias,
        welcome_enabled=welcome_enabled,
    )
    server = AdminServer(
        (host, port),
        settings=settings,
        matrix=matrix,
        bot_user_id=matrix.user_id,
        allow_all=allow_all,
        allowed_origin=allowed_origin,
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    log.info("设置 API 已启动：http://%s:%s", host, port)

    def shutdown(_signum=None, _frame=None):
        log.info("收到退出信号，正在停止")
        bot.stop()
        server.shutdown()

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)

    try:
        bot.start()
    finally:
        server.shutdown()
    return 0


if __name__ == "__main__":
    sys.exit(main())
