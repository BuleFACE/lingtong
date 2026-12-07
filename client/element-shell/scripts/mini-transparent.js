// 最小复现：透明无边框窗口 + 一个纯色页面 + 一个按钮。用来判断"遮挡→提回→点击→整窗透明"
// 是 Electron/Chromium 层面的问题，还是令通页面/CSS 引起的。
// 运行：electron.exe scripts/mini-transparent.js   （需先清掉 ELECTRON_RUN_AS_NODE）
const { app, BrowserWindow } = require('electron');
const path = require('path');

app.setPath('userData', path.join(__dirname, '..', 'evidence', 'mini-userdata'));

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 900,
    height: 650,
    frame: false,
    transparent: true,
    roundedCorners: false,
    backgroundColor: '#00000000',
    thickFrame: true,
    title: 'MiniTransparent',
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  win.loadURL(
    'data:text/html;charset=utf-8,' +
      encodeURIComponent(
        `<html><body style="margin:0;background:transparent">
          <div id="card" style="position:fixed;inset:0;background:#eef1ff;border-radius:24px;font:20px sans-serif;padding:40px;box-sizing:border-box">
            <div style="-webkit-app-region:drag;height:40px">拖动区（caption）</div>
            <button id="b" style="font-size:20px;padding:10px 20px">点我打开菜单</button>
            <div id="m" style="display:none;position:fixed;top:120px;left:60px;background:#fff;border:1px solid #888;padding:12px 16px;box-shadow:0 2px 8px rgba(0,0,0,.2)">菜单项 A<br>菜单项 B</div>
            <p style="margin-top:200px">如果这块淡蓝底不见了，说明窗口被画成了全透明。</p>
          </div>
          <script>
            const b = document.getElementById('b'), m = document.getElementById('m');
            b.addEventListener('click', () => { m.style.display = m.style.display === 'none' ? 'block' : 'none'; });
            document.addEventListener('pointerdown', () => {}, true);
          </script>
        </body></html>`,
      ),
  );
  win.on('blur', () => console.log('blur'));
  win.on('focus', () => console.log('focus'));
  // 探针按钮坐标（CSS）：按钮大致在 (60, 90)
});
