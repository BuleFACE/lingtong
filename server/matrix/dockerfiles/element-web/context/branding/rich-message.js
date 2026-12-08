/* 令通富消息渲染：把大模型返回的纯文本 Markdown（fenced 代码块 / 表格）渲染成
   真实组件，并支持在消息里填写表单后回发给大模型。

   协议（写在 fenced 代码块的语言位）：
     ```lt-form    -> 交互表单，JSON: {id,title,description,fields[],submitText}
     ```lt-chart   -> 图表，JSON: {type:"bar|line|pie",labels[],series:[{name,data[]}],title,unit}
     ```lt-code    -> 代码卡片，JSON: {language,filename,code} 或直接放原始代码
                     其中 language 为 html/htm 时改为渲染 HTML 预览
     ```html/htm   -> HTML 页面，直接在消息里用沙箱 iframe 预览（可切回代码）
     ```<其他语言> -> 统一渲染为代码卡片（Element 对纯文本消息不会渲染代码块）
     普通 Markdown 表格 -> 渲染为真实表格
     普通 Markdown 文本 -> 渲染加粗/斜体/删除线/行内代码/链接，
                           以及标题、列表、引用、分隔线（Element 纯文本消息不渲染这些）

   由 patch.js 动态加载，不依赖修改 index.html；重复执行安全。 */
(function () {
  "use strict";
  if (window.__ltRichLoaded) return;
  window.__ltRichLoaded = true;

  var COLORS = ["#2f6bff", "#13b5b1", "#f5a524", "#ef5d6b", "#8a5cf6", "#3fb26b", "#0ea5e9", "#d946ef"];
  var BT = "```";
  var SVG_NS = "http://www.w3.org/2000/svg";

  // ---------------- 基础工具 ----------------

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function svgEl(tag, attrs) {
    var n = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (var k in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, k)) n.setAttribute(k, String(attrs[k]));
      }
    }
    return n;
  }

  function fmtNum(v) {
    if (typeof v !== "number" || !isFinite(v)) return "0";
    var a = Math.abs(v);
    if (a >= 100000000) return (v / 100000000).toFixed(1).replace(/\.0$/, "") + "亿";
    if (a >= 10000) return (v / 10000).toFixed(1).replace(/\.0$/, "") + "万";
    if (a >= 1000) return v.toLocaleString("zh-CN");
    return String(Math.round(v * 100) / 100);
  }

  // 纯文本里把 URL 变成可点链接，避免增强后丢失 Element 的自动链接
  function appendTextWithLinks(parent, text) {
    var re = /(https?:\/\/[^\s<>"'）)】]+)/g;
    var last = 0;
    var m;
    while ((m = re.exec(text))) {
      if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
      var a = document.createElement("a");
      a.href = m[1];
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = m[1];
      parent.appendChild(a);
      last = re.lastIndex;
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
  }

  // ---------------- 纯文本解析：fenced 代码块 + Markdown 表格 ----------------

  var FENCE_RE = /```([^\n`]*)\r?\n([\s\S]*?)```/g;

  function isTableRow(line) {
    return /^\s*\|.*\|\s*$/.test(line || "");
  }

  function isSepRow(line) {
    if (!isTableRow(line)) return false;
    var cells = splitRow(line);
    if (!cells.length) return false;
    for (var i = 0; i < cells.length; i++) {
      if (!/^\s*:?-{2,}:?\s*$/.test(cells[i])) return false;
    }
    return true;
  }

  function splitRow(line) {
    var s = (line || "").trim();
    s = s.replace(/^\|/, "").replace(/\|$/, "");
    return s.split("|").map(function (c) {
      return c.trim();
    });
  }

  function splitTables(text) {
    var lines = String(text).split(/\r?\n/);
    var out = [];
    var buf = [];
    function flush() {
      if (!buf.length) return;
      var t = buf.join("\n");
      if (t.trim()) out.push({ kind: "text", text: t });
      buf = [];
    }
    var i = 0;
    while (i < lines.length) {
      if (isTableRow(lines[i]) && i + 1 < lines.length && isSepRow(lines[i + 1])) {
        flush();
        var rows = [splitRow(lines[i])];
        i += 2;
        while (i < lines.length && isTableRow(lines[i])) {
          rows.push(splitRow(lines[i]));
          i += 1;
        }
        out.push({ kind: "table", rows: rows });
      } else {
        buf.push(lines[i]);
        i += 1;
      }
    }
    flush();
    return out;
  }

  function parseSegments(text) {
    var segs = [];
    var last = 0;
    var m;
    FENCE_RE.lastIndex = 0;
    while ((m = FENCE_RE.exec(text))) {
      segs = segs.concat(splitTables(text.slice(last, m.index)));
      segs.push({ kind: "code", lang: String(m[1] || "").trim().toLowerCase(), code: m[2] });
      last = FENCE_RE.lastIndex;
    }
    segs = segs.concat(splitTables(text.slice(last)));
    return segs;
  }

  // ---------------- Markdown 行内渲染 ----------------
  // Element 对纯文本消息只做换行，**加粗** / - 列表这类标记会原样显示，
  // 这里把它们还原成真实节点。只处理常见语法，未知标记按普通文本输出。

  var RE_INLINE_LINK = /^\[([^\]\n]+)\]\(([^)\s]+)\)/;
  var RE_INLINE_URL = /^https?:\/\/[^\s<>"'）)】]+/;

  // 找斜体的收尾 *：不能是 ** 的一部分，且前面不能是空格
  function findItalicEnd(text, from) {
    for (var k = from; k < text.length; k++) {
      var c = text.charAt(k);
      if (c === "\n") return -1;
      if (c === "*" && text.charAt(k - 1) !== " " && text.charAt(k - 1) !== "*" && text.charAt(k + 1) !== "*") {
        return k;
      }
    }
    return -1;
  }

  function renderInline(text, parent) {
    var i = 0;
    var buf = "";
    function flush() {
      if (buf) {
        parent.appendChild(document.createTextNode(buf));
        buf = "";
      }
    }
    while (i < text.length) {
      var ch = text.charAt(i);
      var rest = text.slice(i);
      if (ch === "`") {
        var tickEnd = text.indexOf("`", i + 1);
        if (tickEnd > i + 1) {
          flush();
          parent.appendChild(el("code", "lt-inline-code", text.slice(i + 1, tickEnd)));
          i = tickEnd + 1;
          continue;
        }
      } else if (ch === "*" && text.charAt(i + 1) === "*") {
        var boldEnd = text.indexOf("**", i + 2);
        if (boldEnd > i + 2) {
          flush();
          var strong = document.createElement("strong");
          renderInline(text.slice(i + 2, boldEnd), strong);
          parent.appendChild(strong);
          i = boldEnd + 2;
          continue;
        }
      } else if (ch === "*" && text.charAt(i + 1) && text.charAt(i + 1) !== " " && text.charAt(i + 1) !== "*") {
        var emEnd = findItalicEnd(text, i + 1);
        if (emEnd > i + 1) {
          flush();
          var em = document.createElement("em");
          renderInline(text.slice(i + 1, emEnd), em);
          parent.appendChild(em);
          i = emEnd + 1;
          continue;
        }
      } else if (ch === "~" && text.charAt(i + 1) === "~") {
        var delEnd = text.indexOf("~~", i + 2);
        if (delEnd > i + 2) {
          flush();
          var del = document.createElement("del");
          renderInline(text.slice(i + 2, delEnd), del);
          parent.appendChild(del);
          i = delEnd + 2;
          continue;
        }
      } else if (ch === "[") {
        var lm = rest.match(RE_INLINE_LINK);
        if (lm && /^(https?:|mailto:)/i.test(lm[2])) {
          flush();
          var a = document.createElement("a");
          a.href = lm[2];
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          renderInline(lm[1], a);
          parent.appendChild(a);
          i += lm[0].length;
          continue;
        }
      } else if (ch === "h") {
        var um = rest.match(RE_INLINE_URL);
        if (um) {
          flush();
          var ua = document.createElement("a");
          ua.href = um[0];
          ua.target = "_blank";
          ua.rel = "noopener noreferrer";
          ua.textContent = um[0];
          parent.appendChild(ua);
          i += um[0].length;
          continue;
        }
      }
      buf += ch;
      i += 1;
    }
    flush();
  }

  // ---------------- Markdown 块级渲染 ----------------

  var RE_HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
  var RE_UL = /^\s*[-*+]\s+(.*)$/;
  var RE_OL = /^\s*(\d+)[.)]\s+(.*)$/;
  var RE_QUOTE = /^\s*>\s?(.*)$/;
  var RE_HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
  var MD_HINT_RE = /(^|\n)\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s?)|\*\*[^*\n]+\*\*|~~[^~\n]+~~|`[^`\n]+`|\*[^*\n]+\*/;

  function hasMarkdown(text) {
    return MD_HINT_RE.test(text);
  }

  function isBlockStart(line) {
    return (
      !line.trim() ||
      RE_HEADING.test(line) ||
      RE_HR.test(line) ||
      RE_QUOTE.test(line) ||
      RE_UL.test(line) ||
      RE_OL.test(line)
    );
  }

  function renderBlocks(text) {
    var lines = String(text).split(/\r?\n/);
    var out = [];
    var i = 0;

    function pushParagraph(group) {
      if (!group.length) return;
      var p = el("p", "lt-md-p");
      for (var k = 0; k < group.length; k++) {
        if (k) p.appendChild(document.createElement("br"));
        renderInline(group[k], p);
      }
      out.push(p);
    }

    while (i < lines.length) {
      var line = lines[i];
      if (!line.trim()) {
        i += 1;
        continue;
      }

      var hm = line.match(RE_HEADING);
      if (hm) {
        var h = el("div", "lt-md-h lt-md-h" + hm[1].length);
        renderInline(hm[2], h);
        out.push(h);
        i += 1;
        continue;
      }

      if (RE_HR.test(line)) {
        out.push(el("hr", "lt-md-hr"));
        i += 1;
        continue;
      }

      if (RE_QUOTE.test(line)) {
        var quoteLines = [];
        while (i < lines.length && RE_QUOTE.test(lines[i])) {
          quoteLines.push(lines[i].replace(RE_QUOTE, "$1"));
          i += 1;
        }
        var quote = el("blockquote", "lt-md-quote");
        var quoteBlocks = renderBlocks(quoteLines.join("\n"));
        for (var qi = 0; qi < quoteBlocks.length; qi++) quote.appendChild(quoteBlocks[qi]);
        out.push(quote);
        continue;
      }

      if (RE_UL.test(line)) {
        var ul = el("ul", "lt-md-list");
        while (i < lines.length && RE_UL.test(lines[i]) && !RE_HR.test(lines[i])) {
          var uli = el("li");
          renderInline(lines[i].replace(RE_UL, "$1"), uli);
          ul.appendChild(uli);
          i += 1;
        }
        out.push(ul);
        continue;
      }

      if (RE_OL.test(line)) {
        var ol = el("ol", "lt-md-list");
        while (i < lines.length && RE_OL.test(lines[i])) {
          var oli = el("li");
          renderInline(lines[i].replace(RE_OL, "$2"), oli);
          ol.appendChild(oli);
          i += 1;
        }
        out.push(ol);
        continue;
      }

      var group = [line];
      i += 1;
      while (i < lines.length && !isBlockStart(lines[i])) {
        group.push(lines[i]);
        i += 1;
      }
      pushParagraph(group);
    }

    return out;
  }

  function renderTextSegment(text) {
    if (!hasMarkdown(text)) {
      var plain = el("div", "lt-rich-text lt-rendered");
      appendTextWithLinks(plain, text);
      return plain;
    }
    var box = el("div", "lt-md lt-rendered");
    var blocks = renderBlocks(text);
    for (var i = 0; i < blocks.length; i++) box.appendChild(blocks[i]);
    return box;
  }

  // ---------------- 表格 ----------------

  function renderTable(rows) {
    var wrap = el("div", "lt-table-wrap lt-rendered");
    var table = el("table", "lt-table");
    var thead = el("thead");
    var trh = el("tr");
    for (var c = 0; c < rows[0].length; c++) {
      var th = el("th");
      renderInline(rows[0][c], th);
      trh.appendChild(th);
    }
    thead.appendChild(trh);
    table.appendChild(thead);
    var tbody = el("tbody");
    for (var r = 1; r < rows.length; r++) {
      var tr = el("tr");
      for (var j = 0; j < rows[0].length; j++) {
        var td = el("td");
        renderInline(rows[r][j] != null ? rows[r][j] : "", td);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  }

  // ---------------- 代码卡片 ----------------

  function copyText(text, btn) {
    function done(ok) {
      if (!btn) return;
      var old = btn.textContent;
      btn.textContent = ok ? "已复制" : "复制失败";
      setTimeout(function () {
        btn.textContent = old;
      }, 1200);
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(
          function () {
            done(true);
          },
          function () {
            done(false);
          }
        );
        return;
      }
    } catch (e) {
      /* ignore */
    }
    try {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand("copy");
      document.body.removeChild(ta);
      done(ok);
    } catch (e2) {
      done(false);
    }
  }

  function renderCodeCard(lang, code, opts) {
    opts = opts || {};
    var card = el("div", "lt-card lt-code lt-rendered");
    var head = el("div", "lt-card-head");
    head.appendChild(el("span", null, opts.filename || lang || "code"));
    if (opts.filename && lang) head.appendChild(el("span", "lt-badge", lang));
    head.appendChild(el("span", "lt-spacer"));
    var btn = el("button", "lt-copy", "复制");
    btn.type = "button";
    btn.addEventListener("click", function () {
      copyText(code, btn);
    });
    head.appendChild(btn);
    card.appendChild(head);
    var body = el("div", "lt-card-body");
    body.style.padding = "0";
    var pre = el("pre");
    var codeEl = el("code");
    if (lang) codeEl.setAttribute("data-lang", lang);
    codeEl.textContent = code.replace(/\s+$/, "");
    pre.appendChild(codeEl);
    body.appendChild(pre);
    card.appendChild(body);
    return card;
  }

  // ---------------- HTML 预览 ----------------
  // 消息里的 HTML 不直接塞进主页面（会和 Element 样式/CSP 冲突，也有脚本越权风险），
  // 而是通过 branding/html-preview.html 这个空白容器页 + 沙箱 iframe 渲染：
  // 容器页是普通网络资源，不继承主页面 index.html 里 meta CSP，所以页面内的内联
  // 样式和脚本能正常执行；沙箱（不加 allow-same-origin）保证页面脚本拿不到主应用数据。

  var HTML_PREVIEW_SRC = "branding/html-preview.html?v=1";
  var HTML_DEFAULT_HEIGHT = 380;
  var HTML_MIN_HEIGHT = 180;
  var HTML_MAX_HEIGHT = 600;

  function isHtmlLang(lang) {
    return lang === "html" || lang === "htm" || lang === "html5" || lang === "xhtml";
  }

  function htmlFrame(html) {
    var frame = el("iframe", "lt-html-frame");
    frame.setAttribute(
      "sandbox",
      "allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox"
    );
    frame.setAttribute("title", "HTML 预览");
    frame.style.height = HTML_DEFAULT_HEIGHT + "px";
    frame.src = HTML_PREVIEW_SRC;

    var lastHeight = 0;
    function send() {
      try {
        if (frame.contentWindow) frame.contentWindow.postMessage({ type: "lt-html-preview", html: html }, "*");
      } catch (e) {
        /* ignore */
      }
    }

    window.addEventListener("message", function (ev) {
      if (ev.source !== frame.contentWindow) return;
      var d = ev.data || {};
      if (d.type === "lt-html-preview-ready") {
        send();
      } else if (d.type === "lt-html-preview-height") {
        var h = Number(d.height) || 0;
        if (h <= 0 || Math.abs(h - lastHeight) < 2) return;
        lastHeight = h;
        frame.style.height = Math.min(Math.max(h, HTML_MIN_HEIGHT), HTML_MAX_HEIGHT) + "px";
      }
    });
    frame.addEventListener("load", send);
    return frame;
  }

  function renderHtmlPreview(html, opts) {
    opts = opts || {};
    var code = String(html == null ? "" : html).replace(/^\s+|\s+$/g, "");
    var card = el("div", "lt-card lt-html lt-rendered");

    var head = el("div", "lt-card-head");
    head.appendChild(el("span", null, opts.filename || "网页预览"));
    head.appendChild(el("span", "lt-badge", "HTML"));
    head.appendChild(el("span", "lt-spacer"));

    var toggle = el("button", "lt-copy", "查看代码");
    toggle.type = "button";
    head.appendChild(toggle);
    var copyBtn = el("button", "lt-copy", "复制");
    copyBtn.type = "button";
    copyBtn.addEventListener("click", function () {
      copyText(code, copyBtn);
    });
    head.appendChild(copyBtn);
    card.appendChild(head);

    var body = el("div", "lt-card-body lt-html-body");
    card.appendChild(body);

    var previewWrap = el("div", "lt-html-preview");
    previewWrap.appendChild(htmlFrame(code));
    body.appendChild(previewWrap);

    var codeWrap = el("div", "lt-html-code");
    codeWrap.style.display = "none";
    var pre = el("pre");
    var codeEl = el("code");
    if (opts.filename) codeEl.setAttribute("data-lang", "html");
    codeEl.textContent = code;
    pre.appendChild(codeEl);
    codeWrap.appendChild(pre);
    body.appendChild(codeWrap);

    var showCode = false;
    toggle.addEventListener("click", function () {
      showCode = !showCode;
      previewWrap.style.display = showCode ? "none" : "";
      codeWrap.style.display = showCode ? "" : "none";
      toggle.textContent = showCode ? "查看预览" : "查看代码";
    });

    return card;
  }

  // ---------------- 图表 ----------------

  function normalizeChart(cfg) {
    if (!cfg || typeof cfg !== "object") return null;
    var type = String(cfg.type || "bar").toLowerCase();
    if (type !== "bar" && type !== "line" && type !== "pie") type = "bar";
    var labels = Array.isArray(cfg.labels) ? cfg.labels.map(String) : [];
    var series = [];
    if (Array.isArray(cfg.series) && cfg.series.length) {
      for (var i = 0; i < cfg.series.length; i++) {
        var s = cfg.series[i] || {};
        var data = Array.isArray(s) ? s : s.data;
        if (!Array.isArray(data)) continue;
        series.push({
          name: String(s.name || "系列" + (i + 1)),
          data: data.map(function (v) {
            var n = Number(v);
            return isFinite(n) ? n : 0;
          }),
        });
      }
    } else if (Array.isArray(cfg.data)) {
      series.push({
        name: String(cfg.name || "数值"),
        data: cfg.data.map(function (v) {
          var n = Number(v);
          return isFinite(n) ? n : 0;
        }),
      });
    }
    if (!labels.length && series.length) {
      for (var k = 0; k < series[0].data.length; k++) labels.push(String(k + 1));
    }
    if (!labels.length || !series.length) return null;
    return { type: type, labels: labels, series: series, title: cfg.title ? String(cfg.title) : "", unit: cfg.unit ? String(cfg.unit) : "" };
  }

  function chartFrame(cfg) {
    var card = el("div", "lt-card lt-chart lt-rendered");
    var head = el("div", "lt-card-head");
    head.appendChild(el("span", null, cfg.title || "图表"));
    head.appendChild(el("span", "lt-spacer"));
    head.appendChild(el("span", "lt-badge", cfg.type === "pie" ? "饼图" : cfg.type === "line" ? "折线图" : "柱状图"));
    card.appendChild(head);
    var body = el("div", "lt-chart-body");
    card.appendChild(body);
    return { card: card, body: body };
  }

  function renderBarLine(cfg) {
    var frame = chartFrame(cfg);
    var W = 640;
    var H = 300;
    var padL = 46;
    var padR = 16;
    var padT = 14;
    var padB = 36;
    var innerW = W - padL - padR;
    var innerH = H - padT - padB;

    var max = 0;
    var min = 0;
    cfg.series.forEach(function (s) {
      s.data.forEach(function (v) {
        if (v > max) max = v;
        if (v < min) min = v;
      });
    });
    if (max === min) max = min + 1;
    var span = max - min;

    function yOf(v) {
      return padT + innerH - ((v - min) / span) * innerH;
    }

    var svg = svgEl("svg", { viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": cfg.title || "图表" });

    // 网格 + Y 轴刻度
    var ticks = 4;
    for (var t = 0; t <= ticks; t++) {
      var val = min + (span * t) / ticks;
      var y = yOf(val);
      svg.appendChild(svgEl("line", { x1: padL, y1: y, x2: W - padR, y2: y, stroke: "currentColor", "stroke-opacity": "0.14", "stroke-width": "1" }));
      var tx = svgEl("text", { x: padL - 8, y: y + 4, "text-anchor": "end" });
      tx.textContent = fmtNum(val);
      svg.appendChild(tx);
    }

    var n = cfg.labels.length;
    var slot = innerW / Math.max(n, 1);

    // X 轴标签
    for (var i = 0; i < n; i++) {
      if (n > 9 && i % 2 === 1) continue;
      var label = cfg.labels[i];
      if (label.length > 6) label = label.slice(0, 6) + "…";
      var lx = padL + slot * i + slot / 2;
      var lt = svgEl("text", { x: lx, y: H - padB + 18, "text-anchor": "middle" });
      lt.textContent = label;
      svg.appendChild(lt);
    }

    if (cfg.type === "bar") {
      var groupW = slot * 0.62;
      var barW = groupW / cfg.series.length;
      cfg.series.forEach(function (s, si) {
        s.data.forEach(function (v, i2) {
          var x = padL + slot * i2 + slot / 2 - groupW / 2 + barW * si;
          var y0 = yOf(Math.max(0, min));
          var y1 = yOf(v);
          var rect = svgEl("rect", {
            x: x,
            y: Math.min(y0, y1),
            width: Math.max(barW - 2, 1),
            height: Math.max(Math.abs(y0 - y1), 1),
            rx: 3,
            fill: COLORS[si % COLORS.length],
          });
          var title = svgEl("title");
          title.textContent = s.name + " · " + cfg.labels[i2] + "：" + fmtNum(v) + (cfg.unit || "");
          rect.appendChild(title);
          svg.appendChild(rect);
        });
      });
    } else {
      cfg.series.forEach(function (s, si) {
        var pts = [];
        s.data.forEach(function (v, i2) {
          pts.push(padL + slot * i2 + slot / 2 + "," + yOf(v));
        });
        svg.appendChild(
          svgEl("polyline", {
            points: pts.join(" "),
            fill: "none",
            stroke: COLORS[si % COLORS.length],
            "stroke-width": "2.2",
            "stroke-linejoin": "round",
            "stroke-linecap": "round",
          })
        );
        s.data.forEach(function (v, i2) {
          var c = svgEl("circle", { cx: padL + slot * i2 + slot / 2, cy: yOf(v), r: 3.2, fill: COLORS[si % COLORS.length] });
          var title2 = svgEl("title");
          title2.textContent = s.name + " · " + cfg.labels[i2] + "：" + fmtNum(v) + (cfg.unit || "");
          c.appendChild(title2);
          svg.appendChild(c);
        });
      });
    }

    frame.body.appendChild(svg);
    frame.card.appendChild(legend(cfg.series));
    return frame.card;
  }

  function renderPie(cfg) {
    var frame = chartFrame(cfg);
    var series = cfg.series[0];
    var data = series.data;
    var total = data.reduce(function (a, b) {
      return a + Math.max(b, 0);
    }, 0);
    if (total <= 0) {
      frame.body.appendChild(el("div", "lt-hint", "数据为空，无法绘制饼图"));
      return frame.card;
    }
    var W = 420;
    var H = 300;
    var cx = 150;
    var cy = 148;
    var r = 104;
    var svg = svgEl("svg", { viewBox: "0 0 " + W + " " + H });
    var angle = -Math.PI / 2;
    for (var i = 0; i < data.length; i++) {
      var ratio = Math.max(data[i], 0) / total;
      var end = angle + ratio * Math.PI * 2;
      var large = ratio > 0.5 ? 1 : 0;
      var x1 = cx + r * Math.cos(angle);
      var y1 = cy + r * Math.sin(angle);
      var x2 = cx + r * Math.cos(end);
      var y2 = cy + r * Math.sin(end);
      var d;
      if (ratio >= 0.9999) {
        d = "M " + cx + " " + (cy - r) + " A " + r + " " + r + " 0 1 1 " + (cx - 0.01) + " " + (cy - r) + " Z";
      } else {
        d = "M " + cx + " " + cy + " L " + x1 + " " + y1 + " A " + r + " " + r + " 0 " + large + " 1 " + x2 + " " + y2 + " Z";
      }
      var path = svgEl("path", { d: d, fill: COLORS[i % COLORS.length], stroke: "var(--lt-surface,#fff)", "stroke-width": "1.5" });
      var title = svgEl("title");
      title.textContent = (cfg.labels[i] || "") + "：" + fmtNum(data[i]) + "（" + (ratio * 100).toFixed(1) + "%）";
      path.appendChild(title);
      svg.appendChild(path);
      angle = end;
    }
    frame.body.appendChild(svg);
    var legendBox = el("div", "lt-legend");
    for (var j = 0; j < cfg.labels.length; j++) {
      var item = el("span");
      var dot = el("i");
      dot.style.background = COLORS[j % COLORS.length];
      item.appendChild(dot);
      item.appendChild(document.createTextNode((cfg.labels[j] || "") + " " + fmtNum(data[j] != null ? data[j] : 0)));
      legendBox.appendChild(item);
    }
    frame.card.appendChild(legendBox);
    return frame.card;
  }

  function legend(series) {
    var box = el("div", "lt-legend");
    if (series.length < 2) return box;
    series.forEach(function (s, i) {
      var item = el("span");
      var dot = el("i");
      dot.style.background = COLORS[i % COLORS.length];
      item.appendChild(dot);
      item.appendChild(document.createTextNode(s.name));
      box.appendChild(item);
    });
    return box;
  }

  function renderChart(cfg) {
    var norm = normalizeChart(cfg);
    if (!norm) {
      return renderErrorCard("图表配置无效：需要 labels 与 series/data", cfg);
    }
    return norm.type === "pie" ? renderPie(norm) : renderBarLine(norm);
  }

  // ---------------- 表单 ----------------

  function normalizeOptions(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.map(function (o) {
      if (o && typeof o === "object") return { label: String(o.label != null ? o.label : o.value), value: String(o.value != null ? o.value : o.label) };
      return { label: String(o), value: String(o) };
    });
  }

  function roomIdOf(node) {
    var tile = node && node.closest ? node.closest(".mx_EventTile") : null;
    if (tile) {
      var a = tile.querySelector('a[href*="#/room/"]');
      if (a) {
        var m = String(a.getAttribute("href")).match(/#\/room\/([^/?#]+)/);
        if (m) return m[1];
      }
    }
    try {
      var cli = window.mxMatrixClientPeg && window.mxMatrixClientPeg.get();
      var rooms = cli ? cli.getRooms() : [];
      var current = rooms.filter(function (r) {
        return r.getMyMembership && r.getMyMembership() === "join";
      });
      if (current.length === 1) return current[0].roomId;
    } catch (e) {
      /* ignore */
    }
    return null;
  }

  function buildResultText(title, formId, values) {
    var lines = [];
    if (window.LT_RICH_MENTION) lines.push(String(window.LT_RICH_MENTION));
    lines.push("【表单提交】" + (title || formId || "表单"));
    Object.keys(values).forEach(function (k) {
      var v = values[k];
      if (Array.isArray(v)) v = v.join("、");
      lines.push("- " + k + "：" + v);
    });
    lines.push("");
    lines.push(BT + "json");
    lines.push(
      JSON.stringify(
        { type: "lt-form-result", formId: formId || "", title: title || "", values: values, submittedAt: new Date().toISOString() },
        null,
        2
      )
    );
    lines.push(BT);
    return lines.join("\n");
  }

  function renderForm(cfg) {
    var card = el("div", "lt-card lt-form lt-rendered");
    var head = el("div", "lt-card-head");
    head.appendChild(el("span", null, cfg.title || "表单"));
    head.appendChild(el("span", "lt-spacer"));
    head.appendChild(el("span", "lt-badge", "交互表单"));
    card.appendChild(head);

    var body = el("div", "lt-card-body");
    card.appendChild(body);

    if (cfg.description) {
      var desc = el("div", "lt-hint");
      desc.style.marginBottom = "10px";
      desc.textContent = String(cfg.description);
      body.appendChild(desc);
    }

    var fields = Array.isArray(cfg.fields) ? cfg.fields : [];
    var inputs = {};
    var form = el("form");
    form.setAttribute("novalidate", "novalidate");

    fields.forEach(function (f, idx) {
      if (!f || !f.name) return;
      var name = String(f.name);
      var type = String(f.type || "text").toLowerCase();
      var labelText = String(f.label || name);
      var wrap = el("div", "lt-form-field");
      var label = el("label", "lt-form-label", labelText);
      if (f.required) {
        var req = el("span", "lt-req", "*");
        label.appendChild(req);
      }
      wrap.appendChild(label);

      var input;
      if (type === "textarea") {
        input = el("textarea", "lt-textarea");
        input.rows = f.rows || 3;
      } else if (type === "select") {
        input = el("select", "lt-select");
        var opts = normalizeOptions(f.options);
        var empty = el("option", null, f.placeholder || "请选择");
        empty.value = "";
        input.appendChild(empty);
        opts.forEach(function (o) {
          var op = el("option", null, o.label);
          op.value = o.value;
          input.appendChild(op);
        });
      } else if (type === "radio" || type === "checkbox") {
        input = el("div", "lt-choices");
        normalizeOptions(f.options).forEach(function (o, oi) {
          var lab = el("label", "lt-choice");
          var box = document.createElement("input");
          box.type = type;
          box.name = name;
          box.value = o.value;
          if (type === "checkbox" && Array.isArray(f.default) && f.default.indexOf(o.value) !== -1) box.checked = true;
          lab.appendChild(box);
          lab.appendChild(document.createTextNode(o.label));
          input.appendChild(lab);
          if (oi === 0 && type === "radio" && f.default != null) {
            if (String(f.default) === o.value) box.checked = true;
          }
        });
      } else if (type === "switch") {
        input = el("div", "lt-choices");
        var sl = el("label", "lt-choice");
        var sb = document.createElement("input");
        sb.type = "checkbox";
        sb.name = name;
        sb.checked = f.default === true;
        sl.appendChild(sb);
        sl.appendChild(document.createTextNode(f.placeholder || "开启"));
        input.appendChild(sl);
      } else {
        input = el("input", "lt-input");
        input.type = type === "number" ? "number" : type === "date" ? "date" : "text";
        if (f.placeholder) input.placeholder = String(f.placeholder);
        if (f.default != null) input.value = String(f.default);
        if (f.min != null) input.min = String(f.min);
        if (f.max != null) input.max = String(f.max);
      }
      if (input.tagName === "INPUT" || input.tagName === "TEXTAREA" || input.tagName === "SELECT") {
        input.name = name;
        input.setAttribute("data-lt-field", name);
      }
      inputs[name] = { type: type, node: input, field: f };
      wrap.appendChild(input);
      if (f.hint) wrap.appendChild(el("div", "lt-hint", String(f.hint)));
      form.appendChild(wrap);
    });

    var foot = el("div", "lt-form-foot");
    var submit = el("button", "lt-btn", String(cfg.submitText || "提交"));
    submit.type = "submit";
    var status = el("span", "lt-hint");
    foot.appendChild(submit);
    foot.appendChild(status);
    form.appendChild(foot);
    body.appendChild(form);

    function collect() {
      var values = {};
      var missing = [];
      Object.keys(inputs).forEach(function (name) {
        var it = inputs[name];
        var f = it.field;
        var v;
        if (it.type === "radio") {
          var checked = it.node.querySelector('input[type="radio"]:checked');
          v = checked ? checked.value : "";
        } else if (it.type === "checkbox") {
          v = Array.from(it.node.querySelectorAll('input[type="checkbox"]:checked')).map(function (b) {
            return b.value;
          });
        } else if (it.type === "switch") {
          v = it.node.querySelector('input[type="checkbox"]').checked;
        } else {
          v = it.node.value;
        }
        var empty = v == null || v === "" || (Array.isArray(v) && v.length === 0) || v === false;
        if (f.required && empty) {
          missing.push(String(f.label || name));
          return;
        }
        if (!(f.required && empty)) values[name] = v;
      });
      return { values: values, missing: missing };
    }

    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      status.className = "lt-hint";
      status.textContent = "";
      var got = collect();
      if (got.missing.length) {
        status.className = "lt-error";
        status.textContent = "请填写：" + got.missing.join("、");
        return;
      }
      var roomId = roomIdOf(card);
      var cli = window.mxMatrixClientPeg && window.mxMatrixClientPeg.get();
      if (!roomId || !cli) {
        status.className = "lt-error";
        status.textContent = "当前会话不可用，无法发送";
        return;
      }
      submit.disabled = true;
      status.textContent = "发送中…";
      var text = buildResultText(cfg.title, cfg.id, got.values);
      var p;
      try {
        p = cli.sendTextMessage(roomId, text);
      } catch (e) {
        p = Promise.reject(e);
      }
      Promise.resolve(p).then(
        function () {
          submit.textContent = "已发送";
          status.className = "lt-hint";
          status.textContent = "已回复到当前会话";
        },
        function (err) {
          submit.disabled = false;
          status.className = "lt-error";
          status.textContent = "发送失败：" + (err && err.message ? err.message : "未知错误");
        }
      );
    });

    return card;
  }

  // ---------------- 兜底 ----------------

  function renderErrorCard(msg, raw) {
    var card = el("div", "lt-card lt-rendered");
    var head = el("div", "lt-card-head");
    head.appendChild(el("span", null, "渲染失败"));
    card.appendChild(head);
    var body = el("div", "lt-card-body");
    body.appendChild(el("div", "lt-parse-error", msg));
    if (raw != null) {
      var pre = el("pre", "lt-raw");
      pre.style.maxHeight = "200px";
      pre.style.overflow = "auto";
      pre.style.fontSize = "12px";
      pre.textContent = typeof raw === "string" ? raw : JSON.stringify(raw, null, 2);
      body.appendChild(pre);
    }
    card.appendChild(body);
    return card;
  }

  // 大模型输出的 JSON 偶尔会漏掉结尾的 } 或 ]（内容本身完整，只差闭合符号）。
  // 这里只做"补闭合括号 + 去掉多余尾逗号"的最小修复；如果字符串本身没闭合（内容被截断），
  // 仍然报错，避免把残缺数据渲染成看似完整的表单。
  function closeUnbalancedJSON(s) {
    var stack = [];
    var inStr = false;
    var esc = false;
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === "{" || c === "[") stack.push(c);
      else if (c === "}" || c === "]") stack.pop();
    }
    if (inStr || esc || !stack.length) return null;
    var out = s.replace(/,\s*$/, "");
    while (stack.length) out += stack.pop() === "{" ? "}" : "]";
    return out;
  }

  function parseJSON(code) {
    var text = String(code == null ? "" : code).trim();
    try {
      return { ok: true, value: JSON.parse(text) };
    } catch (e) {
      // 兼容"少写结尾闭合符号"的常见情况
      var fixed = closeUnbalancedJSON(text);
      if (fixed && fixed !== text) {
        try {
          return { ok: true, value: JSON.parse(fixed) };
        } catch (e2) {
          /* 修复无效，按原始错误提示 */
        }
      }
      return { ok: false, error: e && e.message ? e.message : "JSON 解析失败" };
    }
  }

  function renderCodeSegment(lang, code) {
    if (isHtmlLang(lang)) {
      return renderHtmlPreview(code, {});
    }
    if (lang === "lt-form" || lang === "lt-form-json") {
      var p = parseJSON(code);
      if (!p.ok || !p.value || typeof p.value !== "object") return renderErrorCard("表单 JSON 解析失败：" + (p.error || ""), code);
      return renderForm(p.value);
    }
    if (lang === "lt-chart" || lang === "lt-chart-json") {
      var pc = parseJSON(code);
      if (!pc.ok) return renderErrorCard("图表 JSON 解析失败：" + (pc.error || ""), code);
      return renderChart(pc.value);
    }
    if (lang === "lt-code") {
      var pm = parseJSON(code);
      if (pm.ok && pm.value && typeof pm.value === "object" && pm.value.code != null) {
        var innerLang = String(pm.value.language || "").toLowerCase();
        if (isHtmlLang(innerLang)) {
          return renderHtmlPreview(String(pm.value.code), { filename: pm.value.filename || "" });
        }
        return renderCodeCard(pm.value.language || "", String(pm.value.code), { filename: pm.value.filename || "" });
      }
      return renderCodeCard("", code);
    }
    return renderCodeCard(lang || "", code);
  }

  // ---------------- 消息处理 ----------------

  function processPlainBody(bodyEl) {
    // formatted_body 场景已经有真实格式节点（加粗/列表等），不再二次处理
    if (bodyEl.querySelector("strong, em, b, i, code, ul, ol, li, blockquote, h1, h2, h3, h4, h5, h6, table")) return;
    var raw = bodyEl.textContent || "";
    if (raw.indexOf(BT) === -1 && raw.indexOf("|") === -1 && !hasMarkdown(raw)) return;
    var segs = parseSegments(raw);
    var hasRich = segs.some(function (s) {
      return s.kind === "table" || s.kind === "code";
    });
    if (!hasRich && !hasMarkdown(raw)) return;

    var frag = document.createDocumentFragment();
    segs.forEach(function (s) {
      if (s.kind === "text") {
        frag.appendChild(renderTextSegment(s.text));
      } else if (s.kind === "table") {
        frag.appendChild(renderTable(s.rows));
      } else if (s.kind === "code") {
        frag.appendChild(renderCodeSegment(s.lang, s.code));
      }
    });
    bodyEl.textContent = "";
    bodyEl.appendChild(frag);
  }

  function processFormattedBody(bodyEl) {
    var pres = bodyEl.querySelectorAll("pre");
    for (var i = 0; i < pres.length; i++) {
      var pre = pres[i];
      if (!pre.parentElement || pre.closest(".lt-card")) continue;
      var code = pre.querySelector("code");
      var html = pre.innerHTML || "";
      var lang = "";
      if (code) {
        var cls = code.className || "";
        var m = cls.match(/language-([A-Za-z0-9_+-]+)/);
        if (m) lang = m[1].toLowerCase();
        else if (code.getAttribute("data-lang")) lang = String(code.getAttribute("data-lang")).toLowerCase();
      }
      if (!isHtmlLang(lang) && lang !== "lt-form" && lang !== "lt-chart" && lang !== "lt-code") continue;
      var text = code ? code.textContent : pre.textContent;
      var node = renderCodeSegment(lang, text || html);
      pre.parentNode.replaceChild(node, pre);
    }
  }

  function processBody(bodyEl) {
    if (!bodyEl || !bodyEl.querySelectorAll) return;
    if (bodyEl.querySelector(".lt-rendered")) return;
    // formatted_body 场景：Element 已经有 pre，只替换结构化语言的代码块
    if (bodyEl.querySelector("pre")) {
      processFormattedBody(bodyEl);
      return;
    }
    processPlainBody(bodyEl);
  }

  function sweep() {
    var bodies = document.querySelectorAll(".mx_EventTile_body");
    for (var i = 0; i < bodies.length; i++) {
      try {
        processBody(bodies[i]);
      } catch (e) {
        /* 单条失败不影响其他消息 */
      }
    }
  }

  function start() {
    sweep();
    try {
      new MutationObserver(function () {
        sweep();
      }).observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {
      /* ignore */
    }
    setInterval(sweep, 800);
    window.addEventListener("hashchange", sweep);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
