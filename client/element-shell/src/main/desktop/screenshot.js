'use strict';

/**
 * 令通 Element Shell —— 截图能力（主进程侧）
 *
 * 渲染进程点消息工具栏的「截图」按钮 → invoke 'lt:screenshot-capture'，
 * 主进程用 desktopCapturer 抓主屏，返回 PNG dataURL 与真实像素尺寸；
 * 框选裁剪、上传、发送图片消息全部在页面侧（branding/capture.js）完成。
 *
 * 通道：lt:screenshot-capture（invoke）
 */

const { ipcMain, screen, desktopCapturer } = require('electron');

const CH_CAPTURE = 'lt:screenshot-capture';

async function capturePrimary() {
  const display = screen.getPrimaryDisplay();
  const scale = Number(display.scaleFactor) || 1;
  const width = Math.max(1, Math.round(display.bounds.width * scale));
  const height = Math.max(1, Math.round(display.bounds.height * scale));

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width, height },
    fetchWindowIcons: false,
  });

  const matched = sources.find((s) => String(s.display_id) === String(display.id));
  const src = matched || sources[0];
  if (!src || !src.thumbnail || src.thumbnail.isEmpty()) {
    throw new Error('无法获取屏幕画面');
  }
  const size = src.thumbnail.getSize();
  return {
    dataUrl: src.thumbnail.toDataURL(),
    width: size.width,
    height: size.height,
    scale,
  };
}

function installScreenshot({ logEvent } = {}) {
  ipcMain.removeHandler(CH_CAPTURE);
  ipcMain.handle(CH_CAPTURE, async () => {
    try {
      const shot = await capturePrimary();
      if (logEvent) logEvent(`screenshot captured ${shot.width}x${shot.height}`);
      return shot;
    } catch (err) {
      if (logEvent) logEvent(`screenshot failed: ${err && err.message}`);
      return { error: (err && err.message) || '截图失败' };
    }
  });

  return {
    capturePrimary,
    dispose: () => ipcMain.removeHandler(CH_CAPTURE),
  };
}

module.exports = { installScreenshot };
