'use strict';

/**
 * Element Shell —— 全局配置（CONTRACT.md 5.3，全员只读引用）。
 *
 * 只允许在这里集中调整窗口几何/地址常量；不要在其它 main 文件里散落魔法数字。
 */

const ELEMENT_URL = process.env.ELEMENT_SHELL_URL || 'http://192.168.11.37:30180';
const HOMESERVER_URL = 'http://192.168.11.37:30180';

/** 窗口圆角半径（px）。Win10 无系统圆角能力，圆角全部由 CSS 自绘（见 squircle.js）。 */
const RADIUS = 24;

/** 超椭圆指数：2 圆弧 / 4 接近苹果观感 / 5 更方。 */
const SQUIRCLE_N = 4;

/** 顶部拖拽 / caption 区高度（px），与 titleBarOverlay.height 对齐。 */
const TOPBAR_H = 40;

/**
 * 非最大化时四周预留的透明边距（px），阴影画在边距里。
 * 这个值直接决定窗口外圈那道"空边"的宽度：留大了会像卡片没铺满窗口，
 * 4px 只够一层很薄的接触阴影，视觉上接近铺满。
 */
const SHADOW_MARGIN = 3;

/** 边缘缩放热区宽度（px）。 */
const RESIZE_EDGE = 6;

const IS_DEV = process.argv.includes('--dev');

/**
 * Desktop 平台能力总开关（P0/P1/P2 都挂在它下面）。
 *
 * 默认开启；需要退回"纯 Web 行为"时，启动前设置环境变量
 * LINGTONG_DESKTOP_PLATFORM=0，或加启动参数 --no-desktop-platform。
 * 关闭后 preload 不会注入 window.electron，Element 回到 WebPlatform（与升级前一致）。
 */
const DESKTOP_PLATFORM =
  process.env.LINGTONG_DESKTOP_PLATFORM !== '0' && !process.argv.includes('--no-desktop-platform');

/** 加密消息本地索引（matrix-seshat）。native 缺失时服务自己降级，这里只是省掉加载开销。 */
const SESHAT_ENABLED = DESKTOP_PLATFORM && process.env.LINGTONG_SESHAT !== '0';

/**
 * 索引库落盘加密（SQLCipher 口令由 safeStorage 保护的 pickle key 派生）。
 * 默认开启；`LINGTONG_SESHAT_ENCRYPT=0` 仅用于排障 / 临时回滚到明文库，不得作生产常态。
 */
const SESHAT_ENCRYPT = process.env.LINGTONG_SESHAT_ENCRYPT !== '0';

/**
 * 屏幕共享源选择 / 通话独立窗口（P2）。
 *
 * 本期交付口径：**默认关闭**。用户已明确「本期不交付通话」，屏幕共享与通话窗口不作为交付能力，
 * 也不作为验收项。需要时显式开启：启动前设 `LINGTONG_MEDIA=1`。
 * 关闭时：主进程不装 media.js（不注册 setDisplayMediaRequestHandler）、preload 不注入通话窗口入口，
 * 其余能力（加密搜索 / 深链 / 通知 / 角标 / 托盘 / 下载）不受影响。
 */
const MEDIA_ENABLED = DESKTOP_PLATFORM && process.env.LINGTONG_MEDIA === '1';

/** 深链 scheme：lingtong://room/<roomId> 等（P1）。 */
const DEEPLINK_SCHEME = 'lingtong';

module.exports = {
  ELEMENT_URL,
  HOMESERVER_URL,
  RADIUS,
  SQUIRCLE_N,
  TOPBAR_H,
  SHADOW_MARGIN,
  RESIZE_EDGE,
  IS_DEV,
  DESKTOP_PLATFORM,
  SESHAT_ENABLED,
  SESHAT_ENCRYPT,
  MEDIA_ENABLED,
  DEEPLINK_SCHEME,
};
