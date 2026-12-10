/* 令通页面补丁：精简菜单 + 隐藏只在 Web 下才出现的提示 + 头像多色板。
   由静态服务提供，改这里不用重新打包客户端，刷新即生效。 */
(function () {
  "use strict";

  // 输入框右侧 "…" 菜单里要隐藏的条目（按文案精确匹配）
  var HIDE_MENU_ITEMS = ["语音消息", "位置"];
  // 设置页里这些文案说明"你在浏览器里"，对桌面壳没有意义，整段隐掉
  var HIDE_SETTINGS_TEXT = [
    "无法安全地在本地缓存加密消息",
    "缺少一些在本地安全缓存加密消息所需的组件"
  ];

  // 头像色板：Element 1.12 只给了 6 个 decorative 色，而且全落在同一个蓝紫色系，
  // 看上去就是"所有人都是蓝底淡蓝字"。这里按名字做稳定哈希，铺 12 组颜色。
  // 每组顺序是 [浅色底, 浅色字, 深色底, 深色字]。
  var AVATAR_COLORS = [
    ["#fde2e4", "#a61b29", "#4a2026", "#ffc9cf"],
    ["#fde7d3", "#9a4a0b", "#4a3220", "#ffd6ad"],
    ["#fbf0c9", "#7a5b00", "#443c1b", "#f7e39a"],
    ["#e6f4d2", "#40651a", "#2c3c1e", "#cde9a8"],
    ["#d8f1de", "#1a6b3c", "#1d3627", "#b4e8c6"],
    ["#d3f0ec", "#0e5f58", "#183734", "#a9e5dd"],
    ["#d6ecf9", "#0b5478", "#17313f", "#aad9f2"],
    ["#dee6fd", "#2743b0", "#212b4e", "#c3cffb"],
    ["#e9e1fb", "#5330a0", "#2a2340", "#d6c7f7"],
    ["#f9e0f0", "#8a2364", "#3b2033", "#f5bfdd"],
    ["#f0e4da", "#6b4423", "#352a21", "#e7cdb4"],
    ["#e2e8ef", "#3b4a5c", "#2a3138", "#cbd6e2"]
  ];

  function hashKey(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h;
  }

  // 房间设置里的「语音与视频」页签：内网这套 IM 不接通话，整页留着只会让人误点
  var HIDE_ROOM_SETTINGS_TABS = ["语音与视频"];
  // 角色与权限里跟通话相关的权限项（按权限名模糊匹配）
  var HIDE_PERMISSION_KEYWORDS = ["通话"];

  function hideNode(el) {
    if (!el || el.style.display === "none") return;
    el.setAttribute("data-lt-hidden", "1");
    el.style.display = "none";
  }

  function sweepRoomSettings() {
    // 1) 隐藏页签（页签栏和折叠后的下拉项都算）
    var tabs = document.querySelectorAll('[role="tab"], [role="menuitem"], [role="option"]');
    for (var i = 0; i < tabs.length; i++) {
      var t = (tabs[i].textContent || "").trim();
      for (var k = 0; k < HIDE_ROOM_SETTINGS_TABS.length; k++) {
        if (t === HIDE_ROOM_SETTINGS_TABS[k]) {
          hideNode(tabs[i]);
          if (tabs[i].getAttribute("aria-selected") === "true") {
            var first = document.querySelector('[role="tab"]');
            if (first && first !== tabs[i]) first.dispatchEvent(new MouseEvent("click", { bubbles: true }));
          }
        }
      }
    }
    // 2) 角色与权限：含"通话"的权限行整行隐藏（行结构：div > .mx_PowerSelector > .mx_Field > select）
    var selects = document.querySelectorAll(".mx_PowerSelector select");
    for (var j = 0; j < selects.length; j++) {
      var name = selects[j].getAttribute("label") || selects[j].getAttribute("aria-label") || "";
      for (var m = 0; m < HIDE_PERMISSION_KEYWORDS.length; m++) {
        if (name.indexOf(HIDE_PERMISSION_KEYWORDS[m]) !== -1) {
          var row = selects[j].closest(".mx_PowerSelector");
          if (row && row.parentElement) row = row.parentElement;
          hideNode(row);
          break;
        }
      }
    }
  }

  function paintAvatars() {
    var dark = document.body.classList.contains("cpd-theme-dark");
    var nodes = document.querySelectorAll('[data-color][class*="avatar"]');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      // 统一按"头像里显示的字"取色：同一个人的头像不管出现在消息列表、房间列表、
      // 成员面板还是个人信息卡，首字母都一样，颜色就一定一致。
      // （不能优先用 aria-label：同一用户在不同位置的可访问名并不相同，
      //   有的写 @id，有的写"头像"，有的干脆为空，会导致同一个人几种颜色。）
      var glyph = (el.textContent || "").trim();
      if (!glyph) glyph = (el.getAttribute("aria-label") || "").trim();
      if (!glyph) continue;
      var key = glyph.slice(0, 1).toUpperCase();
      var idx = hashKey(key) % AVATAR_COLORS.length;
      var stamp = idx + (dark ? "d" : "l");
      if (el.getAttribute("data-lt-avatar") === stamp) continue;
      el.setAttribute("data-lt-avatar", stamp);
      var c = AVATAR_COLORS[idx];
      el.style.setProperty("--cpd-avatar-bg", dark ? c[2] : c[0]);
      el.style.setProperty("--cpd-avatar-color", dark ? c[3] : c[1]);
    }
  }

  function hideItem(leaf) {
    var box = leaf.closest('[role="menuitem"]') || leaf.parentElement;
    if (box && box.parentElement && box.parentElement.getAttribute("role") !== "menu") {
      if (box.children.length <= 1) box = box.parentElement;
    }
    if (box && box.style.display !== "none") {
      box.setAttribute("data-lt-hidden", "1");
      box.style.display = "none";
    }
  }

  function sweepMenus() {
    var menus = document.querySelectorAll('[role="menu"]');
    for (var i = 0; i < menus.length; i++) {
      var nodes = menus[i].querySelectorAll("*");
      for (var j = 0; j < nodes.length; j++) {
        var el = nodes[j];
        if (el.children.length) continue;
        var text = (el.textContent || "").trim();
        if (!text) continue;
        for (var k = 0; k < HIDE_MENU_ITEMS.length; k++) {
          if (text === HIDE_MENU_ITEMS[k]) hideItem(el);
        }
      }
    }
  }

  function sweepSettings() {
    if (location.hash.indexOf("/settings") === -1) return;
    var sections = document.querySelectorAll('.mx_SettingsTab_section, [class*="SettingsTab_section"]');
    for (var i = 0; i < sections.length; i++) {
      var el = sections[i];
      var text = el.textContent || "";
      for (var k = 0; k < HIDE_SETTINGS_TEXT.length; k++) {
        if (text.indexOf(HIDE_SETTINGS_TEXT[k]) !== -1) {
          if (el.style.display !== "none") {
            el.setAttribute("data-lt-hidden", "1");
            el.style.display = "none";
          }
          break;
        }
      }
    }
  }

  // ---- 消息操作栏重排：编辑收进 ...、转发提到 ... 左边、分享隐藏 ----
  // 三个点菜单是 React 渲染的，这里做两件事：
  //  1) 在悬浮工具条里补一个"转发"按钮（Element 原生只把它放在 ... 菜单里）；
  //  2) 在 ... 菜单里补一个"编辑"项（原生只在右键菜单里给编辑）。
  var FORWARD_ICON =
    '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">' +
    '<path d="M13.293 5.293a1 1 0 0 1 1.414 0l5 5a1 1 0 0 1 0 1.414l-5 5a1 1 0 0 1-1.414-1.414L16.586 12H5a1 1 0 1 1 0-2h11.586l-3.293-3.293a1 1 0 0 1 0-1.414z"/>' +
    "</svg>";

  var lastHoverEventId = "";
  var optionsClickAt = 0;
  var optionsCanEdit = false;
  var optionsEventId = "";
  var optionsEditIcon = "";

  // 记住鼠标最后停在哪条消息上：工具条是全局浮层，不在消息节点内部，
  // 只能靠 hover 记录事件 id，点"转发"时再回查 MatrixEvent。
  document.addEventListener(
    "mouseover",
    function (e) {
      var el = e.target && e.target.closest ? e.target.closest("[data-event-id]") : null;
      if (el) lastHoverEventId = el.getAttribute("data-event-id") || "";
    },
    true
  );

  document.addEventListener(
    "click",
    function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('button[aria-label="选项"]') : null;
      if (!btn) return;
      optionsClickAt = Date.now();
      var bar = btn.closest('[role="toolbar"]');
      optionsCanEdit = !!(bar && bar.querySelector('button[aria-label="编辑"]'));
      optionsEventId = lastHoverEventId;
      optionsEditIcon = "";
      if (optionsCanEdit) {
        var editBtn = bar.querySelector('button[aria-label="编辑"]');
        var svg = editBtn && editBtn.querySelector("svg");
        if (svg) optionsEditIcon = svg.outerHTML;
      }
    },
    true
  );

  function messageForEventId(id) {
    if (!id) return null;
    try {
      var peg = window.mxMatrixClientPeg;
      var cli = peg && typeof peg.get === "function" ? peg.get() : null;
      if (!cli) return null;
      var rooms = cli.getRooms();
      for (var i = 0; i < rooms.length; i++) {
        var mx = rooms[i].findEventById(id);
        if (mx) return mx;
      }
    } catch (e) {
      /* ignore */
    }
    return null;
  }

  function currentEvent() {
    return messageForEventId(lastHoverEventId);
  }

  function closeMenus() {
    try {
      var target = document.activeElement || document.body;
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
    } catch (e) {
      /* ignore */
    }
  }

  function injectMessageStyle() {
    if (document.getElementById("lt-msg-style")) return;
    var style = document.createElement("style");
    style.id = "lt-msg-style";
    // 编辑已经收进 ... 菜单，悬浮条上的铅笔不再显示（保留 DOM，菜单项点击时还要用它）
    style.textContent =
      '[role="toolbar"][aria-label="消息操作"] button[aria-label="编辑"]{display:none!important}';
    document.head.appendChild(style);
  }

  function decorateToolbar() {
    var bars = document.querySelectorAll('[role="toolbar"][aria-label="消息操作"]');
    for (var i = 0; i < bars.length; i++) {
      var bar = bars[i];
      var opt = bar.querySelector('button[aria-label="选项"]');
      if (!opt || opt.parentNode !== bar) continue;
      if (bar.querySelector("[data-lt-forward]")) continue;

      var btn = opt.cloneNode(true);
      btn.setAttribute("data-lt-forward", "1");
      btn.setAttribute("aria-label", "转发");
      btn.setAttribute("title", "转发");
      btn.removeAttribute("aria-haspopup");
      btn.removeAttribute("aria-expanded");
      btn.removeAttribute("data-testid");
      btn.innerHTML = FORWARD_ICON;

      btn.addEventListener(
        "click",
        function (e) {
          e.preventDefault();
          e.stopPropagation();
          var mx = currentEvent();
          if (!mx) return;
          try {
            window.mxDispatcher.dispatch({
              action: "open_forward_dialog",
              event: mx,
              permalinkCreator: null,
            });
          } catch (err) {
            /* ignore */
          }
        },
        true
      );

      bar.insertBefore(btn, opt);
    }
  }

  function decorateMessageMenu(menu) {
    // role=menu 是外层定位容器，真正带 mx_MessageContextMenu 的是里面的 ul
    var inner = menu.querySelector(".mx_MessageContextMenu");
    if (!inner) return;

    // 只有从 ... 打开的菜单才做重排；右键菜单保留完整能力（含转发、分享）
    if (!menu.getAttribute("data-lt-menu-kind")) {
      if (Date.now() - optionsClickAt < 1500) {
        menu.setAttribute("data-lt-menu-kind", "options");
        menu.setAttribute("data-lt-can-edit", optionsCanEdit ? "1" : "0");
        menu.setAttribute("data-lt-event-id", optionsEventId || "");
      } else {
        menu.setAttribute("data-lt-menu-kind", "other");
      }
    }
    if (menu.getAttribute("data-lt-menu-kind") !== "options") return;

    var items = menu.querySelectorAll('[role="menuitem"]');
    for (var i = 0; i < items.length; i++) {
      var label = (items[i].getAttribute("aria-label") || items[i].textContent || "").trim();
      if (label === "分享" || label === "转发") hideItem(items[i]);
    }

    if (menu.querySelector("[data-lt-edit-item]")) return;
    if (menu.querySelector('[role="menuitem"][aria-label="编辑"]')) return;
    if (menu.getAttribute("data-lt-can-edit") !== "1") return;

    var list = menu.querySelector(".mx_IconizedContextMenu_optionList");
    var tpl = list ? list.querySelector('[role="menuitem"]') : null;
    if (!list || !tpl) return;

    var li = tpl.cloneNode(true);
    li.setAttribute("data-lt-edit-item", "1");
    li.setAttribute("aria-label", "编辑");
    li.removeAttribute("data-lt-hidden");
    li.style.removeProperty("display");

    var labelEl = li.querySelector(".mx_IconizedContextMenu_label") || li.querySelector("div");
    if (labelEl) labelEl.textContent = "编辑";
    var oldSvg = li.querySelector("svg");
    if (oldSvg && optionsEditIcon) {
      var holder = document.createElement("div");
      holder.innerHTML = optionsEditIcon;
      if (holder.firstChild) oldSvg.parentNode.replaceChild(holder.firstChild, oldSvg);
    }

    li.addEventListener(
      "click",
      function (e) {
        e.preventDefault();
        e.stopPropagation();
        var mx = messageForEventId(menu.getAttribute("data-lt-event-id") || lastHoverEventId);
        closeMenus();
        if (!mx) return;
        try {
          window.mxDispatcher.dispatch({
            action: "edit_event",
            event: mx,
            timelineRenderingType: "Room",
          });
        } catch (err) {
          /* ignore */
        }
      },
      true
    );

    list.insertBefore(li, tpl);
  }

  function sweepMessageUi() {
    injectMessageStyle();
    decorateToolbar();
    var menus = document.querySelectorAll('[role="menu"]');
    for (var i = 0; i < menus.length; i++) decorateMessageMenu(menus[i]);
    // 菜单关掉后把"刚点过 ..."的标记清掉，避免紧接着的右键菜单被误判成 ... 菜单
    if (menus.length === 0) optionsClickAt = 0;
  }

  function sweep() {
    sweepMenus();
    sweepSettings();
    sweepRoomSettings();
    sweepMessageUi();
    paintAvatars();
  }

  // ---- 富消息渲染（Markdown 表格 / 图表 / 代码卡片 / 交互表单）----
  // 独立文件按需加载，避免 patch.js 越写越大；加载失败不影响基础补丁。
  function loadRichMessage() {
    if (document.getElementById("lt-rich-css")) return;
    var css = document.createElement("link");
    css.id = "lt-rich-css";
    css.rel = "stylesheet";
    css.href = "branding/rich-message.css?v=3";
    document.head.appendChild(css);
    var js = document.createElement("script");
    js.id = "lt-rich-js";
    js.src = "branding/rich-message.js?v=4";
    js.defer = true;
    document.head.appendChild(js);

    // 截图发送（消息工具栏按钮）
    var cap = document.createElement("script");
    cap.id = "lt-capture-js";
    cap.src = "branding/capture.js?v=3";
    cap.defer = true;
    document.head.appendChild(cap);
  }

  // ---- 内置 AI 助手：通讯录入口 + 大模型设置面板 ----
  function loadAiAssistant() {
    if (document.getElementById("lt-ai-css")) return;
    var css = document.createElement("link");
    css.id = "lt-ai-css";
    css.rel = "stylesheet";
    css.href = "branding/ai-assistant.css?v=2";
    document.head.appendChild(css);
    var js = document.createElement("script");
    js.id = "lt-ai-js";
    js.src = "branding/ai-assistant.js?v=3";
    js.defer = true;
    document.head.appendChild(js);
  }

  // ---- 我的文件 + OnlyOffice：聊天附件预览/转存、消息列上方入口、文档编辑 ----
  // 同样是独立文件按需加载；失败不影响基础补丁。
  function loadMyFiles() {
    if (document.getElementById("lt-mf-css")) return;
    var css = document.createElement("link");
    css.id = "lt-mf-css";
    css.rel = "stylesheet";
    css.href = "branding/my-files.css?v=17";
    document.head.appendChild(css);
    var js = document.createElement("script");
    js.id = "lt-mf-js";
    js.src = "branding/my-files.js?v=24";
    js.defer = true;
    document.head.appendChild(js);
  }

  function start() {
    sweep();
    loadRichMessage();
    loadAiAssistant();
    loadMyFiles();
    try {
      new MutationObserver(function () { sweep(); }).observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "aria-label", "data-color"],
      });
    } catch (e) {
      /* ignore */
    }
    setInterval(sweep, 600);
    window.addEventListener("hashchange", sweep);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
