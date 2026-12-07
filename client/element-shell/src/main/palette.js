'use strict';

/**
 * Element Shell —— 主题调色板
 *
 * 色值来源：从真实 Element Web 1.12.36 UI 运行时采样得到（采样方法、采样对象与
 * 证据见 docs/THEME.md「调色板采样」一节，原始采样落盘 tools/theme-probe/sample-light.json
 * 与 sample-dark.json）。下表为实测值，禁止凭空编色值。
 *
 * 采样基准（Compound 令牌，getComputedStyle(document.body) 读取）：
 *   浅色：--cpd-color-bg-canvas-default #fff；--cpd-color-text-primary #1b1d22；
 *        --cpd-color-bg-subtle-secondary #f0f2f5；--cpd-color-bg-subtle-primary #e1e6ec；
 *        --cpd-color-text-secondary #656d77。
 *   深色：--cpd-color-bg-canvas-default #101317；--cpd-color-text-primary #ebeef2；
 *        --cpd-color-bg-subtle-secondary #1d1f24；--cpd-color-bg-subtle-primary #26282d；
 *        --cpd-color-text-secondary #808994。
 *
 * 字段说明（CONTRACT.md 5.2）：
 *   overlayColor   titleBarOverlay 按钮区背景色（与顶栏/主背景同色，避免 R1 方角缺口）
 *   symbolColor    原生 caption 按钮符号（最小化/最大化/关闭）颜色
 *   windowBg       窗口底色（透明窗口透出部分 + 页面未覆盖处）
 *   frameBorder    窗口自绘边框色（rgba）
 *   topbarBg       顶部拖拽/caption 区底色
 *   fg             顶栏/壳体前景文字色（供 preload CSS 变量使用）
 */

const palette = {
  light: {
    overlayColor: '#ffffff',
    symbolColor: '#1b1d22',
    windowBg: '#ffffff',
    frameBorder: 'rgba(27, 29, 34, 0.12)',
    topbarBg: '#ffffff',
    fg: '#1b1d22',
  },
  dark: {
    overlayColor: '#101317',
    symbolColor: '#ebeef2',
    windowBg: '#101317',
    frameBorder: 'rgba(235, 238, 242, 0.10)',
    topbarBg: '#101317',
    fg: '#ebeef2',
  },
};

/**
 * 按 themeState 解析调色板；unknown 回退 light（契约 5.2）。
 * @param {{kind?: 'light'|'dark'|'unknown'}} state
 */
function resolve(state) {
  const kind = state && state.kind === 'dark' ? 'dark' : 'light';
  return palette[kind];
}

module.exports = { light: palette.light, dark: palette.dark, resolve };
