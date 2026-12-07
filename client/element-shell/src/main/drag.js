'use strict';

/**
 * 自绘拖拽（替代内容区上的 -webkit-app-region: drag）
 *
 * 为什么不用系统拖拽区：`-webkit-app-region: drag` 是按"命中元素"交给 Windows 当标题栏处理的，
 * 一旦某个可交互控件被算进拖拽区，按下鼠标就会被系统接管，点击被吞、窗口被拖走甚至被收起。
 *
 * 为什么坐标改在主进程取：
 *   渲染进程的 PointerEvent.screenX/Y 在本机 150% 缩放 + 无边框透明窗口下换算并不可靠
 *   （实测同一位置与 win.setPosition 的坐标系能差 1.5 倍）。差一档就会「窗口比鼠标跑得快/慢」，
 *   慢的那一侧鼠标会漂到窗口边缘，被系统当成缩放边框拽住，表现就是"越拖越大"。
 *   主进程的 screen.getCursorScreenPoint() 与 win.setPosition() 同属 DIP 坐标系，天然一致。
 *
 * 协议：渲染进程只发 start / end，主进程用 16ms 定时器跟随真实光标位移。
 */

const { ipcMain, screen } = require('electron');
const { logEvent } = require('./log');

/**
 * 拖拽时把窗口位置夹住：至少留住一块"能抓回来"的区域。
 * 不做的话可以一路拖到屏幕下方/右侧之外，标题条连同一半内容飞出可视区，
 * 用户看到的就是"窗口没了"（其实还开着，只是跑到屏幕外）。
 */
function clampToVisible(x, y, w, h) {
  const area = screen.getDisplayNearestPoint({ x: x + Math.round(w / 2), y: y + Math.round(h / 2) }).workArea;
  return clampWithArea(x, y, w, h, area);
}

/** 同 clampToVisible，但工作区由调用方缓存传入（拖动时每帧查显示器会明显掉帧）。 */
function clampWithArea(x, y, w, h, area) {
  const keepX = Math.min(160, w);
  const keepY = 120;
  const minX = area.x - w + keepX;
  const maxX = area.x + area.width - keepX;
  const minY = area.y;
  const maxY = area.y + area.height - keepY;
  return {
    x: Math.round(Math.min(Math.max(x, minX), maxX)),
    y: Math.round(Math.min(Math.max(y, minY), maxY)),
  };
}

/** 150% 缩放时，奇数 DIP 会落成半个物理像素，getBounds 读回来就 +1，
 *  再 setBounds 又 +1 —— 这就是"拖一次大一圈"的来源。统一吸附到偶数。 */
function snapEven(n) {
  return Math.max(2, Math.round(n / 2) * 2);
}

function registerDragIpc({ getWindow }) {
  let timer = null;
  let session = null;
  let lastPoint = null;
  let stillFrames = 0;

  function stop(win) {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (win && !win.isDestroyed()) win.__ltDragging = false;
    session = null;
    lastPoint = null;
    stillFrames = 0;
  }

  ipcMain.on('lt:drag', (_event, payload) => {
    const win = typeof getWindow === 'function' ? getWindow() : null;
    if (!win || win.isDestroyed() || !payload) return;

    switch (payload.phase) {
      case 'start': {
        if (timer) return;
        // 最大化状态下拖标题条：先还原，再让窗口贴着光标（和资源管理器/浏览器一致）
        if (win.isMaximized()) {
          let cur = screen.getCursorScreenPoint();
          const mb = win.getBounds();
          const normal = win.getNormalBounds();
          const rx = mb.width ? Math.min(1, Math.max(0, (cur.x - mb.x) / mb.width)) : 0.5;
          const ry = mb.height ? Math.min(1, Math.max(0, (cur.y - mb.y) / mb.height)) : 0.05;
          win.unmaximize();
          const tw = snapEven(normal.width);
          const th = snapEven(normal.height);
          const tx = Math.round(cur.x - rx * tw);
          const ty = Math.round(cur.y - Math.min(ry * th, 44));
          win.setBounds({ x: tx, y: ty, width: tw, height: th });
          logEvent(`drag.unmaximize ${normal.width}x${normal.height} -> ${tw}x${th}@${tx},${ty}`);
          cur = screen.getCursorScreenPoint();
        }
        const wb = win.getBounds();
        const cur = screen.getCursorScreenPoint();
        // 尺寸以"规范尺寸"为准（win.__ltSize，创建时定、用户拖边框才更新）：
        // 透明窗口每次 setBounds 都可能被 Windows 补半个像素，读回来 +1；
        // 如果每次都拿读回来的值当基准，拖十次就胖一圈。
        const canon = win.__ltSize || { width: snapEven(wb.width), height: snapEven(wb.height) };
        session = {
          rect: { x: wb.x, y: wb.y, width: canon.width, height: canon.height },
          cx: cur.x,
          cy: cur.y,
          area: null,
          fixW: 0,
          fixH: 0,
        };
        // 透明 + thickFrame 的窗口，Windows 会在每次 setBounds 时给外框"补"半个像素，
        // 连续拖就会一次胖一点。这里先量一次系统多给了多少，之后每帧减掉它。
        try {
          win.setBounds({ x: session.rect.x, y: session.rect.y, width: session.rect.width, height: session.rect.height });
          const probe = win.getBounds();
          session.fixW = probe.width - session.rect.width;
          session.fixH = probe.height - session.rect.height;
          if (session.fixW || session.fixH) logEvent(`drag.size-bias ${session.fixW}x${session.fixH}`);
        } catch (_e) {
          /* ignore */
        }
        lastPoint = cur;
        stillFrames = 0;
        win.__ltDragging = true; // 让 window.js 在拖动期间别写窗口状态文件
        // 拖动期间关掉 html 的 drop-shadow：每帧重算整窗阴影是卡顿的大头
        try {
          win.webContents.executeJavaScript("document.documentElement.classList.add('lt-resizing')").catch(() => {});
        } catch (_e) {
          /* ignore */
        }
        logEvent(`drag.start ${wb.width}x${wb.height}@${wb.x},${wb.y} cursor=${cur.x},${cur.y}`);
        timer = setInterval(() => {
          const w = typeof getWindow === 'function' ? getWindow() : null;
          if (!w || w.isDestroyed()) {
            stop(null);
            return;
          }
          const p = screen.getCursorScreenPoint();
          if (lastPoint && p.x === lastPoint.x && p.y === lastPoint.y) {
            // 光标长时间不动才收工（pointerup 偶尔会丢）。注意别设太短：
            // 拖到一半停一下再拖是正常操作，提前收工会让窗口"粘不住"鼠标。
            stillFrames += 1;
            if (stillFrames > 300) {
              stop(w);
              return;
            }
          } else {
            stillFrames = 0;
          }
          lastPoint = p;
          // 目标位置：按拖拽起点算绝对位移，不在上一帧基础上累加（累加会把误差越放越大）
          const targetX = session.rect.x + (p.x - session.cx);
          const targetY = session.rect.y + (p.y - session.cy);
          // 工作区只在第一次算一次，之后每帧不再查显示器
          if (!session.area) {
            const d = screen.getDisplayNearestPoint({
              x: targetX + Math.round(session.rect.width / 2),
              y: targetY + Math.round(session.rect.height / 2),
            });
            session.area = d.workArea;
          }
          const pos = clampWithArea(targetX, targetY, session.rect.width, session.rect.height, session.area);
          if (session.lastX === pos.x && session.lastY === pos.y) return;
          session.lastX = pos.x;
          session.lastY = pos.y;
          // 连尺寸一起写：只调 setPosition 时，Windows 会按"帧/阴影"把窗口再算大几像素
          w.setBounds(
            {
              x: pos.x,
              y: pos.y,
              width: session.rect.width - session.fixW,
              height: session.rect.height - session.fixH,
            },
            false,
          );
        }, 8);
        break;
      }
      case 'end':
      default: {
        if (session && win && !win.isDestroyed()) {
          const b = win.getBounds();
          const s = session.rect;
          logEvent(`drag.end ${b.width}x${b.height}@${b.x},${b.y}`);
          if (b.width !== s.width || b.height !== s.height) {
            logEvent(`drag.size-fix ${b.width}x${b.height} -> ${s.width}x${s.height}`);
            win.__ltSkipSizeSync = Date.now() + 400;
            win.setBounds({ x: b.x, y: b.y, width: s.width, height: s.height });
            const b2 = win.getBounds();
            logEvent(`drag.size-now ${b2.width}x${b2.height}`);
          }
        }
        if (win && !win.isDestroyed()) {
          try {
            win.webContents
              .executeJavaScript("document.documentElement.classList.remove('lt-resizing')")
              .catch(() => {});
          } catch (_e) {
            /* ignore */
          }
        }
        stop(win);
        break;
      }    }
  });
}

module.exports = { registerDragIpc };
