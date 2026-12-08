/* 令通 AI 助手（客户端增强层）
 *
 * 1) 在「设置 → 偏好」里注入大模型参数配置面板；
 * 2) 与机器人的私聊输入框里加「清空上下文」按钮。
 * 机器人本身是一个普通 Matrix 用户，用户在「开始聊天」里搜索它即可对话，
 * 不需要改造通讯录或房间列表 DOM。
 *
 * 由 patch.js 动态加载；不修改 Element 源码，重复执行安全。
 */
(function () {
  "use strict";
  if (window.__ltAiAssistantLoaded) return;
  window.__ltAiAssistantLoaded = true;

  var SETTINGS_ID = "lt-ai-settings";
  var API_TIMEOUT = 20000;

  // ---------------- 基础工具 ----------------

  function client() {
    try {
      return window.mxMatrixClientPeg && window.mxMatrixClientPeg.get();
    } catch (e) {
      return null;
    }
  }

  function currentUserId() {
    try {
      var cli = client();
      return cli ? cli.getUserId() : null;
    } catch (e) {
      return null;
    }
  }

  function accessToken() {
    try {
      var cli = client();
      return cli ? cli.getAccessToken() : null;
    } catch (e) {
      return null;
    }
  }

  function serverName() {
    var userId = currentUserId() || "";
    var index = userId.indexOf(":");
    if (index >= 0) return userId.slice(index + 1);
    return location.hostname;
  }

  function botUserId() {
    var username = window.LT_AI_BOT_USERNAME || "ai-assistant";
    return "@" + username + ":" + serverName();
  }

  function apiBase() {
    if (window.LT_AI_API_BASE) {
      return String(window.LT_AI_API_BASE).replace(/\/+$/, "");
    }
    if (location.protocol === "https:") {
      // HTTPS 页面不能直接请求 HTTP 端口，默认走同源反代
      return "/llm-api";
    }
    return location.protocol + "//" + location.hostname + ":30181";
  }

  function textOf(node) {
    return (node && node.textContent ? node.textContent : "").replace(/\s+/g, " ").trim();
  }

  function apiFetch(path, options) {
    options = options || {};
    var headers = options.headers || {};
    var token = accessToken();
    if (token) headers["Authorization"] = "Bearer " + token;
    if (options.body) headers["Content-Type"] = "application/json";
    options.headers = headers;
    var controller = null;
    var timer = null;
    if (typeof AbortController !== "undefined") {
      controller = new AbortController();
      options.signal = controller.signal;
      timer = setTimeout(function () {
        try {
          controller.abort();
        } catch (e) {
          /* ignore */
        }
      }, API_TIMEOUT);
    }
    return fetch(apiBase() + path, options)
      .then(function (response) {
        return response
          .json()
          .catch(function () {
            return {};
          })
          .then(function (payload) {
            if (!response.ok) {
              var message = payload && payload.error ? payload.error : "HTTP " + response.status;
              var error = new Error(message);
              error.status = response.status;
              throw error;
            }
            return payload;
          });
      })
      .finally(function () {
        if (timer) clearTimeout(timer);
      });
  }

  // ---------------- 设置面板 ----------------

  var settingsState = {
    loaded: false,
    loading: false,
    loadError: "",
    config: null,
    isAdmin: false,
    botUserId: "",
    values: null,
  };

  var FIELD_DEFS = [
    {
      key: "baseUrl",
      label: "接口地址",
      type: "text",
      placeholder: "https://api.deepseek.com/v1",
      hint: "OpenAI 兼容接口地址，通常以 /v1 结尾",
    },
    { key: "model", label: "模型名称", type: "text", placeholder: "deepseek-chat" },
    {
      key: "apiKey",
      label: "API Key",
      type: "password",
      placeholder: "留空表示不修改",
      hint: "只保存在服务端，接口返回时脱敏",
    },
    { key: "temperature", label: "温度", type: "number", min: 0, max: 2, step: 0.1 },
    { key: "maxTokens", label: "最大 Tokens", type: "number", min: 1, max: 1048576, step: 1 },
    {
      key: "contextMessages",
      label: "上下文条数",
      type: "number",
      min: 0,
      max: 60,
      step: 1,
      hint: "每次对话带给大模型的历史消息条数",
    },
    {
      key: "systemPrompt",
      label: "系统提示词",
      type: "textarea",
      rows: 6,
      hint: "定义助手的角色、回答风格与富内容协议，可留空使用默认值",
    },
  ];

  function preferencesActive() {
    var active = document.querySelector(
      '.mx_TabbedView_tabLabel_active, [role="tab"][aria-selected="true"]'
    );
    return !!active && textOf(active) === "偏好";
  }

  function preferencesPanel() {
    var panel = document.getElementById("mx_tabpanel_USER_PREFERENCES_TAB");
    if (panel) return panel;
    if (!preferencesActive()) return null;
    return document.querySelector(".mx_TabbedView_tabPanel");
  }

  function settingsSectionHost() {
    var panel = preferencesPanel();
    if (!panel) return null;
    return panel.querySelector(".mx_SettingsTab_sections");
  }

  function makeField(def) {
    var wrap = document.createElement("div");
    wrap.className = "lt-ai-field" + (def.type === "textarea" ? " lt-ai-field-wide" : "");
    var label = document.createElement("label");
    label.className = "lt-ai-label";
    label.textContent = def.label;
    wrap.appendChild(label);

    var input;
    if (def.type === "textarea") {
      input = document.createElement("textarea");
      input.rows = def.rows || 4;
    } else {
      input = document.createElement("input");
      input.type = def.type;
      if (def.min != null) input.min = String(def.min);
      if (def.max != null) input.max = String(def.max);
      if (def.step != null) input.step = String(def.step);
    }
    input.className = "lt-ai-input";
    input.setAttribute("data-lt-ai-field", def.key);
    if (def.placeholder) input.placeholder = def.placeholder;
    input.addEventListener("input", function () {
      if (!settingsState.values) settingsState.values = {};
      settingsState.values[def.key] = input.value;
    });
    wrap.appendChild(input);
    if (def.hint) {
      var hint = document.createElement("div");
      hint.className = "lt-ai-hint";
      hint.textContent = def.hint;
      wrap.appendChild(hint);
    }
    return { wrap: wrap, input: input };
  }

  function buildSettingsSection() {
    var section = document.createElement("div");
    section.id = SETTINGS_ID;
    section.className = "mx_SettingsSection lt-ai-settings";

    var subSections = document.createElement("div");
    subSections.className = "mx_SettingsSection_subSections";
    section.appendChild(subSections);

    var sub = document.createElement("div");
    sub.className = "mx_SettingsSubsection";
    subSections.appendChild(sub);

    var heading = document.createElement("div");
    heading.className = "mx_SettingsSubsectionHeading";
    var title = document.createElement("h2");
    title.className = "mx_Heading_h4 mx_SettingsSubsectionHeading_heading";
    title.textContent = "AI 助手（大模型）";
    heading.appendChild(title);
    sub.appendChild(heading);

    var content = document.createElement("div");
    content.className = "mx_SettingsSubsection_content";
    sub.appendChild(content);

    var intro = document.createElement("div");
    intro.className = "lt-ai-intro";
    intro.textContent =
      "配置通讯录中 AI 助手账号所使用的大模型。保存后立即生效，无需重启。";
    content.appendChild(intro);

    var grid = document.createElement("div");
    grid.className = "lt-ai-grid";
    content.appendChild(grid);
    FIELD_DEFS.forEach(function (def) {
      var field = makeField(def);
      grid.appendChild(field.wrap);
    });

    var meta = document.createElement("div");
    meta.className = "lt-ai-meta-row";
    content.appendChild(meta);

    var botLabel = document.createElement("span");
    botLabel.className = "lt-ai-bot-id";
    meta.appendChild(botLabel);

    var usage = document.createElement("span");
    usage.className = "lt-ai-usage";
    usage.textContent = "在「开始聊天」中搜索该账号即可对话";
    meta.appendChild(usage);

    var adminHint = document.createElement("div");
    adminHint.className = "lt-ai-admin-hint";
    content.appendChild(adminHint);

    var actions = document.createElement("div");
    actions.className = "lt-ai-actions";
    content.appendChild(actions);

    var save = document.createElement("button");
    save.type = "button";
    save.className = "lt-ai-btn lt-ai-btn-primary";
    save.textContent = "保存";
    actions.appendChild(save);

    var test = document.createElement("button");
    test.type = "button";
    test.className = "lt-ai-btn";
    test.textContent = "测试连接";
    actions.appendChild(test);

    var reload = document.createElement("button");
    reload.type = "button";
    reload.className = "lt-ai-btn lt-ai-btn-ghost";
    reload.textContent = "刷新";
    actions.appendChild(reload);

    var status = document.createElement("span");
    status.className = "lt-ai-status";
    actions.appendChild(status);

    section.__lt = {
      botLabel: botLabel,
      adminHint: adminHint,
      save: save,
      test: test,
      status: status,
    };

    save.addEventListener("click", function () {
      saveSettings(section);
    });
    test.addEventListener("click", function () {
      testSettings(section);
    });
    reload.addEventListener("click", function () {
      settingsState.loaded = false;
      settingsState.values = null;
      loadSettings(section, true);
    });

    return section;
  }

  function setStatus(section, text, kind) {
    var status = section.__lt.status;
    status.textContent = text || "";
    status.className = "lt-ai-status" + (kind ? " lt-ai-status-" + kind : "");
  }

  function fillForm(section) {
    var values = settingsState.values || {};
    var inputs = section.querySelectorAll("[data-lt-ai-field]");
    for (var i = 0; i < inputs.length; i++) {
      var input = inputs[i];
      var key = input.getAttribute("data-lt-ai-field");
      if (key === "apiKey") {
        input.value = "";
        var cfg = settingsState.config || {};
        input.placeholder = cfg.hasApiKey
          ? "已配置（" + (cfg.apiKeyMasked || "已保存") + "），留空不修改"
          : "未配置，请输入 API Key";
        continue;
      }
      if (values[key] == null) input.value = "";
      else input.value = String(values[key]);
    }

    section.__lt.botLabel.textContent = "机器人账号：" + (settingsState.botUserId || botUserId());

    var isAdmin = settingsState.isAdmin;
    section.__lt.save.disabled = !isAdmin;
    section.__lt.test.disabled = !isAdmin;
    if (settingsState.loadError) {
      section.__lt.adminHint.textContent = settingsState.loadError;
      section.__lt.adminHint.className = "lt-ai-admin-hint lt-ai-error";
    } else if (!isAdmin) {
      section.__lt.adminHint.textContent =
        "当前账号不是服务器管理员，只能查看配置；如需修改请联系管理员。";
      section.__lt.adminHint.className = "lt-ai-admin-hint";
    } else {
      section.__lt.adminHint.textContent = "";
      section.__lt.adminHint.className = "lt-ai-admin-hint";
    }
  }

  function loadSettings(section, force) {
    if (!force && settingsState.loaded) {
      fillForm(section);
      return;
    }
    if (settingsState.loading && !force) return;
    settingsState.loading = true;
    setStatus(section, "正在读取配置…", "muted");
    apiFetch("/api/config", { method: "GET" })
      .then(function (payload) {
        var cfg = payload.config || {};
        settingsState.config = cfg;
        settingsState.isAdmin = !!payload.isAdmin;
        settingsState.botUserId = payload.botUserId || botUserId();
        settingsState.values = {
          baseUrl: cfg.baseUrl || "",
          model: cfg.model || "",
          apiKey: "",
          temperature: cfg.temperature != null ? cfg.temperature : 0.7,
          maxTokens: cfg.maxTokens != null ? cfg.maxTokens : 2048,
          contextMessages: cfg.contextMessages != null ? cfg.contextMessages : 20,
          systemPrompt: cfg.systemPrompt || "",
        };
        settingsState.loadError = "";
        settingsState.loaded = true;
        fillForm(section);
        setStatus(section, "已读取服务端配置", "muted");
      })
      .catch(function (error) {
        settingsState.loaded = false;
        settingsState.values = null;
        settingsState.loadError =
          "无法连接 AI 助手服务（" + apiBase() + "）：" + (error.message || "未知错误");
        fillForm(section);
        setStatus(section, "读取失败", "error");
      })
      .finally(function () {
        settingsState.loading = false;
      });
  }

  function collectPayload() {
    var values = settingsState.values || {};
    var payload = {
      baseUrl: String(values.baseUrl || "").trim(),
      model: String(values.model || "").trim(),
      temperature: Number(values.temperature),
      maxTokens: parseInt(values.maxTokens, 10),
      contextMessages: parseInt(values.contextMessages, 10),
      systemPrompt: String(values.systemPrompt || ""),
    };
    var apiKey = String(values.apiKey || "").trim();
    if (apiKey) payload.apiKey = apiKey;
    return payload;
  }

  function saveSettings(section) {
    if (!settingsState.isAdmin) return;
    var payload = collectPayload();
    if (!payload.baseUrl) {
      setStatus(section, "请填写接口地址", "error");
      return;
    }
    if (!payload.model) {
      setStatus(section, "请填写模型名称", "error");
      return;
    }
    setStatus(section, "保存中…", "muted");
    section.__lt.save.disabled = true;
    apiFetch("/api/config", { method: "PUT", body: JSON.stringify(payload) })
      .then(function (result) {
        var cfg = result.config || {};
        settingsState.config = cfg;
        settingsState.isAdmin = !!result.isAdmin;
        settingsState.values = {
          baseUrl: cfg.baseUrl || "",
          model: cfg.model || "",
          apiKey: "",
          temperature: cfg.temperature != null ? cfg.temperature : 0.7,
          maxTokens: cfg.maxTokens != null ? cfg.maxTokens : 2048,
          contextMessages: cfg.contextMessages != null ? cfg.contextMessages : 20,
          systemPrompt: cfg.systemPrompt || "",
        };
        fillForm(section);
        setStatus(section, "已保存，配置立即生效", "ok");
      })
      .catch(function (error) {
        setStatus(section, "保存失败：" + (error.message || "未知错误"), "error");
      })
      .finally(function () {
        section.__lt.save.disabled = !settingsState.isAdmin;
      });
  }

  function testSettings(section) {
    if (!settingsState.isAdmin) return;
    var payload = collectPayload();
    if (!payload.baseUrl) {
      setStatus(section, "请填写接口地址", "error");
      return;
    }
    if (!payload.model) {
      setStatus(section, "请填写模型名称", "error");
      return;
    }
    setStatus(section, "正在连接大模型…", "muted");
    section.__lt.test.disabled = true;
    apiFetch("/api/test", { method: "POST", body: JSON.stringify(payload) })
      .then(function (result) {
        var reply = String(result.reply || "").slice(0, 80);
        setStatus(section, "连接成功（" + result.latencyMs + " ms）：" + reply, "ok");
      })
      .catch(function (error) {
        setStatus(section, "连接失败：" + (error.message || "未知错误"), "error");
      })
      .finally(function () {
        section.__lt.test.disabled = !settingsState.isAdmin;
      });
  }

  function injectSettings() {
    if (!preferencesActive()) return;
    var host = settingsSectionHost();
    if (!host) return;
    var existing = document.getElementById(SETTINGS_ID);
    if (existing) {
      if (existing.parentElement === host) return;
      existing.remove();
    }
    var section = buildSettingsSection();
    host.appendChild(section);
    if (settingsState.loaded) {
      fillForm(section);
      setStatus(section, "已读取服务端配置", "muted");
    } else {
      loadSettings(section, false);
    }
  }

  // ---------------- 聊天：清空上下文 ----------------

  var CLEAR_BTN_CLASS = "lt-ai-clear-btn";
  var CLEAR_COMMAND = "清空上下文";
  var CLEAR_ICON =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M4.6 14.2 12.8 6a2 2 0 0 1 2.8 0l2.9 2.9a2 2 0 0 1 0 2.8l-6.9 6.9H7.9l-3.3-3.3a1.6 1.6 0 0 1 0-1.1z"/>' +
    '<path d="M9.6 9.4l5.4 5.4"/>' +
    '<path d="M10.7 21h9.3"/>' +
    "</svg>";

  function currentRoomId() {
    var m = String(location.hash || "").match(/#\/room\/([^/?#]+)/);
    if (!m) return null;
    try {
      return decodeURIComponent(m[1]);
    } catch (e) {
      return m[1];
    }
  }

  function isBotRoom(roomId) {
    try {
      var cli = client();
      var room = cli && cli.getRoom ? cli.getRoom(roomId) : null;
      if (!room) return false;
      var members = typeof room.getJoinedMembers === "function" ? room.getJoinedMembers() : [];
      if (!members || members.length !== 2) return false;
      var bot = botUserId();
      for (var i = 0; i < members.length; i++) {
        if (members[i] && members[i].userId === bot) return true;
      }
      return false;
    } catch (e) {
      return false;
    }
  }

  function showToast(text, isError) {
    var t = document.createElement("div");
    t.className = "lt-ai-toast" + (isError ? " lt-ai-toast-error" : "");
    t.textContent = text;
    document.body.appendChild(t);
    setTimeout(function () {
      if (t.parentNode) t.parentNode.removeChild(t);
    }, 2400);
  }

  function clearContext() {
    var roomId = currentRoomId();
    var cli = client();
    if (!roomId || !cli) return;
    var ok = window.confirm(
      "确定清空当前会话的上下文吗？\n清空后 AI 不会再参考之前的聊天内容，聊天记录本身仍会保留。"
    );
    if (!ok) return;

    var p;
    try {
      p = cli.sendTextMessage(roomId, CLEAR_COMMAND);
    } catch (e) {
      p = Promise.reject(e);
    }
    Promise.resolve(p).then(
      function () {
        showToast("上下文已清空");
      },
      function (err) {
        showToast("清空失败：" + (err && err.message ? err.message : "未知错误"), true);
      }
    );
  }

  function injectClearButton() {
    var row = document.querySelector(".mx_MessageComposer_row");
    var roomId = currentRoomId();
    var visible = !!(
      row &&
      roomId &&
      isBotRoom(roomId) &&
      document.querySelector('.mx_MessageComposer [contenteditable="true"]')
    );
    var existing = document.querySelector("." + CLEAR_BTN_CLASS);

    if (!visible) {
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
      return;
    }
    if (row.querySelector("." + CLEAR_BTN_CLASS)) return;
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);

    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mx_AccessibleButton mx_MessageComposer_button " + CLEAR_BTN_CLASS;
    btn.setAttribute("aria-label", CLEAR_COMMAND);
    btn.title = CLEAR_COMMAND + "：让 AI 不再参考之前的聊天内容";
    btn.innerHTML = CLEAR_ICON + '<span class="lt-ai-clear-text">' + CLEAR_COMMAND + "</span>";
    btn.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      clearContext();
    });

    var send = row.querySelector(".mx_SendMessageComposer");
    if (send && send.parentNode === row) row.insertBefore(btn, send);
    else row.appendChild(btn);
  }

  // ---------------- 循环 ----------------

  function sweep() {
    try {
      injectSettings();
    } catch (e) {
      /* ignore */
    }
    try {
      injectClearButton();
    } catch (e) {
      /* ignore */
    }
  }

  function start() {
    sweep();
    try {
      new MutationObserver(function () {
        sweep();
      }).observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {
      /* ignore */
    }
    setInterval(sweep, 900);
    window.addEventListener("hashchange", sweep);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
