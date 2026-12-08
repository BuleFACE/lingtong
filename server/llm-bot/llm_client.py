"""OpenAI 兼容大模型客户端（仅标准库）。

适配 DeepSeek、通义千问兼容模式、OpenAI、vLLM、Ollama 等
提供 /v1/chat/completions 接口的服务。
"""

import json
import time
from urllib import error as urlerror
from urllib import parse as urlparse
from urllib import request as urlrequest


class LLMError(Exception):
    def __init__(self, message, status=0, body=None):
        super().__init__(message)
        self.status = status
        self.body = body


def _endpoint(base_url):
    base = (base_url or "").strip().rstrip("/")
    if not base:
        raise LLMError("尚未配置大模型接口地址")
    if base.endswith("/chat/completions"):
        return base
    parsed = urlparse.urlparse(base)
    if not parsed.path or parsed.path == "/":
        return base + "/v1/chat/completions"
    return base + "/chat/completions"


def _extract_content(payload):
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices:
        raise LLMError("大模型返回中没有 choices")
    message = choices[0].get("message") or {}
    content = message.get("content")
    if isinstance(content, list):
        parts = []
        for item in content:
            if isinstance(item, dict):
                if item.get("type") in (None, "text") and item.get("text") is not None:
                    parts.append(str(item.get("text")))
                elif item.get("content"):
                    parts.append(str(item.get("content")))
        content = "".join(parts)
    if content is None:
        content = message.get("reasoning_content") or ""
    return str(content).strip()


def chat(config, messages, timeout=180):
    url = _endpoint(config.get("baseUrl"))
    body = {
        "model": config.get("model") or "",
        "messages": messages,
        "temperature": config.get("temperature", 0.7),
        "max_tokens": int(config.get("maxTokens", 2048)),
        "stream": False,
    }
    if not body["model"]:
        raise LLMError("尚未配置模型名称")
    headers = {
        "Content-Type": "application/json; charset=utf-8",
        "Accept": "application/json",
    }
    api_key = (config.get("apiKey") or "").strip()
    if api_key:
        headers["Authorization"] = "Bearer " + api_key
    req = urlrequest.Request(
        url,
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    started = time.time()
    try:
        with urlrequest.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", "replace")
    except urlerror.HTTPError as exc:
        raw = ""
        try:
            raw = exc.read().decode("utf-8", "replace")
        except Exception:
            pass
        raise LLMError(_http_error_message(exc.code, raw), exc.code, raw)
    except urlerror.URLError as exc:
        raise LLMError("无法连接大模型接口：%s" % exc.reason)
    except TimeoutError:
        raise LLMError("大模型接口请求超时")

    try:
        payload = json.loads(raw)
    except ValueError:
        snippet = raw.strip()[:300]
        raise LLMError("大模型返回不是合法 JSON：%s" % (snippet or "空响应"))
    content = _extract_content(payload)
    if not content:
        raise LLMError("大模型返回内容为空")
    return content, int((time.time() - started) * 1000)


def test_connection(config, timeout=60):
    messages = [
        {
            "role": "user",
            "content": "请只回复四个字：连接成功",
        }
    ]
    reply, latency = chat(config, messages, timeout=timeout)
    return reply, latency


def _http_error_message(status, raw):
    text = (raw or "").strip()
    if text:
        try:
            payload = json.loads(text)
            err = payload.get("error")
            if isinstance(err, dict) and err.get("message"):
                text = str(err["message"])
            elif isinstance(err, str) and err:
                text = err
            elif payload.get("message"):
                text = str(payload["message"])
        except ValueError:
            pass
        text = text[:300]
    return "大模型接口返回 HTTP %s：%s" % (status, text or "无错误详情")
