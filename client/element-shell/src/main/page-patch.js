'use strict';

/**
 * 页面补丁（CSS 表达不了的少量收尾）
 *
 * 为什么需要它：有些需求只能按"文案"或"实际是否溢出"来判断，纯 CSS 做不到——
 *   1) 设置页要去掉「实验室」「语音与视频」两张选项卡，Element 没有对应配置开关；
 *   2) 设置页左栏用户名字长一点就被裁掉（还会被折叠箭头压住）。
 *
 * 注入方式：主进程 webContents.executeJavaScript，随 did-finish-load 一起重放；
 * 脚本自带 window.__ltPagePatch 幂等标记，页面内用 MutationObserver 兜住懒渲染。
 */

const PAGE_PATCH_JS = `
(function () {
  if (window.__ltPagePatch) return;
  window.__ltPagePatch = true;

  var HIDE_TABS = ['实验室', '语音与视频', 'Labs', 'Voice & Video'];

  function settingsDialog() {
    return document.querySelector('.mx_UserSettingsDialog');
  }

  // 1) 按文案隐藏设置页里不用的选项卡；若正处于被隐藏的页，自动切到第一个可见页
  function hideTabs() {
    var dlg = settingsDialog();
    if (!dlg) return;
    var tabs = dlg.querySelectorAll('[role="tab"]');
    var firstVisible = null;
    for (var i = 0; i < tabs.length; i++) {
      var t = tabs[i];
      var label = (t.textContent || '').trim();
      if (HIDE_TABS.indexOf(label) === -1) {
        if (!firstVisible && t.style.display !== 'none') firstVisible = t;
        continue;
      }
      if (t.style.display !== 'none') {
        t.style.display = 'none';
        t.setAttribute('aria-hidden', 'true');
      }
    }
    for (var j = 0; j < tabs.length; j++) {
      if (tabs[j].getAttribute('aria-selected') === 'true' && tabs[j].style.display === 'none' && firstVisible) {
        firstVisible.click();
        break;
      }
    }
  }

  // 2) 折叠/收起箭头：在窄栏里会压住用户名，直接收掉（Esc 与关闭键仍可退出设置）
  function hideCollapseButton() {
    var dlg = settingsDialog();
    if (!dlg) return;
    var btns = dlg.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) {
      var al = btns[i].getAttribute('aria-label') || '';
      if (/折叠|收起|Collapse/i.test(al)) btns[i].style.display = 'none';
    }
  }

  // 3) 已经被裁掉的单行文字：补省略号 + tooltip，并放宽父级 min-width 让它能真正缩
  function fixClippedText(root) {
    if (!root) return;
    var nodes = root.querySelectorAll('*');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.children.length) continue;
      var text = (el.textContent || '').trim();
      if (text.length < 2) continue;
      var cs = getComputedStyle(el);
      if ((parseFloat(cs.fontSize) || 0) < 13) continue;
      if (el.scrollWidth <= el.clientWidth + 2) continue;
      el.style.setProperty('overflow', 'hidden', 'important');
      el.style.setProperty('text-overflow', 'ellipsis', 'important');
      el.style.setProperty('white-space', 'nowrap', 'important');
      var p = el.parentElement;
      for (var k = 0; k < 3 && p; k++, p = p.parentElement) p.style.setProperty('min-width', '0', 'important');
      if (!el.title) el.title = text;
    }
  }

  function run() {
    var dlg = settingsDialog();
    if (!dlg) return;
    hideTabs();
    hideCollapseButton();
    fixClippedText(dlg);
  }

  var timer = 0;
  function schedule() {
    if (timer) return;
    timer = setTimeout(function () { timer = 0; run(); }, 120);
  }

  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', schedule);
  else schedule();
})();
`;

module.exports = { PAGE_PATCH_JS };
