#!/usr/bin/env node
var advice = require("../js/advice");

var passed = 0;
var failed = 0;
var details = [];

function approx(a, b) {
  return Math.abs(a - b) < 0.009;
}

function check(title, cond, detail) {
  if (cond) {
    details.push("PASS  " + title);
    passed++;
  } else {
    details.push("FAIL  " + title + (detail ? "\n      " + detail : ""));
    failed++;
  }
}

var entries = [
  { date: "2026-09-20", type: "income", total: 1000 },
  { date: "2026-09-20", type: "expense", total: 200 },
  { date: "2026-10-05", type: "expense", total: 300 },
  { date: "2026-11-01", type: "income", total: 5000 },
  { date: "2026-11-01", type: "expense", total: 800 },
  { date: "2026-11-15", type: "expense", total: 150 },
  { date: "2026-12-01", type: "expense", total: 50 },
  { date: "2026-12-01", type: "income", total: 200 }
];

check("entryNet income is positive", advice.entryNet({ type: "income", total: 80 }) === 80);
check("entryNet expense is negative", advice.entryNet({ type: "expense", total: 80 }) === -80);
check("netOf mixed list", advice.netOf(entries) === 1000 - 200 - 300 + 5000 - 800 - 150 - 50 + 200);

check("broughtForward with no baseline is net of earlier days only",
  advice.broughtForward(entries, "2026-12-01", 0) === 1000 - 200 - 300 + 5000 - 800 - 150,
  String(advice.broughtForward(entries, "2026-12-01", 0)));

check("คงเหลือ = ยกมา + today's income - today's spent", (function () {
  var carry = advice.broughtForward(entries, "2026-12-01", 0);
  var remain = carry + 200 - 50;
  return remain === advice.balanceThrough(entries, "2026-12-01", 0);
})());

check("opening baseline is included in ยอดยกมา",
  advice.broughtForward(entries, "2026-12-01", 3000) === 3000 + (1000 - 200 - 300 + 5000 - 800 - 150));

check("navigating to a past day excludes later entries",
  advice.broughtForward(entries, "2026-11-01", 0) === 1000 - 200 - 300 &&
  advice.balanceThrough(entries, "2026-11-01", 0) === 1000 - 200 - 300 + 5000 - 800);

check("backdated entry on an earlier day increases a later day's ยกมา", (function () {
  var before = advice.broughtForward(entries, "2026-12-01", 0);
  var withBackdate = entries.concat([{ date: "2026-11-20", type: "expense", total: 40 }]);
  return advice.broughtForward(withBackdate, "2026-12-01", 0) === before - 40;
})());

check("month ยกมาต้นเดือน is balance before the 1st",
  advice.broughtForward(entries, "2026-11-01", 500) === 500 + 1000 - 200 - 300);

check("month คงเหลือสิ้นเดือน includes the whole month",
  advice.balanceThrough(entries, "2026-11-30", 500) ===
    500 + 1000 - 200 - 300 + 5000 - 800 - 150);

check("week period net is not the running balance", (function () {
  var week = advice.summarize(entries, "2026-12-01");
  var running = advice.balanceThrough(entries, "2026-12-01", 0);
  return week.net === -50 + 200 && week.net !== running;
})());

var first = advice.foldPurgedEntries(entries, "2026-11-01", { net: 0, through: null });
check("first purge folds months before cutoff",
  first.foldedNet === 1000 - 200 - 300 &&
  first.kept.every(function (e) { return e.date >= "2026-11-01"; }) &&
  first.kept.length === 5 &&
  first.baseline.net === 500 &&
  first.baseline.through === "2026-11-01",
  JSON.stringify({ foldedNet: first.foldedNet, kept: first.kept.length, baseline: first.baseline }));

var second = advice.foldPurgedEntries(first.kept, "2026-11-01", first.baseline);
check("second purge with same cutoff does not double-count",
  second.foldedNet === 0 &&
  second.baseline.net === 500 &&
  second.baseline.through === "2026-11-01" &&
  second.changed === false &&
  second.kept.length === first.kept.length);

var third = advice.foldPurgedEntries(first.kept, "2026-12-01", first.baseline);
check("next month's purge folds only the newly expired month",
  third.foldedNet === 5000 - 800 - 150 &&
  third.baseline.net === 500 + 5000 - 800 - 150 &&
  third.baseline.through === "2026-12-01" &&
  third.kept.length === 2 &&
  third.kept.every(function (e) { return e.date >= "2026-12-01"; }),
  JSON.stringify({ foldedNet: third.foldedNet, baseline: third.baseline, kept: third.kept.length }));

var alreadyGone = advice.foldPurgedEntries(
  entries.filter(function (e) { return e.date >= "2026-11-01"; }),
  "2026-11-01",
  { net: 0, through: null }
);
check("existing users with already-pruned data start at net 0 and record through",
  alreadyGone.foldedNet === 0 &&
  alreadyGone.baseline.net === 0 &&
  alreadyGone.baseline.through === "2026-11-01" &&
  alreadyGone.kept.length === 5);

var again = advice.foldPurgedEntries(alreadyGone.kept, "2026-11-01", alreadyGone.baseline);
check("reload after migration still does not invent a net",
  again.changed === false && again.baseline.net === 0 && again.foldedNet === 0);

check("invalid dates are dropped and not folded", (function () {
  var out = advice.foldPurgedEntries([
    { date: "bad", type: "income", total: 999 },
    { date: "2026-11-10", type: "expense", total: 10 }
  ], "2026-11-01", { net: 0, through: null });
  return out.foldedNet === 0 && out.kept.length === 1 && out.kept[0].date === "2026-11-10";
})());

check("clock moving backward does not un-fold", (function () {
  var out = advice.foldPurgedEntries(first.kept, "2026-10-01", first.baseline);
  return out.foldedNet === 0 && out.baseline.net === 500 && out.baseline.through === "2026-11-01";
})());

check("opening default is treated as 0",
  advice.broughtForward([], "2026-12-01", 0) === 0 &&
  advice.balanceThrough([], "2026-12-01", 0) === 0);

check("baht still formats a carried remainder",
  advice.baht(4700) === "฿4,700" && advice.baht(-50) === "−฿50");

console.log(details.join("\n"));
console.log("\n" + passed + " passed, " + failed + " failed");
process.exit(failed ? 1 : 0);
