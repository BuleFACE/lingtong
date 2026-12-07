'use strict';

/**
 * Element Shell —— 窗口外形（squircle 圆角 + 自绘阴影）
 *
 * 为什么不用 OS 圆角：
 *  - Win11 的 roundedCorners 由 DWM 裁窗口表面，Win10 没有等价能力；
 *    交付目标是 Win10 终端机，所以外形必须自绘。
 *
 * 为什么裁在 html 而不是 body：
 *  - Element 的主要布局层大量使用 position: fixed，body 的 border-radius/overflow
 *    裁不到 fixed 后代（旧结论“CSS 裁不出圆角”就来自这里）；
 *  - clip-path 挂在 html 上会成为 fixed 后代的包含块，整页一起被裁，实测有效。
 *
 * 为什么阴影用 filter 而不是 box-shadow：
 *  - html 被 clip 之后，box-shadow 也一并被裁掉；filter: drop-shadow 作用在
 *    裁剪结果上，阴影自然贴着 squircle 轮廓，且落在 SHADOW_MARGIN 的透明边距里。
 */

const config = require('./config');

/**
 * 超椭圆闭合路径。
 * n=2 为普通圆弧，n=4 接近苹果观感，n=5 更方。
 * @param {number} w 宽
 * @param {number} h 高
 * @param {number} r 圆角半径
 * @param {number} n 超椭圆指数
 * @param {number} ox x 平移（阴影边距）
 * @param {number} oy y 平移
 */
function squirclePath(w, h, r, n, ox = 0, oy = 0) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  if (rr <= 0.01) return `M ${ox} ${oy} L ${ox + w} ${oy} L ${ox + w} ${oy + h} L ${ox} ${oy + h} Z`;

  const e = 2 / n;
  const seg = (fn) => {
    const out = [];
    for (let i = 0; i <= 90; i += 1) {
      const t = (i * Math.PI) / 180;
      out.push(fn(Math.pow(Math.sin(t), e), Math.pow(Math.cos(t), e)));
    }
    return out;
  };

  const pts = [[ox + rr, oy]];
  pts.push(...seg((s, c) => [ox + w - rr + rr * s, oy + rr - rr * c])); // 右上
  pts.push(...seg((s, c) => [ox + w - rr + rr * c, oy + h - rr + rr * s])); // 右下
  pts.push(...seg((s, c) => [ox + rr - rr * s, oy + h - rr + rr * c])); // 左下
  pts.push(...seg((s, c) => [ox + rr - rr * c, oy + rr - rr * s])); // 左上

  return `M ${pts.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join(' L ')} Z`;
}

/** 生成注入到页面的安装脚本（在页面主世界执行，只动 documentElement/inline style）。 */
function buildInstallScript() {
  const { RADIUS, SQUIRCLE_N, SHADOW_MARGIN } = config;
  return `(() => {
  const R = ${RADIUS}, N = ${SQUIRCLE_N}, M = ${SHADOW_MARGIN};
  const S = (window.__ltShellFrame = window.__ltShellFrame || { maximized: false });
  S.radius = R; S.n = N; S.margin = M;

  const path = (w, h, r, n, ox, oy) => {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    if (rr <= 0.01) return 'M ' + ox + ' ' + oy + ' L ' + (ox + w) + ' ' + oy + ' L ' + (ox + w) + ' ' + (oy + h) + ' L ' + ox + ' ' + (oy + h) + ' Z';
    const e = 2 / n;
    const seg = (fn) => { const o = []; for (let i = 0; i <= 90; i++) { const t = i * Math.PI / 180; o.push(fn(Math.pow(Math.sin(t), e), Math.pow(Math.cos(t), e))); } return o; };
    const p = [[ox + rr, oy]];
    p.push(...seg((s, c) => [ox + w - rr + rr * s, oy + rr - rr * c]));
    p.push(...seg((s, c) => [ox + w - rr + rr * c, oy + h - rr + rr * s]));
    p.push(...seg((s, c) => [ox + rr - rr * s, oy + h - rr + rr * c]));
    p.push(...seg((s, c) => [ox + rr - rr * c, oy + rr - rr * s]));
    return 'M ' + p.map((q) => q[0].toFixed(2) + ' ' + q[1].toFixed(2)).join(' L ') + ' Z';
  };

  // 1px 描边层：与裁形共用同一条路径，避免出现“双弧”
  const ensureFrame = () => {
    if (!document.body || document.getElementById('lt-frame')) return;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('id', 'lt-frame');
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.appendChild(p);
    document.body.appendChild(svg);
  };

  // 自绘 caption：不用原生 titleBarOverlay（整块不透明矩形，会顶穿圆角、不跟主题）
  const ensureCaption = () => {
    if (!document.body || document.getElementById('lt-caption')) return;
    const c = document.createElement('div');
    c.id = 'lt-caption';
    c.innerHTML =
      '<button data-act="minimize" aria-label="最小化窗口"><svg viewBox="0 0 12 12"><path d="M2.6 6h6.8" stroke="currentColor" stroke-width="1.15" fill="none" stroke-linecap="round"/></svg></button>' +
      '<button data-act="maximize-toggle" aria-label="最大化窗口"><svg viewBox="0 0 12 12"><rect x="2.4" y="2.4" width="7.2" height="7.2" rx="1.4" stroke="currentColor" stroke-width="1.1" fill="none"/></svg></button>' +
      '<button data-act="close" aria-label="关闭窗口"><svg viewBox="0 0 12 12"><path d="M3.3 3.3l5.4 5.4M8.7 3.3l-5.4 5.4" stroke="currentColor" stroke-width="1.15" fill="none" stroke-linecap="round"/></svg></button>';
    c.addEventListener('mousedown', (e) => e.stopPropagation());
    c.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('button[data-act]') : null;
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      const api = window.elementShell;
      if (api && api.windowAction) api.windowAction(btn.dataset.act);
    });
    document.body.appendChild(c);
  };

  const apply = () => {
    const d = document.documentElement;
    const b = document.body;
    const max = !!S.maximized;
    const m = max ? 0 : S.margin;
    const r = max ? 0 : S.radius;

    if (b) {
      b.style.setProperty('--shell-margin', m + 'px');
      b.style.setProperty('--shell-radius', r + 'px');
      d.style.setProperty('--shell-margin', m + 'px');
      d.style.setProperty('--shell-radius', r + 'px');
    }

    ensureCaption();
    ensureFrame();
    const cap = document.getElementById('lt-caption');
    if (cap) {
      // body 已内缩 m，caption 用卡片内坐标（不叠加 m）
      cap.style.top = '8px';
      cap.style.right = '6px';
    }

    if (!b) return;

    if (r <= 0) {
      b.style.clipPath = 'none';
      d.style.setProperty('--lt-shadow', 'none');
      const f0 = document.getElementById('lt-frame');
      if (f0) f0.style.display = 'none';
      return;
    }

    // body 已是 (视口 - 2m) 的卡片盒，路径从 0,0 起算
    const w = Math.max(0, window.innerWidth - m * 2);
    const h = Math.max(0, window.innerHeight - m * 2);
    b.style.clipPath = 'path("' + path(w, h, r, N, 0, 0) + '")';
    d.style.setProperty('--lt-shadow', max ? 'none' : S.shadow);

    // 描边路径内缩 0.5px，1px 线正好落在卡片内侧，不会被裁掉半边
    const f = document.getElementById('lt-frame');
    if (f) {
      f.style.display = 'block';
      f.style.width = w + 'px';
      f.style.height = h + 'px';
      f.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
      const pf = f.firstChild;
      if (pf) pf.setAttribute('d', path(Math.max(0, w - 1), Math.max(0, h - 1), Math.max(0, r - 0.5), N, 0.5, 0.5));
    }
  };

  // 阴影要"大而散"：边距已经给到 SHADOW_MARGIN，模糊半径必须小于边距，
  // 否则阴影会被窗口边界硬切，露出一圈直角的灰边（旧版 5px 模糊 + 4px 边距就这样）。
  S.shadow =
    S.shadow || 'drop-shadow(0 0 3px rgba(6,12,22,0.34))';
  window.__ltApplyFrame = apply;

  if (!window.__ltFrameBound) {
    window.__ltFrameBound = true;
    let raf = 0;
    const sched = () => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; apply(); }); };
    window.addEventListener('resize', () => {
      // 拖尺寸时先关阴影，避免每帧重栅格化
      document.documentElement.classList.add('lt-resizing');
      clearTimeout(window.__ltResizeT);
      window.__ltResizeT = setTimeout(() => document.documentElement.classList.remove('lt-resizing'), 140);
      sched();
    });

    // 右栏卡片的"关闭/收起"按钮打标：chrome-css 里直接 display:none 去掉（用户要求不要右箭头）。
    // 只认"头部右半边的那颗"、且头部没有搜索框，避免误伤返回箭头和搜索按钮。
    const markPanelClosers = () => {
      document.querySelectorAll('.mx_RightPanel .mx_BaseCard_header').forEach((h) => {
        if (h.querySelector('form')) return;
        const btns = Array.from(h.querySelectorAll('button'));
        if (btns.length < 2) return;
        const last = btns[btns.length - 1];
        const hr = h.getBoundingClientRect();
        const br = last.getBoundingClientRect();
        if (!hr.width || !br.width) return;
        if (br.left - hr.left < hr.width / 2) return;
        if (!last.dataset.ltCollapse) last.dataset.ltCollapse = '1';
      });
    };
    setInterval(markPanelClosers, 700);

    // 兜底看门狗：万一把 body 高度压成 0（Element 的 scroll-lock、极端 reflow），
    // 窗口会整块变透明。这里每 800ms 自查一次，发现塌了就当场复位。
    setInterval(() => {
      const b = document.body;
      if (!b) return;
      if (b.getBoundingClientRect().height >= 100) return;
      b.style.setProperty('position', 'fixed', 'important');
      b.style.setProperty('inset', 'var(--shell-margin, 0px)', 'important');
      b.style.setProperty('height', 'calc(100vh - 2 * var(--shell-margin, 0px))', 'important');
      b.style.setProperty('min-height', '0', 'important');
      b.style.setProperty('overflow', 'hidden', 'important');
      window.__ltBodyFix = (window.__ltBodyFix || 0) + 1;
    }, 800);
  }

  apply();
})();`;
}

/** 在页面里安装/刷新外形（did-finish-load 后调用）。 */
async function install(win) {
  if (!win || win.isDestroyed()) return;
  try {
    await win.webContents.executeJavaScript(buildInstallScript(), true);
    const probe = await win.webContents.executeJavaScript(
      `(() => {
        const c = document.getElementById('lt-caption');
        if (!c) return 'caption=missing';
        const r = c.getBoundingClientRect();
        const cs = getComputedStyle(c);
        return 'caption=' + Math.round(r.x) + ',' + Math.round(r.y) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) + ' z=' + cs.zIndex + ' disp=' + cs.display;
      })()`,
      true,
    );
    console.log('[shell]', probe);
  } catch (err) {
    console.error('[shell] squircle install failed:', err && err.message);
  }
}

/** 最大化 / 还原时切换（半径、边距、阴影一起归零）。 */
async function setMaximized(win, maximized) {
  if (!win || win.isDestroyed()) return;
  try {
    await win.webContents.executeJavaScript(
      `window.__ltShellFrame && (window.__ltShellFrame.maximized = ${maximized ? 'true' : 'false'}); window.__ltApplyFrame && window.__ltApplyFrame();`,
      true,
    );
  } catch (err) {
    console.error('[shell] squircle maximize failed:', err && err.message);
  }
}

module.exports = { squirclePath, install, setMaximized };

