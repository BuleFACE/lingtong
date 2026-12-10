"""大模型参数存储：默认值、环境变量回落、校验与脱敏。

配置文件位于 /data/llm-config.json，由机器人服务的设置 API 读写。
只依赖标准库，便于在离线 Synapse 镜像里直接运行。
"""

import json
import os
import tempfile
import threading
import time

DEFAULT_SYSTEM_PROMPT = (
    "你是「令通」内网协同平台内置的 AI 助手，请使用简体中文、简洁准确地回答用户问题。\n"
    "你可以使用以下富内容语法，客户端会自动渲染：\n"
    "1. 普通 Markdown 表格会渲染为真实表格；\n"
    "2. 图表使用 fenced 代码块，语言位写 lt-chart，内容为 JSON：\n"
    '{"type":"bar|line|pie","title":"标题","unit":"单位","labels":["A","B"],'
    '"series":[{"name":"系列","data":[1,2]}]}\n'
    "3. 代码卡片使用 fenced 代码块，语言位写 lt-code，内容为 JSON：\n"
    '{"language":"python","filename":"a.py","code":"print(1)"}\n'
    "4. 交互表单使用 fenced 代码块，语言位写 lt-form，内容为 JSON：\n"
    '{"id":"form-id","title":"标题","description":"说明","submitText":"提交",'
    '"fields":[{"name":"字段名","label":"显示名","type":"text|textarea|number|date|select|radio|checkbox|switch","options":["A","B"],"required":true}]}\n'
    "不要编造链接或数据来源；不确定时请明确说明。"
)

DEFAULTS = {
    "baseUrl": "",
    "apiKey": "",
    "model": "",
    "systemPrompt": DEFAULT_SYSTEM_PROMPT,
    "temperature": 0.7,
    "maxTokens": 2048,
    "contextMessages": 20,
}

_ALLOWED_FIELDS = set(DEFAULTS.keys())


def _env(name, default=""):
    value = os.environ.get(name)
    return default if value is None or value == "" else value


def _env_float(name, default):
    try:
        return float(_env(name, str(default)))
    except (TypeError, ValueError):
        return default


def _env_int(name, default):
    try:
        return int(_env(name, str(default)))
    except (TypeError, ValueError):
        return default


class ValidationError(ValueError):
    pass


class SettingsStore:
    def __init__(self, data_dir):
        self.data_dir = data_dir
        self.path = os.path.join(data_dir, "llm-config.json")
        self._lock = threading.Lock()
        self._cache = None
        self._cache_mtime = None
        self._updated_at = None
        os.makedirs(data_dir, exist_ok=True)

    # ---------- 读取 ----------

    def _env_defaults(self):
        merged = dict(DEFAULTS)
        merged["baseUrl"] = _env("LLM_BASE_URL", merged["baseUrl"]).strip()
        merged["apiKey"] = _env("LLM_API_KEY", merged["apiKey"]).strip()
        merged["model"] = _env("LLM_MODEL", merged["model"]).strip()
        merged["systemPrompt"] = _env("LLM_SYSTEM_PROMPT", merged["systemPrompt"])
        merged["temperature"] = _env_float("LLM_TEMPERATURE", merged["temperature"])
        merged["maxTokens"] = _env_int("LLM_MAX_TOKENS", merged["maxTokens"])
        merged["contextMessages"] = _env_int("LLM_CONTEXT_MESSAGES", merged["contextMessages"])
        return merged

    def load(self):
        """返回合并后的完整配置（含明文 apiKey），内部使用。"""
        with self._lock:
            mtime = None
            try:
                mtime = os.path.getmtime(self.path)
            except OSError:
                mtime = None
            if self._cache is not None and mtime == self._cache_mtime:
                return dict(self._cache)

            merged = self._env_defaults()
            file_data = {}
            if mtime is not None:
                try:
                    with open(self.path, "r", encoding="utf-8") as fh:
                        file_data = json.load(fh) or {}
                    self._updated_at = file_data.pop("updatedAt", None)
                except (OSError, ValueError):
                    file_data = {}
            for key in _ALLOWED_FIELDS:
                if key in file_data and file_data[key] is not None:
                    # 文件里显式留空的 apiKey 仍允许回落到环境变量
                    if key == "apiKey" and str(file_data[key]).strip() == "":
                        continue
                    merged[key] = file_data[key]
            try:
                merged = self._normalize(merged)
            except ValidationError:
                # 配置文件被手工改坏时不要让机器人启动失败，按默认值兜底
                merged = self._coerce(merged)
            self._cache = merged
            self._cache_mtime = mtime
            return dict(merged)

    def public(self):
        cfg = self.load()
        return {
            "baseUrl": cfg["baseUrl"],
            "model": cfg["model"],
            "hasApiKey": bool(cfg["apiKey"]),
            "apiKeyMasked": self._mask(cfg["apiKey"]),
            "systemPrompt": cfg["systemPrompt"],
            "temperature": cfg["temperature"],
            "maxTokens": cfg["maxTokens"],
            "contextMessages": cfg["contextMessages"],
            "updatedAt": self._file_updated_at(),
        }

    def raw(self):
        return self.load()

    # ---------- 写入 ----------

    def update(self, patch):
        if not isinstance(patch, dict):
            raise ValidationError("请求体必须是 JSON 对象")
        current = self.load()
        for key, value in patch.items():
            if key not in _ALLOWED_FIELDS:
                continue
            if key == "apiKey":
                text = "" if value is None else str(value)
                # 前端把脱敏占位符回传时视为“不修改”
                if "****" in text:
                    continue
                current[key] = text.strip()
            else:
                current[key] = value
        normalized = self._normalize(current)
        payload = dict(normalized)
        payload["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        self._write(payload)
        with self._lock:
            self._cache = dict(normalized)
            self._cache_mtime = os.path.getmtime(self.path)
            self._updated_at = payload["updatedAt"]
        return self.public()

    def _write(self, payload):
        directory = os.path.dirname(self.path) or "."
        os.makedirs(directory, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix="llm-config.", suffix=".tmp", dir=directory)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump(payload, fh, ensure_ascii=False, indent=2)
                fh.write("\n")
            try:
                os.chmod(tmp, 0o600)
            except OSError:
                pass
            os.replace(tmp, self.path)
        finally:
            if os.path.exists(tmp):
                try:
                    os.unlink(tmp)
                except OSError:
                    pass

    # ---------- 校验与工具 ----------

    def _normalize(self, cfg):
        base_url = str(cfg.get("baseUrl") or "").strip().rstrip("/")
        if base_url and not (base_url.startswith("http://") or base_url.startswith("https://")):
            raise ValidationError("接口地址必须以 http:// 或 https:// 开头")
        model = str(cfg.get("model") or "").strip()
        if len(model) > 200:
            raise ValidationError("模型名称过长")

        try:
            temperature = float(cfg.get("temperature", DEFAULTS["temperature"]))
        except (TypeError, ValueError):
            raise ValidationError("温度必须是数字")
        if temperature < 0 or temperature > 2:
            raise ValidationError("温度必须在 0 ~ 2 之间")

        try:
            max_tokens = int(cfg.get("maxTokens", DEFAULTS["maxTokens"]))
        except (TypeError, ValueError):
            raise ValidationError("最大 Tokens 必须是整数")
        if max_tokens < 1 or max_tokens > 1048576:
            raise ValidationError("最大 Tokens 必须在 1 ~ 1048576 之间")

        try:
            context_messages = int(cfg.get("contextMessages", DEFAULTS["contextMessages"]))
        except (TypeError, ValueError):
            raise ValidationError("上下文条数必须是整数")
        if context_messages < 0 or context_messages > 60:
            raise ValidationError("上下文条数必须在 0 ~ 60 之间")

        system_prompt = str(cfg.get("systemPrompt") or "")
        if len(system_prompt) > 20000:
            raise ValidationError("系统提示词过长（最多 20000 字）")

        api_key = str(cfg.get("apiKey") or "").strip()
        if len(api_key) > 500:
            raise ValidationError("API Key 过长")

        return {
            "baseUrl": base_url,
            "apiKey": api_key,
            "model": model,
            "systemPrompt": system_prompt,
            "temperature": temperature,
            "maxTokens": max_tokens,
            "contextMessages": context_messages,
        }

    def _coerce(self, cfg):
        def as_int(value, default, low, high):
            try:
                number = int(value)
            except (TypeError, ValueError):
                return default
            return max(low, min(high, number))

        def as_float(value, default, low, high):
            try:
                number = float(value)
            except (TypeError, ValueError):
                return default
            return max(low, min(high, number))

        base_url = str(cfg.get("baseUrl") or "").strip().rstrip("/")
        if base_url and not (base_url.startswith("http://") or base_url.startswith("https://")):
            base_url = ""
        return {
            "baseUrl": base_url,
            "apiKey": str(cfg.get("apiKey") or "").strip()[:500],
            "model": str(cfg.get("model") or "").strip()[:200],
            "systemPrompt": str(cfg.get("systemPrompt") or DEFAULT_SYSTEM_PROMPT)[:20000],
            "temperature": as_float(cfg.get("temperature"), DEFAULTS["temperature"], 0, 2),
            "maxTokens": as_int(cfg.get("maxTokens"), DEFAULTS["maxTokens"], 1, 1048576),
            "contextMessages": as_int(
                cfg.get("contextMessages"), DEFAULTS["contextMessages"], 0, 60
            ),
        }

    def _file_updated_at(self):
        try:
            with open(self.path, "r", encoding="utf-8") as fh:
                data = json.load(fh) or {}
            return data.get("updatedAt")
        except (OSError, ValueError):
            return None

    @staticmethod
    def _mask(key):
        if not key:
            return ""
        if len(key) <= 8:
            return "****"
        return key[:3] + "****" + key[-4:]
