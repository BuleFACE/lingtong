/* 令通截图发送：在消息输入框工具栏加「截图」按钮，抓屏后框选区域，
   裁剪为 PNG 上传并作为图片消息发送到当前房间。

   截图来源优先级：
     1) Electron 主进程 desktopCapturer（window.elementShell.captureScreen）——无弹窗、抓主屏；
     2) 浏览器兜底 navigator.mediaDevices.getDisplayMedia（需安全上下文，用户选择屏幕）。

   由 patch.js 动态加载；重复执行安全。 */
(function () {
  "use strict";
  if (window.__ltCaptureLoaded) return;
  window.__ltCaptureLoaded = true;

  var BTN_CLASS = "lt-shot-btn";
  // 简洁相机：机身 + 圆镜头 + 闪光灯点
  var ICON =
    '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="3.2" y="6.8" width="17.6" height="12.2" rx="2.6"/>' +
    '<circle cx="12" cy="12.9" r="3.5"/>' +
    '<circle cx="17.4" cy="9.9" r="0.95" fill="currentColor" stroke="none"/>' +
    "</svg>";

  var CSS = [
    ".lt-shot-btn{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;padding:0;border:none;border-radius:8px;background:transparent;color:var(--cpd-color-icon-secondary,#5b6472);cursor:pointer}",
    ".lt-shot-btn:hover{background:rgba(127,127,127,.12);color:var(--cpd-color-icon-primary,#1b1d22)}",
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

  // ---------------- 工具栏按钮 ----------------

  function injectButton() {
    var row = document.querySelector(".mx_MessageComposer_row");
    if (!row || row.querySelector("." + BTN_CLASS)) return;
    if (!document.querySelector('.mx_MessageComposer [contenteditable="true"]')) return;

    injectStyle();
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mx_AccessibleButton mx_MessageComposer_button " + BTN_CLASS;
    btn.setAttribute("aria-label", "截图发送");
    btn.title = "截图发送";
    btn.innerHTML = ICON;
    btn.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      startCapture();
    });

    var send = row.querySelector(".mx_SendMessageComposer");
    if (send && send.parentNode === row) row.insertBefore(btn, send);
    else row.appendChild(btn);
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
    injectButton();
    setInterval(injectButton, 1000);
    try {
      new MutationObserver(function () {
        injectButton();
      }).observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {
      /* ignore */
    }
    window.addEventListener("hashchange", function () {
      setTimeout(injectButton, 300);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
