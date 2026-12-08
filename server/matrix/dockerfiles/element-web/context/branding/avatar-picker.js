/* 令通头像选择器：设置 → 账户 → 个人资料。
   由 patch.js 动态加载（avatar-picker.css + 本脚本），不引第三方库、不引外链字体。
   职责：接管原生 Radix 头像菜单；48 槽系统头像；自定义上传 + 方形裁剪；
   统一走 Matrix uploadContent / setAvatarUrl 链路。 */
(function () {
  "use strict";

  var SLOT_COUNT = 48;
  var MAX_SIZE = 2 * 1024 * 1024;
  var ACCEPTED = ["image/png", "image/jpeg", "image/webp"];
  // 裁剪输出边长（仅 canvas 输出尺寸，不对应任何 CSS 显示尺寸）
  var OUT_SIZE = 512;

  var CHECK_SVG =
    '<svg viewBox="0 0 16 16" width="10" height="10" fill="none" aria-hidden="true">' +
    '<path d="M3.5 8.5l3 3 6-7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  var state = {
    manifest: null,
    slots: [], // 与 DOM 槽位一一对应的 manifest 引用
    selectedSlot: null, // 选中的槽位 DOM
    custom: null, // { img, url, zoom, ox, oy, renderScale, renderW, renderH }
    busy: false,
    overlay: null,
    refs: {},
    originalHTML: "",
    onDocKeydown: null,
    thumbCache: {} // mxc:// → blob: URL（按 mxc 缓存）
  };

  function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }

  function getClient() {
    try {
      var peg = window.mxMatrixClientPeg;
      return peg && typeof peg.get === "function" ? peg.get() : null;
    } catch (e) {
      return null;
    }
  }

  function findProfile() {
    var trigger = document.querySelector(".mx_AvatarSetting_avatar");
    if (!trigger) return null;
    var profile = trigger.closest(".mx_UserProfileSettings_profile") || trigger.parentElement;
    var display = trigger.querySelector(".mx_AvatarSetting_avatarDisplay");
    return { trigger: trigger, profile: profile, display: display };
  }

  // ---------- 入口注入与原生接管 ----------

  function decorateTrigger(trigger) {
    trigger.removeAttribute("aria-haspopup");
    trigger.removeAttribute("aria-expanded");
    trigger.removeAttribute("data-state");
    trigger.removeAttribute("type");
    trigger.setAttribute("role", "button");
    trigger.setAttribute("aria-label", "更换头像");
    trigger.setAttribute("tabindex", "0");
  }

  function nativeBlockHandler(e) {
    if (e.type === "keydown") {
      if (e.key !== "Enter" && e.key !== " " && e.key !== "Spacebar") return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    openDialog();
  }

  function hookTrigger(trigger) {
    if (trigger.getAttribute("data-lt-hooked") === "1") return;
    trigger.setAttribute("data-lt-hooked", "1");
    decorateTrigger(trigger);
    var events = ["pointerdown", "mousedown", "click", "keydown"];
    for (var i = 0; i < events.length; i++) {
      trigger.addEventListener(events[i], nativeBlockHandler, true);
    }
  }

  function ensureEntry() {
    var prof = findProfile();
    if (!prof) return;
    var trigger = prof.trigger;

    // 隐藏原生铅笔按钮
    var pencil = trigger.querySelector(".mx_AvatarSetting_uploadButton");
    if (pencil) pencil.style.display = "none";

    hookTrigger(trigger);

    if (prof.display && !state.originalHTML) {
      state.originalHTML = prof.display.innerHTML;
    }

    // sweep 兜底：把服务端当前头像同步到设置页头像区（失败静默）
    syncAvatarFromProfile();

    // 注入「更换头像」按钮（幂等：data-lt-avatar-entry 标记）
    if (prof.profile && !prof.profile.querySelector("[data-lt-avatar-entry]")) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mx_AccessibleButton lt-ap-entry";
      btn.setAttribute("data-kind", "secondary");
      btn.setAttribute("data-lt-avatar-entry", "1");
      btn.setAttribute("aria-label", "更换头像");
      btn.textContent = "更换头像";
      btn.addEventListener("click", function (e) {
        e.preventDefault();
        e.stopPropagation();
        openDialog();
      });
      prof.profile.insertBefore(btn, trigger.nextSibling);
    }
  }

  // ---------- manifest ----------

  function loadManifest() {
    if (state.manifest) return Promise.resolve(state.manifest);
    return fetch("branding/avatars/manifest.json")
      .then(function (r) {
        if (!r.ok) throw new Error("manifest " + r.status);
        return r.json();
      })
      .then(function (m) {
        state.manifest = m;
        return m;
      });
  }

  // ---------- 弹窗 ----------

  function buildDialog() {
    var overlay = document.createElement("div");
    overlay.className = "lt-ap-overlay";
    overlay.setAttribute("role", "presentation");
    overlay.innerHTML =
      '<div class="lt-ap-dialog" role="dialog" aria-modal="true" aria-labelledby="lt-ap-title" tabindex="-1">' +
      '  <header class="lt-ap-header">' +
      '    <h2 class="mx_Heading mx_Heading_h3" id="lt-ap-title">更换头像</h2>' +
      '    <button type="button" class="mx_AccessibleButton lt-ap-close" data-kind="secondary" aria-label="关闭" data-lt-close>&times;</button>' +
      '  </header>' +
      '  <div class="lt-ap-body">' +
      '    <section class="lt-ap-system">' +
      '      <div class="lt-ap-section-title">系统头像</div>' +
      '      <div class="lt-ap-grid" data-lt-grid></div>' +
      '    </section>' +
      '    <section class="lt-ap-custom">' +
      '      <div class="lt-ap-section-title">自定义上传</div>' +
      '      <div class="lt-ap-drop" data-lt-drop>' +
      '        <input type="file" accept="image/png,image/jpeg,image/webp" hidden data-lt-file>' +
      '        <div class="lt-ap-drop-hint" data-lt-drop-hint>点击选择或拖拽图片到此处<br>PNG / JPG / WebP，大小不超过 2MB</div>' +
      '        <div class="lt-ap-crop" data-lt-crop hidden>' +
      '          <div class="lt-ap-crop-view" data-lt-crop-view><img alt="裁剪预览" data-lt-crop-img></div>' +
      '          <div class="lt-ap-zoom"><span>缩放</span><input type="range" min="1" max="3" step="0.01" value="1" data-lt-zoom></div>' +
      '        </div>' +
      '        <div class="lt-ap-error" data-lt-error hidden></div>' +
      '      </div>' +
      '      <div class="lt-ap-actions">' +
      '        <button type="button" class="mx_AccessibleButton" data-kind="secondary" data-lt-restore>恢复默认文字头像</button>' +
      '        <button type="button" class="mx_AccessibleButton" data-kind="primary" data-lt-confirm disabled>确认使用这张</button>' +
      '      </div>' +
      '    </section>' +
      '  </div>' +
      '</div>';

    state.overlay = overlay;
    state.refs = {
      dialog: overlay.querySelector(".lt-ap-dialog"),
      grid: overlay.querySelector("[data-lt-grid]"),
      drop: overlay.querySelector("[data-lt-drop]"),
      hint: overlay.querySelector("[data-lt-drop-hint]"),
      crop: overlay.querySelector("[data-lt-crop]"),
      cropView: overlay.querySelector("[data-lt-crop-view]"),
      cropImg: overlay.querySelector("[data-lt-crop-img]"),
      zoom: overlay.querySelector("[data-lt-zoom]"),
      file: overlay.querySelector("[data-lt-file]"),
      error: overlay.querySelector("[data-lt-error]"),
      restore: overlay.querySelector("[data-lt-restore]"),
      confirm: overlay.querySelector("[data-lt-confirm]"),
      close: overlay.querySelector("[data-lt-close]")
    };
    wireDialog();
  }

  function renderSlots() {
    var refs = state.refs;
    var grid = refs.grid;
    if (!grid) return;
    grid.innerHTML = "";
    state.slots = [];
    var avatars = (state.manifest && state.manifest.avatars) || [];
    if (!avatars.length) return;

    // 同一循环生成 48 个槽位，按 index % 3 循环取用 manifest 中的三张头像
    for (var i = 0; i < SLOT_COUNT; i++) {
      var avatar = avatars[i % avatars.length];
      var slot = document.createElement("div");
      slot.className = "lt-ap-slot";
      slot.setAttribute("role", "button");
      slot.setAttribute("tabindex", "0");
      slot.setAttribute("aria-label", "头像 " + (i + 1));
      slot.setAttribute("aria-pressed", "false");
      slot.setAttribute("data-lt-avatar-slot", String(i + 1));

      var img = document.createElement("img");
      img.src = avatar.src;
      img.alt = avatar.name;
      img.draggable = false;
      slot.appendChild(img);

      var badge = document.createElement("span");
      badge.className = "lt-ap-check";
      badge.setAttribute("aria-hidden", "true");
      badge.innerHTML = CHECK_SVG;
      slot.appendChild(badge);

      slot.addEventListener("click", function () {
        onSlotClick(this);
      });
      slot.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
          e.preventDefault();
          e.stopPropagation();
          onSlotClick(this);
        }
      });

      grid.appendChild(slot);
      state.slots.push(avatar);
    }
  }

  function onSlotClick(slot) {
    if (state.selectedSlot === slot) {
      slot.classList.remove("is-selected");
      slot.setAttribute("aria-pressed", "false");
      state.selectedSlot = null;
    } else {
      if (state.selectedSlot) {
        state.selectedSlot.classList.remove("is-selected");
        state.selectedSlot.setAttribute("aria-pressed", "false");
      }
      slot.classList.add("is-selected");
      slot.setAttribute("aria-pressed", "true");
      state.selectedSlot = slot;
    }
    updateConfirm();
  }

  // ---------- 自定义上传与裁剪 ----------

  function showError(msg) {
    var err = state.refs.error;
    err.textContent = msg;
    err.hidden = false;
  }

  function clearError() {
    state.refs.error.hidden = true;
    state.refs.error.textContent = "";
  }

  function handleFile(file) {
    clearError();
    if (!file) {
      updateConfirm();
      return;
    }
    if (ACCEPTED.indexOf(file.type) === -1) {
      showError("仅支持 PNG / JPG / WebP 格式");
      updateConfirm();
      return;
    }
    if (file.size > MAX_SIZE) {
      showError("图片大小不能超过 2MB");
      updateConfirm();
      return;
    }
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      if (state.custom && state.custom.url) URL.revokeObjectURL(state.custom.url);
      state.custom = { img: img, url: url, zoom: 1, ox: 0, oy: 0 };
      setupCrop();
    };
    img.onerror = function () {
      URL.revokeObjectURL(url);
      showError("图片解析失败，请换一张");
      updateConfirm();
    };
    img.src = url;
  }

  function setupCrop() {
    var refs = state.refs;
    refs.crop.hidden = false;
    refs.hint.style.display = "none";
    refs.cropImg.src = state.custom.url;
    refs.zoom.value = "1";
    state.custom.zoom = 1;
    fitCustom();
    // 图片已就绪，刷新「确认使用这张」的可用态
    updateConfirm();
  }

  function fitCustom() {
    var c = state.custom;
    if (!c) return;
    var V = state.refs.cropView.clientWidth || 200;
    var cover = Math.max(V / c.img.naturalWidth, V / c.img.naturalHeight);
    c.renderScale = cover * c.zoom;
    c.renderW = c.img.naturalWidth * c.renderScale;
    c.renderH = c.img.naturalHeight * c.renderScale;
    c.ox = -(c.renderW - V) / 2;
    c.oy = -(c.renderH - V) / 2;
    positionImage();
  }

  function positionImage() {
    var c = state.custom;
    var refs = state.refs;
    refs.cropImg.style.width = c.renderW + "px";
    refs.cropImg.style.height = c.renderH + "px";
    refs.cropImg.style.transform = "translate(" + c.ox + "px," + c.oy + "px)";
  }

  function wireCrop() {
    var refs = state.refs;
    var drag = { active: false, startX: 0, startY: 0, baseOx: 0, baseOy: 0 };

    refs.zoom.addEventListener("input", function () {
      var c = state.custom;
      if (!c) return;
      c.zoom = parseFloat(refs.zoom.value);
      fitCustom();
    });

    refs.cropView.addEventListener("pointerdown", function (e) {
      var c = state.custom;
      if (!c) return;
      drag.active = true;
      drag.startX = e.clientX;
      drag.startY = e.clientY;
      drag.baseOx = c.ox;
      drag.baseOy = c.oy;
      try {
        refs.cropView.setPointerCapture(e.pointerId);
      } catch (err) {}
      e.preventDefault();
    });

    refs.cropView.addEventListener("pointermove", function (e) {
      if (!drag.active) return;
      var c = state.custom;
      var V = refs.cropView.clientWidth || 200;
      c.ox = clamp(drag.baseOx + (e.clientX - drag.startX), -(c.renderW - V), 0);
      c.oy = clamp(drag.baseOy + (e.clientY - drag.startY), -(c.renderH - V), 0);
      positionImage();
    });

    function endDrag() {
      drag.active = false;
    }
    refs.cropView.addEventListener("pointerup", endDrag);
    refs.cropView.addEventListener("pointercancel", endDrag);
  }

  function cropToBlob() {
    var c = state.custom;
    var canvas = document.createElement("canvas");
    canvas.width = OUT_SIZE;
    canvas.height = OUT_SIZE;
    var ctx = canvas.getContext("2d");
    var V = state.refs.cropView.clientWidth || 200;
    var srcW = V / c.renderScale;
    var srcH = V / c.renderScale;
    var srcX = -c.ox / c.renderScale;
    var srcY = -c.oy / c.renderScale;
    ctx.drawImage(c.img, srcX, srcY, srcW, srcH, 0, 0, OUT_SIZE, OUT_SIZE);
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (b) {
        if (b) resolve(b);
        else reject(new Error("裁剪导出失败"));
      }, "image/png");
    });
  }

  // ---------- 提交链路 ----------

  function updateConfirm() {
    var refs = state.refs;
    var can = !state.busy && (!!state.custom || !!state.selectedSlot);
    refs.confirm.disabled = !can;
    refs.restore.disabled = state.busy;
  }

  function onConfirm() {
    if (state.busy) return;
    if (state.custom) {
      cropToBlob()
        .then(function (blob) {
          return submitBlob(blob, "avatar.png");
        })
        .catch(function (err) {
          showError(err.message || "裁剪失败");
        });
    } else if (state.selectedSlot) {
      var idx = parseInt(state.selectedSlot.getAttribute("data-lt-avatar-slot"), 10) - 1;
      var avatar = state.slots[idx];
      fetch(avatar.src)
        .then(function (r) {
          if (!r.ok) throw new Error("系统头像加载失败");
          return r.blob();
        })
        .then(function (blob) {
          return submitBlob(blob, avatar.id + ".png");
        })
        .catch(function (err) {
          showError(err.message || "上传失败");
        });
    }
  }

  function submitBlob(blob, name) {
    var cli = getClient();
    if (!cli) {
      showError("尚未登录或客户端不可用");
      return Promise.resolve();
    }
    if (state.busy) return Promise.resolve();
    state.busy = true;
    updateConfirm();
    clearError();
    return cli
      .uploadContent(blob, { type: "image/png", name: name })
      .then(function (up) {
        var uri = up && (up.content_uri || up.contentUri);
        if (!uri) throw new Error("未返回头像地址");
        return cli.setAvatarUrl(uri).then(function () {
          applyAvatarUri(uri);
        });
      })
      .then(function () {
        state.busy = false;
        updateConfirm();
        closeDialog();
        toast("头像已更新");
      })
      .catch(function (err) {
        state.busy = false;
        updateConfirm();
        showError("头像更新失败：" + (err && err.message ? err.message : err));
      });
  }

  // mxc → 可显示的头像地址：优先走 authenticated media v1 缩略图（带 Bearer token），
  // 取图成功则按 mxc 缓存 blob: URL；失败再回退 legacy mxcUrlToHttp，再失败原样返回。
  // 全程不抛错、不打日志。
  function avatarThumbUrl(cli, mxcUri) {
    return new Promise(function (resolve) {
      if (!mxcUri || mxcUri.indexOf("mxc://") !== 0) {
        resolve(mxcUri);
        return;
      }
      var parts = mxcUri.slice("mxc://".length).split("/");
      if (parts.length < 2) {
        resolve(mxcUri);
        return;
      }
      var server = parts[0];
      var mediaId = parts[1];
      var base =
        typeof cli.getHomeserverUrl === "function" ? cli.getHomeserverUrl() : "";
      var token = typeof cli.getAccessToken === "function" ? cli.getAccessToken() : null;
      var url =
        base +
        "/_matrix/client/v1/media/thumbnail/" +
        encodeURIComponent(server) +
        "/" +
        encodeURIComponent(mediaId) +
        "?width=216&height=216&method=crop";
      var headers = token ? { Authorization: "Bearer " + token } : {};

      fetch(url, { headers: headers })
        .then(function (r) {
          if (!r.ok) throw new Error("thumb " + r.status);
          return r.blob();
        })
        .then(function (blob) {
          var old = state.thumbCache[mxcUri];
          if (old) URL.revokeObjectURL(old);
          var objUrl = URL.createObjectURL(blob);
          state.thumbCache[mxcUri] = objUrl;
          resolve(objUrl);
        })
        .catch(function () {
          var legacy = null;
          try {
            legacy = cli.mxcUrlToHttp(mxcUri, 216, 216, "crop");
          } catch (e) {
            legacy = null;
          }
          resolve(legacy || mxcUri);
        });
    });
  }

  function insertAvatarImg(disp, mxcUri, src) {
    disp.innerHTML = "";
    var img = document.createElement("img");
    img.src = src;
    img.alt = "头像";
    img.className = "lt-ap-avatar-img";
    img.setAttribute("data-lt-avatar-img", "1");
    img.setAttribute("data-lt-avatar-mxc", mxcUri || "");
    disp.appendChild(img);
  }

  function applyAvatarUri(uri) {
    var prof = findProfile();
    var disp = prof && prof.display;
    if (!disp) return;
    var cli = getClient();
    avatarThumbUrl(cli, uri).then(function (src) {
      insertAvatarImg(disp, uri, src);
    });
  }

  // sweep 兜底：服务端 avatarUrl 非空、而设置页当前不是我们标记的头像图（或 mxc 不一致）时，
  // 用同一取图逻辑补回；React 重渲染把我们替换掉后，下一次 sweep 会自动补回。失败静默跳过。
  function syncAvatarFromProfile() {
    var cli = getClient();
    if (!cli) return;
    var userId = typeof cli.getUserId === "function" ? cli.getUserId() : null;
    var user = userId && typeof cli.getUser === "function" ? cli.getUser(userId) : null;
    var avatarUrl = user && user.avatarUrl;
    var prof = findProfile();
    var disp = prof && prof.display;
    if (!disp) return;

    if (!avatarUrl) {
      var markedOld = disp.querySelector('img[data-lt-avatar-img]');
      if (markedOld) {
        restoreOriginalAvatar();
        clearThumbCache();
      }
      return;
    }

    var marked = disp.querySelector('img[data-lt-avatar-img]');
    if (marked && marked.getAttribute("data-lt-avatar-mxc") === avatarUrl) return;

    avatarThumbUrl(cli, avatarUrl).then(function (src) {
      var cur = findProfile();
      var d = cur && cur.display;
      if (!d) return;
      var existing = d.querySelector('img[data-lt-avatar-img]');
      if (existing && existing.getAttribute("data-lt-avatar-mxc") === avatarUrl) return;
      insertAvatarImg(d, avatarUrl, src);
    });
  }

  function clearThumbCache() {
    for (var k in state.thumbCache) {
      URL.revokeObjectURL(state.thumbCache[k]);
      delete state.thumbCache[k];
    }
  }

  function onRestore() {
    if (state.busy) return;
    var cli = getClient();
    if (!cli) {
      showError("客户端不可用");
      return;
    }
    state.busy = true;
    updateConfirm();
    // 这台 Synapse 1.166 拒绝 avatar_url: null（M_INVALID_PARAM），先试 null，
    // 被拒后用空串重试；两次都失败才报错。
    cli
      .setAvatarUrl(null)
      .catch(function () {
        return cli.setAvatarUrl("");
      })
      .then(function () {
        state.busy = false;
        updateConfirm();
        restoreOriginalAvatar();
        clearThumbCache();
        closeDialog();
        toast("已恢复默认文字头像");
      })
      .catch(function (err) {
        state.busy = false;
        updateConfirm();
        showError("恢复失败：" + (err && err.message ? err.message : err));
      });
  }

  function restoreOriginalAvatar() {
    var prof = findProfile();
    var disp = prof && prof.display;
    if (!disp) return;
    if (state.originalHTML) disp.innerHTML = state.originalHTML;
  }

  // ---------- 打开 / 关闭 / 焦点 ----------

  function openDialog() {
    if (!state.overlay) buildDialog();
    var overlay = state.overlay;
    if (!overlay.parentNode) document.body.appendChild(overlay);
    loadManifest().then(function () {
      renderSlots();
    });
    wireGlobal();
    resetDialogUI();
    updateConfirm();
    state.refs.dialog.focus();
  }

  function resetDialogUI() {
    var refs = state.refs;
    if (!refs || !refs.crop) return;
    refs.crop.hidden = true;
    refs.hint.style.display = "";
    refs.cropImg.removeAttribute("src");
    refs.zoom.value = "1";
    refs.file.value = "";
    clearError();
  }

  function closeDialog() {
    unwireGlobal();
    if (state.overlay && state.overlay.parentNode) {
      state.overlay.parentNode.removeChild(state.overlay);
    }
    var entry = document.querySelector("[data-lt-avatar-entry]");
    if (entry) entry.focus();

    state.selectedSlot = null;
    if (state.custom && state.custom.url) URL.revokeObjectURL(state.custom.url);
    state.custom = null;
    resetDialogUI();
  }

  function wireGlobal() {
    if (state.onDocKeydown) return;
    state.onDocKeydown = function (e) {
      if (e.key === "Escape") {
        if (!state.busy) {
          e.preventDefault();
          closeDialog();
        }
        return;
      }
      if (e.key === "Tab") trapTab(e);
    };
    document.addEventListener("keydown", state.onDocKeydown, true);
  }

  function unwireGlobal() {
    if (state.onDocKeydown) {
      document.removeEventListener("keydown", state.onDocKeydown, true);
      state.onDocKeydown = null;
    }
  }

  function trapTab(e) {
    var refs = state.refs;
    var nodes = refs.dialog.querySelectorAll(
      'button, [role="button"], input, [tabindex]:not([tabindex="-1"])'
    );
    var list = [];
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.disabled || el.hidden) continue;
      list.push(el);
    }
    if (!list.length) return;
    var first = list[0];
    var last = list[list.length - 1];
    var active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || !refs.dialog.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else {
      if (active === last || !refs.dialog.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  function wireDialog() {
    var refs = state.refs;

    refs.close.addEventListener("click", function () {
      if (!state.busy) closeDialog();
    });
    refs.restore.addEventListener("click", onRestore);
    refs.confirm.addEventListener("click", onConfirm);

    refs.drop.addEventListener("click", function (e) {
      if (e.target === refs.file) return;
      refs.file.click();
    });
    refs.file.addEventListener("change", function () {
      handleFile(refs.file.files && refs.file.files[0]);
      refs.file.value = "";
    });

    ["dragover", "dragenter"].forEach(function (type) {
      refs.drop.addEventListener(type, function (e) {
        e.preventDefault();
        refs.drop.classList.add("is-dragover");
      });
    });
    ["dragleave", "dragend"].forEach(function (type) {
      refs.drop.addEventListener(type, function (e) {
        e.preventDefault();
        refs.drop.classList.remove("is-dragover");
      });
    });
    refs.drop.addEventListener("drop", function (e) {
      e.preventDefault();
      refs.drop.classList.remove("is-dragover");
      handleFile(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]);
    });

    state.overlay.addEventListener("click", function (e) {
      if (e.target === state.overlay && !state.busy) closeDialog();
    });

    wireCrop();
  }

  // ---------- 轻提示 ----------

  function toast(msg) {
    var t = document.createElement("div");
    t.className = "lt-ap-toast";
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () {
      if (t.parentNode) t.parentNode.removeChild(t);
    }, 2200);
  }

  // ---------- 启动 ----------

  function sweep() {
    ensureEntry();
  }

  function init() {
    sweep();
    try {
      new MutationObserver(function () {
        sweep();
      }).observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "aria-label", "role", "data-state"]
      });
    } catch (e) {
      /* ignore */
    }
    setInterval(sweep, 600);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
