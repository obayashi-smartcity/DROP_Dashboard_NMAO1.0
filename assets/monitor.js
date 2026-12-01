/** 抽選モニター：倍率×結果の表、月の当たり受け取り（docs/design.md 5.4・5.5） */
(() => {
  "use strict";
  const D = window.Dashboard;
  const { h, num, pct } = D;
  const FIELDS = ["draw", "win", "winRedeemed", "lose", "loseRedeemed"];

  let data = null;
  let mode = "total"; // total / week / day
  let weekKey = "";
  let dayKey = "";

  /** 表の列。tiers の順に並べ、Tiers にない tierId（unknown など）が来ていたら後ろに足す。 */
  function columns() {
    const cols = data.tiers.map((t) => ({ id: t.tierId, name: t.name, rate: t.rate }));
    const known = new Set(cols.map((c) => c.id));
    const extra = new Set();
    [data.lottery.total].concat(data.lottery.weekly, data.lottery.daily).forEach((row) => {
      Object.keys(row).forEach((k) => {
        if (k !== "week" && k !== "date" && !known.has(k)) extra.add(k);
      });
    });
    extra.forEach((id) => cols.push({ id, name: id === "unknown" ? "倍率不明" : "Tiers にない倍率", rate: null }));
    return cols;
  }

  function currentRow() {
    const lot = data.lottery;
    if (mode === "week") return lot.weekly.find((w) => w.week === weekKey) || {};
    if (mode === "day") return lot.daily.find((d) => d.date === dayKey) || {};
    return lot.total;
  }

  const cell = (row, id) => Object.assign({ draw: 0, win: 0, winRedeemed: 0, lose: 0, loseRedeemed: 0 }, row[id]);

  function renderControls() {
    const weeks = data.period.weeks;
    const main = D.segmented(
      [{ value: "total", label: "累計" }, { value: "week", label: "週別" }, { value: "day", label: "日別" }],
      mode, (v) => { mode = v; renderTable(); });
    let sub = null;
    let caption = "累計（" + D.md(data.period.start) + "〜）";
    if (mode === "week") {
      sub = D.segmented(weeks.map((w) => ({ value: w.key, label: w.key + "（" + D.md(w.start) + "〜" + D.md(w.end) + "）" })),
        weekKey, (v) => { weekKey = v; renderTable(); }, "seg-sub");
      const w = weeks.find((x) => x.key === weekKey);
      caption = w ? w.key + "：" + D.md(w.start) + "〜" + D.md(w.end) + " に抽選した人" : "";
    } else if (mode === "day") {
      sub = D.segmented(data.lottery.daily.map((d) => ({ value: d.date, label: D.md(d.date) })),
        dayKey, (v) => { dayKey = v; renderTable(); }, "seg-sub");
      caption = D.md(dayKey) + " に抽選した人";
    }
    document.getElementById("table-controls").replaceChildren(main, sub || "");
    document.getElementById("table-caption").textContent = caption;
  }

  function renderTable() {
    renderControls();
    const cols = columns();
    const row = currentRow();
    const cells = cols.map((c) => cell(row, c.id));
    const total = cells.reduce((s, c) => { FIELDS.forEach((k) => { s[k] += c[k]; }); return s; },
      { draw: 0, win: 0, winRedeemed: 0, lose: 0, loseRedeemed: 0 });
    const all = cells.concat([total]);
    const tdClass = (i) => (i === cells.length ? "col-total" : null);

    const head = h("tr", {}, h("th", {}, ""),
      cols.map((c) => h("th", { scope: "col", title: c.name },
        h("span", { class: "th-id" }, c.id === "unknown" ? "不明" : c.id),
        h("span", { class: "th-name" }, c.name),
        h("span", { class: "th-rate" }, c.rate === null || c.rate === undefined ? "設定 —" : "設定 " + c.rate + "%"))),
      h("th", { scope: "col", class: "col-total" }, h("span", { class: "th-id" }, "合計")));

    // 件数（うち受け取り済み）。0 件は強調せずグレーで出す
    const withRedeemed = (n, redeemed, css) => [
      h("span", { class: n ? css : "zero" }, num(n)),
      h("span", { class: "sub" }, "（" + num(redeemed) + "）"),
    ];
    const body = [
      h("tr", {}, h("th", { scope: "row" }, "抽選数"),
        all.map((c, i) => h("td", { class: tdClass(i) }, num(c.draw)))),
      h("tr", {}, h("th", { scope: "row" }, "当たり", h("small", {}, "（うち受け取り済み）")),
        all.map((c, i) => h("td", { class: tdClass(i) }, withRedeemed(c.win, c.winRedeemed, "win")))),
      h("tr", {}, h("th", { scope: "row" }, "はずれ", h("small", {}, "（うち受け取り済み）")),
        all.map((c, i) => h("td", { class: tdClass(i) }, withRedeemed(c.lose, c.loseRedeemed, null)))),
      h("tr", {}, h("th", { scope: "row" }, "実績の当選率", h("small", {}, "当たり ÷ 抽選数")),
        all.map((c, i) => h("td", { class: tdClass(i) }, pct(c.win, c.draw)))),
    ];
    document.getElementById("lottery-table").replaceChildren(h("thead", {}, head), h("tbody", {}, body));
  }

  function renderMonthly() {
    const target = Number(D.config.monthlyTarget) || 24;
    const currentMonth = (data.generatedAt || "").slice(0, 7);
    const months = data.lottery.monthly;

    // 累計（倍率別の表の合計から）
    const t = Object.values(data.lottery.total).reduce((s, c) => {
      s.win += c.win || 0; s.winRedeemed += c.winRedeemed || 0; return s;
    }, { win: 0, winRedeemed: 0 });
    const tile = (label, value, unit, css) => h("article", { class: "metric" + (css ? " " + css : "") },
      h("span", { class: "metric-label" }, label),
      h("strong", { class: "metric-value" }, value),
      h("span", { class: "metric-unit" }, unit));
    document.getElementById("win-summary").replaceChildren(
      tile("当たり（累計）", num(t.win), "人"),
      tile("当たり受け取り（累計）", num(t.winRedeemed), "人", "is-green"),
      tile("当たったが未受け取り（累計）", num(t.win - t.winRedeemed), "人", "is-coral"),
      tile("当たりの受け取り率（累計）", pct(t.winRedeemed, t.win).replace("%", ""), t.win ? "%" : ""));

    document.getElementById("target-note").textContent = "目標：月 " + num(target) + " 名（当たりの受け取り数）";
    if (!months.length) {
      document.getElementById("month-list").replaceChildren(h("p", { class: "empty-state" }, "データはありません"));
      return;
    }
    const cards = months.map((m) => {
      const over = m.winRedeemed >= target;
      const isCurrent = m.month === currentMonth;
      return h("article", { class: "month-card" + (isCurrent ? " is-current" : "") },
        h("div", { class: "month-title" }, D.monthLabel(m.month),
          over ? h("span", { class: "badge is-coral" }, "目標に到達") : isCurrent ? h("span", { class: "badge" }, "当月") : null),
        h("div", { class: "progress-figure" },
          h("strong", {}, num(m.winRedeemed)), h("span", {}, "/ " + num(target) + " 名（当たり受け取り・引換日時の月）")),
        h("div", { class: "progress" + (over ? " is-over" : ""), role: "img", "aria-label": "目標 " + target + " 名に対して " + m.winRedeemed + " 名" },
          h("div", { class: "progress-bar", style: "width:" + Math.min(100, (m.winRedeemed / target) * 100) + "%" })),
        h("dl", { class: "stat-list" },
          h("dt", {}, "この月に抽選した当たり"), h("dd", {}, num(m.win) + " 人"),
          h("dt", {}, "うち未受け取り"), h("dd", {}, num(m.winUnredeemed) + " 人"),
          h("dt", {}, "当たりの受け取り率（この月の抽選分）"), h("dd", {}, pct(m.win - m.winUnredeemed, m.win))));
    });
    document.getElementById("month-list").replaceChildren(...cards);
  }

  function render(res) {
    data = res;
    const weeks = res.period.weeks;
    if (!weeks.some((w) => w.key === weekKey)) weekKey = weeks.length ? weeks[weeks.length - 1].key : "";
    const days = res.lottery.daily.map((d) => d.date);
    if (!days.includes(dayKey)) {
      const today = (res.generatedAt || "").slice(0, 10);
      dayKey = days.includes(today) ? today : today > days[days.length - 1] ? days[days.length - 1] : days[0] || "";
    }
    renderTable();
    renderMonthly();
  }

  D.start(render);
})();
