/**
 * DROP_Dashboard_NMAO1.0 ダッシュボード用の集計 API（Google Apps Script・Webアプリ）
 *
 * - 画面（GitHub Pages）から POST {password} を受け取り、集計済みの JSON を返す。
 * - 仕様は docs/design.md（2・3・4・5・7章）。
 * - ID・パスワードはコードに書かない。スクリプトプロパティから読む。
 *     PASSWORD / LOTTERY_SHEET_ID / SURVEY_SHEET_ID / CSV_FOLDER_ID
 * - 返すのは集計値だけ。userId・deviceId・アカウント名などの個人単位の行は返さない。
 * - このスクリプトはシートに書き込まない。シートは Sheets API の読み取り（Values.get / batchGet）だけで読む。
 *   権限は読み取り専用（spreadsheets.readonly / drive.readonly）。
 */

// ---- 設定 ----------------------------------------------------------------

const TZ = 'Asia/Tokyo';
const EVENT_ID = 'nmao-2026';
const PERIOD_START = '2026-11-30'; // OPEN_AT（月曜。この週を W1 とする）
const PERIOD_END = '2027-02-28';   // CLOSE_AT
const DAILY_START = '2026-12-01';  // 倍率別の表を日別で出す範囲
const DAILY_END = '2026-12-06';

const MAX_FAILS = 20;     // パスワードの失敗がこの回数に達したらロック
const LOCK_SECONDS = 600; // ロックの長さ（秒）

const CSV_CACHE_SECONDS = 21600; // CSV の集計結果（CacheService の上限＝6時間）
const LIVE_CACHE_SECONDS = 60;   // 抽選DB・アンケート、CSV のファイル一覧

// CacheService は 1キー 100KB まで。日本語は1文字3バイトになるので、3万文字ごとに分割して保存する。
const CACHE_CHUNK_CHARS = 30000;
const CACHE_MAX_CHUNKS = 40; // これを超える大きさは保存しない（毎回計算する）

const CSV_FILES = {
  mart_user: 'mart_user.csv',
  mart_stamp: 'mart_stamp.csv',
  ga: 'src_ga_nmao_first_visit_daily.csv'
};

const RESULT_WIN = '当たり';
const RESULT_LOSE = 'はずれ';
const STATUS_REDEEMED = '引換済み';
const UNKNOWN_TIER = 'unknown'; // Tiers にない／空の tierId をまとめる列

// ---- 入口 ----------------------------------------------------------------

function doPost(e) {
  let body = {};
  try { body = JSON.parse(e.postData.contents); } catch (_) {}
  return ContentService.createTextOutput(JSON.stringify(getData(body.password)))
    .setMimeType(ContentService.MimeType.JSON);
}

function getData(password) {
  try {
    return checkPassword_(password) || Object.assign({ ok: true }, buildResponse_(true));
  } catch (err) {
    return { ok: false, error: 'SERVER', message: String((err && err.message) || err) };
  }
}

/** パスワードを確認する。正しければ null、そうでなければエラー応答を返す。 */
function checkPassword_(password) {
  const expected = PropertiesService.getScriptProperties().getProperty('PASSWORD');
  if (!expected) throw new Error('スクリプトプロパティ PASSWORD が未設定です');
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('auth_fails') || 0);
  if (fails >= MAX_FAILS) {
    return { ok: false, error: 'LOCKED', message: '試行回数が多すぎます。しばらくしてから再度お試しください' };
  }
  if (password && password === expected) return null;
  cache.put('auth_fails', String(fails + 1), LOCK_SECONDS);
  Utilities.sleep(800);
  return { ok: false, error: 'AUTH', message: 'パスワードが違います' };
}

// ---- 動作確認用（スクリプトエディタから実行） ----------------------------

/** パスワード確認なし・キャッシュなしで集計し、JSON を Logger に出す。 */
function testRead() {
  const started = Date.now();
  const diag = {};
  const res = buildResponse_(false, diag);
  Logger.log('集計にかかった時間: ' + (Date.now() - started) + ' ms');
  // 日時が読めなかった行（空を含む）の件数。応答には入れない
  Logger.log('日時が読めなかった行: Users の抽選日時 ' + diag.usersDrawAt + ' 件 / Winners の引換日時（引換済みの行のみ） '
    + diag.winnersRedeemAt + ' 件 / Responses の受信日時 ' + diag.responsesAt + ' 件');
  // Logger は長い文字列を途中で切るので、項目ごとに分けて出す
  Object.keys(res).forEach(function (key) {
    if (key === 'lottery' || key === 'survey') {
      Object.keys(res[key]).forEach(function (sub) {
        Logger.log(key + '.' + sub + ' = ' + JSON.stringify(res[key][sub], null, 1));
      });
    } else {
      Logger.log(key + ' = ' + JSON.stringify(res[key], null, 1));
    }
  });
  return res;
}

/** パスワード失敗のロックを解除する。 */
function resetAuthLock() {
  CacheService.getScriptCache().remove('auth_fails');
  Logger.log('ロックを解除しました');
}

/** ダッシュボードのキャッシュ（CSV 集計・応答・ファイル一覧）を消す。 */
function clearDashboardCache() {
  const cache = CacheService.getScriptCache();
  const index = readCacheIndex_();
  index.forEach(function (base) { removeChunked_(base); });
  cache.removeAll(['csv_meta', 'cache_index']);
  Logger.log('キャッシュを消しました（' + index.length + ' 件）');
}

// ---- 応答の組み立て ------------------------------------------------------

/**
 * 応答（ok 以外）を作る。
 * useCache = true のとき：CSV 集計は「ファイル ID＋更新日時」をキーに最大6時間、
 * 応答全体（抽選DB・アンケートを含む）は 60 秒キャッシュする。
 * diag（省略可）を渡すと、日時が読めなかった行の件数を入れる（testRead 用。応答には入れない）。
 */
function buildResponse_(useCache, diag) {
  const meta = getCsvMeta_(useCache);
  const sig = csvSignature_(meta);
  const respKey = 'resp_' + sig;
  if (useCache) {
    const hit = getChunked_(respKey);
    if (hit) return hit;
  }

  const csv = getCsvAggregate_(meta, sig, useCache);
  const cls = buildClassMap_(csv.users);
  const now = new Date();
  const lot = aggregateLottery_(cls, now);
  const sv = aggregateSurvey_(cls, lot.weeks);
  if (diag) {
    diag.usersDrawAt = lot.badDates.usersDrawAt;
    diag.winnersRedeemAt = lot.badDates.winnersRedeemAt;
    diag.responsesAt = sv.badDates;
  }

  const res = {
    generatedAt: Utilities.formatDate(now, TZ, 'yyyy-MM-dd HH:mm'),
    sources: {
      ga: csv.sources.ga,
      mart_user: csv.sources.mart_user,
      mart_stamp: csv.sources.mart_stamp,
      lottery: lot.readAt,
      survey: sv.readAt
    },
    period: { start: PERIOD_START, end: PERIOD_END, weeks: lot.weeks },
    funnel: {
      access: csv.access,
      signup: csv.signup,
      stamp: csv.stamp,
      survey: sv.byClass,
      draw: lot.funnel.draw,
      win: lot.funnel.win,
      winRedeemed: lot.funnel.winRedeemed,
      lose: lot.funnel.lose,
      loseRedeemed: lot.funnel.loseRedeemed
    },
    tiers: lot.tiers,
    lottery: {
      total: lot.total,
      weekly: lot.weekly,
      daily: lot.daily,
      monthly: lot.monthly,
      pace: lot.pace
    },
    survey: { total: sv.total, weekly: sv.weekly, questions: sv.questions }
  };
  if (useCache) putChunked_(respKey, res, LIVE_CACHE_SECONDS);
  return res;
}

// ---- CSV（Drive） --------------------------------------------------------

/** CSV_FOLDER_ID 直下から対象ファイルを探す。同名が複数あれば更新日時が最新のもの。 */
function getCsvMeta_(useCache) {
  const cache = CacheService.getScriptCache();
  if (useCache) {
    const hit = cache.get('csv_meta');
    if (hit) return JSON.parse(hit);
  }
  const folder = DriveApp.getFolderById(prop_('CSV_FOLDER_ID'));
  const meta = {};
  Object.keys(CSV_FILES).forEach(function (key) {
    const name = CSV_FILES[key];
    const it = folder.getFilesByName(name);
    let best = null;
    while (it.hasNext()) {
      const f = it.next();
      if (f.isTrashed()) continue;
      const updated = f.getLastUpdated().getTime();
      if (!best || updated > best.updated) best = { id: f.getId(), updated: updated };
    }
    if (!best) throw new Error('CSV フォルダーに ' + name + ' が見つかりません');
    meta[key] = best;
  });
  if (useCache) cache.put('csv_meta', JSON.stringify(meta), LIVE_CACHE_SECONDS);
  return meta;
}

/** 3つの CSV の「ファイル ID＋更新日時」から、キャッシュのキーに使う短い文字列を作る。 */
function csvSignature_(meta) {
  const src = Object.keys(CSV_FILES).map(function (key) {
    return meta[key].id + ':' + meta[key].updated;
  }).join('|');
  return Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, src).map(function (b) {
    return ((b + 256) % 256).toString(16).padStart(2, '0');
  }).join('');
}

function getCsvAggregate_(meta, sig, useCache) {
  const key = 'csv_' + sig;
  if (useCache) {
    const hit = getChunked_(key);
    if (hit) return hit;
  }
  const agg = aggregateCsv_(meta);
  if (useCache) putChunked_(key, agg, CSV_CACHE_SECONDS);
  return agg;
}

/**
 * CSV を集計する。
 * users（アカウント ID の区分リスト）は抽選・アンケートとの突合のために GAS 内でだけ使い、応答には含めない。
 */
function aggregateCsv_(meta) {
  // --- mart_user：ユーザー区分 ---
  const user = readCsv_(meta.mart_user.id);
  const uId = col_(user.header, 'account_id', CSV_FILES.mart_user);
  const uInflow = col_(user.header, 'inflow_event_id', CSV_FILES.mart_user);
  const uOp = col_(user.header, 'is_operation_member', CSV_FILES.mart_user);
  const cls = {}; // account_id → 'n'（新規）/ 'e'（既存）/ 'o'（運営）
  user.rows.forEach(function (r) {
    const id = str_(r[uId]);
    if (!id) return;
    if (isTrue_(r[uOp])) cls[id] = 'o';
    else if (cls[id] !== 'o') cls[id] = str_(r[uInflow]) === EVENT_ID ? 'n' : 'e';
  });
  const users = { n: [], e: [], o: [] };
  Object.keys(cls).forEach(function (id) { users[cls[id]].push(id); });

  // --- mart_stamp：nmao-2026 のスタンプを獲得した人（ユニーク） ---
  const stamp = readCsv_(meta.mart_stamp.id);
  const sId = col_(stamp.header, 'action_account_id', CSV_FILES.mart_stamp);
  const sCollab = col_(stamp.header, 'collab_event_name', CSV_FILES.mart_stamp);
  const sOp = col_(stamp.header, 'action_account_is_operation_member', CSV_FILES.mart_stamp);
  const seen = {};
  const stampCount = emptyClass_();
  stamp.rows.forEach(function (r) {
    if (str_(r[sCollab]) !== EVENT_ID) return;
    const id = str_(r[sId]);
    if (!id || seen[id]) return;
    if (isTrue_(r[sOp]) || cls[id] === 'o') return;
    seen[id] = true;
    stampCount[className_(cls[id])]++;
  });

  // --- GA：first_visit の件数（ヘッダーのみ・0行でもエラーにしない） ---
  const ga = readCsv_(meta.ga.id);
  let access = 0;
  let retrievedAt = '';
  if (ga.rows.length) {
    const gCount = col_(ga.header, 'event_count', CSV_FILES.ga);
    const gRetrieved = ga.header.indexOf('retrieved_at_jp');
    ga.rows.forEach(function (r) {
      access += Number(r[gCount]) || 0;
      if (gRetrieved >= 0 && str_(r[gRetrieved]) > retrievedAt) retrievedAt = str_(r[gRetrieved]);
    });
  }

  return {
    users: users,
    signup: users.n.length,
    stamp: stampCount,
    access: access,
    sources: {
      // GA は取得日時（retrieved_at_jp）。0行のときはファイルの更新日時
      ga: retrievedAt || fmtTime_(meta.ga.updated),
      mart_user: fmtTime_(meta.mart_user.updated),
      mart_stamp: fmtTime_(meta.mart_stamp.updated)
    }
  };
}

/** Drive の CSV を読む（BOM を除去）。{ header: [...], rows: [[...]] } を返す。 */
function readCsv_(fileId) {
  let text = DriveApp.getFileById(fileId).getBlob().getDataAsString('UTF-8');
  if (text.charCodeAt(0) === 0xFEFF) text = text.substring(1);
  if (!text.trim()) return { header: [], rows: [] };
  const data = Utilities.parseCsv(text).filter(function (r) {
    return !(r.length === 1 && r[0] === '');
  });
  if (!data.length) return { header: [], rows: [] };
  const header = data[0].map(function (h) { return str_(h); });
  return { header: header, rows: data.slice(1) };
}

function buildClassMap_(users) {
  const cls = {};
  ['n', 'e', 'o'].forEach(function (c) {
    users[c].forEach(function (id) { cls[id] = c; });
  });
  return cls;
}

// ---- 抽選DB --------------------------------------------------------------

function aggregateLottery_(cls, now) {
  // Tiers / Winners / Users を1回の batchGet でまとめて読む
  const sheets = readSheets_('LOTTERY_SHEET_ID', '抽選DB', ['Tiers', 'Winners', 'Users']);
  const readAt = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
  const badDates = { usersDrawAt: 0, winnersRedeemAt: 0 };

  // --- Tiers ---
  const tSheet = sheets.Tiers;
  const tId = sheetCol_(tSheet,'tierId', 'Tiers');
  const tName = sheetCol_(tSheet,'ボタン名', 'Tiers');
  const tMin = sheetCol_(tSheet,'最小ポイント', 'Tiers');
  const tMax = sheetCol_(tSheet,'最大ポイント', 'Tiers');
  const tRate = sheetColStartsWith_(tSheet, '当選確率', 'Tiers');
  const tiers = [];
  tSheet.rows.forEach(function (r) {
    const id = str_(r[tId]);
    if (!id) return;
    tiers.push({
      tierId: id,
      name: str_(r[tName]),
      rate: num_(r[tRate]),
      minPoint: num_(r[tMin]),
      maxPoint: num_(r[tMax])
    });
  });
  const tierIds = tiers.map(function (t) { return t.tierId; });

  // --- Winners：ticketId → 引換の状態 ---
  const wSheet = sheets.Winners;
  const wTicket = sheetCol_(wSheet,'ticketId', 'Winners');
  const wStatus = sheetCol_(wSheet,'状態', 'Winners');
  const wRedeemAt = sheetCol_(wSheet,'引換日時', 'Winners');
  const redeemed = {}; // ticketId → 引換日（'yyyy-MM-dd'。日時が空なら ''）
  wSheet.rows.forEach(function (r) {
    const ticket = str_(r[wTicket]);
    if (!ticket || str_(r[wStatus]) !== STATUS_REDEEMED) return;
    redeemed[ticket] = toYmd_(r[wRedeemAt]) || '';
    if (!redeemed[ticket]) badDates.winnersRedeemAt++;
  });

  // --- 期間の枠 ---
  const today = Utilities.formatDate(now, TZ, 'yyyy-MM-dd');
  const startDay = dayNum_(PERIOD_START);
  const endDay = dayNum_(PERIOD_END);
  const todayDay = dayNum_(today);
  const lastWeekIdx = Math.max(0, Math.floor((Math.min(todayDay, endDay) - startDay) / 7));
  const weeks = [];
  const weekly = [];
  for (let i = 0; i <= lastWeekIdx; i++) {
    weeks.push({ key: 'W' + (i + 1), start: ymdFromDay_(startDay + i * 7), end: ymdFromDay_(startDay + i * 7 + 6) });
    weekly.push(tierRow_({ week: 'W' + (i + 1) }, tierIds));
  }
  const daily = [];
  const dailyIdx = {};
  for (let d = dayNum_(DAILY_START); d <= dayNum_(DAILY_END); d++) {
    dailyIdx[ymdFromDay_(d)] = daily.length;
    daily.push(tierRow_({ date: ymdFromDay_(d) }, tierIds));
  }
  const total = tierRow_({}, tierIds);
  const months = {}; // 'yyyy-MM' → { win, winRedeemed, winUnredeemed }
  for (let m = PERIOD_START.substring(0, 7); m <= today.substring(0, 7) && m <= PERIOD_END.substring(0, 7); m = nextMonth_(m)) {
    month_(months, m);
  }
  const funnel = {
    draw: emptyClass_(), win: emptyClass_(), winRedeemed: emptyClass_(),
    lose: emptyClass_(), loseRedeemed: emptyClass_()
  };
  const dayTier = {}; // 抽選日 → tierId → 抽選数（pace 用）

  // --- Users（1人1行） ---
  const uSheet = sheets.Users;
  const uUser = sheetCol_(uSheet,'userId', 'Users');
  const uAt = sheetCol_(uSheet,'抽選日時', 'Users');
  const uResult = sheetCol_(uSheet,'結果', 'Users');
  const uTicket = sheetCol_(uSheet,'ticketId', 'Users');
  const uTier = sheetCol_(uSheet,'tierId', 'Users');
  uSheet.rows.forEach(function (r) {
    const userId = str_(r[uUser]);
    if (!userId || cls[userId] === 'o') return; // 運営メンバーは除外
    const result = str_(r[uResult]);
    const isWin = result === RESULT_WIN;
    if (!isWin && result !== RESULT_LOSE) return; // 抽選数＝当たり＋はずれ
    const tier = str_(r[uTier]) || UNKNOWN_TIER;
    const ticket = str_(r[uTicket]);
    const isRedeemed = !!ticket && Object.prototype.hasOwnProperty.call(redeemed, ticket);
    const drawYmd = toYmd_(r[uAt]);
    if (!drawYmd) badDates.usersDrawAt++;
    const c = className_(cls[userId]);

    funnel.draw[c]++;
    if (isWin) funnel.win[c]++;
    if (isWin && isRedeemed) funnel.winRedeemed[c]++;
    if (!isWin) funnel.lose[c]++;
    if (!isWin && isRedeemed) funnel.loseRedeemed[c]++;

    // 倍率別の表。受け取り済みは「その期間に抽選した人のうち、現時点までに受け取った人」（コホート方式）
    const cells = [cell_(total, tier)];
    if (drawYmd) {
      const w = Math.floor((dayNum_(drawYmd) - startDay) / 7);
      if (w >= 0 && w < weekly.length) cells.push(cell_(weekly[w], tier));
      if (dailyIdx[drawYmd] !== undefined) cells.push(cell_(daily[dailyIdx[drawYmd]], tier));
      (dayTier[drawYmd] = dayTier[drawYmd] || {})[tier] = (dayTier[drawYmd][tier] || 0) + 1;
    }
    cells.forEach(function (x) {
      x.draw++;
      if (isWin) { x.win++; if (isRedeemed) x.winRedeemed++; }
      else { x.lose++; if (isRedeemed) x.loseRedeemed++; }
    });

    // 月の当たり：当たり数・未受け取りは抽選日時の月、受け取りは引換日時の月
    if (isWin) {
      if (drawYmd) {
        const dm = month_(months, drawYmd.substring(0, 7));
        dm.win++;
        if (!isRedeemed) dm.winUnredeemed++;
      }
      if (isRedeemed && redeemed[ticket]) month_(months, redeemed[ticket].substring(0, 7)).winRedeemed++;
    }
  });

  const monthly = Object.keys(months).sort().map(function (m) {
    return { month: m, winRedeemed: months[m].winRedeemed, win: months[m].win, winUnredeemed: months[m].winUnredeemed };
  });

  // --- pace：倍率ごとの1日あたり抽選数 ---
  // 終わった日が7日以上あれば直近7日（昨日まで）の平均。7日未満なら開始日から現在までの平均。
  const completed = Math.max(0, todayDay - startDay);
  let from, to, basisDays;
  if (completed >= 7) {
    from = todayDay - 7; to = todayDay - 1; basisDays = 7;
  } else {
    from = startDay; to = todayDay;
    const minutes = Number(Utilities.formatDate(now, TZ, 'H')) * 60 + Number(Utilities.formatDate(now, TZ, 'm'));
    basisDays = Math.max(1, Math.round((completed + minutes / 1440) * 10) / 10);
  }
  const pace = {};
  Object.keys(total).forEach(function (tier) {
    let n = 0;
    for (let d = from; d <= to; d++) n += (dayTier[ymdFromDay_(d)] || {})[tier] || 0;
    pace[tier] = { drawsPerDay: Math.round(n / basisDays * 100) / 100, basisDays: basisDays };
  });

  return {
    readAt: readAt, tiers: tiers, weeks: weeks, funnel: funnel, badDates: badDates,
    total: total, weekly: weekly, daily: daily, monthly: monthly, pace: pace
  };
}

// ---- アンケート ----------------------------------------------------------

function aggregateSurvey_(cls, weeks) {
  const sheet = readSheets_('SURVEY_SHEET_ID', 'アンケート', ['Responses']).Responses;
  const readAt = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
  let badDates = 0;
  const cAt = sheetCol_(sheet,'受信日時', 'Responses');
  const cUser = sheetCol_(sheet,'userId', 'Responses');
  const cTier = sheet.header.indexOf('tierId');

  // 設問の列（q1_* 〜）を自動で拾う。自由記述（*_other）は集計しない・返さない。
  const questions = [];
  sheet.header.forEach(function (h, i) {
    if (/^q\d+_/.test(h) && !/_other$/.test(h)) {
      questions.push({ col: i, out: { id: h, multi: false, counts: {}, byTier: {} } });
    }
  });

  const startDay = dayNum_(PERIOD_START);
  const byClass = emptyClass_();
  const weekly = weeks.map(function (w) {
    return Object.assign({ week: w.key, total: 0 }, emptyClass_());
  });
  let total = 0;

  sheet.rows.forEach(function (r) {
    const userId = str_(r[cUser]);
    if (!userId && !str_(r[cAt])) return; // 空行
    if (cls[userId] === 'o') return;      // 運営メンバーは除外
    const c = className_(cls[userId]);
    total++;
    byClass[c]++;
    const ymd = toYmd_(r[cAt]);
    if (!ymd) badDates++;
    if (ymd) {
      const w = Math.floor((dayNum_(ymd) - startDay) / 7);
      if (w >= 0 && w < weekly.length) { weekly[w].total++; weekly[w][c]++; }
    }
    const tier = (cTier >= 0 && str_(r[cTier])) || UNKNOWN_TIER;
    questions.forEach(function (q) {
      const value = str_(r[q.col]);
      if (!value) return;
      // 複数選択は「, 」区切り
      const parts = value.split(', ').map(function (p) { return p.trim(); }).filter(function (p) { return p; });
      if (parts.length > 1) q.out.multi = true;
      const t = q.out.byTier[tier] = q.out.byTier[tier] || {};
      parts.forEach(function (p) {
        q.out.counts[p] = (q.out.counts[p] || 0) + 1;
        t[p] = (t[p] || 0) + 1;
      });
    });
  });

  return {
    readAt: readAt, total: total, byClass: byClass, weekly: weekly, badDates: badDates,
    questions: questions.map(function (q) { return q.out; })
  };
}

// ---- 共通の小道具 --------------------------------------------------------

function prop_(key) {
  const v = PropertiesService.getScriptProperties().getProperty(key);
  if (!v) throw new Error('スクリプトプロパティ ' + key + ' が未設定です');
  return v;
}

/**
 * スプレッドシートのシートを、Sheets API（読み取り）の batchGet 1回でまとめて読む。
 * propKey：スプレッドシート ID を入れたスクリプトプロパティ名 / label：エラー表示用の名前（抽選DB・アンケート）
 * 戻り値は { シート名: { header, rows } }。1行目を見出しとし、値は画面の表示どおりの文字列。
 * API は行末の空セルを省略するので、各行を見出しの列数まで '' で埋める。空のシートは header・rows とも空。
 */
function readSheets_(propKey, label, names) {
  const id = prop_(propKey);
  const ranges = names.map(sheetRange_);
  let res;
  try {
    res = Sheets.Spreadsheets.Values.batchGet(id, { ranges: ranges, valueRenderOption: 'FORMATTED_VALUE' });
  } catch (err) {
    // どのシートで失敗したかを1枚ずつ確かめる（メッセージに ID は入れない）
    const bad = names.filter(function (name) {
      try {
        Sheets.Spreadsheets.Values.get(id, sheetRange_(name) + '!A1', { valueRenderOption: 'FORMATTED_VALUE' });
        return false;
      } catch (_) {
        return true;
      }
    });
    const cause = String((err && err.message) || err).split(id).join('(ID)');
    if (bad.length && bad.length < names.length) {
      throw new Error(label + ' のシート ' + bad.join(' / ') + ' を読めません（シート名を確認してください）: ' + cause);
    }
    throw new Error(label + ' のスプレッドシートを読めません（シート ' + names.join(' / ')
      + '。' + propKey + ' の値、閲覧権限、シート名を確認してください）: ' + cause);
  }
  const out = {};
  names.forEach(function (name, i) {
    const values = ((res.valueRanges || [])[i] || {}).values || [];
    if (!values.length) { out[name] = { header: [], rows: [] }; return; }
    const header = values[0].map(function (h) { return str_(h); });
    const rows = values.slice(1).map(function (r) {
      const row = r.slice();
      while (row.length < header.length) row.push('');
      return row;
    });
    out[name] = { header: header, rows: rows };
  });
  return out;
}

/** シート名を A1 形式の範囲にする（シート全体）。 */
function sheetRange_(name) {
  return "'" + name.replace(/'/g, "''") + "'";
}

/** シートの列番号。データ行がない（空のシート・見出しだけ）ときは使われないので -1 を返し、エラーにしない。 */
function sheetCol_(sheet, name, where) {
  return sheet.rows.length ? col_(sheet.header, name, where) : -1;
}

function sheetColStartsWith_(sheet, prefix, where) {
  return sheet.rows.length ? colStartsWith_(sheet.header, prefix, where) : -1;
}

function col_(header, name, where) {
  const i = header.indexOf(name);
  if (i < 0) throw new Error(where + ' に列 ' + name + ' がありません');
  return i;
}

function colStartsWith_(header, prefix, where) {
  for (let i = 0; i < header.length; i++) if (header[i].indexOf(prefix) === 0) return i;
  throw new Error(where + ' に列 ' + prefix + ' がありません');
}

function str_(v) {
  return v === null || v === undefined ? '' : String(v).trim();
}

function num_(v) {
  // 表示どおりの文字列（「25%」「1,000」など）でも読めるように、% とカンマと前後の空白を取り除く
  const s = str_(v).replace(/[%％,，]/g, '').trim();
  if (!s) return null;
  const n = Number(s);
  return isNaN(n) ? null : n;
}

function isTrue_(v) {
  const s = str_(v).toLowerCase();
  return s === 'true' || s === '1';
}

function emptyClass_() { return { new: 0, existing: 0, unsynced: 0 }; }

/** 区分の記号（'n' / 'e' / なし）を応答のキー名にする。 */
function className_(c) { return c === 'n' ? 'new' : c === 'e' ? 'existing' : 'unsynced'; }

function emptyCell_() { return { draw: 0, win: 0, winRedeemed: 0, lose: 0, loseRedeemed: 0 }; }

function tierRow_(base, tierIds) {
  tierIds.forEach(function (id) { base[id] = emptyCell_(); });
  return base;
}

function cell_(row, tier) { return row[tier] || (row[tier] = emptyCell_()); }

function month_(months, ym) {
  return months[ym] || (months[ym] = { win: 0, winRedeemed: 0, winUnredeemed: 0 });
}

function nextMonth_(ym) {
  const y = Number(ym.substring(0, 4));
  const m = Number(ym.substring(5, 7));
  return m === 12 ? (y + 1) + '-01' : y + '-' + String(m + 1).padStart(2, '0');
}

/**
 * セルの値を日本時間の日付（'yyyy-MM-dd'）にする。読めなければ null。
 * Date はそのまま日本時間に直す。文字列は、タイムゾーン付き（末尾が Z や +09:00）なら変換し、
 * それ以外は日本時間の表記として先頭の年月日を使う。
 */
function toYmd_(v) {
  if (v instanceof Date) return isNaN(v.getTime()) ? null : Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  const s = str_(v);
  if (!s) return null;
  if (/T.*(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    const d = new Date(s);
    if (!isNaN(d.getTime())) return Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
  }
  const m = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
  if (!m) return null;
  return m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0');
}

/** 'yyyy-MM-dd' を通し日数にする（日付どうしの差・週の計算用）。 */
function dayNum_(ymd) {
  return Math.round(Date.UTC(Number(ymd.substring(0, 4)), Number(ymd.substring(5, 7)) - 1, Number(ymd.substring(8, 10))) / 86400000);
}

function ymdFromDay_(day) {
  return new Date(day * 86400000).toISOString().substring(0, 10);
}

function fmtTime_(ms) {
  return Utilities.formatDate(new Date(ms), TZ, 'yyyy-MM-dd HH:mm');
}

// ---- キャッシュ（100KB 制限に合わせて分割して保存） ----------------------

function putChunked_(base, obj, seconds) {
  try {
    const json = JSON.stringify(obj);
    const n = Math.ceil(json.length / CACHE_CHUNK_CHARS);
    if (n > CACHE_MAX_CHUNKS) return; // 大きすぎるものは保存しない
    const cache = CacheService.getScriptCache();
    for (let i = 0; i < n; i++) {
      cache.put(base + '_' + i, json.substring(i * CACHE_CHUNK_CHARS, (i + 1) * CACHE_CHUNK_CHARS), seconds);
    }
    cache.put(base + '_n', String(n), seconds); // 最後に個数を書く（途中で失敗したら読めないまま）
    const index = readCacheIndex_();
    if (index.indexOf(base) < 0) index.push(base);
    cache.put('cache_index', JSON.stringify(index.slice(-50)), CSV_CACHE_SECONDS);
  } catch (err) {
    // キャッシュに保存できなくても応答は返す
    console.warn('キャッシュの保存に失敗: ' + err);
  }
}

function getChunked_(base) {
  try {
    const cache = CacheService.getScriptCache();
    const n = Number(cache.get(base + '_n') || 0);
    if (!n) return null;
    const keys = [];
    for (let i = 0; i < n; i++) keys.push(base + '_' + i);
    const got = cache.getAll(keys);
    let json = '';
    for (let i = 0; i < n; i++) {
      if (got[keys[i]] === undefined || got[keys[i]] === null) return null; // 一部が消えていたら使わない
      json += got[keys[i]];
    }
    return JSON.parse(json);
  } catch (err) {
    return null;
  }
}

function removeChunked_(base) {
  const cache = CacheService.getScriptCache();
  const n = Number(cache.get(base + '_n') || 0);
  const keys = [base + '_n'];
  for (let i = 0; i < Math.max(n, 1); i++) keys.push(base + '_' + i);
  cache.removeAll(keys);
}

/** 保存したキャッシュのキー一覧（clearDashboardCache で消すため）。 */
function readCacheIndex_() {
  try {
    return JSON.parse(CacheService.getScriptCache().get('cache_index') || '[]');
  } catch (err) {
    return [];
  }
}
