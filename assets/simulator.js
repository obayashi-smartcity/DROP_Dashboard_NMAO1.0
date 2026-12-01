/**
 * シミュレーション：月の当たり受け取り見込み（docs/design.md 5.6）
 * 計算はブラウザ内だけで行う。抽選システム（Tiers シート）は変更しない。
 *
 *   当たり受け取りの見込み ＝ 当月の受け取り実績（引換日時の月）
 *                           ＋ Σ倍率（1日あたり抽選数 × 残り日数 × 当選確率）× 当たりの受け取り率
 *   当たり数の見込み       ＝ 当月に抽選した当たりの実績（抽選日時の月）
 *                           ＋ Σ倍率（1日あたり抽選数 × 残り日数 × 当選確率）   … 受け取り率は掛けない
 *
 * 現時点では入力フォームを出さず、API の初期値で当月分を計算する。
 * 計算の関数（forecast / solveFactor）は入力値を引数で受け取る形にしてあるので、
 * 後でフォームを戻すときは makeInputs() の結果を書き換えて renderResult() に渡せばよい。
 */
(() => {
  "use strict";
  const D = window.Dashboard;
  const { h, num } = D;
  const MIN_WINS_FOR_RATE = 5; // 当たりがこの件数未満のうちは、受け取り率を 100% とする

  const round1 = (v) => Math.round(v * 10) / 10;
  const round2 = (v) => Math.round(v * 100) / 100;
  const dayNum = (ymd) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10))) / 86400000;

  // ---- 入力値（API の応答から作る） ----

  /**
   * 対象月の情報：計算に使う日数（抽選期間の内側だけ）と、その月の実績。
   *   actual     … 当たりの受け取り実績（引換日時の月）
   *   actualWins … 当たりの実績（抽選日時の月。受け取りの有無を問わない）
   * which = "current"（当月の残り）または "next"（翌月1か月）。
   */
  function monthInfo(data, which) {
    const gen = data.generatedAt || "";
    const y = Number(gen.slice(0, 4));
    const m = Number(gen.slice(5, 7));
    const d = Number(gen.slice(8, 10));
    const minutes = Number(gen.slice(11, 13)) * 60 + Number(gen.slice(14, 16));
    const pStart = dayNum(data.period.start);
    const pEnd = dayNum(data.period.end) + 1; // 終了日の翌日 0:00
    let from, to, ym;
    if (which === "next") {
      const first = new Date(Date.UTC(y, m, 1));
      ym = first.toISOString().slice(0, 7);
      from = first.getTime() / 86400000;
      to = Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1) / 86400000;
    } else {
      ym = gen.slice(0, 7);
      from = Date.UTC(y, m - 1, d) / 86400000 + (minutes || 0) / 1440; // 現在
      to = Date.UTC(y, m, 1) / 86400000;                              // 翌月1日 0:00
    }
    const days = Math.max(0, Math.min(to, pEnd) - Math.max(from, pStart));
    const row = data.lottery.monthly.find((x) => x.month === ym);
    const isNext = which === "next";
    return {
      ym, days: round1(days),
      actual: isNext ? 0 : (row ? row.winRedeemed : 0),
      actualWins: isNext ? 0 : (row ? row.win : 0),
    };
  }

  /** 計算の入力値。初期値は実績（pace・受け取り率）と Tiers の設定値、目標は config.monthlyTarget。 */
  function makeInputs(data) {
    const pace = data.lottery.pace || {};
    const wins = data.lottery.monthly.reduce((s, x) => s + x.win, 0);
    const unredeemed = data.lottery.monthly.reduce((s, x) => s + x.winUnredeemed, 0);
    const first = data.tiers.length ? pace[data.tiers[0].tierId] : null;
    return {
      tiers: data.tiers.map((t) => ({
        id: t.tierId,
        name: t.name,
        draws: (pace[t.tierId] && pace[t.tierId].drawsPerDay) || 0, // 1日あたり抽選数
        rate: Number(t.rate) || 0,                                  // 当選確率（%）
      })),
      redeemRate: wins >= MIN_WINS_FOR_RATE ? round1(((wins - unredeemed) / wins) * 100) : 100, // 当たりの受け取り率（%）
      month: "current",
      target: Number(D.config.monthlyTarget) || 24,
      // 表示用（計算には使わない）
      basisDays: first ? first.basisDays : null,
      wins, unredeemed,
    };
  }

  // ---- 計算（入力値は引数で受け取る） ----

  /**
   * 全倍率の当選確率に係数 k を掛けたとき（各倍率は上限 100%）の見込み。
   *   total     … 当たり受け取りの見込み（受け取り実績＋これからの当たり×受け取り率）
   *   winsTotal … 当たり数の見込み（当たりの実績＋これからの当たり。受け取り率は掛けない）
   */
  function forecast(tiers, info, k, redeemRate) {
    const perTier = tiers.map((t) => {
      const rate = Math.min(100, t.rate * k);
      const draws = t.draws * info.days;
      const wins = draws * rate / 100;
      return { id: t.id, baseRate: t.rate, rate, draws, wins, redeemed: wins * redeemRate / 100 };
    });
    return {
      perTier,
      total: info.actual + perTier.reduce((s, x) => s + x.redeemed, 0),
      winsTotal: info.actualWins + perTier.reduce((s, x) => s + x.wins, 0),
    };
  }

  /**
   * 当たり受け取りの見込み（total）が target になる係数 k を二分探索で求める。
   * 戻り値：{ ok: true, k, result } または { ok: false, reason, max }
   *   reason = "actual"（実績がすでに目標以上）/ "zero"（見込みが 0 で逆算できない）/ "max"（全倍率 100% でも届かない）
   */
  function solveFactor(tiers, info, redeemRate, target) {
    if (info.actual >= target) return { ok: false, reason: "actual" };
    const positive = tiers.filter((t) => t.rate > 0 && t.draws > 0);
    if (!positive.length || info.days <= 0 || redeemRate <= 0) return { ok: false, reason: "zero" };
    const kMax = 100 / Math.min(...positive.map((t) => t.rate)); // すべての倍率が上限 100% に達する係数
    const max = forecast(tiers, info, kMax, redeemRate).total;
    if (max < target) return { ok: false, reason: "max", max };
    let lo = 0;
    let hi = kMax;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (forecast(tiers, info, mid, redeemRate).total < target) lo = mid; else hi = mid;
    }
    return { ok: true, k: hi, result: forecast(tiers, info, hi, redeemRate) };
  }

  // ---- 表示 ----

  const people = (v) => num(round1(v));

  function renderForecast(inputs, info) {
    const label = D.monthLabel(info.ym);
    const target = inputs.target;
    const fc = forecast(inputs.tiers, info, 1, inputs.redeemRate);
    const diff = fc.total - target;
    const compare = Math.abs(diff) < 0.05 ? "目標 " + num(target) + " 名とほぼ同じ"
      : diff > 0 ? "目標 " + num(target) + " 名を約 " + people(diff) + " 名上回る" : "目標 " + num(target) + " 名を約 " + people(-diff) + " 名下回る";

    const premise = "前提：1日あたり抽選数は"
      + (inputs.basisDays === 7 ? "直近7日の平均" : "開始日から " + (inputs.basisDays || "—") + " 日の平均")
      + "／当選確率は Tiers の設定値／受け取り率 " + round1(inputs.redeemRate) + "%"
      + (inputs.wins >= MIN_WINS_FOR_RATE
        ? "（実績：当たり " + num(inputs.wins) + " 人のうち受け取り " + num(inputs.wins - inputs.unredeemed) + " 人）"
        : "（当たりが " + MIN_WINS_FOR_RATE + " 人未満のため 100% とする）")
      + "／残り " + info.days + " 日";

    const breakdown = h("div", { class: "table-scroll" }, h("table", { class: "data-table" },
      h("thead", {}, h("tr", {}, h("th", {}, "倍率"), h("th", {}, "1日あたり抽選数"), h("th", {}, "当選確率"),
        h("th", {}, "抽選の見込み"), h("th", {}, "当たりの見込み"), h("th", {}, "当たり受け取りの見込み"))),
      h("tbody", {},
        fc.perTier.map((x, i) => h("tr", {}, h("th", { scope: "row" }, x.id), h("td", {}, num(inputs.tiers[i].draws)), h("td", {}, round1(x.rate) + "%"),
          h("td", {}, people(x.draws)), h("td", {}, people(x.wins)), h("td", {}, people(x.redeemed)))),
        h("tr", {}, h("th", { scope: "row" }, "これからの見込み 計"), h("td", {}, ""), h("td", {}, ""),
          h("td", { class: "col-total" }, people(fc.perTier.reduce((s, x) => s + x.draws, 0))),
          h("td", { class: "col-total" }, people(fc.perTier.reduce((s, x) => s + x.wins, 0))),
          h("td", { class: "col-total" }, people(fc.total - info.actual))),
        h("tr", {}, h("th", { scope: "row" }, "当たり実績（当月の抽選分）", h("small", {}, "受け取り実績は引換日時が当月の分")), h("td", {}, ""), h("td", {}, ""), h("td", {}, ""),
          h("td", { class: "col-total" }, num(info.actualWins)),
          h("td", { class: "col-total" }, num(info.actual))),
        h("tr", {}, h("th", { scope: "row" }, "当たり数の見込み 計", h("small", {}, "右は当たり受け取りの見込み 計")), h("td", {}, ""), h("td", {}, ""), h("td", {}, ""),
          h("td", { class: "col-total" }, people(fc.winsTotal)),
          h("td", { class: "col-total" }, people(fc.total))))));

    document.getElementById("sim-forecast").replaceChildren(
      h("div", { class: "result" + (diff > 0.05 ? " is-over" : "") },
        h("p", { class: "result-lead" }, "このままだと " + label + " は"),
        h("div", { class: "result-pair" },
          h("div", { class: "result-item", id: "sim-redeem-forecast" },
            h("p", { class: "result-label" }, "当たり受け取りの見込み"),
            h("p", { class: "result-main" }, "約 ", h("strong", {}, people(fc.total)), " 名"),
            h("p", { class: "result-sub" }, compare)),
          h("div", { class: "result-item", id: "sim-win-forecast" },
            h("p", { class: "result-label" }, "当たり数の見込み"),
            h("p", { class: "result-main" }, "約 ", h("strong", {}, people(fc.winsTotal)), " 名"),
            h("p", { class: "result-sub" }, "受け取りの有無を問わない（当たり実績 " + num(info.actualWins) + " 名 ＋ これから 約 " + people(fc.winsTotal - info.actualWins) + " 名）"))),
        h("p", { class: "result-premise", id: "sim-premise" }, premise)),
      breakdown,
      h("p", { class: "note" }, "すでに当たって未受け取りの人（現在 " + num(inputs.unredeemed) + " 人）が今後受け取る分は、見込みに含めていません。"));
  }

  function renderReverse(inputs, info) {
    const label = D.monthLabel(info.ym);
    const target = inputs.target;
    const fail = (text) => h("div", { class: "result is-over" }, h("p", { class: "result-main" }, text));
    const solved = solveFactor(inputs.tiers, info, inputs.redeemRate, target);
    let node;
    if (!solved.ok && solved.reason === "actual") {
      node = fail(label + " の受け取り実績（" + num(info.actual) + " 名）が、すでに目標 " + num(target) + " 名以上です。当選確率を下げても目標には収まりません。");
    } else if (!solved.ok && solved.reason === "zero") {
      node = fail("見込みが 0 のため逆算できません（1日あたり抽選数・当選確率・受け取り率・残り日数のいずれかが 0 です）。");
    } else if (!solved.ok) {
      node = fail("全倍率の当選確率を 100% にしても、見込みは約 " + people(solved.max) + " 名で、目標 " + num(target) + " 名に届きません。");
    } else {
      const fc = solved.result;
      const capped = fc.perTier.some((x) => x.baseRate * solved.k > 100);
      node = h("div", {},
        h("div", { class: "result" },
          h("p", { class: "result-main" }, "当選確率を ", h("strong", {}, round2(solved.k).toFixed(2)), " 倍にすると、" + label + " の当たり受け取りは 約 " + people(fc.total) + " 名"),
          h("p", { class: "result-sub", id: "sim-reverse-wins" }, "このときの当たり数の見込み：約 " + people(fc.winsTotal) + " 名（受け取りの有無を問わない）"),
          h("p", { class: "result-sub" }, fc.perTier.map((x) => x.id + " " + round1(x.rate) + "%").join(" / ")
            + (capped ? "（上限 100% に達した倍率があります）" : ""))),
        h("div", { class: "table-scroll" }, h("table", { class: "data-table" },
          h("thead", {}, h("tr", {}, h("th", {}, "倍率"), h("th", {}, "今の当選確率"), h("th", {}, "係数を掛けた当選確率"),
            h("th", {}, "当たりの見込み"), h("th", {}, "当たり受け取りの見込み"))),
          h("tbody", {},
            fc.perTier.map((x) => h("tr", {}, h("th", { scope: "row" }, x.id),
              h("td", {}, round1(x.baseRate) + "%"), h("td", { class: "col-total" }, round1(x.rate) + "%"),
              h("td", {}, people(x.wins)), h("td", {}, people(x.redeemed)))),
            h("tr", {}, h("th", { scope: "row" }, "実績（" + label + "）"), h("td", {}, ""), h("td", {}, ""),
              h("td", {}, num(info.actualWins)), h("td", {}, num(info.actual))),
            h("tr", {}, h("th", { scope: "row" }, "見込み 計"), h("td", {}, ""), h("td", {}, ""),
              h("td", { class: "col-total" }, people(fc.winsTotal)), h("td", { class: "col-total" }, people(fc.total)))))));
    }
    document.getElementById("sim-reverse").replaceChildren(node);
  }

  /** 入力値（inputs）から結果を描く。 */
  function renderResult(data, inputs) {
    const info = monthInfo(data, inputs.month);
    renderForecast(inputs, info);
    renderReverse(inputs, info);
  }

  D.start((res) => renderResult(res, makeInputs(res)));
})();
