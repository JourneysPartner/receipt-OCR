/**
 * 口座明細（freee）のサーバー側（仕様 `work/.tmp-spec_freee_bank.md` §4.2〜§4.13）。
 *
 * 画面が受け渡しフォルダの `requests/` に依頼ファイルを 1 つだけ書き、見張り役が
 * 書いた `status/`・`state/`・`worker/` を読んで件数と進み具合を返す。GAS から
 * freee へは通信しない。
 *
 * すべての時刻は `apiClockNow_()` から取る。見張り役が書くファイルは読むだけで、
 * 書かない・消さない・名前を変えない（掃除 `opsFreeeBankSweep` のごみ箱だけ）。
 */

var FREEE_BANK_PROPERTIES_ = {
  QUEUE_FOLDER: 'FREEE_BANK_QUEUE_FOLDER_ID',
  WORKER_ID: 'FREEE_BANK_WORKER_ID',
  STATE: 'FREEE_BANK_STATE_V1'
};
var FREEE_BANK_FOLDER_ID_PATTERN_ = /^[A-Za-z0-9_-]{10,100}$/;
var FREEE_BANK_UUID_PATTERN_ = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
var FREEE_BANK_MANAGEMENT_ID_PATTERN_ = /^[A-Z]{2}[0-9]{4}$/;
var FREEE_BANK_PLAN_ID_PATTERN_ = /^[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{4}$/;
var FREEE_BANK_SHA256_PATTERN_ = /^[0-9a-f]{64}$/;
var FREEE_BANK_ISO_PATTERN_ = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/;
var FREEE_BANK_CODE_PATTERN_ = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
var FREEE_BANK_DIR_NAMES_ = ['requests', 'status', 'state', 'worker'];
var FREEE_BANK_STATES_ = ['RECEIVED', 'LOGIN_WAIT', 'RUNNING', 'DONE', 'PARTIAL', 'STOPPED',
  'UNKNOWN_RESULT', 'FAILED', 'INTERRUPTED', 'REJECTED', 'EXPIRED'];
var FREEE_BANK_END_STATES_ = ['DONE', 'PARTIAL', 'STOPPED', 'UNKNOWN_RESULT', 'FAILED',
  'INTERRUPTED', 'REJECTED', 'EXPIRED'];
var FREEE_BANK_ACTIVE_STATES_ = ['RECEIVED', 'LOGIN_WAIT', 'RUNNING'];
var FREEE_BANK_MAX_BYTES_ = {request: 4096, status: 262144, customers: 1048576, heartbeat: 65536};
var FREEE_BANK_MAX_SAME_NAME_ = 10;
var FREEE_BANK_MAX_CUSTOMERS_ = 500;
var FREEE_BANK_MAX_OPEN_ROWS_ = 200;
var FREEE_BANK_MAX_RECENT_ = 50;
var FREEE_BANK_HEARTBEAT_MAX_AGE_MS_ = 180000;
var FREEE_BANK_OBSERVE_WINDOW_MS_ = 180000;
var FREEE_BANK_FUTURE_TOLERANCE_MS_ = 120000;
var FREEE_BANK_CLOSE_AFTER_MS_ = 720000;
var FREEE_BANK_RECENT_KEEP_ = 20;
var FREEE_BANK_SWEEP_AGE_MS_ = 90 * 24 * 3600 * 1000;
var FREEE_BANK_CACHE_ = {DIRS: 'FREEE_BANK_DIRS_V1_', HEARTBEAT: 'FREEE_BANK_HB_V1_', SEEN: 'FREEE_BANK_SEEN_V1_'};
var FREEE_BANK_CACHE_SECONDS_ = {DIRS: 600, HEARTBEAT: 600, SEEN: 21600};
var FREEE_BANK_OPERATION_ = {
  OVERVIEW: 'WEBAPP:口座明細の一覧',
  START: 'WEBAPP:口座明細の依頼',
  STATUS: 'WEBAPP:口座明細の状態',
  PREPARE_OPS: 'OPS:口座明細の準備',
  CHECK_OPS: 'OPS:口座明細の確かめ',
  CLOSE_OPS: 'OPS:口座明細の依頼を閉じる',
  SWEEP_OPS: 'OPS:口座明細の掃除'
};

// ---------------------------------------------------------------------------
// 小さな型の確かめ
// ---------------------------------------------------------------------------

function freeeBankIsObject_(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function freeeBankHasExactKeys_(value, keys) {
  if (!freeeBankIsObject_(value)) return false;
  var actual = Object.keys(value);
  if (actual.length !== keys.length) return false;
  for (var index = 0; index < keys.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, keys[index])) return false;
  }
  return true;
}

function freeeBankIsFiniteNumber_(value) {
  return typeof value === 'number' && isFinite(value);
}

function freeeBankIsInteger_(value) {
  return freeeBankIsFiniteNumber_(value) && Math.floor(value) === value;
}

function freeeBankIsCount_(value) {
  return freeeBankIsInteger_(value) && value >= 0;
}

function freeeBankIsPositiveInteger_(value) {
  return freeeBankIsInteger_(value) && value >= 1;
}

function freeeBankIsUuid_(value) {
  return typeof value === 'string' && FREEE_BANK_UUID_PATTERN_.test(value);
}

function freeeBankIsFolderId_(value) {
  return typeof value === 'string' && FREEE_BANK_FOLDER_ID_PATTERN_.test(value);
}

function freeeBankIsManagementId_(value) {
  return typeof value === 'string' && FREEE_BANK_MANAGEMENT_ID_PATTERN_.test(value);
}

function freeeBankIsPlanId_(value) {
  return typeof value === 'string' && FREEE_BANK_PLAN_ID_PATTERN_.test(value);
}

function freeeBankIsSha256_(value) {
  return typeof value === 'string' && FREEE_BANK_SHA256_PATTERN_.test(value);
}

function freeeBankIsCode_(value) {
  return typeof value === 'string' && FREEE_BANK_CODE_PATTERN_.test(value);
}

function freeeBankIsIso_(value) {
  return typeof value === 'string' && FREEE_BANK_ISO_PATTERN_.test(value) &&
    isFinite(Date.parse(value));
}

function freeeBankIsShortString_(value, maxLength, allowNull) {
  if (value === null) return allowNull === true;
  return typeof value === 'string' && value.length <= maxLength;
}

function freeeBankIsState_(value) {
  return typeof value === 'string' && FREEE_BANK_STATES_.indexOf(value) >= 0;
}

// ---------------------------------------------------------------------------
// 控え（スクリプトプロパティ `FREEE_BANK_STATE_V1`。§4.3）
// ---------------------------------------------------------------------------

function freeeBankEmptyState_() {
  return {v: 1, active: null, lastWorkerEnded: null, recent: []};
}

function freeeBankValidActive_(value) {
  if (!freeeBankHasExactKeys_(value, ['requestId', 'token', 'kind', 'all', 'managementId',
      'planId', 'maxRows', 'createdAt'])) return false;
  if (!freeeBankIsUuid_(value.requestId) || !freeeBankIsUuid_(value.token)) return false;
  if (value.kind !== 'plan' && value.kind !== 'run') return false;
  if (typeof value.all !== 'boolean') return false;
  if (value.managementId !== null && !freeeBankIsManagementId_(value.managementId)) return false;
  if (value.planId !== null && !freeeBankIsPlanId_(value.planId)) return false;
  if (value.maxRows !== null && !freeeBankIsPositiveInteger_(value.maxRows)) return false;
  return freeeBankIsIso_(value.createdAt);
}

function freeeBankValidRecentEntry_(value) {
  if (!freeeBankHasExactKeys_(value, ['token', 'requestId', 'kind', 'createdAt', 'closed'])) return false;
  if (!freeeBankIsUuid_(value.token) || !freeeBankIsUuid_(value.requestId)) return false;
  if (value.kind !== 'plan' && value.kind !== 'run') return false;
  if (!freeeBankIsIso_(value.createdAt)) return false;
  return value.closed === null || value.closed === 'WORKER' ||
    value.closed === 'NOT_DELIVERED' || value.closed === 'OPS';
}

function freeeBankValidState_(doc) {
  if (!freeeBankHasExactKeys_(doc, ['v', 'active', 'lastWorkerEnded', 'recent'])) return false;
  if (doc.v !== 1) return false;
  if (doc.active !== null && !freeeBankValidActive_(doc.active)) return false;
  if (doc.lastWorkerEnded !== null && !freeeBankIsUuid_(doc.lastWorkerEnded)) return false;
  if (!Array.isArray(doc.recent) || doc.recent.length > FREEE_BANK_RECENT_KEEP_) return false;
  for (var index = 0; index < doc.recent.length; index += 1) {
    if (!freeeBankValidRecentEntry_(doc.recent[index])) return false;
  }
  return true;
}

function freeeBankStateRead_() {
  var raw;
  try {
    raw = PropertiesService.getScriptProperties().getProperty(FREEE_BANK_PROPERTIES_.STATE);
  } catch (error) {
    return {ok: false};
  }
  if (raw === null || raw === undefined || raw === '') return {ok: true, state: freeeBankEmptyState_()};
  var doc;
  try { doc = JSON.parse(String(raw)); } catch (error) { return {ok: false}; }
  if (!freeeBankValidState_(doc)) return {ok: false};
  return {ok: true, state: doc};
}

/** ロックの中からだけ呼ぶ。書いた文字列を読み返して確かめる（§4.3）。 */
function freeeBankStateWrite_(state) {
  var text = JSON.stringify(state);
  var properties = PropertiesService.getScriptProperties();
  properties.setProperty(FREEE_BANK_PROPERTIES_.STATE, text);
  if (String(properties.getProperty(FREEE_BANK_PROPERTIES_.STATE)) !== text) {
    throw new Error('FREEE_BANK_STATE_WRITE_UNCONFIRMED');
  }
  return true;
}

// ---------------------------------------------------------------------------
// 見張り役のファイルを読む・確かめる（§4.4）
// ---------------------------------------------------------------------------

function freeeBankReadJson_(folderId, name, maxBytes, validate) {
  var candidates = [];
  try {
    var folder = DriveApp.getFolderById(String(folderId));
    var files = folder.getFilesByName(String(name));
    var seen = 0;
    while (files.hasNext()) {
      var file = files.next();
      seen += 1;
      if (seen > FREEE_BANK_MAX_SAME_NAME_) return {ok: false, reason: 'UNREADABLE'};
      try {
        if (file.isTrashed()) continue;
      } catch (ignored) {
        // ごみ箱かどうかが分からない候補は「無い」ではなく「読めない」。
        return {ok: false, reason: 'UNREADABLE'};
      }
      candidates.push(file);
    }
  } catch (error) {
    return {ok: false, reason: 'UNREADABLE'};
  }
  if (!candidates.length) return {ok: false, reason: 'MISSING'};

  var docs = [];
  for (var index = 0; index < candidates.length; index += 1) {
    try {
      if (candidates[index].getSize() > maxBytes) continue;
      var text = candidates[index].getBlob().getDataAsString('UTF-8');
      var doc = JSON.parse(text);
      if (!validate(doc)) continue;
      docs.push(doc);
    } catch (ignored) {
      // 壊れた候補は捨てる。残りが無ければ UNREADABLE。
    }
  }
  if (!docs.length) return {ok: false, reason: 'UNREADABLE'};
  var best = docs[0];
  for (var next = 1; next < docs.length; next += 1) {
    if (freeeBankNewer_(docs[next], best)) best = docs[next];
  }
  return {ok: true, doc: best};
}

/** a が b より新しければ true（同じ epoch は seq、違えば writtenAt）。 */
function freeeBankNewer_(a, b) {
  if (!a || !b) return Boolean(a) && !b;
  if (a.epoch === b.epoch) return Number(a.seq) > Number(b.seq);
  return Date.parse(a.writtenAt) > Date.parse(b.writtenAt);
}

/** 前に見たものより古い写しは使わない（G8）。キャッシュが使えなければ true。 */
function freeeBankFresh_(cacheKey, doc) {
  var key = FREEE_BANK_CACHE_.SEEN + String(cacheKey);
  try {
    var cache = CacheService.getScriptCache();
    var raw = cache.get(key);
    if (raw) {
      var previous = JSON.parse(String(raw));
      if (previous && typeof previous === 'object' &&
          freeeBankNewer_(previous, doc)) return false;
    }
    cache.put(key, JSON.stringify({epoch: doc.epoch, seq: doc.seq, writtenAt: doc.writtenAt}),
      FREEE_BANK_CACHE_SECONDS_.SEEN);
    return true;
  } catch (error) {
    return true;
  }
}

function freeeBankValidProgress_(value) {
  if (!freeeBankHasExactKeys_(value, ['managementId', 'companiesDone', 'companiesTotal',
      'pressed', 'maxRows'])) return false;
  if (value.managementId !== null && !freeeBankIsManagementId_(value.managementId)) return false;
  if (!freeeBankIsCount_(value.companiesDone) || !freeeBankIsCount_(value.companiesTotal) ||
      !freeeBankIsCount_(value.pressed)) return false;
  return value.maxRows === null || freeeBankIsPositiveInteger_(value.maxRows);
}

function freeeBankValidOpenRow_(value) {
  if (!freeeBankHasExactKeys_(value, ['date', 'amount', 'account'])) return false;
  if (!freeeBankIsShortString_(value.date, 20, true)) return false;
  if (value.amount !== null && typeof value.amount !== 'number' &&
      !freeeBankIsShortString_(value.amount, 40, false)) return false;
  if (typeof value.amount === 'number' && !isFinite(value.amount)) return false;
  return freeeBankIsShortString_(value.account, 100, true);
}

function freeeBankValidResult_(value) {
  if (!freeeBankHasExactKeys_(value, ['exitCode', 'planId', 'registered', 'notRun',
      'alreadyDone', 'notFound', 'companies', 'rows', 'open'])) return false;
  if (value.exitCode !== null && !freeeBankIsInteger_(value.exitCode)) return false;
  if (value.planId !== null && !freeeBankIsPlanId_(value.planId)) return false;
  if (!freeeBankIsCount_(value.registered) || !freeeBankIsCount_(value.notRun) ||
      !freeeBankIsCount_(value.alreadyDone) || !freeeBankIsCount_(value.notFound)) return false;
  if (!freeeBankHasExactKeys_(value.companies, ['done', 'stopped', 'failed', 'notInFreee'])) return false;
  if (!freeeBankIsCount_(value.companies.done) || !freeeBankIsCount_(value.companies.stopped) ||
      !freeeBankIsCount_(value.companies.failed) || !freeeBankIsCount_(value.companies.notInFreee)) return false;
  if (!freeeBankHasExactKeys_(value.rows, ['keep', 'karibarai', 'stop'])) return false;
  if (!freeeBankIsCount_(value.rows.keep) || !freeeBankIsCount_(value.rows.karibarai) ||
      !freeeBankIsCount_(value.rows.stop)) return false;
  if (!Array.isArray(value.open) || value.open.length > FREEE_BANK_MAX_OPEN_ROWS_) return false;
  for (var index = 0; index < value.open.length; index += 1) {
    if (!freeeBankValidOpenRow_(value.open[index])) return false;
  }
  return true;
}

function freeeBankValidStatus_(doc, requestId) {
  if (!freeeBankHasExactKeys_(doc, ['v', 'requestId', 'kind', 'state', 'code', 'overdue',
      'receivedAt', 'startedAt', 'finishedAt', 'progress', 'result', 'epoch', 'seq',
      'writtenAt'])) return false;
  if (doc.v !== 1 || !freeeBankIsUuid_(doc.epoch) || !freeeBankIsPositiveInteger_(doc.seq)) return false;
  if (!freeeBankIsIso_(doc.writtenAt)) return false;
  if (doc.requestId !== requestId) return false;
  if (doc.kind !== null && doc.kind !== 'plan' && doc.kind !== 'run') return false;
  if (!freeeBankIsState_(doc.state)) return false;
  if (doc.code !== null && !freeeBankIsCode_(doc.code)) return false;
  if (typeof doc.overdue !== 'boolean') return false;
  if (!freeeBankIsIso_(doc.receivedAt)) return false;
  if (doc.startedAt !== null && !freeeBankIsIso_(doc.startedAt)) return false;
  if (doc.finishedAt !== null && !freeeBankIsIso_(doc.finishedAt)) return false;
  if (FREEE_BANK_END_STATES_.indexOf(doc.state) >= 0 && doc.finishedAt === null) return false;
  if (doc.progress !== null && !freeeBankValidProgress_(doc.progress)) return false;
  if (doc.result !== null && !freeeBankValidResult_(doc.result)) return false;
  return true;
}

function freeeBankValidPlan_(value) {
  if (!freeeBankHasExactKeys_(value, ['planId', 'sha256', 'createdAt', 'state', 'reasonCode',
      'accounts', 'rows'])) return false;
  if (value.planId !== null && !freeeBankIsPlanId_(value.planId)) return false;
  if (value.sha256 !== null && !freeeBankIsSha256_(value.sha256)) return false;
  if (value.createdAt !== null) {
    if (!freeeBankIsShortString_(value.createdAt, 40, false)) return false;
    if (!isFinite(Date.parse(value.createdAt))) return false;
  }
  if (value.state !== 'done' && value.state !== 'stopped' && value.state !== 'failed') return false;
  if (value.reasonCode !== null && !freeeBankIsCode_(value.reasonCode)) return false;
  if (!freeeBankIsCount_(value.accounts)) return false;
  if (!freeeBankHasExactKeys_(value.rows, ['keep', 'karibarai', 'stop'])) return false;
  return freeeBankIsCount_(value.rows.keep) && freeeBankIsCount_(value.rows.karibarai) &&
    freeeBankIsCount_(value.rows.stop);
}

function freeeBankValidCustomer_(value) {
  if (!freeeBankHasExactKeys_(value, ['managementId', 'name', 'plan', 'remaining', 'notFound',
      'open', 'lastRun'])) return false;
  if (!freeeBankIsManagementId_(value.managementId)) return false;
  if (!freeeBankIsShortString_(value.name, 200, false)) return false;
  if (!freeeBankValidPlan_(value.plan)) return false;
  if (!freeeBankIsCount_(value.notFound)) return false;
  if (value.remaining !== null) {
    if (!freeeBankHasExactKeys_(value.remaining, ['keep', 'karibarai'])) return false;
    if (!freeeBankIsCount_(value.remaining.keep) || !freeeBankIsCount_(value.remaining.karibarai)) return false;
  }
  if (value.open !== null && !freeeBankIsCount_(value.open)) return false;
  if (value.lastRun !== null) {
    if (!freeeBankHasExactKeys_(value.lastRun, ['requestId', 'finishedAt', 'registered'])) return false;
    if (!freeeBankIsUuid_(value.lastRun.requestId)) return false;
    if (!freeeBankIsShortString_(value.lastRun.finishedAt, 40, true)) return false;
    if (!freeeBankIsCount_(value.lastRun.registered)) return false;
  }
  return true;
}

function freeeBankValidCustomers_(doc) {
  if (!freeeBankHasExactKeys_(doc, ['v', 'basedOnRequestId', 'journals', 'customers', 'epoch',
      'seq', 'writtenAt'])) return false;
  if (doc.v !== 1 || !freeeBankIsUuid_(doc.epoch) || !freeeBankIsPositiveInteger_(doc.seq)) return false;
  if (!freeeBankIsIso_(doc.writtenAt)) return false;
  if (doc.basedOnRequestId !== null && !freeeBankIsUuid_(doc.basedOnRequestId)) return false;
  if (doc.journals !== 'ok' && doc.journals !== 'unreadable') return false;
  if (!Array.isArray(doc.customers) || doc.customers.length > FREEE_BANK_MAX_CUSTOMERS_) return false;
  var seen = Object.create(null);
  for (var index = 0; index < doc.customers.length; index += 1) {
    var customer = doc.customers[index];
    if (!freeeBankValidCustomer_(customer)) return false;
    if (seen[customer.managementId]) return false;
    seen[customer.managementId] = true;
    if (doc.journals === 'unreadable') {
      if (customer.remaining !== null || customer.open !== null) return false;
    } else if (customer.remaining === null || customer.open === null) {
      return false;
    }
  }
  return true;
}

function freeeBankValidHeartbeat_(doc) {
  if (!freeeBankHasExactKeys_(doc, ['v', 'workerId', 'tool', 'busy', 'recent', 'epoch',
      'seq', 'writtenAt'])) return false;
  if (doc.v !== 1 || !freeeBankIsUuid_(doc.workerId) || !freeeBankIsUuid_(doc.epoch)) return false;
  if (!freeeBankIsPositiveInteger_(doc.seq)) return false;
  if (!freeeBankIsIso_(doc.writtenAt)) return false;
  if (!freeeBankIsShortString_(doc.tool, 64, false)) return false;
  if (doc.busy !== null) {
    if (!freeeBankHasExactKeys_(doc.busy, ['requestId', 'kind'])) return false;
    if (!freeeBankIsUuid_(doc.busy.requestId)) return false;
    if (doc.busy.kind !== 'plan' && doc.busy.kind !== 'run') return false;
  }
  if (!Array.isArray(doc.recent) || doc.recent.length > FREEE_BANK_MAX_RECENT_) return false;
  for (var index = 0; index < doc.recent.length; index += 1) {
    var entry = doc.recent[index];
    if (!freeeBankHasExactKeys_(entry, ['requestId', 'state'])) return false;
    if (!freeeBankIsUuid_(entry.requestId)) return false;
    if (!freeeBankIsState_(entry.state)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// 準備とフォルダ（§4.5。G6）
// ---------------------------------------------------------------------------

function freeeBankConfigured_() {
  try {
    var properties = PropertiesService.getScriptProperties();
    var queue = properties.getProperty(FREEE_BANK_PROPERTIES_.QUEUE_FOLDER);
    var worker = properties.getProperty(FREEE_BANK_PROPERTIES_.WORKER_ID);
    return freeeBankIsFolderId_(queue) && freeeBankIsUuid_(worker);
  } catch (error) {
    return false;
  }
}

function freeeBankFolderPrivate_(folder, ownerEmail) {
  try {
    if (folder.isTrashed()) return false;
    if (folder.getSharingAccess() !== DriveApp.Access.PRIVATE) return false;
    if (folder.getSharingPermission() !== DriveApp.Permission.NONE) return false;
    if (folder.getEditors().length !== 0) return false;
    if (folder.getViewers().length !== 0) return false;
    var owner = folder.getOwner();
    if (!owner || typeof owner.getEmail !== 'function') return false;
    var email = String(owner.getEmail() || '').trim().toLowerCase();
    return Boolean(ownerEmail) && email === String(ownerEmail).trim().toLowerCase();
  } catch (error) {
    return false;
  }
}

function freeeBankChildFolder_(parent, name) {
  try {
    var folders = parent.getFoldersByName(String(name));
    var found = [];
    while (folders.hasNext()) {
      var folder = folders.next();
      try {
        if (folder.isTrashed()) continue;
      } catch (ignored) {
        // ごみ箱かどうかが分からないフォルダは、決められないので null。
        return null;
      }
      found.push(folder);
    }
    return found.length === 1 ? found[0] : null;
  } catch (error) {
    return null;
  }
}

/**
 * 受け渡しフォルダを、マイドライブ直下・秘密・4 つの子・見張り役の子まで確かめる。
 * 何も作らない・直さない（読むだけ）。
 */
function freeeBankResolveQueue_(queueFolder, workerId) {
  var ownerEmail;
  try { ownerEmail = masterOwnerEmail_(); } catch (error) { ownerEmail = ''; }
  if (!ownerEmail) return {ok: false, missing: ['OWNER']};

  var parents = [];
  try {
    var iterator = queueFolder.getParents();
    while (iterator.hasNext() && parents.length < 2) parents.push(iterator.next());
  } catch (error) {
    return {ok: false, missing: ['QUEUE_NOT_IN_ROOT']};
  }
  if (parents.length !== 1) return {ok: false, missing: ['QUEUE_NOT_IN_ROOT']};
  var rootId;
  try { rootId = String(DriveApp.getRootFolder().getId()); } catch (error) {
    return {ok: false, missing: ['QUEUE_NOT_IN_ROOT']};
  }
  if (String(parents[0].getId()) !== rootId) return {ok: false, missing: ['QUEUE_NOT_IN_ROOT']};

  if (!freeeBankFolderPrivate_(queueFolder, ownerEmail)) {
    return {ok: false, missing: ['QUEUE_NOT_PRIVATE']};
  }

  var requests = freeeBankChildFolder_(queueFolder, 'requests');
  var status = freeeBankChildFolder_(queueFolder, 'status');
  var stateRoot = freeeBankChildFolder_(queueFolder, 'state');
  var workerRoot = freeeBankChildFolder_(queueFolder, 'worker');
  if (!requests || !status || !stateRoot || !workerRoot) {
    return {ok: false, missing: ['QUEUE_SUBFOLDERS']};
  }
  var state = freeeBankChildFolder_(stateRoot, String(workerId));
  var worker = freeeBankChildFolder_(workerRoot, String(workerId));
  if (!state || !worker) return {ok: false, missing: ['WORKER_FOLDERS']};

  var folders = [requests, status, state, worker];
  for (var index = 0; index < folders.length; index += 1) {
    if (!freeeBankFolderPrivate_(folders[index], ownerEmail)) {
      return {ok: false, missing: ['QUEUE_NOT_PRIVATE']};
    }
  }

  return {ok: true, dirs: {
    queue: String(queueFolder.getId()),
    requests: String(requests.getId()),
    status: String(status.getId()),
    state: String(state.getId()),
    worker: String(worker.getId())
  }};
}

function freeeBankDirs_(fresh) {
  if (!freeeBankConfigured_()) {
    var missing = [];
    try {
      var properties = PropertiesService.getScriptProperties();
      if (!freeeBankIsFolderId_(properties.getProperty(FREEE_BANK_PROPERTIES_.QUEUE_FOLDER))) {
        missing.push('QUEUE_FOLDER');
      }
      if (!freeeBankIsUuid_(properties.getProperty(FREEE_BANK_PROPERTIES_.WORKER_ID))) {
        missing.push('WORKER_ID');
      }
    } catch (error) {
      missing = ['QUEUE_FOLDER', 'WORKER_ID'];
    }
    return {ok: false, missing: missing};
  }

  var queueId = String(PropertiesService.getScriptProperties()
    .getProperty(FREEE_BANK_PROPERTIES_.QUEUE_FOLDER));
  var workerId = String(PropertiesService.getScriptProperties()
    .getProperty(FREEE_BANK_PROPERTIES_.WORKER_ID));
  var cacheKey = FREEE_BANK_CACHE_.DIRS + queueId + '_' + workerId;

  if (fresh !== true) {
    try {
      var cachedRaw = CacheService.getScriptCache().get(cacheKey);
      if (cachedRaw) {
        var cached = JSON.parse(String(cachedRaw));
        if (cached && typeof cached === 'object' &&
            freeeBankIsFolderId_(cached.queue) && freeeBankIsFolderId_(cached.requests) &&
            freeeBankIsFolderId_(cached.status) && freeeBankIsFolderId_(cached.state) &&
            freeeBankIsFolderId_(cached.worker)) {
          return {ok: true, dirs: {
            queue: cached.queue, requests: cached.requests, status: cached.status,
            state: cached.state, worker: cached.worker
          }, workerId: workerId};
        }
      }
    } catch (ignored) {
      // キャッシュが使えなければ、下で読み直す。
    }
  }

  var queueFolder;
  try {
    queueFolder = DriveApp.getFolderById(queueId);
  } catch (error) {
    return {ok: false, missing: ['QUEUE_FOLDER']};
  }
  var resolved = freeeBankResolveQueue_(queueFolder, workerId);
  if (!resolved.ok) return resolved;

  try {
    CacheService.getScriptCache().put(cacheKey, JSON.stringify(resolved.dirs),
      FREEE_BANK_CACHE_SECONDS_.DIRS);
  } catch (ignored) {
    // 覚えられなくても、毎回読み直せば正しい。
  }
  return {ok: true, dirs: resolved.dirs, workerId: workerId};
}

function freeeBankReadiness_() {
  var dirs = freeeBankDirs_(false);
  var missing = dirs.ok ? [] : dirs.missing.slice();
  var state = freeeBankStateRead_();
  if (!state.ok) missing.push('STATE_INVALID');
  return {ready: missing.length === 0, missing: missing};
}

// ---------------------------------------------------------------------------
// 見張り役が動いているか（§4.6）
// ---------------------------------------------------------------------------

function freeeBankWorkerSnapshot_(value) {
  if (!freeeBankIsObject_(value)) return null;
  if (!freeeBankIsUuid_(value.epoch) || !freeeBankIsPositiveInteger_(value.seq)) return null;
  if (!freeeBankIsIso_(value.writtenAt) || !freeeBankIsFiniteNumber_(value.at)) return null;
  return {epoch: value.epoch, seq: value.seq, writtenAt: value.writtenAt, at: value.at};
}

function freeeBankWorker_(dirs, nowMs, workerId) {
  var read = freeeBankReadJson_(dirs.worker, 'heartbeat.json',
    FREEE_BANK_MAX_BYTES_.heartbeat, freeeBankValidHeartbeat_);
  if (!read.ok) return {state: 'STOPPED', lastSeenAt: '', heartbeat: null};
  var heartbeat = read.doc;
  if (heartbeat.workerId !== workerId) return {state: 'STOPPED', lastSeenAt: '', heartbeat: null};

  var writtenMs = Date.parse(heartbeat.writtenAt);
  if (writtenMs - nowMs > FREEE_BANK_FUTURE_TOLERANCE_MS_) {
    return {state: 'CLOCK_SKEW', lastSeenAt: heartbeat.writtenAt, heartbeat: heartbeat};
  }

  var cacheKey = FREEE_BANK_CACHE_.HEARTBEAT + workerId;
  var a = null;
  var b = null;
  try {
    var cache = CacheService.getScriptCache();
    var raw = cache.get(cacheKey);
    if (raw) {
      var memory = JSON.parse(String(raw));
      if (memory && typeof memory === 'object') {
        a = freeeBankWorkerSnapshot_(memory.a);
        b = freeeBankWorkerSnapshot_(memory.b);
      }
    }
    if (!b || ((heartbeat.epoch !== b.epoch || heartbeat.seq !== b.seq) &&
        !freeeBankNewer_(b, heartbeat))) {
      a = b;
      b = {epoch: heartbeat.epoch, seq: heartbeat.seq, writtenAt: heartbeat.writtenAt, at: nowMs};
    }
    cache.put(cacheKey, JSON.stringify({a: a, b: b}), FREEE_BANK_CACHE_SECONDS_.HEARTBEAT);
  } catch (error) {
    a = null;
    b = null;
  }

  if (nowMs - writtenMs > FREEE_BANK_HEARTBEAT_MAX_AGE_MS_) {
    return {state: 'STOPPED', lastSeenAt: heartbeat.writtenAt, heartbeat: heartbeat};
  }

  var alive = a !== null && b !== null &&
    (nowMs - a.at) <= FREEE_BANK_OBSERVE_WINDOW_MS_ &&
    (nowMs - b.at) <= FREEE_BANK_OBSERVE_WINDOW_MS_;
  return {state: alive ? 'ALIVE' : 'CHECKING', lastSeenAt: heartbeat.writtenAt, heartbeat: heartbeat};
}

// ---------------------------------------------------------------------------
// 顧客ごとのまとめ（§4.7）
// ---------------------------------------------------------------------------

function freeeBankCustomers_(dirs, state, workerId) {
  var read = freeeBankReadJson_(dirs.state, 'customers.json',
    FREEE_BANK_MAX_BYTES_.customers, freeeBankValidCustomers_);
  if (!read.ok) {
    return {state: read.reason === 'MISSING' ? 'MISSING' : 'UNREADABLE', current: false,
      epoch: null, seq: null, writtenAt: '', list: []};
  }
  var doc = read.doc;
  if (!freeeBankFresh_('C_' + String(workerId), doc)) {
    return {state: 'UNREADABLE', current: false, epoch: null, seq: null, writtenAt: '', list: []};
  }
  var list = doc.customers.map(function(customer) {
    return {
      managementId: customer.managementId,
      name: customer.name,
      plan: customer.plan,
      remaining: customer.remaining,
      notFound: customer.notFound,
      open: customer.open,
      lastRun: customer.lastRun === null ? null : {
        finishedAt: customer.lastRun.finishedAt,
        registered: customer.lastRun.registered
      }
    };
  });
  return {
    state: doc.journals === 'unreadable' ? 'JOURNALS_UNREADABLE' : 'OK',
    current: state.lastWorkerEnded === null || doc.basedOnRequestId === state.lastWorkerEnded,
    epoch: doc.epoch,
    seq: doc.seq,
    writtenAt: doc.writtenAt,
    list: list
  };
}

// ---------------------------------------------------------------------------
// 依頼を出す（§4.8）
// ---------------------------------------------------------------------------

function freeeBankValidRequest_(request) {
  if (!freeeBankIsObject_(request)) return false;
  if (!freeeBankIsUuid_(request.token)) return false;
  if (request.kind === 'plan') {
    if (!freeeBankHasExactKeys_(request, ['kind', 'token', 'all', 'managementId'])) return false;
    if (typeof request.all !== 'boolean') return false;
    if (request.all === true) return request.managementId === null;
    return freeeBankIsManagementId_(request.managementId);
  }
  if (request.kind === 'run') {
    if (!freeeBankHasExactKeys_(request, ['kind', 'token', 'managementId', 'count', 'seen'])) return false;
    if (!freeeBankIsManagementId_(request.managementId)) return false;
    if (!freeeBankIsPositiveInteger_(request.count)) return false;
    if (!freeeBankHasExactKeys_(request.seen, ['planId', 'sha256', 'keep', 'karibarai',
        'epoch', 'seq'])) return false;
    if (!freeeBankIsPlanId_(request.seen.planId)) return false;
    if (!freeeBankIsSha256_(request.seen.sha256)) return false;
    if (!freeeBankIsCount_(request.seen.keep) || !freeeBankIsCount_(request.seen.karibarai)) return false;
    if (!freeeBankIsUuid_(request.seen.epoch)) return false;
    return freeeBankIsPositiveInteger_(request.seen.seq);
  }
  return false;
}

function freeeBankEnqueue_(request) {
  var auth = authorizeOwner(FREEE_BANK_OPERATION_.START);
  if (!freeeBankValidRequest_(request)) return {ok: false, code: 'BAD_REQUEST'};
  return withScriptLock_(function() {
    return freeeBankEnqueueLocked_(auth, request);
  });
}

function freeeBankAuditStartFailure_(auth, requestId, detail) {
  try {
    appendAuditRowsUnlocked_([{
      type: 'FREEE_BANK_REQUEST',
      actor: auth && auth.userEmail || '',
      targetType: 'FREEE_BANK',
      targetId: requestId,
      before: '',
      after: detail,
      reason: 'WEBAPP_FAILED'
    }]);
    SpreadsheetApp.flush();
  } catch (ignored) {
    // 失敗の監査も書けないときは、元の失敗だけを返す。
  }
}

function freeeBankVerifyRequestFile_(dirs, requestId, text) {
  try {
    var files = DriveApp.getFolderById(dirs.requests).getFilesByName(String(requestId) + '.json');
    var found = [];
    while (files.hasNext()) {
      var file = files.next();
      try {
        if (file.isTrashed()) continue;
      } catch (ignored) {
        // ごみ箱かどうかが分からない候補がある時点で、1 つに決められない。
        return 'OTHER';
      }
      found.push(file);
      if (found.length > 1) return 'OTHER';
    }
    if (!found.length) return 'MISSING';
    var content = found[0].getBlob().getDataAsString('UTF-8');
    return content === text ? 'OK' : 'OTHER';
  } catch (error) {
    return 'OTHER';
  }
}

function freeeBankRecentPush_(state, entry) {
  state.recent.push(entry);
  while (state.recent.length > FREEE_BANK_RECENT_KEEP_) state.recent.shift();
}

function freeeBankEnqueueLocked_(auth, request) {
  var stateResult = freeeBankStateRead_();
  if (!stateResult.ok) return {ok: false, code: 'FREEE_BANK_STATE_INVALID'};
  var state = stateResult.state;

  for (var recentIndex = 0; recentIndex < state.recent.length; recentIndex += 1) {
    if (state.recent[recentIndex].token === request.token) {
      return {ok: true, requestId: state.recent[recentIndex].requestId, duplicate: true};
    }
  }

  var nowMs = apiClockNow_();
  var dirsResult = freeeBankDirs_(true);
  if (!dirsResult.ok) {
    return {ok: false, code: 'FREEE_BANK_NOT_READY', missing: dirsResult.missing};
  }
  var dirs = dirsResult.dirs;
  var workerId = dirsResult.workerId;

  if (state.active) {
    freeeBankSettleLocked_(state, dirs, nowMs, workerId);
    if (state.active) return {ok: false, code: 'REQUEST_ACTIVE'};
  }

  var worker = freeeBankWorker_(dirs, nowMs, workerId);
  if (worker.state !== 'ALIVE') {
    return {ok: false, code: 'WORKER_NOT_ALIVE', worker: worker.state};
  }
  if (worker.heartbeat && worker.heartbeat.busy !== null) {
    return {ok: false, code: 'WORKER_BUSY'};
  }

  var managementId = request.managementId;
  var customer = null;
  var customers = null;
  if ((request.kind === 'plan' && request.all === false) || request.kind === 'run') {
    customers = freeeBankCustomers_(dirs, state, workerId);
    if (customers.state === 'MISSING' || customers.state === 'UNREADABLE') {
      return {ok: false, code: 'CUSTOMERS_UNREADABLE'};
    }
    for (var index = 0; index < customers.list.length; index += 1) {
      if (customers.list[index].managementId === managementId) customer = customers.list[index];
    }
    if (!customer) return {ok: false, code: 'UNKNOWN_CUSTOMER'};

    if (request.kind === 'run') {
      if (customers.state === 'JOURNALS_UNREADABLE') return {ok: false, code: 'JOURNALS_UNREADABLE'};
      if (customers.current !== true) return {ok: false, code: 'CUSTOMERS_NOT_CURRENT'};
      if (customer.plan.state !== 'done' || customer.plan.planId === null ||
          customer.plan.sha256 === null) {
        return {ok: false, code: 'NOT_PLANNED'};
      }
      if (customer.open !== 0) return {ok: false, code: 'OPEN_RECORD'};
      var seen = request.seen;
      var fresh = seen.planId === customer.plan.planId &&
        seen.sha256 === customer.plan.sha256 &&
        seen.keep === customer.remaining.keep &&
        seen.karibarai === customer.remaining.karibarai &&
        seen.epoch === customers.epoch &&
        seen.seq === customers.seq;
      if (!fresh) return {ok: false, code: 'STALE_VIEW'};
      if (request.count > customer.remaining.keep + customer.remaining.karibarai) {
        return {ok: false, code: 'BAD_COUNT'};
      }
    }
  }

  var requestId = String(Utilities.getUuid()).toLowerCase();
  if (!freeeBankIsUuid_(requestId)) return {ok: false, code: 'FREEE_BANK_WRITE_FAILED'};
  var createdAt = new Date(nowMs).toISOString();
  var all = request.kind === 'plan' && request.all === true;
  var body = {
    v: 1,
    requestId: requestId,
    workerId: String(workerId),
    createdAt: createdAt,
    kind: request.kind,
    all: all,
    managementIds: all ? [] : [managementId],
    planId: request.kind === 'run' ? customer.plan.planId : null,
    planSha256: request.kind === 'run' ? customer.plan.sha256 : null,
    maxRows: request.kind === 'run' ? request.count : null
  };
  var text = JSON.stringify(body);
  try {
    if (Utilities.newBlob(text).getBytes().length > FREEE_BANK_MAX_BYTES_.request) {
      return {ok: false, code: 'FREEE_BANK_WRITE_FAILED'};
    }
  } catch (error) {
    return {ok: false, code: 'FREEE_BANK_WRITE_FAILED'};
  }

  // 監査を先に書く。書けなければ控えも依頼ファイルも作らない（G2）。
  var after = {
    requestId: requestId,
    kind: request.kind,
    all: all,
    managementId: managementId,
    planId: body.planId,
    planSha256: body.planSha256,
    maxRows: body.maxRows
  };
  if (request.kind === 'run') {
    after.remaining = {keep: customer.remaining.keep, karibarai: customer.remaining.karibarai};
  }
  try {
    appendAuditRowsUnlocked_([{
      type: 'FREEE_BANK_REQUEST',
      actor: auth.userEmail,
      targetType: 'FREEE_BANK',
      targetId: requestId,
      customerId: managementId || '',
      before: '',
      after: after,
      reason: 'WEBAPP'
    }]);
    SpreadsheetApp.flush();
  } catch (auditError) {
    throw makeCatalogError_('REQUIRED_LOG_WRITE_FAILED');
  }

  state.active = {
    requestId: requestId,
    token: request.token,
    kind: request.kind,
    all: all,
    managementId: managementId,
    planId: body.planId,
    maxRows: body.maxRows,
    createdAt: createdAt
  };
  freeeBankRecentPush_(state, {
    token: request.token,
    requestId: requestId,
    kind: request.kind,
    createdAt: createdAt,
    closed: null
  });
  try {
    freeeBankStateWrite_(state);
  } catch (stateError) {
    freeeBankAuditStartFailure_(auth, requestId, {requestId: requestId,
      failed: 'FREEE_BANK_WRITE_FAILED'});
    return {ok: false, code: 'FREEE_BANK_WRITE_FAILED'};
  }

  // **依頼ファイルは 1 回だけ。** 投げても作り直さない（F1）。
  var createError = null;
  try {
    DriveApp.getFolderById(dirs.requests).createFile(requestId + '.json', text, MimeType.PLAIN_TEXT);
  } catch (error) {
    createError = error;
  }

  var verified = freeeBankVerifyRequestFile_(dirs, requestId, text);
  if (verified === 'OK') return {ok: true, requestId: requestId, duplicate: false};
  // 作る呼び出しが投げただけでは、ファイルが無い証拠にならない（投げてから
  // 確定することがある）。確かめで 1 つ・同じ中身のとき以外は、控えを戻さず
  // 「未確認」として見張らせる。戻すと、動いている依頼を忘れて 2 つ目を出す。
  if (createError) {
    freeeBankAuditStartFailure_(auth, requestId, {requestId: requestId,
      failed: 'FREEE_BANK_START_UNCONFIRMED'});
  }
  return {ok: false, code: 'FREEE_BANK_START_UNCONFIRMED', requestId: requestId};
}

// ---------------------------------------------------------------------------
// 状態を読む・閉じる（§4.9）
// ---------------------------------------------------------------------------

function freeeBankNotDelivered_(active, worker) {
  if (!worker || !worker.heartbeat) return false;
  var heartbeat = worker.heartbeat;
  if (Date.parse(heartbeat.writtenAt) < Date.parse(active.createdAt) + FREEE_BANK_CLOSE_AFTER_MS_) {
    return false;
  }
  if (heartbeat.busy !== null) return false;
  for (var index = 0; index < heartbeat.recent.length; index += 1) {
    if (heartbeat.recent[index].requestId === active.requestId) return false;
  }
  return true;
}

function freeeBankPhase_(active, dirs, nowMs, workerId) {
  var read = freeeBankReadJson_(dirs.status, String(active.requestId) + '.json',
    FREEE_BANK_MAX_BYTES_.status,
    function(doc) { return freeeBankValidStatus_(doc, active.requestId); });
  if (read.ok) {
    if (!freeeBankFresh_('S_' + active.requestId, read.doc)) {
      return {phase: 'UNKNOWN', status: null, worker: null};
    }
    return {phase: read.doc.state, status: read.doc, worker: null};
  }
  if (read.reason === 'UNREADABLE') return {phase: 'UNKNOWN', status: null, worker: null};
  var worker = freeeBankWorker_(dirs, nowMs, workerId);
  if (freeeBankNotDelivered_(active, worker)) {
    return {phase: 'NOT_DELIVERED', status: null, worker: worker};
  }
  return {phase: 'WAITING', status: null, worker: worker};
}

function freeeBankEndAuditAfter_(active, status) {
  var after = {
    requestId: active.requestId,
    kind: active.kind,
    state: status ? status.state : 'NOT_DELIVERED',
    code: status ? status.code : null
  };
  if (status && status.result) {
    after.registered = status.result.registered;
    after.notRun = status.result.notRun;
    after.alreadyDone = status.result.alreadyDone;
    after.notFound = status.result.notFound;
    after.open = status.result.open.length;
  }
  return after;
}

function freeeBankCloseRecent_(state, requestId, closed) {
  for (var index = 0; index < state.recent.length; index += 1) {
    if (state.recent[index].requestId === requestId) state.recent[index].closed = closed;
  }
}

/**
 * 終わりの監査を、この依頼について 1 回だけ書く。
 * 監査は書けたが控えの書き込みが投げた場合、次の問い合わせで監査を繰り返さない
 * ようにスクリプトキャッシュへ印を残す。印が読めない・書けないときは、監査を
 * 書いていない可能性を残さない側（もう一度書く）に倒す。
 */
function freeeBankEndAuditOnce_(active, status, reason) {
  // 印は理由ごとに分ける。NOT_DELIVERED の監査が、同じ依頼の WORKER の
  // 監査（状態ファイルが後から届いた場合）を抑えてしまわないようにする。
  var markKey = FREEE_BANK_CACHE_.SEEN + 'END_' + active.requestId + '_' + reason;
  var cache = null;
  try { cache = CacheService.getScriptCache(); } catch (error) { cache = null; }
  if (cache) {
    try {
      if (cache.get(markKey)) return true;
    } catch (ignored) {
      // 印が読めなければ、書いたかどうかを確かめられないので監査を書き直す。
    }
  }
  try {
    appendAuditRowsUnlocked_([{
      type: 'FREEE_BANK_END',
      actor: activeUserEmail_(),
      targetType: 'FREEE_BANK',
      targetId: active.requestId,
      customerId: active.managementId || '',
      before: '',
      after: freeeBankEndAuditAfter_(active, status),
      reason: reason
    }]);
    SpreadsheetApp.flush();
  } catch (auditError) {
    return false;
  }
  if (cache) {
    try {
      cache.put(markKey, '1', FREEE_BANK_CACHE_SECONDS_.SEEN);
    } catch (ignored) {
      // 印を残せなくても監査は書けた。次はもう一度書くだけ（二重より安全側）。
    }
  }
  return true;
}

function freeeBankSettleLocked_(state, dirs, nowMs, workerId) {
  if (!state.active) return {phase: 'NONE', status: null};
  var active = state.active;
  var phase = freeeBankPhase_(active, dirs, nowMs, workerId);

  if (FREEE_BANK_END_STATES_.indexOf(phase.phase) >= 0) {
    // 監査が書けなければ控えを変えない。次の問い合わせでやり直す（F5）。
    if (!freeeBankEndAuditOnce_(active, phase.status, 'WORKER')) {
      return {phase: 'UNKNOWN', status: null};
    }
    // 控えは書き写しを変えてから書く。書けなかったときに、呼出し側の
    // 手元の state だけが閉じた形になるのを避ける。
    var ended = JSON.parse(JSON.stringify(state));
    ended.lastWorkerEnded = active.requestId;
    freeeBankCloseRecent_(ended, active.requestId, 'WORKER');
    ended.active = null;
    try {
      freeeBankStateWrite_(ended);
    } catch (stateError) {
      // 監査は書けた。控えだけ次の問い合わせで書き直す（監査は増やさない）。
      // 閉じかけだと分かるように pending を返し、OPS が横から閉じないようにする。
      return {phase: 'UNKNOWN', status: null, pending: phase.phase};
    }
    state.lastWorkerEnded = ended.lastWorkerEnded;
    state.recent = ended.recent;
    state.active = ended.active;
    return {phase: phase.phase, status: phase.status};
  }

  if (phase.phase === 'NOT_DELIVERED') {
    if (!freeeBankEndAuditOnce_(active, null, 'NOT_DELIVERED')) {
      return {phase: 'UNKNOWN', status: null};
    }
    var missed = JSON.parse(JSON.stringify(state));
    freeeBankCloseRecent_(missed, active.requestId, 'NOT_DELIVERED');
    missed.active = null;
    try {
      freeeBankStateWrite_(missed);
    } catch (stateError) {
      return {phase: 'UNKNOWN', status: null, pending: 'NOT_DELIVERED'};
    }
    state.recent = missed.recent;
    state.active = missed.active;
    return {phase: 'NOT_DELIVERED', status: null};
  }

  return {phase: phase.phase, status: phase.status};
}

function freeeBankPublicResult_(result) {
  if (result === null || result === undefined) return null;
  return {
    registered: result.registered,
    notRun: result.notRun,
    alreadyDone: result.alreadyDone,
    notFound: result.notFound,
    companies: {
      done: result.companies.done,
      stopped: result.companies.stopped,
      failed: result.companies.failed,
      notInFreee: result.companies.notInFreee
    },
    rows: {keep: result.rows.keep, karibarai: result.rows.karibarai, stop: result.rows.stop},
    open: result.open.map(function(row) {
      return {date: row.date, amount: row.amount, account: row.account};
    })
  };
}

function freeeBankStatusResponse_(base, phase, status, worker) {
  return {
    requestId: base.requestId,
    kind: base.kind,
    all: base.all === undefined ? null : base.all,
    managementId: base.managementId === undefined ? null : base.managementId,
    phase: phase,
    code: status && status.code !== undefined ? status.code : null,
    overdue: status ? status.overdue === true : false,
    startedAt: status && status.startedAt ? status.startedAt : null,
    finishedAt: status && status.finishedAt ? status.finishedAt : null,
    progress: status ? status.progress : null,
    result: status ? freeeBankPublicResult_(status.result) : null,
    worker: worker || null
  };
}

function freeeBankStatus_(requestId) {
  var wanted = String(requestId);
  if (!freeeBankIsUuid_(wanted)) return {phase: 'NONE'};
  var stateResult = freeeBankStateRead_();
  if (!stateResult.ok) return {phase: 'UNKNOWN', code: 'FREEE_BANK_STATE_INVALID'};
  var dirsResult = freeeBankDirs_(false);
  if (!dirsResult.ok) return {phase: 'UNKNOWN', code: 'FREEE_BANK_NOT_READY'};
  var dirs = dirsResult.dirs;
  var workerId = dirsResult.workerId;
  var state = stateResult.state;
  var nowMs = apiClockNow_();

  if (state.active && state.active.requestId === wanted) {
    var active = state.active;
    var phase = freeeBankPhase_(active, dirs, nowMs, workerId);
    var isEnd = FREEE_BANK_END_STATES_.indexOf(phase.phase) >= 0;
    if (!isEnd && phase.phase !== 'NOT_DELIVERED') {
      var workerState = null;
      if (phase.phase === 'WAITING') workerState = phase.worker ? phase.worker.state : null;
      else if (FREEE_BANK_ACTIVE_STATES_.indexOf(phase.phase) >= 0) {
        workerState = freeeBankWorker_(dirs, nowMs, workerId).state;
      }
      return freeeBankStatusResponse_(active, phase.phase, phase.status, workerState);
    }

    var settled = withScriptLock_(function() {
      var latest = freeeBankStateRead_();
      if (!latest.ok) return {phase: 'UNKNOWN', status: null, code: 'FREEE_BANK_STATE_INVALID'};
      if (!latest.state.active || latest.state.active.requestId !== wanted) {
        return {phase: phase.phase, status: phase.status, worker: null};
      }
      return freeeBankSettleLocked_(latest.state, dirs, nowMs, workerId);
    });
    var settledWorker = null;
    if (FREEE_BANK_ACTIVE_STATES_.indexOf(settled.phase) >= 0) {
      settledWorker = freeeBankWorker_(dirs, nowMs, workerId).state;
    }
    var response = freeeBankStatusResponse_(active, settled.phase, settled.status, settledWorker);
    if (settled.code) response.code = settled.code;
    return response;
  }

  var entry = null;
  for (var index = 0; index < state.recent.length; index += 1) {
    if (state.recent[index].requestId === wanted) entry = state.recent[index];
  }
  if (!entry) return {phase: 'NONE'};
  var base = {requestId: entry.requestId, kind: entry.kind};
  if (entry.closed === 'NOT_DELIVERED') {
    return freeeBankStatusResponse_(base, 'NOT_DELIVERED', null, null);
  }

  var read = freeeBankReadJson_(dirs.status, wanted + '.json',
    FREEE_BANK_MAX_BYTES_.status,
    function(doc) { return freeeBankValidStatus_(doc, wanted); });
  if (entry.closed === 'OPS' && !read.ok && read.reason === 'MISSING') {
    return freeeBankStatusResponse_(base, 'CLOSED_BY_OPS', null, null);
  }
  if (read.ok) return freeeBankStatusResponse_(base, read.doc.state, read.doc, null);
  return freeeBankStatusResponse_(base, 'UNKNOWN', null, null);
}

// ---------------------------------------------------------------------------
// 一覧（§4.10）
// ---------------------------------------------------------------------------

function freeeBankOverview_() {
  authorizeOwner(FREEE_BANK_OPERATION_.OVERVIEW);
  var dirsResult = freeeBankDirs_(false);
  if (!dirsResult.ok) {
    return {ok: false, code: 'FREEE_BANK_NOT_READY', missing: dirsResult.missing};
  }
  var dirs = dirsResult.dirs;
  var stateResult = freeeBankStateRead_();
  if (!stateResult.ok) return {ok: false, code: 'FREEE_BANK_STATE_INVALID'};

  var nowMs = apiClockNow_();
  var worker = freeeBankWorker_(dirs, nowMs, dirsResult.workerId);
  var active = null;
  if (stateResult.state.active) {
    active = freeeBankStatus_(stateResult.state.active.requestId);
  }

  var latest = freeeBankStateRead_();
  if (!latest.ok) return {ok: false, code: 'FREEE_BANK_STATE_INVALID'};
  var customers = freeeBankCustomers_(dirs, latest.state, dirsResult.workerId);

  return {
    ok: true,
    worker: {
      state: worker.state,
      lastSeenAt: worker.lastSeenAt,
      busy: Boolean(worker.heartbeat && worker.heartbeat.busy !== null)
    },
    customers: {
      state: customers.state,
      current: customers.current,
      epoch: customers.epoch,
      seq: customers.seq,
      writtenAt: customers.writtenAt,
      list: customers.list
    },
    active: active
  };
}

// ---------------------------------------------------------------------------
// 運用関数（§4.12。見るだけ → 利用者の許可 → 書く）
// ---------------------------------------------------------------------------

function freeeBankFindRootFolderByName_(folderName) {
  var root = DriveApp.getRootFolder();
  var folders = root.getFoldersByName(String(folderName));
  var found = [];
  while (folders.hasNext()) {
    var folder = folders.next();
    try {
      if (folder.isTrashed()) continue;
    } catch (ignored) {
      // ごみ箱かどうかが分からないフォルダは、決められないので null。
      return null;
    }
    found.push(folder);
  }
  return found.length === 1 ? found[0] : null;
}

function freeeBankCurrentSettings_() {
  try {
    var properties = PropertiesService.getScriptProperties();
    return {
      queue: String(properties.getProperty(FREEE_BANK_PROPERTIES_.QUEUE_FOLDER) || ''),
      worker: String(properties.getProperty(FREEE_BANK_PROPERTIES_.WORKER_ID) || '')
    };
  } catch (error) {
    return {queue: '', worker: ''};
  }
}

function opsFreeeBankPrepare(folderName, workerId, apply) {
  var auth = authorizeOwner(FREEE_BANK_OPERATION_.PREPARE_OPS);
  if (!freeeBankIsUuid_(workerId)) return {ok: false, missing: ['WORKER_ID'], action: null};

  var folder;
  try {
    folder = freeeBankFindRootFolderByName_(folderName);
  } catch (error) {
    folder = null;
  }
  if (!folder) return {ok: false, missing: ['QUEUE_FOLDER'], action: null};

  var resolved = freeeBankResolveQueue_(folder, workerId);
  if (!resolved.ok) return {ok: false, missing: resolved.missing, action: null};

  var settings = freeeBankCurrentSettings_();
  var action;
  if (settings.queue === resolved.dirs.queue && settings.worker === workerId) action = 'ALREADY_SET';
  else if (!settings.queue && !settings.worker) action = 'SET';
  else action = 'CHANGE';

  if (apply !== true) return {ok: true, missing: [], action: action};
  if (action === 'ALREADY_SET') return {ok: true, missing: [], action: action};

  // 状態の読み直しから書込み・読み返しまでを 1 つのロックの中で行う。
  // ロックの外で決めた action は使わず、中で読み直して決め直す。
  return withScriptLock_(function() {
    var current = freeeBankCurrentSettings_();
    var lockedAction;
    if (current.queue === resolved.dirs.queue && current.worker === workerId) lockedAction = 'ALREADY_SET';
    else if (!current.queue && !current.worker) lockedAction = 'SET';
    else lockedAction = 'CHANGE';
    // ロックを待つ間に設定が変わっていたら、見せた action のままでは書かない。
    // 中の ALREADY_SET も「変わった」の一種（外で ALREADY_SET なら既に返している）。
    if (lockedAction !== action) return {ok: false, code: 'ACTION_CHANGED', action: lockedAction};
    if (lockedAction === 'ALREADY_SET') return {ok: true, missing: [], action: lockedAction};

    var state = freeeBankStateRead_();
    if (!state.ok) return {ok: false, code: 'FREEE_BANK_STATE_INVALID', action: lockedAction};
    if (lockedAction === 'CHANGE' && state.state.active) {
      return {ok: false, missing: ['ACTIVE'], action: lockedAction};
    }

    try {
      appendAuditRowsUnlocked_([{
        type: 'FREEE_BANK_PREPARE',
        actor: auth.userEmail,
        targetType: 'SETTING',
        targetId: 'FREEE_BANK',
        before: '',
        after: {action: lockedAction},
        reason: 'PREPARE'
      }]);
      SpreadsheetApp.flush();
    } catch (auditError) {
      throw makeCatalogError_('REQUIRED_LOG_WRITE_FAILED');
    }

    var writer = PropertiesService.getScriptProperties();
    writer.setProperty(FREEE_BANK_PROPERTIES_.QUEUE_FOLDER, resolved.dirs.queue);
    writer.setProperty(FREEE_BANK_PROPERTIES_.WORKER_ID, workerId);
    if (String(writer.getProperty(FREEE_BANK_PROPERTIES_.QUEUE_FOLDER)) !== resolved.dirs.queue ||
        String(writer.getProperty(FREEE_BANK_PROPERTIES_.WORKER_ID)) !== workerId) {
      throw new Error('FREEE_BANK_PREPARE_UNCONFIRMED');
    }
    return {ok: true, missing: [], action: lockedAction};
  });
}

function opsFreeeBankCheck() {
  authorizeOwner(FREEE_BANK_OPERATION_.CHECK_OPS);
  var stateResult = freeeBankStateRead_();
  var dirsResult = freeeBankDirs_(false);
  if (!stateResult.ok) {
    return {ok: true, ready: false, missing: ['STATE_INVALID'], worker: 'STOPPED',
      customers: {state: 'UNREADABLE', current: false, count: 0}, active: null};
  }
  if (!dirsResult.ok) {
    return {ok: true, ready: false, missing: dirsResult.missing, worker: 'STOPPED',
      customers: {state: 'MISSING', current: false, count: 0}, active: null};
  }
  var dirs = dirsResult.dirs;
  var nowMs = apiClockNow_();
  var worker = freeeBankWorker_(dirs, nowMs, dirsResult.workerId);
  // 読むだけ。freeeBankStatus_ は終わりを見つけると控えを書くので使わない。
  var active = stateResult.state.active ?
    freeeBankPhase_(stateResult.state.active, dirs, nowMs, dirsResult.workerId).phase : null;
  var customers = freeeBankCustomers_(dirs, stateResult.state, dirsResult.workerId);
  return {
    ok: true,
    ready: true,
    missing: [],
    worker: worker.state,
    customers: {state: customers.state, current: customers.current, count: customers.list.length},
    active: active
  };
}

function opsFreeeBankCloseActive(expectedRequestId, apply) {
  var auth = authorizeOwner(FREEE_BANK_OPERATION_.CLOSE_OPS);
  var stateResult = freeeBankStateRead_();
  if (!stateResult.ok) return {ok: false, code: 'FREEE_BANK_STATE_INVALID'};
  if (!stateResult.state.active) return {ok: true, active: null, applied: false};

  var active = stateResult.state.active;
  var shownDirs = freeeBankDirs_(false);
  var shownPhase = shownDirs.ok ?
    freeeBankPhase_(active, shownDirs.dirs, apiClockNow_(), shownDirs.workerId).phase : 'UNKNOWN';
  var shown = {requestId: active.requestId, kind: active.kind, createdAt: active.createdAt,
    phase: shownPhase};
  if (apply !== true) return {ok: true, active: shown, applied: false};

  return withScriptLock_(function() {
    var latest = freeeBankStateRead_();
    if (!latest.ok) return {ok: false, code: 'FREEE_BANK_STATE_INVALID'};
    if (!latest.state.active) return {ok: true, active: null, applied: false};
    if (latest.state.active.requestId !== expectedRequestId) {
      return {ok: false, code: 'ACTIVE_CHANGED'};
    }

    var dirsResult = freeeBankDirs_(false);
    if (dirsResult.ok) {
      var settled = freeeBankSettleLocked_(latest.state, dirsResult.dirs, apiClockNow_(),
        dirsResult.workerId);
      // 終わりの監査は書けたが控えを書けていない。次の問い合わせが書き直すので、
      // ここで OPS として閉じてしまうと、その終わりを取りこぼす。
      if (settled.pending) return {ok: false, code: 'SETTLE_PENDING'};
      // 読めて動いている依頼は、OPS では閉じない。
      if (FREEE_BANK_ACTIVE_STATES_.indexOf(settled.phase) >= 0) {
        return {ok: false, code: 'STILL_RUNNING', phase: settled.phase};
      }
      if (!latest.state.active) {
        return {ok: true, applied: false, settled: settled.phase};
      }
    }

    var current = latest.state.active;
    if (apiClockNow_() < Date.parse(current.createdAt) + FREEE_BANK_CLOSE_AFTER_MS_) {
      // まだ若い依頼は見張り役が拾えるかもしれない。閉じない。
      return {ok: false, code: 'TOO_EARLY'};
    }

    try {
      appendAuditRowsUnlocked_([{
        type: 'FREEE_BANK_END',
        actor: auth.userEmail,
        targetType: 'FREEE_BANK',
        targetId: current.requestId,
        customerId: current.managementId || '',
        before: '',
        after: {requestId: current.requestId, kind: current.kind, state: 'CLOSED_BY_OPS'},
        reason: 'OPS'
      }]);
      SpreadsheetApp.flush();
    } catch (auditError) {
      throw makeCatalogError_('REQUIRED_LOG_WRITE_FAILED');
    }
    freeeBankCloseRecent_(latest.state, current.requestId, 'OPS');
    latest.state.active = null;
    freeeBankStateWrite_(latest.state);
    return {ok: true, applied: true, closed: {requestId: current.requestId, kind: current.kind}};
  });
}

function freeeBankSweepUuidName_(name) {
  var text = String(name);
  if (text.length !== 41 || text.slice(-5) !== '.json') return '';
  var id = text.slice(0, 36);
  return freeeBankIsUuid_(id) ? id : '';
}

function opsFreeeBankSweep(apply) {
  var auth = authorizeOwner(FREEE_BANK_OPERATION_.SWEEP_OPS);
  var dirsResult = freeeBankDirs_(true);
  if (!dirsResult.ok) {
    return {ok: false, code: 'FREEE_BANK_NOT_READY', missing: dirsResult.missing};
  }
  var dirs = dirsResult.dirs;
  var stateResult = freeeBankStateRead_();
  if (!stateResult.ok) return {ok: false, code: 'FREEE_BANK_STATE_INVALID'};
  var activeId = stateResult.state.active ? stateResult.state.active.requestId : '';
  var cutoff = apiClockNow_() - FREEE_BANK_SWEEP_AGE_MS_;

  var requestFolder;
  try {
    requestFolder = DriveApp.getFolderById(dirs.requests);
  } catch (error) {
    return {ok: false, code: 'FREEE_BANK_NOT_READY', missing: ['QUEUE_FOLDER']};
  }

  var targets = [];
  var requests = requestFolder.getFiles();
  while (requests.hasNext()) {
    var file = requests.next();
    var name = String(file.getName());
    var requestId = freeeBankSweepUuidName_(name);
    if (!requestId || requestId === activeId) continue;
    var statusRead = freeeBankReadJson_(dirs.status, name, FREEE_BANK_MAX_BYTES_.status,
      function(doc) { return freeeBankValidStatus_(doc, requestId); });
    if (statusRead.ok) {
      if (FREEE_BANK_END_STATES_.indexOf(statusRead.doc.state) < 0) continue;
      var finishedMs = statusRead.doc.finishedAt === null ? NaN : Date.parse(statusRead.doc.finishedAt);
      if (isFinite(finishedMs) && finishedMs < cutoff) {
        targets.push({requestId: requestId, request: file, trashStatus: true});
      }
      continue;
    }
    if (statusRead.reason !== 'MISSING') continue;
    var createdMs = NaN;
    try {
      if (file.getSize() <= FREEE_BANK_MAX_BYTES_.request) {
        var body = JSON.parse(file.getBlob().getDataAsString('UTF-8'));
        createdMs = Date.parse(body && body.createdAt);
      }
    } catch (ignored) {
      createdMs = NaN;
    }
    if (isFinite(createdMs) && createdMs < cutoff) {
      targets.push({requestId: requestId, request: file, trashStatus: false});
    }
  }

  if (apply === true && targets.length) {
    // 数えるときと消すときで控えが変わるかもしれない。ロックの中では
    // 読み直し・対象の絞り込み・監査だけを行い、その間に動き出した依頼は消さない。
    // ごみ箱へ入れるのはロックを外した後（対象はどれも 90 日より古い）。
    var swept = withScriptLock_(function() {
      var latest = freeeBankStateRead_();
      if (!latest.ok) return {ok: false, code: 'FREEE_BANK_STATE_INVALID'};
      var activeNow = latest.state.active ? latest.state.active.requestId : '';
      var todo = [];
      for (var targetIndex = 0; targetIndex < targets.length; targetIndex += 1) {
        if (targets[targetIndex].requestId !== activeNow) todo.push(targets[targetIndex]);
      }
      if (!todo.length) return {ok: true, count: 0, applied: true, todo: []};

      try {
        appendAuditRowsUnlocked_([{
          type: 'FREEE_BANK_SWEEP',
          actor: auth.userEmail,
          targetType: 'FREEE_BANK',
          targetId: 'SWEEP',
          before: '',
          after: {count: todo.length},
          reason: 'SWEEP'
        }]);
        SpreadsheetApp.flush();
      } catch (auditError) {
        throw makeCatalogError_('REQUIRED_LOG_WRITE_FAILED');
      }
      return {ok: true, count: todo.length, applied: true, todo: todo};
    });
    if (!swept.ok) return swept;

    var trashList = swept.todo;
    for (var index = 0; index < trashList.length; index += 1) {
      try { trashList[index].request.setTrashed(true); } catch (ignored) { /* 次の 1 件へ */ }
      if (!trashList[index].trashStatus) continue;
      try {
        var statusFiles = DriveApp.getFolderById(dirs.status)
          .getFilesByName(trashList[index].requestId + '.json');
        while (statusFiles.hasNext()) {
          var statusFile = statusFiles.next();
          try { if (!statusFile.isTrashed()) statusFile.setTrashed(true); } catch (ignored) { /* 次へ */ }
        }
      } catch (ignored) {
        // 状態のファイルを消せなくても、依頼ファイルは消えた。
      }
    }
    return {ok: true, count: trashList.length, applied: true};
  }

  return {ok: true, count: targets.length, applied: apply === true};
}
