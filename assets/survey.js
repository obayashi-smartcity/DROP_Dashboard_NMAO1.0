/** アンケート：回答数と設問ごとの集計（docs/design.md 5.7）。自由記述（*_other）は API から届かない。 */
(() => {
  "use strict";
  const D = window.Dashboard;
  const { h, num } = D;

  // 設問 ID の表示名。ここにない ID は ID のまま表示する。
  const QUESTION_LABELS = {
    q1_visit_freq: "来訪頻度",
    q2_exhibit_seen: "展覧会の鑑賞経験",
    q3_town_impression: "まちの印象",
    q4_museum_impression: "美術館の印象",
    q5_found_out: "知ったきっかけ",
    q6_visit_purpose: "来訪目的",
    q7_life_values: "暮らしで大切にしたいこと",
  };

  // 横棒の色：その設問の中で最大の値を基準に、少ない値は青、多い値は緑（数値ラベルも必ず併記する）
  const COLOR_LOW = [0x3b, 0x6e, 0xa8];  // #3b6ea8
  const COLOR_HIGH = [0x16, 0x74, 0x57]; // --green #167457

  /** count の大きさに応じた棒の色。値が全部同じ設問（allSame）は緑。 */
  function barColor(count, max, allSame) {
    const t = allSame || !max ? 1 : Math.min(1, Math.max(0, count / max));
    return "rgb(" + COLOR_LOW.map((low, i) => Math.round(low + (COLOR_HIGH[i] - low) * t)).join(",") + ")";
  }

  let data = null;
  let tier = "all"; // all または tierId

  function renderSummary() {
    const s = data.survey;
    const byClass = data.funnel.survey;
    const tiles = [h("article", { class: "metric is-green" },
      h("span", { class: "metric-label" }, "回答数（累計）"),
      h("strong", { class: "metric-value" }, num(s.total)),
      h("span", { class: "metric-unit" }, "件"))]
      .concat(D.CLASSES.map((c) => h("article", { class: "metric" },
        h("span", { class: "metric-label" }, c.label),
        h("strong", { class: "metric-value" }, num(byClass[c.key] || 0)),
        h("span", { class: "metric-unit" }, "件"))));
    document.getElementById("kpis").replaceChildren(...tiles);

    const weeks = data.period.weeks;
    const max = Math.max(1, ...s.weekly.map((w) => w.total));
    const rows = s.weekly.map((w) => {
      const info = weeks.find((x) => x.key === w.week);
      return h("div", { class: "week-row" },
        h("div", { class: "week-row-label" }, w.week, info ? h("small", {}, D.md(info.start) + "〜" + D.md(info.end)) : null),
        D.classBar(w, max, true),
        h("div", { class: "week-row-value" }, h("strong", {}, num(w.total)), D.classText(w)));
    });
    document.getElementById("weekly").replaceChildren(
      ...(rows.length ? rows : [h("p", { class: "empty-state" }, "回答はまだありません")]));
    document.getElementById("weekly-legend").replaceChildren(D.classLegend());
  }

  /** 倍率の切り替えに出す tierId（tiers の順。回答にだけある tierId は後ろに足す）。 */
  function tierOptions() {
    const ids = data.tiers.map((t) => t.tierId);
    data.survey.questions.forEach((q) => Object.keys(q.byTier || {}).forEach((id) => { if (!ids.includes(id)) ids.push(id); }));
    return [{ value: "all", label: "全体" }].concat(ids.map((id) => ({ value: id, label: id === "unknown" ? "倍率不明" : id })));
  }

  function renderQuestions() {
    document.getElementById("tier-controls").replaceChildren(
      D.segmented(tierOptions(), tier, (v) => { tier = v; renderQuestions(); }));
    const questions = data.survey.questions;
    if (!questions.length) {
      document.getElementById("questions").replaceChildren(h("p", { class: "empty-state" }, "設問の列が見つかりません"));
      return;
    }
    const cards = questions.map((q) => {
      const counts = tier === "all" ? q.counts : (q.byTier && q.byTier[tier]) || {};
      // 選択肢は全体の集計にあるものをすべて出し、いま見ている倍率での回答数が多い順に並べる
      const options = Object.keys(q.counts).map((name) => ({ name, count: counts[name] || 0 }))
        .sort((a, b) => b.count - a.count || q.counts[b.name] - q.counts[a.name]);
      const max = Math.max(1, ...options.map((o) => o.count));
      const positive = options.filter((o) => o.count > 0);
      const allSame = positive.every((o) => o.count === positive[0].count);
      return h("article", { class: "question" },
        h("div", { class: "question-title" }, QUESTION_LABELS[q.id] || q.id,
          QUESTION_LABELS[q.id] ? h("small", {}, q.id) : null,
          q.multi ? h("span", { class: "badge" }, "複数選択") : null),
        options.length ? h("div", { class: "bar-list" }, options.map((o) => h("div", { class: "bar-row" },
          h("span", { class: "bar-row-label" }, o.name),
          h("div", { class: "bar-track is-thin" }, o.count ? h("span", { class: "bar-seg", style: "width:" + (o.count / max) * 100 + "%;background:" + barColor(o.count, max, allSame) }) : null),
          h("span", { class: "bar-row-value" }, num(o.count)))))
          : h("p", { class: "empty-state" }, "回答はまだありません"));
    });
    document.getElementById("questions").replaceChildren(...cards);
  }

  function render(res) {
    data = res;
    if (tier !== "all" && !tierOptions().some((o) => o.value === tier)) tier = "all";
    renderSummary();
    renderQuestions();
  }

  D.start(render);
})();
