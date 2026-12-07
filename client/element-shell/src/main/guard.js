'use strict';

/**
 * 「误最小化」护栏用的共享状态。
 *
 * 症状：点内容区的按钮（头像 / 消息列 / … / + / 邀请 …）时，按钮功能正常触发，
 * 但窗口紧接着被最小化。日志里能看到 win.minimize，说明窗口确实被系统或系统级调用收起了，
 * 而壳里唯一主动调 minimize 的地方只有右上角自绘标题栏那颗「—」。
 *
 * 这里的策略不是"猜是谁"，而是：
 *   1. 渲染进程每次在内容区按下鼠标都记一笔（lt:content-down）；
 *   2. 只有"标题栏那颗 — 真的被点了"时，才给 minimize 打上来自 caption 的标记；
 *   3. 一次 minimize 若既不是 caption 触发的、又紧跟内容区点击（<1.5s），
 *      就判定为误触发，记日志并立刻 restore()，让用户至少感知不到窗口消失。
 */

let lastContentDown = 0;
let captionMinimizeAt = 0;

function markContentDown() {
  lastContentDown = Date.now();
}

/** @param {number} ms 有效窗口 */
function recentContentDown(ms = 1500) {
  return lastContentDown > 0 && Date.now() - lastContentDown < ms;
}

function armCaptionMinimize() {
  captionMinimizeAt = Date.now();
}

/** 取一次"caption 触发"标记，取完即清空。 */
function consumeCaptionMinimize(ms = 1200) {
  const ok = captionMinimizeAt > 0 && Date.now() - captionMinimizeAt < ms;
  captionMinimizeAt = 0;
  return ok;
}

module.exports = { markContentDown, recentContentDown, armCaptionMinimize, consumeCaptionMinimize };
