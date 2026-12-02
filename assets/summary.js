/** Summary：KPI タイルと累計ファネル（docs/design.md 5.3） */
(() => {
  "use strict";
  const D = window.Dashboard;
  const { h, num, pct } = D;

  function render(res) {
    const f = res.funnel;
    // 段の定義。byClass があれば 新規／既存／未同期 の積み上げにする。
    // base がある段は、移行率を前段ではなく base に対する割合で出す。
    const stages = [
      { id: "access", label: "アクセス", note: "GA first_visit", unit: "件", value: f.access, css: "c-neutral" },
      { id: "signup", label: "アカウント作成", note: "nmao-2026 から登録", unit: "人", value: f.signup, css: "c-new" },
      { id: "stamp", label: "スタンプ獲得", unit: "人", byClass: f.stamp },
      { id: "survey", label: "アンケート", note: "回答数", unit: "人", byClass: f.survey },
      { id: "draw", label: "抽選", unit: "人", byClass: f.draw },
      { id: "win", label: "当選（当たり）", unit: "人", byClass: f.win },
      { id: "winRedeemed", label: "当たり受け取り", unit: "人", byClass: f.winRedeemed },
      // はずれ受け取り：GAS が古く funnel.lose / loseRedeemed が届かないときは「—」で出す
      {
        id: "loseRedeemed", label: "はずれ受け取り", unit: "人",
        byClass: f.lose && f.loseRedeemed ? f.loseRedeemed : null,
        missing: !(f.lose && f.loseRedeemed),
        base: { label: "はずれ", value: f.lose ? D.sumClass(f.lose) : null },
      },
    ];
    stages.forEach((s) => { if (s.byClass) s.value = D.sumClass(s.byClass); });

    const p = res.period;
    document.getElementById("period").textContent = p.start.replace(/-/g, "/") + " 〜 " + p.end.replace(/-/g, "/");

    // KPI タイル（当選の段はファネルにだけ出す）
    const tiles = stages.filter((s) => s.id !== "win").map((s) =>
      h("article", { class: "metric" + (s.id === "signup" ? " is-green" : s.id === "winRedeemed" ? " is-coral" : "") },
        h("span", { class: "metric-label" }, s.label),
        h("strong", { class: "metric-value" }, s.missing ? "—" : num(s.value)),
        h("span", { class: "metric-unit" }, s.unit),
        s.byClass ? h("span", { class: "metric-sub" }, D.classText(s.byClass)) : null));
    document.getElementById("kpis").replaceChildren(...tiles);

    // 累計ファネル
    const max = Math.max(1, ...stages.map((s) => (s.missing ? 0 : s.value) || 0));
    const rows = stages.map((s, i) => {
      const prev = i > 0 ? stages[i - 1] : null;
      const bar = s.byClass
        ? D.classBar(s.byClass, max)
        : h("div", { class: "bar-track" }, s.value && !s.missing
          ? h("span", { class: "bar-seg " + s.css, style: "width:" + (s.value / max) * 100 + "%" }) : null);
      let rate = " ";
      if (s.missing) rate = "—";
      else if (s.base) rate = s.base.label + " " + num(s.base.value) + "人のうち " + pct(s.value, s.base.value);
      else if (prev) rate = "前段から " + pct(s.value, prev.value);
      return h("div", { class: "funnel-row" },
        h("div", { class: "funnel-label" }, s.label, s.note ? h("small", {}, s.note) : null),
        bar,
        h("div", { class: "funnel-value" },
          h("strong", {}, s.missing ? "—" : num(s.value)), h("span", { class: "unit" }, s.unit),
          h("span", { class: "funnel-rate" }, rate)),
        s.byClass ? h("div", { class: "funnel-breakdown" }, D.classText(s.byClass)) : null);
    });
    document.getElementById("funnel").replaceChildren(...rows);
    document.getElementById("funnel-legend").replaceChildren(D.classLegend());
  }

  D.start(render);
})();
