/**
 * 共通：ログイン（パスワードの保持）、API 呼び出し、マストヘッドの表示、描画用の小道具。
 * 各ページは window.Dashboard.start(render) を呼ぶ。render(res) には API の応答（集計済み JSON）が渡る。
 */
(() => {
  "use strict";

  const PW_KEY = "nmao_dashboard_pw";   // localStorage：閲覧パスワード
  const MSG_KEY = "nmao_dashboard_msg"; // sessionStorage：ログイン画面に出すメッセージ
  const PAGES = ["index.html", "monitor.html", "simulator.html", "survey.html"];
  const config = window.DASHBOARD_CONFIG || {};

  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} },
    del: (k) => { try { localStorage.removeItem(k); } catch (_) {} },
  };
  const flash = {
    set: (v) => { try { sessionStorage.setItem(MSG_KEY, v); } catch (_) {} },
    take: () => {
      try {
        const v = sessionStorage.getItem(MSG_KEY);
        sessionStorage.removeItem(MSG_KEY);
        return v || "";
      } catch (_) { return ""; }
    },
  };

  // ---- API ----

  /** GAS に POST する。text/plain で送り、プリフライトを起こさない。 */
  function callApi(password) {
    if (!config.apiUrl) return Promise.reject(new Error("config.js の apiUrl が設定されていません"));
    return fetch(config.apiUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ password }),
      cache: "no-store",
      redirect: "follow",
    }).then((r) => {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    });
  }

  // ---- ページ移動 ----

  function currentPage() {
    const name = location.pathname.split("/").pop() || "index.html";
    return PAGES.includes(name) ? name : "index.html";
  }

  /** ?next= の値。ダッシュボードのページ名だけを受け付ける。 */
  function nextPage() {
    const next = new URLSearchParams(location.search).get("next") || "";
    return PAGES.includes(next) ? next : "index.html";
  }

  /** パスワードを消してログイン画面へ。message があればログイン画面に表示する。 */
  function goLogin(message) {
    store.del(PW_KEY);
    if (message) flash.set(message);
    location.replace("login.html?next=" + encodeURIComponent(currentPage()));
  }

  // ---- マストヘッド・読み込み表示 ----

  const SOURCE_LABELS = [
    ["ga", "GA"],
    ["mart_user", "mart_user"],
    ["mart_stamp", "mart_stamp"],
    ["lottery", "抽選DB"],
    ["survey", "アンケート"],
  ];

  function setState(state, message) {
    const status = document.getElementById("data-status");
    const text = document.getElementById("status-text");
    const box = document.getElementById("load-message");
    const reload = document.getElementById("btn-reload");
    if (status) {
      status.classList.toggle("is-ready", state === "ready");
      status.classList.toggle("is-error", state === "error");
    }
    if (text) text.textContent = state === "loading" ? "読み込み中…" : state === "error" ? "取得失敗" : "データ更新";
    setMobileStatus(state);
    if (reload) reload.disabled = state === "loading";
    if (state === "ready") document.body.classList.remove("is-pending");
    if (box) {
      box.hidden = state === "ready";
      box.classList.toggle("is-loading", state === "loading");
      box.textContent = state === "loading" ? "データを読み込んでいます…" : message || "";
    }
  }

  let mobileTime = ""; // スマートフォン幅の1行表示に出す時刻（抽選DB の読込時刻）

  /** スマートフォン幅のマストヘッド：「更新 12/1 16:03」の部分を、読み込み中・取得失敗のときは置き換える。 */
  function setMobileStatus(state) {
    const box = document.getElementById("status-mobile");
    const text = document.getElementById("status-mobile-text");
    if (!box || !text) return;
    box.classList.toggle("is-ready", state === "ready");
    box.classList.toggle("is-error", state === "error");
    if (state === "ready") text.replaceChildren("更新 ", h("time", {}, mobileTime || "—"));
    else text.textContent = state === "loading" ? "読み込み中…" : "取得失敗";
  }

  function showSources(res) {
    const list = document.getElementById("source-list");
    if (!list) return;
    const sources = res.sources || {};
    const items = () => SOURCE_LABELS.map(([key, label]) =>
      h("span", { class: "source-item" }, label + " ", h("time", {}, shortTime(sources[key]))));
    list.replaceChildren(...items());
    const mobileList = document.getElementById("source-list-mobile");
    if (mobileList) mobileList.replaceChildren(...items());
    mobileTime = shortTime(sources.lottery);
    const footer = document.getElementById("generated-at");
    if (footer) footer.textContent = res.generatedAt || "—";
  }

  /** 各ページの入口。保存済みのパスワードで API を呼び、render に応答を渡す。 */
  function start(render) {
    const reload = document.getElementById("btn-reload");
    const logout = document.getElementById("btn-logout");
    const run = () => {
      const pw = store.get(PW_KEY);
      if (!pw) { goLogin(); return; }
      setState("loading");
      callApi(pw).then((res) => {
        if (!res || !res.ok) {
          if (res && (res.error === "AUTH" || res.error === "LOCKED")) { goLogin(res.message); return; }
          throw new Error((res && res.message) || "不明なエラー");
        }
        showSources(res);
        render(res);
        setState("ready");
      }).catch((err) => {
        setState("error", "データの読み込みに失敗しました。" + ((err && err.message) || err));
      });
    };
    if (reload) reload.addEventListener("click", run);
    if (logout) logout.addEventListener("click", () => goLogin());
    run();
  }

  // ---- 描画用の小道具 ----

  const numberFormat = new Intl.NumberFormat("ja-JP");
  const num = (v) => (typeof v === "number" && isFinite(v) ? numberFormat.format(v) : "—");

  /** 割合（a ÷ b）を「12.3%」の形にする。b が 0 のときは「—」。 */
  function pct(a, b) {
    if (!b) return "—";
    return (Math.round((a / b) * 1000) / 10).toFixed(1) + "%";
  }

  /** 要素を作る。文字列は textContent として入れる（HTML としては解釈しない）。 */
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (v === null || v === undefined || v === false) return;
      if (k === "class") el.className = v;
      else if (k === "style") el.style.cssText = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    });
    children.flat().forEach((c) => {
      if (c === null || c === undefined || c === false) return;
      el.append(c instanceof Node ? c : String(c));
    });
    return el;
  }

  /** "2026-12-01" → "12/1" */
  function md(ymd) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd || "");
    return m ? Number(m[2]) + "/" + Number(m[3]) : ymd || "";
  }

  /** "2026-12-01 15:00[:00]" → "12/1 15:00" */
  function shortTime(value) {
    const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})/.exec(value || "");
    return m ? Number(m[2]) + "/" + Number(m[3]) + " " + m[4].padStart(2, "0") + ":" + m[5] : value || "—";
  }

  /** "2026-12" → "2026年12月" */
  function monthLabel(ym) {
    const m = /^(\d{4})-(\d{2})/.exec(ym || "");
    return m ? m[1] + "年" + Number(m[2]) + "月" : ym || "";
  }

  // ユーザー区分（表示順・色）
  const CLASSES = [
    { key: "new", label: "新規", css: "c-new" },
    { key: "existing", label: "既存", css: "c-existing" },
    { key: "unsynced", label: "未同期", css: "c-unsynced" },
  ];
  const sumClass = (o) => CLASSES.reduce((s, c) => s + ((o && o[c.key]) || 0), 0);

  function classLegend() {
    return h("div", { class: "legend" }, CLASSES.map((c) =>
      h("span", { class: "legend-item" }, h("span", { class: "swatch " + c.css }), c.label)));
  }

  /** 区分の内訳を積み上げた横棒。max に対する長さで描く。 */
  function classBar(counts, max, thin) {
    return h("div", { class: "bar-track" + (thin ? " is-thin" : "") }, CLASSES.map((c) => {
      const v = (counts && counts[c.key]) || 0;
      return v ? h("span", { class: "bar-seg " + c.css, style: "width:" + (v / Math.max(max, 1)) * 100 + "%", title: c.label + " " + num(v) }) : null;
    }));
  }

  const classText = (counts) => CLASSES.map((c) => c.label + " " + num((counts && counts[c.key]) || 0)).join(" / ");

  /** 押すと選択が切り替わるボタンの列。items = [{ value, label }] */
  function segmented(items, current, onSelect, extraClass) {
    return h("div", { class: "seg" + (extraClass ? " " + extraClass : ""), role: "group" }, items.map((it) =>
      h("button", {
        type: "button",
        class: "btn",
        "aria-pressed": String(it.value === current),
        onclick: () => onSelect(it.value),
      }, it.label)));
  }

  window.Dashboard = {
    PW_KEY, config, store, flash, callApi, nextPage, goLogin, start,
    num, pct, h, md, shortTime, monthLabel,
    CLASSES, sumClass, classLegend, classBar, classText, segmented,
  };

  const isLoginPage = (location.pathname.split("/").pop() || "") === "login.html";

  // 画面のバージョン（config.js の version）を表示する。値がなければ何も出さない。
  // PC 幅はサイドバーの一番下、スマートフォン幅はロゴの行の右端、ログイン画面は画面の下部（位置は CSS で決める）。
  (() => {
    const version = config.version;
    const parent = document.querySelector(isLoginPage ? ".login-page" : ".sidebar");
    if (!version || !parent) return;
    parent.append(h("span", { class: "app-version", title: "画面のバージョン" }, String(version)));
  })();

  // 未ログインでダッシュボードのページを開いたら、すぐログイン画面へ移る
  if (!isLoginPage && !store.get(PW_KEY)) goLogin();
})();
