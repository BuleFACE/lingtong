/* 令通「我的文件」+ OnlyOffice 预览/编辑（客户端增强层）
 *
 * 能力：
 *  1) 聊天里收到的 Office 文件消息：消息工具栏 / 右键菜单新增「预览」「协同编辑」
 *     「转存到我的文件」；预览走 /files-api/office/preview-chat（只读，不落进我的文件）；
 *     协同编辑走 /files-api/office/chat-edit，为「房间 + 消息」建立共享副本，
 *     房间成员打开同一条消息时共用 OnlyOffice document.key，多人实时协同。
 *  2) 左侧空间栏「消息列」上方新增「我的文件」入口（克隆消息列按钮，保持同一套样式），
 *     打开独立面板：列表、预览、编辑、下载、删除，以及「通过聊天发送」
 *     （上传到 Synapse 后发 m.file 消息到指定房间）。
 *  3) 右侧「文件」面板里的每个聊天文件，行内提供「添加到我的文件」快捷入口。
 *  4) 编辑用 OnlyOffice DocsAPI.DocEditor，api.js 走同源 /officeserver/ 反代，
 *     满足 index.html 的 CSP script-src 'self'；保存由文件服务的回调覆盖原文件。
 *
 * 由 patch.js 动态加载；不修改 Element React 源码，重复执行安全。
 * 接口口径参考 coor-netdisk DocumentController / DocumentManagerServiceImpl：
 *   后端返回 {document:{key,url,title}, editorConfig:{mode,callbackUrl}}，
 *   status=2 的回调下载新文件覆盖存储。
 */
(function () {
  "use strict";
  if (window.__ltMyFilesLoaded) return;
  window.__ltMyFilesLoaded = true;

  // 聊天里识别为「Office 文件」的扩展名：决定消息上是否出现 预览 / 转存 动作。
  // 含 Visio 等只能转存、不能在线预览的格式，避免这类附件连「转存」入口都没有。
  var CHAT_FILE_EXTS = {
    doc: 1, docx: 1, odt: 1, rtf: 1, txt: 1, htm: 1, html: 1, epub: 1, pdf: 1,
    xls: 1, xlsx: 1, ods: 1, csv: 1,
    ppt: 1, pptx: 1, odp: 1, vsdx: 1, vsdm: 1
  };
  // 能被 OnlyOffice 打开的格式：必须与后端 app.py 的 DOCUMENT_TYPES 完全一致。
  // loadConfig() 成功后会用后端返回的 previewableExts 整体替换（后端为唯一真源）。
  var PREVIEW_EXTS = {
    doc: 1, docx: 1, odt: 1, rtf: 1, txt: 1, htm: 1, html: 1, epub: 1, pdf: 1,
    xls: 1, xlsx: 1, ods: 1, csv: 1,
    ppt: 1, pptx: 1, odp: 1
  };
  // 支持协同编辑的格式（与后端 app.py 的 EDITABLE_EXTS 一致）。
  // 聊天文档会生成房间共享副本，房间成员共用同一个 OnlyOffice key 实时协同。
  var EDITABLE_EXTS = { docx: 1, xlsx: 1, pptx: 1 };
  var SVG_NS = "http://www.w3.org/2000/svg";

  var ICON_FILES =
    '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">' +
    '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>' +
    '<path d="M3 9h18"/></svg>';
  var ICON_VIEW =
    '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">' +
    '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.6"/></svg>';
  var ICON_SAVE =
    '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">' +
    '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v6h8V4M8 20v-6h8v6"/></svg>';
  var ICON_EDIT =
    '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">' +
    '<path d="M4 20h4l11-11-4-4L4 16z"/><path d="M13 7l4 4"/></svg>';
  var ICON_SEND =
    '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">' +
    '<path d="M3 11.5 21 3l-8 18-2.5-7.5z"/><path d="M10.5 13.5 21 3"/></svg>';
  var ICON_DOWN =
    '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">' +
    '<path d="M12 3v12m0 0 4-4m-4 4-4-4"/><path d="M4 19h16"/></svg>';
  var ICON_DEL =
    '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">' +
    '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>';
  var ICON_CLOSE =
    '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">' +
    '<path d="M5 5l14 14M19 5 5 19"/></svg>';
  var ICON_BACK =
    '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">' +
    '<path d="M19 12H5"/><path d="M11 6l-6 6 6 6"/></svg>';
  var ICON_REFRESH =
    '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">' +
    '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.5 9a7 7 0 0 1 11.6-2L20 12M4 12l2 3a7 7 0 0 0 11.6-2"/></svg>';
  // 「添加到我的文件」：文件夹 + 加号，描边风格与消息卡片上的下载图标一致
  var ICON_FILE_ADD =
    '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">' +
    '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>' +
    '<path d="M12 11v6M9 14h6"/></svg>';
  var ICON_OK =
    '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">' +
    '<path d="M5 12.5 10 17.5 19 7"/></svg>';
  var ICON_UPLOAD =
    '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">' +
    '<path d="M12 15V3m0 0-4 4m4-4 4 4"/><path d="M4 17v3h16v-3"/></svg>';

  var mfLastEventId = "";
  // findEventById 要遍历所有房间，sweep 每 600ms 跑一次，这里按 eventId 缓存 2 秒
  var mfInfoCache = { id: null, info: null, at: 0 };
  var panelOverlay = null;
  var officeOverlay = null;
  var roomOverlay = null;
  var docEditor = null;
  // 加密附件预览时上传的临时文件 id：预览关闭后立即删除，避免残留明文。
  var officeTempFileId = null;
  var officeApiBase = null;
  var filesCache = [];
  var officeLoading = null;

  // ---------------- 基础工具 ----------------

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function button(label, icon, cls, onClick) {
    var b = el("button", "lt-btn " + (cls || ""));
    b.type = "button";
    if (icon) {
      var holder = el("span", "lt-btn-icon-holder");
      holder.innerHTML = icon;
      b.appendChild(holder.firstChild || document.createTextNode(""));
    }
    if (label) b.appendChild(el("span", null, label));
    b.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      onClick(e);
    });
    return b;
  }

  function fmtSize(n) {
    n = Number(n) || 0;
    if (n >= 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(2) + " GB";
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
    if (n >= 1024) return (n / 1024).toFixed(1) + " KB";
    return n + " B";
  }

  function fmtTime(sec) {
    if (!sec) return "-";
    var d = new Date(Number(sec) * 1000);
    function p(v) { return v < 10 ? "0" + v : String(v); }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) +
      " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  function extOf(name) {
    var s = String(name || "");
    var i = s.lastIndexOf(".");
    return i < 0 ? "" : s.slice(i + 1).toLowerCase();
  }

  function isOffice(name) {
    return !!CHAT_FILE_EXTS[extOf(name)];
  }

  function canPreview(name) {
    return !!PREVIEW_EXTS[extOf(name)];
  }

  function canEdit(name) {
    return !!EDITABLE_EXTS[extOf(name)];
  }

  function toast(message, isError) {
    var old = document.querySelector(".lt-mf-toast");
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var box = el("div", "lt-mf-toast" + (isError ? " lt-mf-toast-error" : ""), message);
    document.body.appendChild(box);
    setTimeout(function () {
      if (box.parentNode) box.parentNode.removeChild(box);
    }, 4000);
  }

  // 持久的加载提示（带转圈）：返回关闭函数，由调用方决定何时移除。
  function toastLoading(message) {
    var old = document.querySelector(".lt-mf-toast");
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var box = el("div", "lt-mf-toast lt-mf-toast-loading");
    box.setAttribute("role", "status");
    box.setAttribute("aria-live", "polite");
    box.appendChild(el("span", "lt-mf-toast-spinner"));
    box.appendChild(el("span", null, message));
    document.body.appendChild(box);
    return function () {
      if (box.parentNode) box.parentNode.removeChild(box);
    };
  }

  var previewLoadingCloser = null;

  function showPreviewLoading(message) {
    clearPreviewLoading();
    var closer = toastLoading(message);
    previewLoadingCloser = closer;
    // 兜底：文档服务异常时不至于一直转圈（正常由 onDocumentReady / 失败分支提前清除）
    setTimeout(function () {
      if (previewLoadingCloser === closer) clearPreviewLoading();
    }, 90000);
  }

  function clearPreviewLoading() {
    if (!previewLoadingCloser) return;
    var closer = previewLoadingCloser;
    previewLoadingCloser = null;
    closer();
  }

  function client() {
    try {
      var peg = window.mxMatrixClientPeg;
      return peg && typeof peg.get === "function" ? peg.get() : null;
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

  function apiBase() {
    var base = window.LT_FILES_API_BASE || "/files-api";
    return String(base).replace(/\/+$/, "");
  }

  function officeBase() {
    var base = window.LT_OFFICE_API_BASE || officeApiBase || "/officeserver/";
    return String(base).replace(/\/+$/, "") + "/";
  }

  function authHeaders() {
    var headers = {};
    var token = accessToken();
    if (token) headers["Authorization"] = "Bearer " + token;
    return headers;
  }

  function apiFetch(path, options) {
    options = options || {};
    var headers = authHeaders();
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    var init = {
      method: options.method || "GET",
      headers: headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined
    };
    return fetch(apiBase() + path, init).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (payload) {
        if (!response.ok) throw new Error(payload && payload.error ? payload.error : "HTTP " + response.status);
        return payload;
      });
    });
  }

  function apiBlob(path) {
    return fetch(apiBase() + path, { headers: authHeaders() }).then(function (response) {
      if (!response.ok) throw new Error("HTTP " + response.status);
      return response.blob();
    });
  }

  function loadConfig() {
    if (officeApiBase) return Promise.resolve();
    return apiFetch("/config").then(function (cfg) {
      officeApiBase = cfg.officeApiBase || "/officeserver/";
      if (cfg.previewableExts && cfg.previewableExts.length) {
        // 后端是唯一真源：整体替换而非只追加，防止前端硬编码集合与后端漂移。
        // 例如后端不支持 Visio 时，前端不应再提供「预览」入口（但仍可转存）。
        PREVIEW_EXTS = {};
        for (var i = 0; i < cfg.previewableExts.length; i++) {
          PREVIEW_EXTS[String(cfg.previewableExts[i]).toLowerCase()] = 1;
        }
      }
      if (cfg.editableExts && cfg.editableExts.length) {
        EDITABLE_EXTS = {};
        for (var j = 0; j < cfg.editableExts.length; j++) {
          EDITABLE_EXTS[String(cfg.editableExts[j]).toLowerCase()] = 1;
        }
      }
    });
  }

  // ---------------- 聊天里的文件消息 ----------------

  function findEventById(id) {
    if (!id) return null;
    try {
      var cli = client();
      if (!cli) return null;
      var rooms = cli.getRooms();
      for (var i = 0; i < rooms.length; i++) {
        var mx = rooms[i].findEventById(id);
        if (mx) return mx;
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function eventFileInfo(ev, allowAny) {
    if (!ev) return null;
    var c = ev.getContent() || {};
    // 加密房间的附件放在 c.file（AES-CTR 加密后的媒体），c.url 不存在。
    // 服务端无法解密，改为客户端用 file.key/iv 解密后再上传（见 saveChatFile）。
    var encFile = c.file || null;
    var mxc = encFile ? encFile.url : c.url;
    if (!mxc || String(mxc).indexOf("mxc://") !== 0) return null;
    var name = c.filename || c.body || "document";
    // 消息工具栏/菜单仍只对 Office 文档开放；文件卡片的快捷入口允许任意聊天文件。
    if (!allowAny && !isOffice(name)) return null;
    var info = c.info || {};
    var eventId = ev.getId() || "";
    // 协同编辑的稳定标识：同一条文件消息在发送方客户端可能是本地回显
    // （eventId 以 ~! 开头），接收方拿到的是服务端事件（$...），直接用户
    // eventId 会生成两个 document.key，导致双方进入不同的编辑会话。
    // 媒体 mxc 地址在同一条消息的所有客户端上一致，用它作为文档标识，
    // 即可让本地回显和服务端事件落到同一个房间共享副本。
    var docId = mxc ? ("mxc:" + mxc) : eventId;
    return {
      mxc: mxc,
      filename: name,
      mimetype: info.mimetype || (encFile && encFile.mimetype) || "",
      size: info.size || 0,
      roomId: ev.getRoomId() || "",
      eventId: eventId,
      docId: docId,
      encrypted: !!encFile,
      file: encFile
    };
  }

  function chatFileInfo(eventId) {
    return eventFileInfo(findEventById(eventId), false);
  }

  // 「文件」面板是独立过滤时间线，较老的文件不在房间主时间线里，
  // room.findEventById 找不到。这里从附件卡片的 React fiber 往上取 mxEvent 兜底。
  function eventFromNode(node) {
    if (!node) return null;
    try {
      var key = null;
      var props = Object.keys(node);
      for (var i = 0; i < props.length; i++) {
        if (props[i].indexOf("__reactFiber$") === 0 || props[i].indexOf("__reactInternalInstance$") === 0) {
          key = props[i];
          break;
        }
      }
      if (!key) return null;
      var fiber = node[key];
      for (var depth = 0; fiber && depth < 60; depth++) {
        var p = fiber.memoizedProps;
        if (p) {
          if (p.mxEvent && typeof p.mxEvent.getId === "function") return p.mxEvent;
          if (p.event && typeof p.event.getId === "function") return p.event;
        }
        fiber = fiber.return;
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function chatFileInfoFromNode(node, allowAny) {
    var ev = eventFromNode(node);
    if (!ev && node) {
      var tile = node.closest("[data-event-id]");
      if (tile) ev = findEventById(tile.getAttribute("data-event-id"));
    }
    return eventFileInfo(ev, allowAny !== false);
  }

  function previewChatFile(info) {
    // 加密房间的附件：服务端拿不到解密密钥，改为在客户端解密后把明文临时上传给
    // office-files（is_temp=1），生成只读预览会话；关闭预览时再删除临时文件。
    if (info && info.encrypted) {
      showPreviewLoading("正在解密文档并打开预览，请稍候…");
      loadConfig()
        .then(function () {
          if (!canPreview(info.filename)) {
            throw new Error("该格式暂不支持在线预览，可先「转存到我的文件」再下载查看");
          }
          return decryptAttachment(info).then(function (data) {
            var q = "?name=" + encodeURIComponent(info.filename) +
              "&mimetype=" + encodeURIComponent(info.mimetype || "") +
              "&roomId=" + encodeURIComponent(info.roomId || "") +
              "&eventId=" + encodeURIComponent(info.eventId || "") +
              "&docId=" + encodeURIComponent(info.docId || "");
            var headers = authHeaders();
            headers["Content-Type"] = "application/octet-stream";
            return fetch(apiBase() + "/office/preview-data" + q, {
              method: "POST",
              headers: headers,
              body: data
            }).then(function (resp) {
              return resp.json().catch(function () { return {}; }).then(function (payload) {
                if (!resp.ok) throw new Error(payload && payload.error ? payload.error : "HTTP " + resp.status);
                return payload;
              });
            });
          });
        })
        .then(function (res) {
          // 加载提示保留到 OnlyOffice 触发 onDocumentReady 再消失
          openOffice(res.config, info.filename, "view", null, clearPreviewLoading);
          // openOffice 内部先 closeOffice() 清掉上一个预览，这里再记录新的临时文件。
          // 如果预览的是已存在的房间共享副本，不能当作临时明文删除。
          officeTempFileId = res.shared ? null : (res.fileId || null);
        })
        .catch(function (err) {
          clearPreviewLoading();
          toast("预览失败：" + err.message, true);
        });
      return;
    }
    toast("正在打开文档预览…");
    loadConfig()
      .then(function () {
        // 用后端下发的 previewableExts 判定，避免前端硬编码集合与后端不一致
        if (!canPreview(info.filename)) {
          throw new Error("该格式暂不支持在线预览，可先「转存到我的文件」再下载查看");
        }
        return apiFetch("/office/preview-chat", {
          method: "POST",
          body: {
            mxc: info.mxc,
            filename: info.filename,
            mimetype: info.mimetype,
            roomId: info.roomId,
            docId: info.docId
          }
        });
      })
      .then(function (res) { openOffice(res.config, info.filename, "view"); })
      .catch(function (err) { toast("预览失败：" + err.message, true); });
  }

  // 聊天文档协同编辑：服务端为「房间 + 消息」建立一份共享副本，
  // 房间内所有人打开同一条文件消息时拿到相同的 document.key，OnlyOffice 原生协同。
  function collabEditChatFile(info) {
    if (!info) return;
    showPreviewLoading("正在打开协同编辑，请稍候…");
    loadConfig()
      .then(function () {
        if (!canEdit(info.filename)) {
          throw new Error("该格式不支持协同编辑，仅支持 docx / xlsx / pptx");
        }
        if (info.encrypted) {
          // 加密房间：客户端解密后上传明文，服务端不接触密钥。
          return decryptAttachment(info).then(function (data) {
            var q = "?name=" + encodeURIComponent(info.filename) +
              "&mimetype=" + encodeURIComponent(info.mimetype || "") +
              "&roomId=" + encodeURIComponent(info.roomId || "") +
              "&eventId=" + encodeURIComponent(info.docId || info.eventId || "");
            var headers = authHeaders();
            headers["Content-Type"] = "application/octet-stream";
            return fetch(apiBase() + "/office/chat-edit-data" + q, {
              method: "POST",
              headers: headers,
              body: data
            }).then(function (resp) {
              return resp.json().catch(function () { return {}; }).then(function (payload) {
                if (!resp.ok) throw new Error(payload && payload.error ? payload.error : "HTTP " + resp.status);
                return payload;
              });
            });
          });
        }
        return apiFetch("/office/chat-edit", {
          method: "POST",
          body: {
            mxc: info.mxc,
            filename: info.filename,
            mimetype: info.mimetype,
            roomId: info.roomId,
            eventId: info.docId || info.eventId
          }
        });
      })
      .then(function (res) {
        // 加载提示保留到 OnlyOffice onDocumentReady
        openOffice(
          res.config, info.filename, "edit", null, clearPreviewLoading,
          "协同编辑 · 多人实时编辑，保存到共享版本"
        );
      })
      .catch(function (err) {
        clearPreviewLoading();
        toast("协同编辑失败：" + err.message, true);
      });
  }

  // 返回 Promise<boolean>：行内快捷入口据此把按钮置为「已添加」状态。
  // base64url（Matrix 加密附件用不带填充的 -_ 变体）
  function b64uToBytes(s) {
    var v = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
    while (v.length % 4) v += "=";
    var bin = window.atob(v);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  // 加密附件下载：拿到密文后用 content.file.key/iv 做 AES-CTR 解密（与 matrix-js-sdk 一致：
  // 16 字节 counter、counter 位宽 64）。全程在客户端完成，服务端始终接触不到明文密钥。
  function decryptAttachment(info) {
    var cli = client();
    if (!cli) return Promise.reject(new Error("尚未登录"));
    var f = info.file || {};
    var url;
    try {
      url = cli.mxcUrlToHttp(f.url, undefined, undefined, false, false, false, true);
    } catch (e) {
      url = cli.mxcUrlToHttp(f.url, undefined, undefined, false);
    }
    return fetch(url, { headers: authHeaders() }).then(function (resp) {
      if (!resp.ok) throw new Error("下载加密附件失败 HTTP " + resp.status);
      return resp.arrayBuffer();
    }).then(function (buf) {
      var subtle = window.crypto && window.crypto.subtle;
      if (!subtle) throw new Error("当前环境不支持解密");
      var counter = new Uint8Array(16);
      counter.set(b64uToBytes(f.iv).subarray(0, 16), 0);
      return subtle.importKey("raw", b64uToBytes(f.key && f.key.k), { name: "AES-CTR" }, false, ["decrypt"])
        .then(function (key) {
          return subtle.decrypt({ name: "AES-CTR", counter: counter, length: 64 }, key, buf);
        });
    });
  }

  // 解密后的明文直接上传到我的文件服务（不走 Synapse，避免把加密房间内容再以明文媒体存一份）。
  function uploadDecrypted(info, data) {
    var q = "?name=" + encodeURIComponent(info.filename) +
      "&mimetype=" + encodeURIComponent(info.mimetype || "") +
      "&roomId=" + encodeURIComponent(info.roomId || "") +
      "&eventId=" + encodeURIComponent(info.eventId || "");
    var headers = authHeaders();
    headers["Content-Type"] = "application/octet-stream";
    return fetch(apiBase() + "/files/upload" + q, {
      method: "POST",
      headers: headers,
      body: data
    }).then(function (resp) {
      return resp.json().catch(function () { return {}; }).then(function (payload) {
        if (!resp.ok) throw new Error(payload && payload.error ? payload.error : "HTTP " + resp.status);
        return payload;
      });
    });
  }

  function saveChatFile(info) {
    toast("正在转存到我的文件…");
    var task;
    if (info.encrypted) {
      task = decryptAttachment(info).then(function (data) { return uploadDecrypted(info, data); });
    } else {
      task = apiFetch("/files/save-from-chat", {
        method: "POST",
        body: {
          mxc: info.mxc, filename: info.filename, mimetype: info.mimetype,
          roomId: info.roomId, eventId: info.eventId
        }
      });
    }
    return task
      .then(function () {
        toast("已转存到我的文件：" + info.filename);
        if (panelOverlay) refreshFiles();
        return true;
      })
      .catch(function (err) {
        toast("转存失败：" + err.message, true);
        return false;
      });
  }

  // 聊天文件卡片 / 文件面板里的「添加到我的文件」：纯图标按钮。
  // 直接复用相邻「下载」按钮的 class，尺寸、hover、颜色与 Element 原生操作按钮完全一致。
  function createQuickAdd(info, likeBtn) {
    var cls = "lt-mf-quick";
    if (likeBtn && likeBtn.className) cls += " " + likeBtn.className;
    else cls += " lt-btn lt-btn-icon lt-mf-quick-fallback";
    var btn = el("button", cls);
    btn.type = "button";
    btn.setAttribute("data-lt-mf-quick", "1");
    btn.setAttribute("aria-label", "添加到我的文件");
    btn.setAttribute("title", "添加到我的文件");
    btn.innerHTML = ICON_FILE_ADD;
    var svg = btn.querySelector("svg");
    if (svg) {
      svg.setAttribute("width", "1em");
      svg.setAttribute("height", "1em");
    }
    btn.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (btn.getAttribute("data-busy") === "1") return;
      btn.setAttribute("data-busy", "1");
      btn.disabled = true;
      saveChatFile(info).then(function (ok) {
        btn.removeAttribute("data-busy");
        if (ok) {
          btn.innerHTML = ICON_OK;
          btn.setAttribute("data-done", "1");
          btn.setAttribute("title", "已在「我的文件」中");
          btn.setAttribute("aria-label", "已在「我的文件」中");
          var okSvg = btn.querySelector("svg");
          if (okSvg) {
            okSvg.setAttribute("width", "1em");
            okSvg.setAttribute("height", "1em");
          }
        } else {
          btn.disabled = false;
        }
      });
    }, true);
    return btn;
  }

  // 聊天文件卡片 / 文件面板里的「在线预览」：图标按钮，点击调用 OnlyOffice 只读预览。
  // 同样复用相邻「下载」按钮的 class，尺寸、hover、颜色与 Element 原生操作按钮一致。
  function createQuickPreview(info, likeBtn) {
    var cls = "lt-mf-quick";
    if (likeBtn && likeBtn.className) cls += " " + likeBtn.className;
    else cls += " lt-btn lt-btn-icon lt-mf-quick-fallback";
    var btn = el("button", cls);
    btn.type = "button";
    btn.setAttribute("data-lt-mf-preview-quick", "1");
    btn.setAttribute("aria-label", "在线预览");
    btn.setAttribute("title", "在线预览");
    btn.innerHTML = ICON_VIEW;
    var svg = btn.querySelector("svg");
    if (svg) {
      svg.setAttribute("width", "1em");
      svg.setAttribute("height", "1em");
    }
    btn.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      previewChatFile(info);
    }, true);
    return btn;
  }

  // 插在「下载」按钮后面；OnlyOffice 打不开的格式不提供入口（加密附件走客户端解密预览）。
  function addQuickPreview(tile, info, download) {
    if (!download || !download.parentNode) return;
    if (tile.querySelector("[data-lt-mf-preview-quick]")) return;
    if (!canPreview(info.filename)) return;
    download.insertAdjacentElement("afterend", createQuickPreview(info, download));
  }

  // 聊天文件卡片 / 文件面板里的「协同编辑」：图标按钮，打开房间共享副本。
  function createQuickEdit(info, likeBtn) {
    var cls = "lt-mf-quick";
    if (likeBtn && likeBtn.className) cls += " " + likeBtn.className;
    else cls += " lt-btn lt-btn-icon lt-mf-quick-fallback";
    var btn = el("button", cls);
    btn.type = "button";
    btn.setAttribute("data-lt-mf-collab-quick", "1");
    btn.setAttribute("aria-label", "协同编辑");
    btn.setAttribute("title", "协同编辑（多人实时编辑）");
    btn.innerHTML = ICON_EDIT;
    var svg = btn.querySelector("svg");
    if (svg) {
      svg.setAttribute("width", "1em");
      svg.setAttribute("height", "1em");
    }
    btn.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      collabEditChatFile(info);
    }, true);
    return btn;
  }

  // 排在「预览」后面；仅 docx / xlsx / pptx 提供。
  function addQuickEdit(tile, info, download) {
    if (!download || !download.parentNode) return;
    if (tile.querySelector("[data-lt-mf-collab-quick]")) return;
    if (!canEdit(info.filename)) return;
    var anchor = tile.querySelector("[data-lt-mf-preview-quick]") || download;
    anchor.insertAdjacentElement("afterend", createQuickEdit(info, download));
  }

  function decorateChatFiles() {
    var panel = document.querySelector(".mx_FilePanel");
    if (!panel) return;
    var tiles = panel.querySelectorAll("[data-event-id]");
    for (var i = 0; i < tiles.length; i++) {
      var tile = tiles[i];
      var info = chatFileInfoFromNode(tile);
      if (!info) continue;
      var download = tile.querySelector('button[aria-label="下载"], button[title="下载"]');
      // 两个快捷入口各自独立去重：已带「添加到我的文件」的旧卡片仍需要补「在线预览」。
      if (!tile.querySelector("[data-lt-mf-quick]")) {
        var btn = createQuickAdd(info, download);
        // 优先和 Element 自己的「下载」按钮排在同一操作区。
        if (download && download.parentNode) {
          download.parentNode.insertBefore(btn, download);
        } else {
          var content = tile.querySelector(".mx_EventTile_content") || tile;
          content.appendChild(btn);
        }
      }
      addQuickPreview(tile, info, download);
      addQuickEdit(tile, info, download);
    }
  }

  // 消息时间线里的文件卡片：直接给 Office 附件加「添加到我的文件」。
  // 「文件」面板在部分房间（例如较早的加密房间）会渲染成空列表，不能只依赖面板入口。
  function decorateMessageFileCards() {
    var list = document.querySelector(".mx_RoomView_MessageList");
    if (!list) return;
    var tiles = list.querySelectorAll("[data-event-id]");
    for (var i = 0; i < tiles.length; i++) {
      var tile = tiles[i];
      if (tile.closest(".mx_FilePanel")) continue;
      // 只处理视口附近的卡片：长历史房间里有大量离屏节点，逐个走 fiber 很浪费。
      var rect = tile.getBoundingClientRect();
      if (rect.bottom < -200 || rect.top > window.innerHeight + 400) continue;
      var info = chatFileInfoFromNode(tile, false);
      if (!info) continue;
      // 只处理带内联「下载」按钮的文件卡片，避免给图片/语音等消息增加无关按钮。
      var download = tile.querySelector('button[aria-label="下载"], button[title="下载"]');
      if (!download || !download.parentNode) continue;
      if (!tile.querySelector("[data-lt-mf-quick]")) {
        download.parentNode.insertBefore(createQuickAdd(info, download), download);
      }
      addQuickPreview(tile, info, download);
      addQuickEdit(tile, info, download);
    }
  }

  function currentChatFile() {
    var now = Date.now();
    if (mfInfoCache.id !== mfLastEventId || now - mfInfoCache.at > 2000) {
      mfInfoCache.id = mfLastEventId;
      mfInfoCache.info = chatFileInfo(mfLastEventId);
      mfInfoCache.at = now;
    }
    return mfInfoCache.info;
  }

  function requireChatFile() {
    var info = chatFileInfo(mfLastEventId);
    if (!info) {
      toast("仅支持聊天中的 Office 文档（doc/docx/xls/xlsx/ppt/pptx/pdf 等）", true);
      return null;
    }
    return info;
  }

  // 消息悬浮工具栏：把「预览」「转存」放到「选项」左边
  function decorateToolbar() {
    var bars = document.querySelectorAll('[role="toolbar"][aria-label="消息操作"]');
    for (var i = 0; i < bars.length; i++) {
      var bar = bars[i];
      var opt = bar.querySelector('button[aria-label="选项"]');
      if (!opt || opt.parentNode !== bar) continue;
      var preview = bar.querySelector("[data-lt-mf-preview]");
      var collab = bar.querySelector("[data-lt-mf-collab]");
      var save = bar.querySelector("[data-lt-mf-save]");
      if (!preview) {
        preview = opt.cloneNode(true);
        preview.setAttribute("data-lt-mf-preview", "1");
        preview.setAttribute("aria-label", "文档预览");
        preview.setAttribute("title", "用 OnlyOffice 预览");
        preview.removeAttribute("aria-haspopup");
        preview.removeAttribute("aria-expanded");
        preview.removeAttribute("data-testid");
        preview.innerHTML = ICON_VIEW;
        preview.addEventListener("click", function (e) {
          e.preventDefault(); e.stopPropagation();
          var info = requireChatFile();
          if (info) previewChatFile(info);
        }, true);
        bar.insertBefore(preview, opt);
      }
      if (!collab) {
        collab = opt.cloneNode(true);
        collab.setAttribute("data-lt-mf-collab", "1");
        collab.setAttribute("aria-label", "协同编辑");
        collab.setAttribute("title", "协同编辑（多人实时编辑）");
        collab.removeAttribute("aria-haspopup");
        collab.removeAttribute("aria-expanded");
        collab.removeAttribute("data-testid");
        collab.innerHTML = ICON_EDIT;
        collab.addEventListener("click", function (e) {
          e.preventDefault(); e.stopPropagation();
          var info = requireChatFile();
          if (info) collabEditChatFile(info);
        }, true);
        if (save && save.parentNode === bar) bar.insertBefore(collab, save);
        else bar.insertBefore(collab, opt);
      }
      if (!save) {
        save = opt.cloneNode(true);
        save.setAttribute("data-lt-mf-save", "1");
        save.setAttribute("aria-label", "转存到我的文件");
        save.setAttribute("title", "转存到我的文件");
        save.removeAttribute("aria-haspopup");
        save.removeAttribute("aria-expanded");
        save.removeAttribute("data-testid");
        save.innerHTML = ICON_SAVE;
        save.addEventListener("click", function (e) {
          e.preventDefault(); e.stopPropagation();
          var info = requireChatFile();
          if (info) saveChatFile(info);
        }, true);
        bar.insertBefore(save, opt);
      }
      var info = currentChatFile();
      var shown = !!info;
      // 预览按 OnlyOffice 实际支持格式显示；加密附件在客户端解密后同样可以预览。
      preview.style.display = (shown && canPreview(info.filename)) ? "" : "none";
      // 协同编辑仅对可编辑 OOXML 格式开放。
      collab.style.display = (shown && canEdit(info.filename)) ? "" : "none";
      save.style.display = shown ? "" : "none";
    }
  }

  function closeMenus() {
    try {
      var target = document.activeElement || document.body;
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
    } catch (e) { /* ignore */ }
  }

  // 消息右键 / 「…」菜单：追加「文档预览」「协同编辑」「转存到我的文件」
  function decorateMessageMenu(menu) {
    var inner = menu.querySelector(".mx_MessageContextMenu");
    if (!inner) return;
    var info = currentChatFile();
    if (!info) return;
    var list = menu.querySelector(".mx_IconizedContextMenu_optionList");
    // 模板必须排除自己注入的项，否则第二次调用会克隆克隆体。
    var tpl = list
      ? list.querySelector('[role="menuitem"]:not([data-lt-mf-menu-preview]):not([data-lt-mf-menu-collab]):not([data-lt-mf-menu-save])')
      : null;
    if (!list || !tpl) return;

    function addItem(attr, label, icon, handler) {
      // 去重只能查后代里的注入项：menu 自身的属性用 querySelector 查不到，
      // 之前把标记打在 menu 上再 querySelector 判断，会导致 sweep 每次都重复追加，
      // 右键菜单里「转存到我的文件」越加越多。
      if (list.querySelector("[" + attr + "]")) return;
      var li = tpl.cloneNode(true);
      li.setAttribute(attr, "1");
      li.setAttribute("aria-label", label);
      li.removeAttribute("data-lt-hidden");
      li.style.removeProperty("display");
      var labelEl = li.querySelector(".mx_IconizedContextMenu_label") || li.querySelector("div");
      if (labelEl) labelEl.textContent = label;
      var oldSvg = li.querySelector("svg");
      if (oldSvg) {
        var holder = el("div");
        holder.innerHTML = icon;
        if (holder.firstChild) oldSvg.parentNode.replaceChild(holder.firstChild, oldSvg);
      }
      li.addEventListener("click", function (e) {
        e.preventDefault(); e.stopPropagation();
        closeMenus();
        handler(info);
      }, true);
      list.insertBefore(li, tpl);
    }
    if (canPreview(info.filename)) {
      addItem("data-lt-mf-menu-preview", "文档预览", ICON_VIEW, previewChatFile);
    }
    if (canEdit(info.filename)) {
      addItem("data-lt-mf-menu-collab", "协同编辑", ICON_EDIT, collabEditChatFile);
    }
    addItem("data-lt-mf-menu-save", "转存到我的文件", ICON_SAVE, saveChatFile);
  }

  // ---------------- 左侧「消息列」上方的入口 ----------------

  // 克隆「消息列」按钮，换成文件夹图标和「我的文件」文案：
  // 这样字号、行高、间距、hover、折叠态全部沿用 Element 自己的样式，不再自绘一条边框条。
  function cloneEntryRow(src) {
    var row = src.cloneNode(true);
    var i;
    row.setAttribute("data-lt-mf-entry", "1");
    row.setAttribute("aria-label", "我的文件");
    row.setAttribute("title", "我的文件（OnlyOffice 文档）");
    row.removeAttribute("id");
    row.removeAttribute("aria-haspopup");
    row.removeAttribute("aria-expanded");
    row.removeAttribute("aria-controls");
    row.removeAttribute("aria-pressed");
    // 克隆保留了原按钮的 aria-labelledby，但被引用的 id 上面已经删掉，留着会让读屏读不到名字。
    row.removeAttribute("aria-labelledby");
    row.removeAttribute("data-state");
    row.removeAttribute("data-testid");
    // 克隆会带上原按钮的无障碍 id 和未读指示点，后者对「我的文件」没有意义。
    var nodes = row.querySelectorAll("[id]");
    for (i = 0; i < nodes.length; i++) nodes[i].removeAttribute("id");
    // Element 的图标容器 class 形如 _indicator-icon_xxx，名字里也含 indicator。
    // 只删真正的未读角标（不含 svg 的元素），否则会把图标和文案一起删掉，按钮变成空白。
    nodes = row.querySelectorAll('[data-indicator],[class*="indicator"],[class*="Indicator"]');
    for (i = 0; i < nodes.length; i++) {
      if (nodes[i].querySelector("svg")) continue;
      if (nodes[i].parentNode) nodes[i].parentNode.removeChild(nodes[i]);
    }

    var oldSvg = row.querySelector(".mx_ThreadsActivityCentreButton_Icon") || row.querySelector("svg");
    if (oldSvg) {
      var holder = el("span");
      holder.innerHTML = ICON_FILES;
      var newSvg = holder.firstChild;
      if (newSvg && oldSvg.parentNode) {
        var cls = oldSvg.getAttribute("class");
        if (cls) newSvg.setAttribute("class", cls);
        // 与 Element 原生图标一致用 1em（由按钮尺寸驱动）；写死 24px 在 32px 按钮里会偏大。
        newSvg.setAttribute("width", "1em");
        newSvg.setAttribute("height", "1em");
        // 图标是描边风格：显式压掉可能继承来的 fill，避免被渲染成实心块。
        newSvg.setAttribute("fill", "none");
        newSvg.setAttribute("stroke", "currentColor");
        newSvg.style.fill = "none";
        newSvg.style.stroke = "currentColor";
        newSvg.setAttribute("aria-hidden", "true");
        oldSvg.parentNode.replaceChild(newSvg, oldSvg);
      }
    }

    // 展开态按钮里是「图标 + 文案」；折叠态只有图标，保持图标即可（title 提供提示）。
    var replaced = false;
    var walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT, null);
    var text;
    while ((text = walker.nextNode())) {
      if ((text.nodeValue || "").trim() === "消息列") {
        text.nodeValue = "我的文件";
        replaced = true;
      }
    }
    nodes = row.querySelectorAll('[title="消息列"]');
    for (i = 0; i < nodes.length; i++) nodes[i].setAttribute("title", "我的文件");
    if (!replaced && row.classList.contains("expanded")) {
      row.appendChild(el("span", "mx_ThreadsActivityCentreButton_Text", "我的文件"));
    }

    row.addEventListener("click", function (e) {
      e.preventDefault();
      e.stopPropagation();
      openPanel();
    }, true);
    return row;
  }

  function injectEntry() {
    // Element 1.12 的左栏是 <nav class="mx_SpacePanel">，底部依次是
    // 「消息列」(ThreadsActivityCentre) 和「设置」(QuickSettingsButton)。
    // 把入口插到消息列容器前面，才能和它们排在同一组底部菜单里。
    // 兼容可能同时存在多个 .mx_SpacePanel（例如布局切换时残留的隐藏节点）：
    // 选第一个真正带「消息列」按钮的面板，而不是盲目取第一个。
    var panels = document.querySelectorAll(".mx_SpacePanel");
    var panel = null;
    var srcBtn = null;
    for (var pi = 0; pi < panels.length; pi++) {
      // 必须排除自己注入的克隆：它排在真实按钮前面，否则会拿克隆去克隆，
      // 折叠/展开切换时也检测不到真实状态，入口内容会一直是旧的。
      var candidate = panels[pi].querySelector(".mx_ThreadsActivityCentreButton:not([data-lt-mf-entry])");
      if (candidate) {
        panel = panels[pi];
        srcBtn = candidate;
        break;
      }
    }
    if (!panel || !srcBtn) return;
    var anchor = panel.querySelector(".mx_ThreadsActivityCentre_container") || srcBtn;
    if (!srcBtn || !anchor) return;
    while (anchor.parentNode && anchor.parentNode !== panel) anchor = anchor.parentNode;
    if (anchor.parentNode !== panel) return;

    // React 重渲染可能把原生节点挤到别的位置（或换掉折叠/展开态），
    // 每次 sweep 都检查位置和态，而不是只在“不存在”时才插入。
    var existing = panel.querySelector("[data-lt-mf-entry]");
    var expanded = srcBtn.classList.contains("expanded");
    if (existing) {
      if (existing.parentNode !== panel) {
        if (existing.parentNode) existing.parentNode.removeChild(existing);
        existing = null;
      } else if (existing.classList.contains("expanded") !== expanded) {
        panel.removeChild(existing);
        existing = null;
      } else if (!existing.querySelector("svg") || (expanded && !(existing.textContent || "").trim())) {
        // 旧版本可能注入了空壳（图标容器被误删）：内容缺失时直接重建。
        panel.removeChild(existing);
        existing = null;
      }
    }
    if (existing) {
      if (existing.nextElementSibling !== anchor) panel.insertBefore(existing, anchor);
      return;
    }
    panel.insertBefore(cloneEntryRow(srcBtn), anchor);
    console.info("[令通] 我的文件入口已注入 -> 消息列上方");
  }

  // ---------------- 「我的文件」面板 ----------------

  function openPanel() {
    if (panelOverlay) return;
    var overlay = el("div", "lt-mf-overlay");
    var panel = el("div", "lt-mf-panel");

    var head = el("div", "lt-mf-head");
    head.appendChild(el("div", "lt-mf-title", "我的文件"));
    head.appendChild(el("div", "lt-mf-sub", "支持手动上传，也可从聊天转存 · 可预览 / 编辑 / 发送到聊天"));
    var picker = el("input");
    picker.type = "file";
    picker.multiple = true;
    picker.style.display = "none";
    picker.addEventListener("change", function () {
      uploadFiles(picker.files);
      picker.value = "";
    });
    head.appendChild(picker);
    head.appendChild(button("上传文件", ICON_UPLOAD, "lt-btn-primary", function () { picker.click(); }));
    head.appendChild(button("刷新", ICON_REFRESH, "", function () { refreshFiles(); }));
    head.appendChild(button("", ICON_CLOSE, "lt-btn-icon", function () { closePanel(); }));
    panel.appendChild(head);

    var body = el("div", "lt-mf-body");
    body.setAttribute("data-lt-mf-body", "1");
    panel.appendChild(body);

    var foot = el("div", "lt-mf-foot", "编辑保存会覆盖原文件；在编辑器关闭后列表自动刷新。 OnlyOffice 服务经同源 /officeserver/ 访问。");
    panel.appendChild(foot);

    overlay.appendChild(panel);
    overlay.addEventListener("mousedown", function (e) {
      if (e.target === overlay) closePanel();
    });
    document.body.appendChild(overlay);
    panelOverlay = overlay;
    refreshFiles();
  }

  function closePanel() {
    if (panelOverlay && panelOverlay.parentNode) panelOverlay.parentNode.removeChild(panelOverlay);
    panelOverlay = null;
  }

  function currentBody() {
    return panelOverlay ? panelOverlay.querySelector("[data-lt-mf-body]") : null;
  }

  // ---------------- 手动上传 ----------------

  function uploadOne(file) {
    var q = "?name=" + encodeURIComponent(file.name) +
      "&mimetype=" + encodeURIComponent(file.type || "");
    var headers = authHeaders();
    headers["Content-Type"] = "application/octet-stream";
    return fetch(apiBase() + "/files/upload" + q, {
      method: "POST",
      headers: headers,
      body: file
    }).then(function (resp) {
      return resp.json().catch(function () { return {}; }).then(function (payload) {
        if (!resp.ok) throw new Error(payload && payload.error ? payload.error : "HTTP " + resp.status);
        return payload;
      });
    });
  }

  function uploadFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    toast("正在上传 " + files.length + " 个文件…");
    var ok = 0;
    var failed = [];
    // 串行上传：单个大文件也不会把连接和进度提示挤爆
    var chain = Promise.resolve();
    files.forEach(function (file) {
      chain = chain.then(function () {
        return uploadOne(file).then(
          function () { ok += 1; },
          function (err) { failed.push(file.name + "（" + err.message + "）"); }
        );
      });
    });
    chain.then(function () {
      if (failed.length) {
        toast("上传完成 " + ok + " 个，失败 " + failed.length + " 个：" + failed.join("；"), true);
      } else {
        toast("已上传 " + ok + " 个文件到我的文件");
      }
      refreshFiles();
    });
  }

  function refreshFiles() {
    var body = currentBody();
    if (!body) return;
    body.innerHTML = "";
    body.appendChild(el("div", "lt-mf-empty", "正在加载…"));
    apiFetch("/files")
      .then(function (data) {
        filesCache = data.files || [];
        renderFiles(filesCache);
      })
      .catch(function (err) {
        var box = el("div", "lt-mf-empty");
        box.appendChild(el("strong", null, "加载失败"));
        box.appendChild(el("div", null, err.message));
        body.innerHTML = "";
        body.appendChild(box);
      });
  }

  function renderFiles(files) {
    var body = currentBody();
    if (!body) return;
    body.innerHTML = "";
    if (!files.length) {
      var empty = el("div", "lt-mf-empty");
      empty.appendChild(el("strong", null, "还没有文件"));
      empty.appendChild(el("div", null, "点击右上角「上传文件」，或在聊天文件卡片上点击文件夹图标添加"));
      body.appendChild(empty);
      return;
    }
    var table = el("table", "lt-mf-table");
    var thead = el("thead");
    var hr = el("tr");
    ["文件名", "大小", "更新时间", "操作"].forEach(function (t, i) {
      var th = el("th", null, t);
      if (i === 0) th.style.width = "38%";
      if (i === 1) th.style.width = "10%";
      if (i === 2) th.style.width = "18%";
      if (i === 3) th.style.width = "34%";
      hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);
    var tbody = el("tbody");
    files.forEach(function (f) { tbody.appendChild(fileRow(f)); });
    table.appendChild(tbody);
    body.appendChild(table);
  }

  function fileRow(f) {
    var tr = el("tr");
    var tdName = el("td");
    var nameBox = el("div", "lt-mf-name");
    nameBox.appendChild(el("span", "lt-mf-ext", f.ext || "file"));
    nameBox.appendChild(el("span", null, f.name));
    tdName.appendChild(nameBox);
    tr.appendChild(tdName);
    tr.appendChild(el("td", null, fmtSize(f.size)));
    tr.appendChild(el("td", null, fmtTime(f.updatedAt)));

    var tdOps = el("td");
    var ops = el("div", "lt-mf-ops");
    if (f.previewable !== false) ops.appendChild(button("预览", ICON_VIEW, "", function () { openFile(f, "view"); }));
    if (f.editable) ops.appendChild(button("编辑", ICON_EDIT, "lt-btn-primary", function () { openFile(f, "edit"); }));
    ops.appendChild(button("发送聊天", ICON_SEND, "", function () { openRoomPicker(f); }));
    ops.appendChild(button("", ICON_DOWN, "lt-btn-icon", function () { downloadFile(f); }));
    ops.appendChild(button("", ICON_DEL, "lt-btn-icon lt-btn-danger", function () { deleteFile(f); }));
    tdOps.appendChild(ops);
    tr.appendChild(tdOps);
    return tr;
  }

  function openFile(f, mode) {
    if (mode === "view") showPreviewLoading("正在打开文档预览，请稍候…");
    loadConfig()
      .then(function () {
        // 后端会等 OnlyOffice 保存回调落盘后才返回只读预览配置（避免读到保存前的旧内容），
        // 这里再刷新一次列表，让大小/更新时间与文档内容保持一致。
        return apiFetch("/office/config/" + encodeURIComponent(f.id) + "?mode=" + mode);
      })
      .then(function (res) {
        if (mode === "view") refreshFiles();
        openOffice(res.config, f.name, res.mode || mode, f, mode === "view" ? clearPreviewLoading : null);
      })
      .catch(function (err) {
        if (mode === "view") clearPreviewLoading();
        var msg = err && err.message ? err.message : String(err);
        toast(msg.indexOf("正在保存") === 0 ? msg : "打开文档失败：" + msg, true);
      });
  }

  function downloadFile(f) {
    apiBlob("/files/" + encodeURIComponent(f.id) + "/content")
      .then(function (blob) {
        var url = URL.createObjectURL(blob);
        var a = el("a");
        a.href = url;
        a.download = f.name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
      })
      .catch(function (err) { toast("下载失败：" + err.message, true); });
  }

  function deleteFile(f) {
    if (!window.confirm("确定删除「" + f.name + "」？该操作不可恢复。")) return;
    apiFetch("/files/" + encodeURIComponent(f.id), { method: "DELETE" })
      .then(function () { toast("已删除：" + f.name); refreshFiles(); })
      .catch(function (err) { toast("删除失败：" + err.message, true); });
  }

  // ---------------- 通过聊天发送 ----------------

  function openRoomPicker(f) {
    var cli = client();
    if (!cli) { toast("尚未登录，无法发送到聊天", true); return; }
    var rooms = [];
    try {
      rooms = (cli.getRooms() || []).filter(function (r) {
        try { return r.getMyMembership() === "join"; } catch (e) { return false; }
      });
    } catch (e) { /* ignore */ }
    if (!rooms.length) { toast("没有可发送的会话", true); return; }

    if (roomOverlay && roomOverlay.parentNode) roomOverlay.parentNode.removeChild(roomOverlay);
    var overlay = el("div", "lt-mf-overlay");
    overlay.style.zIndex = "96000";
    var panel = el("div", "lt-mf-panel");
    panel.style.width = "min(480px, 92vw)";
    panel.style.height = "min(520px, 80vh)";

    var head = el("div", "lt-mf-head");
    head.appendChild(el("div", "lt-mf-title", "发送到聊天"));
    head.appendChild(el("div", "lt-mf-sub", f.name));
    head.appendChild(button("", ICON_CLOSE, "lt-btn-icon", function () { closeRoomPicker(); }));
    panel.appendChild(head);

    var box = el("div", "lt-mf-rooms");
    var search = el("input");
    search.type = "text";
    search.placeholder = "搜索会话…";
    box.appendChild(search);
    var list = el("div", "lt-mf-room-list");
    box.appendChild(list);
    panel.appendChild(box);
    overlay.appendChild(panel);
    overlay.addEventListener("mousedown", function (e) { if (e.target === overlay) closeRoomPicker(); });
    document.body.appendChild(overlay);
    roomOverlay = overlay;

    function roomName(r) {
      try {
        // r.name 是 matrix-js-sdk 计算后的显示名：优先显式房间名，
        // 单聊/多人群会自动用对方/成员的显示名。getName() 只返回显式设置的
        // m.room.name，绝大多数会话为空，所以绝不能只靠它，更不能回退到 roomId。
        var n = (r.name || "").trim();
        if (n) return n;
        var alias = "";
        try { alias = r.getCanonicalAlias ? r.getCanonicalAlias() : ""; } catch (e) { alias = ""; }
        if (alias) return alias;
        var members = [];
        try {
          var joined = r.getJoinedMembers ? r.getJoinedMembers() : [];
          var myId = cli.getUserId ? cli.getUserId() : "";
          for (var i = 0; i < joined.length; i++) {
            var m = joined[i];
            if (myId && m.userId === myId) continue;
            members.push((m.name || m.userId || "").trim());
          }
        } catch (e) { /* ignore */ }
        members = members.filter(Boolean);
        if (members.length) {
          return members.slice(0, 3).join("、") + (members.length > 3 ? " 等 " + members.length + " 人" : "");
        }
        return "未命名会话";
      } catch (e) {
        return "未命名会话";
      }
    }
    // m.direct 是 Element 自己的单聊判定依据；只有账号从未维护过 m.direct 时，
    // 才退回“仅 2 名成员”。否则 2 人小群（例如 AI 助手房间）会被误归到「人员」。
    var directIds = {};
    try {
      var dmEvent = cli.getAccountData ? cli.getAccountData("m.direct") : null;
      var dmContent = dmEvent && dmEvent.getContent ? dmEvent.getContent() : {};
      Object.keys(dmContent || {}).forEach(function (uid) {
        (dmContent[uid] || []).forEach(function (id) { directIds[id] = 1; });
      });
    } catch (e) { /* ignore */ }
    var hasDmData = Object.keys(directIds).length > 0;
    function isDirectRoom(r) {
      if (directIds[r.roomId]) return true;
      if (hasDmData) return false;
      try { return Object.keys(r.getJoinedMembers() || {}).length === 2; } catch (e) { return false; }
    }
    function draw() {
      var q = (search.value || "").trim().toLowerCase();
      list.innerHTML = "";
      var matched = rooms.filter(function (r) { return !q || roomName(r).toLowerCase().indexOf(q) !== -1; });
      var people = matched.filter(isDirectRoom);
      var groups = matched.filter(function (r) { return !isDirectRoom(r); });

      function addSection(title, arr) {
        if (!arr.length) return;
        list.appendChild(el("div", "lt-mf-room-group", title));
        arr.forEach(function (r) {
          var b = el("button", "lt-mf-room", roomName(r));
          b.type = "button";
          b.addEventListener("click", function () { sendFileToRoom(f, r.roomId, roomName(r)); });
          list.appendChild(b);
        });
      }
      addSection("人员", people);
      addSection("房间", groups);
      if (!list.children.length) list.appendChild(el("div", "lt-mf-empty", "没有匹配的会话"));
    }
    search.addEventListener("input", draw);
    draw();
    setTimeout(function () { try { search.focus(); } catch (e) { /* ignore */ } }, 30);
  }

  function closeRoomPicker() {
    if (roomOverlay && roomOverlay.parentNode) roomOverlay.parentNode.removeChild(roomOverlay);
    roomOverlay = null;
  }

  function sendFileToRoom(f, roomId, roomLabel) {
    var cli = client();
    if (!cli) { toast("尚未登录", true); return; }
    toast("正在发送到「" + roomLabel + "」…");
    apiBlob("/files/" + encodeURIComponent(f.id) + "/content")
      .then(function (blob) {
        var file = new File([blob], f.name, { type: f.mime || "application/octet-stream" });
        return cli.uploadContent(file, {});
      })
      .then(function (res) {
        var uri = res && (res.content_uri || res.contentUri);
        if (!uri) throw new Error("上传媒体未返回 content_uri");
        return cli.sendMessage(roomId, {
          msgtype: "m.file",
          body: f.name,
          filename: f.name,
          url: uri,
          info: { size: f.size, mimetype: f.mime || "application/octet-stream" }
        });
      })
      .then(function () {
        closeRoomPicker();
        toast("已发送到「" + roomLabel + "」");
        try {
          if (window.mxDispatcher) window.mxDispatcher.dispatch({ action: "view_room", room_id: roomId });
        } catch (e) { /* ignore */ }
      })
      .catch(function (err) { toast("发送失败：" + (err && err.message ? err.message : err), true); });
  }

  // ---------------- OnlyOffice 编辑器 ----------------

  function ensureDocsApi(done, fail) {
    if (window.DocsAPI && window.DocsAPI.DocEditor) return done();
    if (officeLoading) {
      officeLoading.push({ done: done, fail: fail });
      return;
    }
    officeLoading = [{ done: done, fail: fail }];
    var script = document.createElement("script");
    script.src = officeBase() + "web-apps/apps/api/documents/api.js";
    script.onload = function () {
      var queue = officeLoading || [];
      officeLoading = null;
      queue.forEach(function (q) {
        if (window.DocsAPI && window.DocsAPI.DocEditor) q.done();
        else q.fail(new Error("DocsAPI 未就绪"));
      });
    };
    script.onerror = function () {
      var queue = officeLoading || [];
      officeLoading = null;
      queue.forEach(function (q) { q.fail(new Error("OnlyOffice 文档服务不可用，请检查 /officeserver/ 反代")); });
    };
    document.head.appendChild(script);
  }

  function closeOffice() {
    var hadOverlay = !!officeOverlay;
    document.body.classList.remove("lt-office-open");
    if (docEditor) {
      try { docEditor.destroyEditor(); } catch (e) { /* ignore */ }
      docEditor = null;
    }
    if (officeOverlay && officeOverlay.parentNode) officeOverlay.parentNode.removeChild(officeOverlay);
    officeOverlay = null;
    // 文档还没就绪就被用户关掉时，同步撤掉“正在打开”的加载提示
    if (hadOverlay) clearPreviewLoading();
    // 删除加密附件预览用的临时明文（失败也无妨，服务端会按 SESSION_TTL 兜底清理）
    if (officeTempFileId) {
      var tempId = officeTempFileId;
      officeTempFileId = null;
      apiFetch("/files/" + encodeURIComponent(tempId), { method: "DELETE" }).catch(function () {});
    }
  }

  // 抽屉左边缘：紧贴最左侧菜单列右侧，覆盖其余整个客户端区域。
  // Element 完整布局是「SpacePanel（空间/主页图标列）+ 会话列表 + 聊天区」，
  // 抽屉只保留最左侧的 SpacePanel；精简布局没有 SpacePanel 时，
  // 退回到会话列表本身，避免把左侧菜单也盖住。
  function officeDrawerLeft() {
    var nodes = document.querySelectorAll(".mx_SpacePanel, .mx_LeftPanel, .mx_RoomList");
    var leftmost = null;
    for (var i = 0; i < nodes.length; i++) {
      var rect = nodes[i].getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) continue;
      if (!leftmost || rect.left < leftmost.left) leftmost = rect;
    }
    if (leftmost) return Math.round(leftmost.right);
    // 兜底：拿不到左侧列时按聊天区左边缘，仍避免覆盖整个窗口。
    var view = document.querySelector(".mx_RoomView");
    if (view) {
      var vr = view.getBoundingClientRect();
      if (vr.left > 0 && vr.width > 320) return Math.round(vr.left);
    }
    return 0;
  }

  function placeOfficeDrawer(overlay) {
    overlay.style.left = officeDrawerLeft() + "px";
  }

  function openOffice(config, title, mode, file, onReady, modeLabel) {
    closeOffice();
    // 抽屉打开期间隐藏 Electron 自绘的窗口按钮（#lt-caption），
    // 右上角只保留抽屉自己的关闭按钮，避免与最小化/最大化/关闭重叠。
    document.body.classList.add("lt-office-open");
    var overlay = el("div", "lt-office-overlay");
    placeOfficeDrawer(overlay);
    // Electron 客户端顶部有窗口控制按钮（最小化/最大化/关闭），
    // 抽屉从标题栏下方开始，避免遮挡系统按钮。
    if (/Electron\//i.test(navigator.userAgent)) overlay.classList.add("lt-office-overlay-app");
    var panel = el("div", "lt-office-panel");
    var head = el("div", "lt-office-head");
    // 左侧返回：不弹窗，关闭抽屉回到聊天/文件面板
    head.appendChild(button("返回", ICON_BACK, "lt-office-back", function () {
      closeOffice();
      if (mode === "edit" && panelOverlay) refreshFiles();
    }));
    head.appendChild(el("div", "lt-office-title", title));
    head.appendChild(el("div", "lt-office-mode",
      modeLabel || (mode === "edit" ? "编辑模式 · 保存覆盖原文件" : "只读预览")));
    head.appendChild(button("", ICON_CLOSE, "lt-btn-icon", function () {
      closeOffice();
      if (mode === "edit" && panelOverlay) refreshFiles();
    }));
    panel.appendChild(head);
    var frame = el("div", "lt-office-frame");
    var holder = el("div");
    holder.id = "lt-office-editor-" + Date.now();
    holder.innerHTML = '<div class="lt-office-loading">正在加载文档服务…</div>';
    frame.appendChild(holder);
    panel.appendChild(frame);
    overlay.appendChild(panel);
    document.body.appendChild(overlay);
    officeOverlay = overlay;

    ensureDocsApi(
      function () {
        holder.innerHTML = "";
        try {
          if (onReady) {
            // 文档真正渲染完成后再撤掉“正在打开”的加载提示
            config.events = config.events || {};
            var prevReady = config.events.onDocumentReady;
            config.events.onDocumentReady = function (e) {
              if (typeof prevReady === "function") prevReady(e);
              onReady();
            };
          }
          docEditor = new window.DocsAPI.DocEditor(holder.id, config);
        } catch (err) {
          if (onReady) onReady();
          holder.innerHTML = "";
          holder.appendChild(el("div", "lt-office-loading", "编辑器初始化失败：" + err.message));
        }
      },
      function (err) {
        if (onReady) onReady();
        holder.innerHTML = "";
        holder.appendChild(el("div", "lt-office-loading", err.message));
      }
    );
  }

  // ---------------- 扫描与启动 ----------------

  // sweep() 会改 DOM；如果 MutationObserver 回调里同步再跑 sweep，
  // 就会形成「改 DOM → 观察回调 → 改 DOM」的死循环，渲染进程满核并持续
  // 创建节点（实测 8s 涨 100MB）直到界面卡死。所以观察回调只做合并调度，
  // 由定时器统一执行，且同一时间只允许一个 sweep 在跑。
  var sweepScheduled = false;
  var sweepRunning = false;

  function scheduleSweep(delay) {
    if (sweepScheduled) return;
    sweepScheduled = true;
    setTimeout(function () {
      sweepScheduled = false;
      sweep();
    }, delay == null ? 250 : delay);
  }

  function sweep() {
    // 编辑器覆盖层打开时聊天界面不可见，没必要扫描；窗口隐藏时也跳过。
    if (officeOverlay || document.hidden) return;
    if (sweepRunning) return;
    sweepRunning = true;
    try {
      injectEntry();
      decorateToolbar();
      decorateChatFiles();
      decorateMessageFileCards();
      var menus = document.querySelectorAll('[role="menu"]');
      for (var i = 0; i < menus.length; i++) decorateMessageMenu(menus[i]);
    } catch (e) {
      // 不打断界面，但把首个异常记下来，供一次性诊断上报（见 start()）。
      if (!window.__ltMfErr) window.__ltMfErr = (e && (e.stack || e.message)) || String(e);
    } finally {
      sweepRunning = false;
    }
  }

  document.addEventListener("mouseover", function (e) {
    var node = e.target && e.target.closest ? e.target.closest("[data-event-id]") : null;
    if (node) mfLastEventId = node.getAttribute("data-event-id") || "";
  }, true);
  document.addEventListener("contextmenu", function (e) {
    var node = e.target && e.target.closest ? e.target.closest("[data-event-id]") : null;
    if (node) mfLastEventId = node.getAttribute("data-event-id") || "";
  }, true);
  window.addEventListener("resize", function () {
    if (officeOverlay) placeOfficeDrawer(officeOverlay);
  });
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    if (officeOverlay) { closeOffice(); return; }
    if (roomOverlay) { closeRoomPicker(); return; }
    if (panelOverlay) closePanel();
  }, true);

  function start() {
    sweep();
    try {
      // 只观察节点增删，不观察 class/aria 变化（Element 高频更新属性，没必要跟）。
      new MutationObserver(function () { scheduleSweep(); }).observe(document.documentElement, {
        childList: true, subtree: true
      });
    } catch (e) { /* ignore */ }
    setInterval(function () { scheduleSweep(0); }, 1500);
    // 一次性诊断：把左栏选择结果打到本站访问日志（/branding/__diag?...）。
    // 只发一次、不含用户数据，用于确认不同账号/布局下入口为什么没出现。
    setTimeout(function () {
      try {
        var panels = document.querySelectorAll(".mx_SpacePanel");
        var btns = document.querySelectorAll(".mx_ThreadsActivityCentreButton");
        var entry = document.querySelectorAll("[data-lt-mf-entry]");
        var first = panels[0];
        var data = {
          p: panels.length,
          b: btns.length,
          e: entry.length,
          flag: !!window.__ltMyFilesLoaded,
          err: window.__ltMfErr || "",
          kids: first ? Array.prototype.map.call(first.children, function (n) {
            return n.tagName + "." + (n.className || "");
          }).join("~").slice(0, 1200) : "",
          scripts: Array.prototype.map.call(document.scripts, function (s) {
            return s.src;
          }).filter(function (s) { return s.indexOf("my-files") >= 0; }).join(",")
        };
        fetch("/branding/__diag?" + encodeURIComponent(JSON.stringify(data)), { cache: "no-store" }).catch(function () {});
      } catch (e) { /* ignore */ }
    }, 3500);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
