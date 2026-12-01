#!/usr/bin/env node
/* Headless Chrome checks for running balance, layout, and purge. */
"use strict";

var http = require("http");
var fs = require("fs");
var path = require("path");
var { spawn } = require("child_process");

var ROOT = path.resolve(__dirname, "..");
var OUT_DIR = "/workspace/thai-money-note-work";
var TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".woff": "font/woff",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json"
};

var SAMPLE = {
  opening: 2000,
  entries: [
    { id: "old-1", date: "2026-09-15", type: "income", name: "โบนัส", total: 1000, qty: 1, unitPrice: 1000, category: "other", raw: "โบนัส 1000" },
    { id: "old-2", date: "2026-09-15", type: "expense", name: "กาแฟ", total: 100, qty: 1, unitPrice: 100, category: "drink", raw: "กาแฟ 100" },
    { id: "old-3", date: "2026-10-10", type: "expense", name: "เสื้อ", total: 200, qty: 1, unitPrice: 200, category: "shopping", raw: "เสื้อ 200" },
    { id: "n1", date: "2026-11-01", type: "income", name: "เงินเดือน", total: 5000, qty: 1, unitPrice: 5000, category: "other", raw: "เงินเดือน 5000" },
    { id: "n2", date: "2026-11-01", type: "expense", name: "ค่าเช่า", total: 800, qty: 1, unitPrice: 800, category: "bills", raw: "ค่าเช่า 800" },
    { id: "n3", date: "2026-11-20", type: "expense", name: "ข้าวมันไก่", total: 150, qty: 1, unitPrice: 150, category: "food", raw: "ข้าวมันไก่ 150" },
    { id: "d1", date: "2026-12-01", type: "expense", name: "BTS", total: 50, qty: 1, unitPrice: 50, category: "transport", raw: "BTS 50" },
    { id: "d2", date: "2026-12-01", type: "income", name: "ขายได้", total: 200, qty: 1, unitPrice: 200, category: "other", raw: "ขายได้ 200" }
  ]
};

function startServer() {
  return new Promise(function (resolve, reject) {
    var server = http.createServer(function (req, res) {
      var urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
      if (urlPath === "/") urlPath = "/index.html";
      var file = path.normalize(path.join(ROOT, urlPath));
      if (!file.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
      fs.readFile(file, function (err, data) {
        if (err) { res.writeHead(404); res.end("not found"); return; }
        res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
        res.end(data);
      });
    });
    server.listen(0, "127.0.0.1", function () {
      resolve({ server: server, port: server.address().port });
    });
    server.on("error", reject);
  });
}

function waitPort(url, tries) {
  tries = tries || 40;
  return new Promise(function (resolve, reject) {
    var n = 0;
    var tick = function () {
      fetch(url).then(function (res) {
        if (res.ok || res.status === 404) resolve();
        else retry();
      }).catch(retry);
    };
    var retry = function () {
      n++;
      if (n > tries) reject(new Error("timeout waiting for " + url));
      else setTimeout(tick, 150);
    };
    tick();
  });
}

function cdp(wsUrl) {
  return new Promise(function (resolve, reject) {
    var ws = new WebSocket(wsUrl);
    var next = 1;
    var pending = new Map();
    var handlers = {};
    ws.addEventListener("open", function () { resolve(api); });
    ws.addEventListener("error", reject);
    ws.addEventListener("message", function (ev) {
      var msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        var p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      } else if (msg.method && handlers[msg.method]) {
        handlers[msg.method].forEach(function (fn) { fn(msg.params); });
      }
    });
    var api = {
      send: function (method, params) {
        var id = next++;
        return new Promise(function (res, rej) {
          pending.set(id, { resolve: res, reject: rej });
          ws.send(JSON.stringify({ id: id, method: method, params: params || {} }));
        });
      },
      on: function (method, fn) {
        (handlers[method] || (handlers[method] = [])).push(fn);
      },
      close: function () { ws.close(); }
    };
  });
}

function seedScript() {
  return (
    "localStorage.setItem('thai-money-note:v1:entries', " + JSON.stringify(JSON.stringify(SAMPLE.entries)) + ");" +
    "localStorage.setItem('thai-money-note:v1:opening', " + JSON.stringify(JSON.stringify(SAMPLE.opening)) + ");" +
    "localStorage.removeItem('thai-money-note:v1:baseline');" +
    "localStorage.removeItem('thai-money-note:v1:overrides');"
  );
}

async function connectTab(listUrl, targetUrl) {
  var tabs = await fetch(listUrl).then(function (r) { return r.json(); });
  var tab = tabs.find(function (t) { return t.type === "page" && t.webSocketDebuggerUrl; }) || tabs[0];
  var api = await cdp(tab.webSocketDebuggerUrl);
  await api.send("Page.enable");
  await api.send("Runtime.enable");
  await api.send("Page.addScriptToEvaluateOnNewDocument", { source: seedScript() });
  var loaded = new Promise(function (resolve) {
    api.on("Page.loadEventFired", resolve);
  });
  await api.send("Page.navigate", { url: targetUrl });
  await loaded;
  await api.send("Runtime.evaluate", { expression: "new Promise(r => setTimeout(r, 250))", awaitPromise: true });
  return api;
}

async function evaluate(api, expression) {
  var res = await api.send("Runtime.evaluate", {
    expression: expression,
    returnByValue: true,
    awaitPromise: true
  });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.text || "eval error: " + expression);
  }
  return res.result.value;
}

async function screenshot(api, file) {
  var res = await api.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(file, Buffer.from(res.data, "base64"));
}

async function setViewport(api, width, height) {
  await api.send("Emulation.setDeviceMetricsOverride", {
    width: width,
    height: height,
    deviceScaleFactor: 2,
    mobile: true
  });
}

async function collect(api) {
  return evaluate(api, `(function () {
    function txt(id) { var el = document.getElementById(id); return el ? el.textContent.trim() : null; }
    function overflow() {
      var root = document.documentElement;
      var body = document.body;
      var wide = Math.max(root.scrollWidth, body.scrollWidth) > Math.max(root.clientWidth, body.clientWidth) + 1;
      var nodes = Array.from(document.querySelectorAll("header, main, .panel, .totals, .carry-line, .opening-row, .total-box"));
      var off = nodes.filter(function (el) {
        var r = el.getBoundingClientRect();
        return r.right > window.innerWidth + 1 || r.left < -1;
      }).map(function (el) { return el.id || el.className; });
      return { wide: wide, off: off, innerWidth: window.innerWidth, scrollWidth: root.scrollWidth };
    }
    return {
      version: txt("app-version"),
      dayTitle: txt("day-title"),
      carry: txt("today-carry-amt"),
      spent: txt("today-spent"),
      income: txt("today-income"),
      remain: txt("today-net"),
      weekCarry: txt("week-carry-amt"),
      weekSpent: txt("week-spent"),
      weekIncome: txt("week-income"),
      weekNet: txt("week-net"),
      weekNetLbl: document.querySelector("#week-panel .totals .total-box:last-child .lbl") &&
        document.querySelector("#week-panel .totals .total-box:last-child .lbl").innerText.replace(/\\s+/g, " ").trim(),
      monthCarry: txt("month-carry-amt"),
      monthSpent: txt("month-spent"),
      monthIncome: txt("month-income"),
      monthRemain: txt("month-net"),
      monthTitle: txt("month-title"),
      opening: document.getElementById("opening-balance") && document.getElementById("opening-balance").value,
      storageEntries: JSON.parse(localStorage.getItem("thai-money-note:v1:entries") || "[]"),
      storageBaseline: JSON.parse(localStorage.getItem("thai-money-note:v1:baseline") || "null"),
      storageOpening: JSON.parse(localStorage.getItem("thai-money-note:v1:opening") || "0"),
      overflow: overflow()
    };
  })()`);
}

async function click(api, selector) {
  await evaluate(api, `document.querySelector(${JSON.stringify(selector)}).click()`);
  await evaluate(api, "new Promise(r => setTimeout(r, 120))");
}

function assert(title, cond, detail) {
  if (cond) {
    console.log("PASS  " + title);
    return 0;
  }
  console.log("FAIL  " + title + (detail ? "\n      " + JSON.stringify(detail) : ""));
  return 1;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  var served = await startServer();
  var base = "http://127.0.0.1:" + served.port + "/";
  var profile = fs.mkdtempSync("/tmp/tmn-chrome-");
  var chrome = spawn("google-chrome", [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--remote-debugging-port=0",
    "--remote-debugging-address=127.0.0.1",
    "--user-data-dir=" + profile,
    "--window-size=390,844",
    "about:blank"
  ], { stdio: ["ignore", "pipe", "pipe"] });

  var dbgPort = await new Promise(function (resolve, reject) {
    var err = "";
    var buf = "";
    var done = false;
    var onData = function (chunk) {
      buf += chunk;
      err += chunk;
      var m = buf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
      if (m && !done) { done = true; resolve(Number(m[1])); }
    };
    chrome.stderr.on("data", onData);
    chrome.stdout.on("data", onData);
    chrome.on("exit", function (code) {
      if (!done) reject(new Error("chrome exited " + code + " " + err));
    });
    setTimeout(function () { if (!done) reject(new Error("no devtools port: " + err)); }, 8000);
  });

  var failed = 0;
  var api;
  try {
    await waitPort("http://127.0.0.1:" + dbgPort + "/json/version");
    api = await connectTab("http://127.0.0.1:" + dbgPort + "/json/list", base);
    await setViewport(api, 390, 844);
    await evaluate(api, "new Promise(r => setTimeout(r, 200))");
    var day = await collect(api);

    failed += assert("today is 1 Dec 2026 view", day.dayTitle === "วันนี้", day.dayTitle);
    failed += assert("day ยอดยกมา ฿6,750", day.carry === "฿6,750", day.carry);
    failed += assert("day รายจ่าย ฿50", day.spent === "฿50", day.spent);
    failed += assert("day รายรับ ฿200", day.income === "฿200", day.income);
    failed += assert("day คงเหลือ ฿6,900", day.remain === "฿6,900", day.remain);
    failed += assert("opening field shows 2000", day.opening === "2000", day.opening);
    failed += assert("version 1.3.0", /1\.3\.0/.test(day.version || ""), day.version);
    failed += assert("purged Sept/Oct entries on first load",
      day.storageEntries.length === 5 &&
      day.storageEntries.every(function (e) { return e.date >= "2026-11-01"; }),
      day.storageEntries.map(function (e) { return e.date; }));
    failed += assert("baseline folded net 700 through 2026-11-01",
      day.storageBaseline && day.storageBaseline.net === 700 && day.storageBaseline.through === "2026-11-01",
      day.storageBaseline);
    failed += assert("no overflow on day 390", !day.overflow.wide && day.overflow.off.length === 0, day.overflow);
    await screenshot(api, path.join(OUT_DIR, "day-view-390.png"));

    await setViewport(api, 375, 667);
    await evaluate(api, "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
    var day375 = await collect(api);
    failed += assert("same numbers at 375", day375.remain === "฿6,900" && day375.carry === "฿6,750", day375);
    failed += assert("no overflow on day 375", !day375.overflow.wide && day375.overflow.off.length === 0, day375.overflow);
    await screenshot(api, path.join(OUT_DIR, "day-view-375.png"));

    await setViewport(api, 390, 844);
    await click(api, "#day-prev");
    // go back to Nov 20 - that's 11 days, need many prev clicks? or set the date input
    await evaluate(api, `(function () {
      var input = document.getElementById("entry-date");
      input.value = "2026-11-20";
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await evaluate(api, "new Promise(r => setTimeout(r, 150))");
    var nov20 = await collect(api);
    failed += assert("Nov 20 ยอดยกมา ฿6,900", nov20.carry === "฿6,900", nov20);
    failed += assert("Nov 20 รายจ่าย ฿150 คงเหลือ ฿6,750",
      nov20.spent === "฿150" && nov20.income === "฿0" && nov20.remain === "฿6,750", nov20);

    await evaluate(api, `(function () {
      var input = document.getElementById("entry-date");
      input.value = "2026-11-01";
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await evaluate(api, "new Promise(r => setTimeout(r, 150))");
    var nov1 = await collect(api);
    failed += assert("Nov 1 ยอดยกมา is opening + purged only ฿2,700", nov1.carry === "฿2,700", nov1);
    failed += assert("Nov 1 คงเหลือ ฿6,900",
      nov1.spent === "฿800" && nov1.income === "฿5,000" && nov1.remain === "฿6,900", nov1);

    await click(api, "#tab-week");
    var week = await collect(api);
    failed += assert("week label is สุทธิ 7 วัน", week.weekNetLbl === "สุทธิ 7 วัน", week.weekNetLbl);
    failed += assert("week period net is ฿150 not running balance",
      week.weekSpent === "฿50" && week.weekIncome === "฿200" && week.weekNet === "฿150", week);
    failed += assert("week คงเหลือตอนนี้ is running ฿6,900", week.weekCarry === "฿6,900", week.weekCarry);
    failed += assert("no overflow on week 390", !week.overflow.wide && week.overflow.off.length === 0, week.overflow);

    await click(api, "#tab-month");
    var month = await collect(api);
    failed += assert("December ยกมาต้นเดือน ฿6,750", month.monthCarry === "฿6,750" && /ธันวาคม/.test(month.monthTitle || ""), month);
    failed += assert("December สิ้นเดือน ฿6,900",
      month.monthSpent === "฿50" && month.monthIncome === "฿200" && month.monthRemain === "฿6,900", month);
    failed += assert("no overflow on month 390", !month.overflow.wide && month.overflow.off.length === 0, month.overflow);

    await click(api, "#month-prev");
    var prevMonth = await collect(api);
    failed += assert("November ยกมาต้นเดือน ฿2,700", prevMonth.monthCarry === "฿2,700" && /พฤศจิกายน/.test(prevMonth.monthTitle || ""), prevMonth);
    failed += assert("November สิ้นเดือน ฿6,750",
      prevMonth.monthSpent === "฿950" && prevMonth.monthIncome === "฿5,000" && prevMonth.monthRemain === "฿6,750", prevMonth);

    // reload: purge must be idempotent
    var loaded = new Promise(function (resolve) { api.on("Page.loadEventFired", resolve); });
    await api.send("Page.navigate", { url: base });
    await loaded;
    await evaluate(api, "new Promise(r => setTimeout(r, 250))");
    await setViewport(api, 390, 844);
    var again = await collect(api);
    failed += assert("reload does not double-count purged net",
      again.carry === "฿6,750" && again.remain === "฿6,900" &&
      again.storageBaseline && again.storageBaseline.net === 700 &&
      again.storageEntries.length === 5,
      again);

    console.log("\nScreenshots: " + path.join(OUT_DIR, "day-view-390.png") + " , " + path.join(OUT_DIR, "day-view-375.png"));
  } finally {
    if (api) api.close();
    chrome.kill("SIGTERM");
    served.server.close();
  }
  if (failed) {
    console.log("\n" + failed + " headless checks failed");
    process.exit(1);
  }
  console.log("\nAll headless checks passed");
}

main().catch(function (err) {
  console.error(err);
  process.exit(1);
});
