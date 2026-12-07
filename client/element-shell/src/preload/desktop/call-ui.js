'use strict';

/**
 * Element Shell —— 通话独立窗口入口（preload 侧，P2）
 *
 * 在房间页右上角注入一个「独立窗口」小按钮：
 *  - 点击后 ipcRenderer.send('lt:call-window-open', roomId)，roomId 从 location.hash 解析；
 *  - 样式跟随现有壳：24px 圆角、hover 有反馈；
 *  - 注入失败 / 页面结构对不上都只静默跳过，不影响 Element 自身运行。
 *
 * 通道（主进程 media.js 注册）：
 *   lt:call-window-open   renderer → main，载荷 roomId（可空）
 *   lt:call-window-close  renderer → main
 */

const BTN_ID = 'lt-call-win-btn';

const BTN_STYLE = `
#${BTN_ID}{flex:none;width:24px;height:24px;margin-left:4px;padding:0;display:inline-flex;align-items:center;justify-content:center;border:none;border-radius:8px;background:transparent;color:var(--cpd-color-icon-tertiary,#6b7280);cursor:pointer;transition:background .15s ease,color .15s ease}
#${BTN_ID}:hover{background:rgba(77,107,254,.12);color:#4d6bfe}
#${BTN_ID} svg{width:16px;height:16px;display:block}
`;

const BTN_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M14 4h6v6"/><path d="M20 4 10 14"/>' +
  '<path d="M20 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5"/>' +
  '</svg>';

/** 从 location.hash 解析房间 ID；非房间页返回空串。 */
function roomIdFromHash() {
  const hash = String(location.hash || '');
  const m = /#\/room\/([^/?#]+)/.exec(hash);
  if (!m) return '';
  try {
    return decodeURIComponent(m[1]);
  } catch (_err) {
    return m[1];
  }
}

function ensureStyle() {
  if (document.getElementById('lt-call-win-style')) return;
  const style = document.createElement('style');
  style.id = 'lt-call-win-style';
  style.textContent = BTN_STYLE;
  document.head.appendChild(style);
}

function mountButton(ipcRenderer) {
  if (!document.body) return;
  const rid = roomIdFromHash();
  let btn = document.getElementById(BTN_ID);

  if (!rid) {
    // 非房间页：已注入的按钮摘掉
    if (btn) btn.remove();
    return;
  }

  ensureStyle();
  if (!btn) {
    btn = document.createElement('button');
    btn.id = BTN_ID;
    btn.type = 'button';
    btn.title = '在独立窗口打开会话';
    btn.setAttribute('aria-label', '独立窗口');
    btn.innerHTML = BTN_ICON;
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      try {
        ipcRenderer.send('lt:call-window-open', roomIdFromHash());
      } catch (_err) {
        /* ignore */
      }
    });
  }

  // 优先挂到房间标题条右侧；找不到则退回固定定位在页面右上角
  const header =
    document.querySelector('.mx_RoomHeader') ||
    document.querySelector('[class*="RoomHeader"]');
  if (header && btn.parentElement !== header) {
    header.appendChild(btn);
  } else if (!header) {
    btn.style.position = 'fixed';
    btn.style.top = '12px';
    btn.style.right = '12px';
    btn.style.zIndex = '2147483000';
    if (btn.parentElement !== document.body) document.body.appendChild(btn);
  }
}

/**
 * @param {{ ipcRenderer: any, contextBridge: any }} deps
 */
function installCallUi({ ipcRenderer, contextBridge }) {
  if (!ipcRenderer) return;
  try {
    const tick = () => mountButton(ipcRenderer);
    // preload 早于 DOM：轮询兜底，hash 变化时立刻重挂
    setInterval(tick, 800);
    window.addEventListener('hashchange', tick);
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', tick);
    } else {
      tick();
    }

    // 可编程入口：供页面 / 自动化测试打开、关闭通话独立窗口
    if (contextBridge && typeof contextBridge.exposeInMainWorld === 'function') {
      contextBridge.exposeInMainWorld('ltCallUi', {
        open: (roomId) => {
          try { ipcRenderer.send('lt:call-window-open', typeof roomId === 'string' ? roomId : ''); } catch (_err) {}
        },
        close: () => {
          try { ipcRenderer.send('lt:call-window-close'); } catch (_err) {}
        },
      });
    }
  } catch (_err) {
    // 注入失败不能影响页面
  }
}

module.exports = { installCallUi };
