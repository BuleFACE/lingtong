/* 令通截图发送：在消息输入框右侧「更多选项」菜单中加入「截图发送」项，
   抓屏后框选区域，裁剪为 PNG 上传并作为图片消息发送到当前房间。

   截图来源优先级：
     1) Electron 主进程 desktopCapturer（window.elementShell.captureScreen）——无弹窗、抓主屏；
     2) 浏览器兜底 navigator.mediaDevices.getDisplayMedia（需安全上下文，用户选择屏幕）。

   由 patch.js 动态加载；重复执行安全。 */
(function () {
  "use strict";
  if (window.__ltCaptureLoaded) return;
  window.__ltCaptureLoaded = true;

  // 简洁相机：机身 + 圆镜头
  var ICON =
    '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
    '<path d="M9.4 4l-1.7 2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-2.7L14.6 4H9.4zM12 8.5a3.75 3.75 0 1 1 0 7.5 3.75 3.75 0 0 1 0-7.5zm0 1.5a2.25 2.25 0 1 0 0 4.5 2.25 2.25 0 0 0 0-4.5z"/>' +
    "</svg>";

  var CSS = [
    ".lt-shot-mask{position:fixed;inset:0;z-index:2147483000;background:rgba(8,10,14,.72);display:flex;align-items:center;justify-content:center;user-select:none;-webkit-user-select:none}",
    ".lt-shot-stage{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;cursor:crosshair}",
    ".lt-shot-img{max-width:94vw;max-height:90vh;box-shadow:0 18px 60px rgba(0,0,0,.5);pointer-events:none;-webkit-user-drag:none;user-drag:none}",
    ".lt-shot-sel{position:fixed;border:2px solid #4d6bfe;background:rgba(77,107,254,.16);box-shadow:0 0 0 9999px rgba(8,10,14,.35);pointer-events:none;display:none}",
    ".lt-shot-bar{position:fixed;left:50%;top:18px;transform:translateX(-50%);display:flex;gap:10px;align-items:center;padding:8px 12px;border-radius:10px;background:rgba(20,24,32,.92);color:#f4f6fa;font-size:13px;box-shadow:0 10px 30px rgba(0,0,0,.4)}",
    ".lt-shot-bar .lt-shot-tip{opacity:.8;white-space:nowrap}",
    ".lt-shot-bar button{font:inherit;border:none;border-radius:7px;padding:6px 12px;cursor:pointer;background:rgba(255,255,255,.14);color:#fff}",
    ".lt-shot-bar button.lt-shot-ok{background:#4d6bfe;font-weight:600}",
    ".lt-shot-bar button[disabled]{opacity:.55;cursor:default}",
    ".lt-shot-toast{position:fixed;right:20px;bottom:20px;z-index:2147483001;padding:10px 14px;border-radius:10px;background:rgba(20,24,32,.94);color:#fff;font-size:13px;box-shadow:0 12px 32px rgba(6,12,22,.35)}",
  ].join("\n");

  function injectStyle() {
    if (document.getElementById("lt-shot-style")) return;
    var s = document.createElement("style");
    s.id = "lt-shot-style";
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function toast(msg) {
    var t = document.createElement("div");
    t.className = "lt-shot-toast";
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () {
      if (t.parentNode) t.parentNode.removeChild(t);
    }, 2600);
  }

  function currentRoomId() {
    var m = String(location.hash || "").match(/#\/room\/([^/?#]+)/);
    if (!m) return null;
    try {
      return decodeURIComponent(m[1]);
    } catch (e) {
      return m[1];
    }
  }

  // ---------------- 更多选项菜单项 ----------------

  // 派发 Escape 关闭已打开的上下文菜单。实测该菜单不接管焦点（activeElement 为 body），
  // 事件必须派发到菜单根节点 [role="menu"] 才能关闭；本文件内自持，不跨文件依赖。
  function closeMenus(source) {
    try {
      var menu = source && source.closest ? source.closest('[role="menu"]') : null;
      if (!menu) menu = document.querySelector('[role="menu"]');
      if (menu) {
        menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
      }
    } catch (e) {
      /* ignore */
    }
  }

  // 只匹配输入框右侧「更多选项」菜单：role=menu、非消息操作菜单（无 .mx_MessageContextMenu）、
  // 存在原生 optionList，且能看到「投票」锚点。消息操作右键/…菜单（含 .mx_MessageContextMenu）一律不碰。
  function isComposerMenu(menu) {
    if (!menu || menu.getAttribute("role") !== "menu") return false;
    if (menu.querySelector(".mx_MessageContextMenu")) return false;
    var list = menu.querySelector(".mx_IconizedContextMenu_optionList");
    if (!list) return false;
    return !!menu.querySelector('[aria-label="投票"]') || (menu.textContent || "").indexOf("投票") !== -1;
  }

  function buildMenuItem() {
    var li = document.createElement("li");
    li.setAttribute("data-lt-shot-item", "1");
    li.className = "mx_AccessibleButton mx_IconizedContextMenu_item";
    li.setAttribute("role", "menuitem");
    li.setAttribute("tabindex", "-1");
    li.setAttribute("aria-label", "截图发送");
    li.innerHTML = ICON + '<span class="mx_IconizedContextMenu_label">截图发送</span>';

    var activated = false;
    function activate(ev) {
      if (ev) { ev.preventDefault(); ev.stopPropagation(); }
      if (activated) return;
      activated = true;
      closeMenus(li);
      startCapture();
    }
    li.addEventListener("click", activate);
    li.addEventListener("mousedown", activate);
    li.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" || ev.key === " ") activate(ev);
    });
    return li;
  }

  function injectMenuItems() {
    var menus = document.querySelectorAll('[role="menu"]');
    for (var i = 0; i < menus.length; i++) {
      var menu = menus[i];
      if (!isComposerMenu(menu)) continue;
      var list = menu.querySelector(".mx_IconizedContextMenu_optionList");
      if (!list || list.querySelector("[data-lt-shot-item]")) continue;
      // 插到列表最前：新项作为 first-of-type 拿原生首项圆角，「投票」保持 last-of-type，
      // 既有项外观零变化（追加到末尾会把「投票」的下圆角挤成中间项直角）。
      list.insertBefore(buildMenuItem(), list.firstElementChild);
    }
  }

  // ---------------- 抓屏 ----------------

  function grabScreen() {
    var api = window.elementShell;
    if (api && typeof api.captureScreen === "function") {
      return api.captureScreen().then(function (res) {
        if (res && res.dataUrl) return res;
        throw new Error((res && res.error) || "截图失败");
      });
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      return Promise.reject(new Error("当前环境不支持截图"));
    }
    return navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }).then(function (stream) {
      var track = stream.getVideoTracks()[0];
      var video = document.createElement("video");
      video.srcObject = stream;
      video.muted = true;
      return video.play().then(function () {
        return new Promise(function (resolve) {
          setTimeout(function () {
            var c = document.createElement("canvas");
            c.width = video.videoWidth;
            c.height = video.videoHeight;
            c.getContext("2d").drawImage(video, 0, 0);
            if (track) track.stop();
            resolve({ dataUrl: c.toDataURL("image/png"), width: c.width, height: c.height });
          }, 160);
        });
      });
    });
  }

  // ---------------- 框选与发送 ----------------

  var busy = false;

  function startCapture() {
    if (busy) return;
    busy = true;
    toast("正在截取屏幕…");
    grabScreen()
      .then(function (shot) {
        openEditor(shot);
      })
      .catch(function (err) {
        toast("截图失败：" + (err && err.message ? err.message : "未知错误"));
      })
      .then(function () {
        busy = false;
      });
  }

  function openEditor(shot) {
    injectStyle();
    var mask = document.createElement("div");
    mask.className = "lt-shot-mask";

    var stage = document.createElement("div");
    stage.className = "lt-shot-stage";

    var img = document.createElement("img");
    img.className = "lt-shot-img";
    img.draggable = false;
    img.src = shot.dataUrl;
    stage.appendChild(img);
    mask.appendChild(stage);

    var sel = document.createElement("div");
    sel.className = "lt-shot-sel";
    mask.appendChild(sel);

    var bar = document.createElement("div");
    bar.className = "lt-shot-bar";
    var tip = document.createElement("span");
    tip.className = "lt-shot-tip";
    tip.textContent = "按住鼠标拖动选择区域，Esc 取消";
    var btnCancel = document.createElement("button");
    btnCancel.type = "button";
    btnCancel.textContent = "取消";
    var btnSend = document.createElement("button");
    btnSend.type = "button";
    btnSend.className = "lt-shot-ok";
    btnSend.textContent = "发送";
    btnSend.disabled = true;
    bar.appendChild(tip);
    bar.appendChild(btnCancel);
    bar.appendChild(btnSend);
    mask.appendChild(bar);

    document.body.appendChild(mask);

    var dragging = false;
    var startX = 0;
    var startY = 0;
    var rect = null;

    function clampToImage(x, y) {
      var r = img.getBoundingClientRect();
      return {
        x: Math.min(Math.max(x, r.left), r.right),
        y: Math.min(Math.max(y, r.top), r.bottom),
      };
    }

    function paint() {
      if (!rect) return;
      sel.style.display = "block";
      sel.style.left = rect.x + "px";
      sel.style.top = rect.y + "px";
      sel.style.width = rect.w + "px";
      sel.style.height = rect.h + "px";
    }

    function onDown(ev) {
      if (ev.target.closest && ev.target.closest(".lt-shot-bar")) return;
      var p = clampToImage(ev.clientX, ev.clientY);
      dragging = true;
      startX = p.x;
      startY = p.y;
      rect = { x: p.x, y: p.y, w: 0, h: 0 };
      btnSend.disabled = true;
      paint();
      ev.preventDefault();
    }

    function onMove(ev) {
      if (!dragging) return;
      var p = clampToImage(ev.clientX, ev.clientY);
      rect = {
        x: Math.min(startX, p.x),
        y: Math.min(startY, p.y),
        w: Math.abs(p.x - startX),
        h: Math.abs(p.y - startY),
      };
      paint();
    }

    function onUp() {
      if (!dragging) return;
      dragging = false;
      var ok = rect && rect.w >= 6 && rect.h >= 6;
      btnSend.disabled = !ok;
      if (ok) {
        tip.textContent = Math.round((rect.w * shot.width) / img.getBoundingClientRect().width) + " × " +
          Math.round((rect.h * shot.height) / img.getBoundingClientRect().height) + " 像素";
      }
    }

    mask.addEventListener("mousedown", onDown, true);
    window.addEventListener("mousemove", onMove, true);
    window.addEventListener("mouseup", onUp, true);

    function close() {
      window.removeEventListener("mousemove", onMove, true);
      window.removeEventListener("mouseup", onUp, true);
      document.removeEventListener("keydown", onKey, true);
      if (mask.parentNode) mask.parentNode.removeChild(mask);
    }

    function onKey(ev) {
      if (ev.key === "Escape") {
        ev.preventDefault();
        close();
      }
    }
    document.addEventListener("keydown", onKey, true);

    btnCancel.addEventListener("click", close);

    btnSend.addEventListener("click", function () {
      if (!rect || rect.w < 6 || rect.h < 6) return;
      btnSend.disabled = true;
      btnCancel.disabled = true;
      tip.textContent = "发送中…";

      var r = img.getBoundingClientRect();
      var ratioX = shot.width / r.width;
      var ratioY = shot.height / r.height;
      var sx = Math.max(0, (rect.x - r.left) * ratioX);
      var sy = Math.max(0, (rect.y - r.top) * ratioY);
      var sw = Math.max(1, rect.w * ratioX);
      var sh = Math.max(1, rect.h * ratioY);

      var canvas = document.createElement("canvas");
      canvas.width = Math.round(sw);
      canvas.height = Math.round(sh);
      canvas.getContext("2d").drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

      canvas.toBlob(function (blob) {
        if (!blob) {
          tip.textContent = "裁剪失败";
          btnCancel.disabled = false;
          return;
        }
        sendImage(blob, canvas.width, canvas.height)
          .then(function () {
            close();
            toast("截图已发送");
          })
          .catch(function (err) {
            tip.textContent = "发送失败：" + (err && err.message ? err.message : "未知错误");
            btnCancel.disabled = false;
            btnSend.disabled = false;
          });
      }, "image/png");
    });
  }

  function b64url(bytes) {
    var arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    var bin = "";
    for (var i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  /** 标准 unpadded Base64（Element/Ruma 校验 hashes.sha256 时用这套字母表）。 */
  function b64std(bytes) {
    var arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    var bin = "";
    for (var i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
    return btoa(bin).replace(/=+$/, "");
  }

  /** 加密房间：按 Matrix 规范（AES-CTR + sha256）加密媒体后上传，事件里带 file 字段，
      由 Element 用房间密钥解密展示。 */
  function sendEncryptedImage(cli, roomId, blob, name, w, h) {
    if (!window.crypto || !window.crypto.subtle) {
      return Promise.reject(new Error("当前环境不支持加密媒体"));
    }
    var keyBytes = window.crypto.getRandomValues(new Uint8Array(32));
    // Matrix 规范：iv 前 8 字节随机，后 8 字节为 0（AES-CTR 计数器从 0 开始）
    var ivBytes = new Uint8Array(16);
    window.crypto.getRandomValues(ivBytes.subarray(0, 8));

    return blob
      .arrayBuffer()
      .then(function (plain) {
        return window.crypto.subtle
          .importKey("raw", keyBytes, { name: "AES-CTR" }, false, ["encrypt"])
          .then(function (key) {
            return window.crypto.subtle.encrypt({ name: "AES-CTR", counter: ivBytes, length: 64 }, key, plain);
          });
      })
      .then(function (cipher) {
        var encBlob = new Blob([cipher], { type: "application/octet-stream" });
        return Promise.resolve(cli.uploadContent(encBlob, { type: "image/png", name: name })).then(function (up) {
          var uri = typeof up === "string" ? up : up && up.content_uri;
          if (!uri) throw new Error("上传失败");
          return window.crypto.subtle.digest("SHA-256", cipher).then(function (digest) {
            return cli.sendEvent(roomId, "m.room.message", {
              msgtype: "m.image",
              body: name,
              file: {
                v: "v2",
                url: uri,
                key: {
                  kty: "oct",
                  key_ops: ["encrypt", "decrypt"],
                  alg: "A256CTR",
                  k: b64url(keyBytes),
                  ext: true,
                },
                iv: b64url(ivBytes),
                hashes: { sha256: b64std(digest) },
              },
              info: { w: w, h: h, mimetype: "image/png", size: blob.size },
            });
          });
        });
      });
  }

  function sendImage(blob, w, h) {
    var cli = window.mxMatrixClientPeg && window.mxMatrixClientPeg.get();
    if (!cli) return Promise.reject(new Error("当前会话未就绪"));
    var roomId = currentRoomId();
    if (!roomId) return Promise.reject(new Error("未进入房间"));

    var name = "截图-" + new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19) + ".png";
    var room = cli.getRoom && cli.getRoom(roomId);
    var encrypted = !!(room && room.hasEncryptionStateEvent && room.hasEncryptionStateEvent());

    if (encrypted) return sendEncryptedImage(cli, roomId, blob, name, w, h);

    var file = new File([blob], name, { type: "image/png" });
    return Promise.resolve(cli.uploadContent(file, { type: "image/png", name: name })).then(function (up) {
      var uri = typeof up === "string" ? up : up && up.content_uri;
      if (!uri) throw new Error("上传失败");
      return cli.sendEvent(roomId, "m.room.message", {
        msgtype: "m.image",
        body: name,
        url: uri,
        info: { w: w, h: h, mimetype: "image/png", size: blob.size },
      });
    });
  }

  // ---------------- 启动 ----------------

  function start() {
    injectMenuItems();
    try {
      new MutationObserver(function () {
        injectMenuItems();
      }).observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {
      /* ignore */
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
