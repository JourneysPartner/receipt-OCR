'use strict';

/**
 * 現金レシートの起動と状態（仕様 `spec_cash_integration.md` §6.2〜§6.4・§6.8）。
 *
 * **`jobs.run` は 1 回だけ。** 200 以外・例外・読めない返事のどれでも送り直さない
 * （届いていれば 2 つ目の実行＝二重の記帳になる）。
 *
 * **画面から来た値は使わない。** 起動の入口は顧客 ID だけを受け取り、フォルダ・
 * 出納帳・ジョブ名はマスターの「現金レシート」タブとスクリプトプロパティから取り、
 * サーバーで確かめ直す（C7・C14）。
 *
 * **状態を聞く道は Sheets を読まない。** 記帳中はキャッシュの execution 名だけで
 * 答える（C11）。
 *
 * **トークン・API の本文・execution／operation の名前・ID を、返す値・ログ・
 * 例外・監査に出さない（C13）。**
 */

var CASH_RUN_API_BASE_ = 'https://run.googleapis.com/v2/';
var CASH_RUN_STATUS_TAB_ = '実行状況';
var CASH_RUN_STATUS_HEADERS_ = Object.freeze([
  'claimId', 'execution', 'requestId', 'startedAt', 'heartbeatAt', 'state', 'summary', 'finishedAt'
]);
var CASH_RUN_STARTING_TTL_MS_ = 600000;
var CASH_RUN_CACHE_PREFIX_ = 'CASH_RUN_V1_';
var CASH_RUN_CACHE_SECONDS_ = 3600;
var CASH_RUN_REQUEST_ID_PATTERN_ = /^[0-9a-f-]{36}$/;
var CASH_RUN_LABEL_PATTERN_ = /^[A-Za-z0-9_-]{0,40}$/;
var CASH_RUN_EXECUTION_PATTERN_ =
  /^projects\/[^\/]+\/locations\/[^\/]+\/jobs\/[^\/]+\/executions\/[a-z0-9][a-z0-9-]{0,62}$/;
var CASH_RUN_OPERATION_PATTERN_ =
  /^projects\/[^\/]+\/locations\/[^\/]+\/operations\/[A-Za-z0-9_-]+$/;
var CASH_RUN_SHORT_NAME_PATTERN_ = /^[a-z0-9][a-z0-9-]{0,62}$/;

var CASH_OVERVIEW_MAX_FOLDERS_ = 100;
var CASH_OVERVIEW_MAX_FILES_ = 3000;
var CASH_OVERVIEW_MIMES_ = Object.freeze(['image/jpeg', 'image/png', 'application/pdf']);
var CASH_OVERVIEW_DONE_PREFIXES_ = Object.freeze(['[済]', '【済】', '【重複】']);
var CASH_OVERVIEW_SHORTCUT_MIME_ = 'application/vnd.google-apps.shortcut';
var CASH_OVERVIEW_LOG_TAB_ = '処理管理';
var CASH_OVERVIEW_LOG_MAX_ROWS_ = 20000;
var CASH_OVERVIEW_REVIEW_STATUS_ = 'manual_entry';

var CASH_RUN_OPERATION_ = Object.freeze({
  START: 'WEBAPP:現金レシートの記帳',
  STATUS: 'WEBAPP:現金レシートの状態',
  OVERVIEW: 'WEBAPP:現金レシートの一覧',
  START_OPS: 'OPS:現金レシートの記帳'
});

// ---------------------------------------------------------------------------
// Cloud Run Admin API（§6.8 の 4）
// ---------------------------------------------------------------------------

/**
 * API を 1 回呼ぶ。例外にせず `{status, json}` を返す（`fetch` が投げたら status 0）。
 * `path` は呼ぶ側が、プロパティのジョブか、型と頭を確かめた名前からだけ作る。
 */
function cashRunApi_(method, path, body) {
  var params = {
    method: String(method || 'get'),
    contentType: 'application/json',
    headers: {Authorization: 'Bearer ' + ScriptApp.getOAuthToken()},
    muteHttpExceptions: true
  };
  if (body !== null && body !== undefined) params.payload = JSON.stringify(body);
  var response;
  try {
    response = UrlFetchApp.fetch(CASH_RUN_API_BASE_ + String(path), params);
  } catch (error) {
    return {status: 0, json: null};
  }
  var status = 0;
  try {
    status = Number(response.getResponseCode());
  } catch (ignored) {
    status = 0;
  }
  var json = null;
  try {
    var text = response.getContentText();
    if (text !== null && text !== undefined && String(text).replace(/\s+/g, '') !== '') {
      json = JSON.parse(String(text));
    }
  } catch (ignored) {
    json = null;
  }
  return {status: status, json: json};
}

/** ジョブの `projects/<P>/locations/<R>/` の頭（operation の所属を確かめる）。 */
function cashRunScopePrefix_(jobResource) {
  var match = /^(projects\/[^\/]+\/locations\/[^\/]+)\/jobs\/[^\/]+$/.exec(String(jobResource || ''));
  return match ? match[1] + '/' : '';
}

/**
 * 返事から execution の名前を取る（§6.7 の 1）。`metadata.name` → `response.name` の順。
 * 型に当たり、かつ `jobResource + '/executions/'` で始まるものだけ。
 */
function cashExecutionNameFrom_(json, jobResource) {
  if (!json || typeof json !== 'object' || !jobResource) return '';
  var candidates = [];
  if (json.metadata && typeof json.metadata === 'object') candidates.push(json.metadata.name);
  if (json.response && typeof json.response === 'object') candidates.push(json.response.name);
  var prefix = String(jobResource) + '/executions/';
  for (var index = 0; index < candidates.length; index += 1) {
    var name = candidates[index];
    if (typeof name !== 'string' || name === '') continue;
    if (!CASH_RUN_EXECUTION_PATTERN_.test(name)) continue;
    if (name.indexOf(prefix) !== 0) continue;
    return name;
  }
  return '';
}

/** `executions.get` の返事から終わりの状態を読む（§6.7 の 2）。 */
function cashExecutionStateFromBody_(body) {
  if (!body || typeof body !== 'object') return 'UNKNOWN';
  var completed = null;
  if (Array.isArray(body.conditions)) {
    for (var index = 0; index < body.conditions.length; index += 1) {
      var condition = body.conditions[index];
      if (condition && condition.type === 'Completed') completed = condition;
    }
  }
  if (completed) {
    if (completed.state === 'CONDITION_SUCCEEDED') return 'SUCCEEDED';
    if (completed.state === 'CONDITION_FAILED') return 'FAILED';
  }
  if (body.completionTime) {
    var taskCount = Number(body.taskCount);
    var succeededCount = Number(body.succeededCount);
    if (isFinite(taskCount) && taskCount >= 1 && succeededCount === taskCount) return 'SUCCEEDED';
    return 'FAILED';
  }
  return 'RUNNING';
}

function cashExecutionStateFromGet_(executionName) {
  var response = cashRunApi_('get', executionName, null);
  if (!(response.status >= 200 && response.status < 300)) return 'UNKNOWN';
  return cashExecutionStateFromBody_(response.json);
}

/**
 * 実行か operation の名前を状態へ（§6.8 の 6）。
 * 型か頭が合わない名前は **API を呼ばずに** `UNKNOWN`。
 */
function cashExecutionState_(name, jobResource) {
  var wanted = typeof name === 'string' ? name : '';
  var job = typeof jobResource === 'string' ? jobResource : '';
  if (!job) return {state: 'UNKNOWN', executionName: ''};
  var executionPrefix = job + '/executions/';
  if (CASH_RUN_EXECUTION_PATTERN_.test(wanted) && wanted.indexOf(executionPrefix) === 0) {
    return {state: cashExecutionStateFromGet_(wanted), executionName: wanted};
  }
  var scopePrefix = cashRunScopePrefix_(job);
  if (CASH_RUN_OPERATION_PATTERN_.test(wanted) && scopePrefix &&
      wanted.indexOf(scopePrefix) === 0) {
    var operation = cashRunApi_('get', wanted, null);
    if (!(operation.status >= 200 && operation.status < 300)) {
      return {state: 'UNKNOWN', executionName: ''};
    }
    var resolved = cashExecutionNameFrom_(operation.json, job);
    if (!resolved) return {state: 'UNKNOWN', executionName: ''};
    return {state: cashExecutionStateFromGet_(resolved), executionName: resolved};
  }
  return {state: 'UNKNOWN', executionName: ''};
}

// ---------------------------------------------------------------------------
// キャッシュ（§6.8 の 7.4・8.2）
// ---------------------------------------------------------------------------

function cashRunCacheKey_(customerId) {
  return CASH_RUN_CACHE_PREFIX_ + String(customerId);
}

function cashRunCacheGet_(customerId) {
  try {
    var raw = CacheService.getScriptCache().get(cashRunCacheKey_(customerId));
    if (!raw) return null;
    var parsed = JSON.parse(String(raw));
    if (!parsed || typeof parsed !== 'object') return null;
    var name = typeof parsed.name === 'string' ? parsed.name : '';
    if (!name) return null;
    return {
      name: name,
      requestId: typeof parsed.requestId === 'string' ? parsed.requestId : '',
      startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : ''
    };
  } catch (error) {
    return null;
  }
}

function cashRunCachePut_(customerId, value) {
  try {
    CacheService.getScriptCache().put(cashRunCacheKey_(customerId), JSON.stringify({
      name: String(value && value.name || ''),
      requestId: String(value && value.requestId || ''),
      startedAt: String(value && value.startedAt || '')
    }), CASH_RUN_CACHE_SECONDS_);
  } catch (ignored) {
    // キャッシュが使えなくても、起動と状態は行の値で動く。
  }
}

function cashRunCacheRemove_(customerId) {
  try {
    CacheService.getScriptCache().remove(cashRunCacheKey_(customerId));
  } catch (ignored) {
    // 消せなくても、締めの 1 回の守り（K が RUNNING の行にだけ書く）が残る。
  }
}

// ---------------------------------------------------------------------------
// 起動（§6.8 の 7）
// ---------------------------------------------------------------------------

/** 送る環境変数はこの 6 つちょうど・この順（§6.8 の 7.3.8）。 */
function cashRunEnv_(customerId, cashFolderId, cashbookId, requestId) {
  var label = CASH_RUN_LABEL_PATTERN_.test(String(customerId)) ? String(customerId) : '';
  return [
    {name: 'RUN_MODE', value: 'prod'},
    {name: 'TARGET_SCOPE', value: 'direct'},
    {name: 'TARGET_FOLDER_ID', value: String(cashFolderId)},
    {name: 'TARGET_CASHBOOK_ID', value: String(cashbookId)},
    {name: 'TARGET_LABEL', value: label},
    {name: 'RUN_REQUEST_ID', value: String(requestId)}
  ];
}

/**
 * 現金の記帳を始める（§6.8 の 7）。失敗は `{ok:false, code}` で返す。
 * 監査が書けないときだけ `REQUIRED_LOG_WRITE_FAILED` を投げる（C8）。
 */
function startCashRun_(customerId, operation) {
  var auth = authorizeOwner(operation || CASH_RUN_OPERATION_.START);
  loadSettingsFromProperties();
  var readiness = cashReadiness_();
  if (!readiness.ready) {
    return {ok: false, code: 'CASH_NOT_READY', missing: readiness.missing};
  }
  var jobResource = cashProperty_(CASH_PROPERTIES_.JOB_RESOURCE);
  if (!CASH_JOB_RESOURCE_PATTERN_.test(jobResource)) {
    return {ok: false, code: 'CASH_NOT_READY'};
  }
  var customerResult = cashCustomerFor_(String(customerId));
  if (!customerResult.ok) {
    return {ok: false, code: customerResult.code === 'CASH_NOT_READY' ?
      'CASH_NOT_REGISTERED' : customerResult.code};
  }
  var customer = customerResult.customer;
  if (customer.isActive !== true) return {ok: false, code: 'CASH_NOT_REGISTERED'};
  if (customer.customerCategory !== CUSTOMER_CATEGORY.INDIVIDUAL) {
    return {ok: false, code: 'CASH_CORPORATE_UNSUPPORTED'};
  }

  var reason = operation === CASH_RUN_OPERATION_.START_OPS ? 'OPS' : 'WEBAPP';
  var locked = withScriptLock_(function() {
    return cashStartLocked_(auth, customer, jobResource, reason);
  });
  if (locked && locked.ok === true) {
    cashRunCachePut_(String(customer.customerId), {
      name: locked.executionName,
      requestId: locked.requestId,
      startedAt: locked.startedAt
    });
    return {ok: true, state: 'RUNNING', startedAt: locked.startedAt};
  }
  var result = {ok: false, code: locked && locked.code ? locked.code : 'CASH_START_FAILED'};
  if (locked && locked.status !== undefined) result.status = locked.status;
  if (locked && locked.missing) result.missing = locked.missing;
  return result;
}

function cashStartLocked_(auth, customer, jobResource, reason) {
  var master = masterSpreadsheet_();
  var spreadsheetId = String(master.getId());
  var fresh;
  try {
    fresh = cashRowsFresh_();
  } catch (error) {
    return {ok: false, code: 'CASH_TAB_INVALID'};
  }
  var wanted = String(customer.customerId).toLowerCase();
  var matches = fresh.rows.filter(function(row) {
    return registrationTrim_(registrationNfkc_(row.values[0])).toLowerCase() === wanted;
  });
  if (matches.length === 0) return {ok: false, code: 'CASH_NOT_REGISTERED'};
  if (matches.length > 1) return {ok: false, code: 'CASH_TAB_INVALID'};

  var rowNumber = matches[0].rowNumber;
  var values = padRowValues_(matches[0].values, CASH_HEADERS_.length);
  var cashFolderId = registrationTrim_(registrationNfkc_(values[2]));
  var cashbookId = registrationTrim_(registrationNfkc_(values[3]));
  if (!cashTruthy_(values[1]) || !CASH_ID_PATTERN_.test(cashFolderId) ||
      !CASH_ID_PATTERN_.test(cashbookId)) {
    return {ok: false, code: 'CASH_NOT_REGISTERED'};
  }

  // **C と D を確かめ直す（C7・C14）。** 要求の ID は開かない。
  var verified = cashVerifyRequest_({customerId: String(customer.customerId),
    cashFolderId: cashFolderId});
  if (!verified.ok) return {ok: false, code: verified.code || 'CASH_NOT_REGISTERED'};
  var cashbookFolderId = cashProperty_(CASH_PROPERTIES_.CASHBOOK_FOLDER);
  var bookParent = cashFileParent_(cashbookId);
  if (!cashbookFolderId || !bookParent ||
      String(bookParent.getId()) !== String(cashbookFolderId)) {
    return {ok: false, code: 'CASHBOOK_AMBIGUOUS'};
  }

  var state = registrationTrim_(registrationNfkc_(values[10]));
  // **知らない K では起動しない**（§6.9 の 5・C6）。小文字の `running` や
  // 手で打ち間違えた値は、動いているかもしれないので fail-closed。
  var knownStates = ['', 'DONE', 'FAILED', 'START_FAILED', 'RUNNING', 'STARTING'];
  if (knownStates.indexOf(state) < 0) {
    return {ok: false, code: 'CASH_ALREADY_RUNNING'};
  }
  if (state === 'RUNNING') {
    var current = cashExecutionState_(registrationTrim_(registrationNfkc_(values[8])), jobResource);
    if (current.state === 'RUNNING' || current.state === 'UNKNOWN') {
      return {ok: false, code: 'CASH_ALREADY_RUNNING'};
    }
    var settled;
    try {
      settled = cashFinalizeLocked_(customer.customerId,
        registrationTrim_(registrationNfkc_(values[7])), current.state, current.executionName);
    } catch (error) {
      return {ok: false, code: 'CASH_ALREADY_RUNNING'};
    }
    if (!settled) return {ok: false, code: 'CASH_ALREADY_RUNNING'};
    values = padRowValues_(settled, CASH_HEADERS_.length);
    state = registrationTrim_(registrationNfkc_(values[10]));
    if (state === 'RUNNING' || state === 'STARTING') {
      return {ok: false, code: 'CASH_ALREADY_RUNNING'};
    }
  } else if (state === 'STARTING') {
    var startedMs = new Date(registrationTrim_(registrationNfkc_(values[9]))).getTime();
    if (isFinite(startedMs) && apiClockNow_() - startedMs < CASH_RUN_STARTING_TTL_MS_) {
      return {ok: false, code: 'CASH_ALREADY_RUNNING'};
    }
    // **10 分を過ぎた STARTING は、進む前に締めを通す**（§6.9 の 2）。
    // 「実行状況」を 1 回読み、まだ動いている（行が running）・締められないなら
    // 譲る。ここで抜ければ起動の書き込みも `fetch` もしない。
    var closed;
    try {
      closed = cashFinalizeLocked_(customer.customerId,
        registrationTrim_(registrationNfkc_(values[7])), 'UNKNOWN', '');
    } catch (error) {
      return {ok: false, code: 'CASH_ALREADY_RUNNING'};
    }
    if (!closed) return {ok: false, code: 'CASH_ALREADY_RUNNING'};
    values = padRowValues_(closed, CASH_HEADERS_.length);
    state = registrationTrim_(registrationNfkc_(values[10]));
    if (state === 'RUNNING' || state === 'STARTING') {
      return {ok: false, code: 'CASH_ALREADY_RUNNING'};
    }
  }

  // **出納帳がこの顧客のものか確かめる**（D7・D8）。K の状態を全部通った後・
  // `requestId` を作る前。印が無く名前と置き場が合えば、監査を先に書いて付ける。
  // 数え（`cashOverview_`）と同じく、O まで見える 17 幅の行を渡す（§4.4 の 2）。
  var link = cashCashbookLink_(customer, fresh.rows,
    padRowValues_(matches[0].values, CASH_ROW_WIDTH_), cashbookId);
  if (link.state === CASH_LINK_STATE_.OK) {
    // そのまま進む。
  } else if (link.state === CASH_LINK_STATE_.UNMARKED) {
    var marked = cashMarkCashbook_(auth, customer, cashbookId, reason);
    if (!marked.ok) return {ok: false, code: marked.code};
  } else if (link.state === CASH_LINK_STATE_.UNREADABLE) {
    return {ok: false, code: 'CASHBOOK_AMBIGUOUS'};
  } else {
    return {ok: false, code: 'CASHBOOK_LINK_MISMATCH'};
  }

  var requestId = String(Utilities.getUuid()).toLowerCase();
  if (!CASH_RUN_REQUEST_ID_PATTERN_.test(requestId)) {
    return {ok: false, code: 'CASH_START_FAILED'};
  }
  // **監査を先に書く。** 書けなければ行も書かず、`fetch` も呼ばない（C8）。
  try {
    appendAuditRowsUnlocked_([{
      type: 'CASH_RUN_START',
      actor: auth.userEmail,
      targetType: 'CUSTOMER',
      targetId: customer.customerId,
      customerId: customer.customerId,
      before: '',
      after: {requestId: requestId},
      reason: 'WEBAPP'
    }]);
    SpreadsheetApp.flush();
  } catch (auditError) {
    throw makeCatalogError_('REQUIRED_LOG_WRITE_FAILED');
  }

  // **前の実行のキャッシュを消す**（§6.10 の 1）。監査の後・`STARTING` を書く直前。
  // これをしないと、次の起動が `START_FAILED`・`CASH_START_UNCONFIRMED` で終わった
  // とき、前の実行の名前が最長 1 時間キャッシュに残り、問い合わせのたびにロックと
  // Sheets API の読みが走る（C11）。消せなくても進む（`cashRunCacheRemove_` の中で握る）。
  cashRunCacheRemove_(String(customer.customerId));

  var startedAt = nowIso_();
  try {
    cashWriteValues_(spreadsheetId, rowNumber, 8,
      [requestId, '', startedAt, 'STARTING', '', '']);
    var readBack = cashReadValues_(spreadsheetId, rowNumber, 8, 11);
    if (!readBack || String(readBack[0]) !== requestId || String(readBack[3]) !== 'STARTING') {
      return {ok: false, code: 'WRITE_VERIFY_FAILED'};
    }
  } catch (error) {
    if (error && (error.code === 'REQUIRED_LOG_WRITE_FAILED' || error.code === 'WRITE_VERIFY_FAILED')) {
      throw error;
    }
    return {ok: false, code: 'WRITE_VERIFY_FAILED'};
  }

  // **`fetch` は 1 回だけ。どの結果でも送り直さない。**
  var body = {overrides: {containerOverrides: [{env: cashRunEnv_(customer.customerId,
    cashFolderId, cashbookId, requestId)}]}};
  var response = cashRunApi_('post', jobResource + ':run', body);

  if (response.status >= 200 && response.status < 300) {
    var executionName = cashExecutionNameFrom_(response.json, jobResource);
    var storedName = executionName;
    if (!storedName && response.json && typeof response.json === 'object' &&
        typeof response.json.name === 'string' &&
        CASH_RUN_OPERATION_PATTERN_.test(response.json.name) &&
        cashRunScopePrefix_(jobResource) !== '' &&
        response.json.name.indexOf(cashRunScopePrefix_(jobResource)) === 0) {
      storedName = response.json.name;
    }
    if (storedName) {
      try {
        // I と K だけを変える。J（起動日時）は今書いた値をそのまま置く。
        cashWriteValues_(spreadsheetId, rowNumber, 9, [storedName, startedAt, 'RUNNING']);
      } catch (ignored) {
        // ジョブは動いている。行は STARTING のままにして、後から直す（§6.8 の 7.9）。
      }
      return {ok: true, state: 'RUNNING', startedAt: startedAt, requestId: requestId,
        executionName: storedName};
    }
    cashRunWriteUnconfirmed_(spreadsheetId, rowNumber);
    return {ok: false, code: 'CASH_START_UNCONFIRMED'};
  }

  if (response.status === 0) {
    cashRunWriteUnconfirmed_(spreadsheetId, rowNumber);
    return {ok: false, code: 'CASH_START_UNCONFIRMED'};
  }

  try {
    cashWriteValues_(spreadsheetId, rowNumber, 11,
      ['START_FAILED', 'HTTP ' + String(response.status), nowIso_()]);
  } catch (ignored) {
    // 行が書けなくても、元の失敗は返す。
  }
  try {
    appendAuditRowsUnlocked_([{
      type: 'CASH_RUN_START',
      actor: auth.userEmail,
      targetType: 'CUSTOMER',
      targetId: customer.customerId,
      customerId: customer.customerId,
      before: '',
      after: {failed: 'CASH_START_FAILED', status: Number(response.status)},
      reason: 'WEBAPP_FAILED'
    }]);
  } catch (ignored) {
    // 失敗の監査が書けなくても、元の失敗を返す。
  }
  return {ok: false, code: 'CASH_START_FAILED', status: Number(response.status)};
}

/** 起動の返事が受け取れなかったとき。K は STARTING のまま、L にだけ書く。 */
function cashRunWriteUnconfirmed_(spreadsheetId, rowNumber) {
  try {
    cashWriteValues_(spreadsheetId, rowNumber, 12, ['起動の返事が受け取れませんでした']);
  } catch (ignored) {
    // 行が書けなくても、元の結果は返す。
  }
}

// ---------------------------------------------------------------------------
// 締め（§6.8 の 9）
// ---------------------------------------------------------------------------

function cashRunStatusHeaderMatches_(header) {
  var values = padRowValues_(header || [], CASH_RUN_STATUS_HEADERS_.length);
  for (var index = 0; index < CASH_RUN_STATUS_HEADERS_.length; index += 1) {
    if (registrationTrim_(registrationNfkc_(values[index])) !== CASH_RUN_STATUS_HEADERS_[index]) {
      return false;
    }
  }
  return true;
}

/**
 * 出納帳の「実行状況」を 1 回読む（§6.8 の 9・§6.10 の 2）。
 * 出納帳が開けない・Sheets API の読みが投げた → `null`（締めない＝fail-closed）。
 * タブが無い・見出しが違う → `[]`（行なし扱い）。**タブの有無は Sheets API でなく
 * `SpreadsheetApp` で先に見る**（タブの無い新しい出納帳で永久に止まらないため）。
 */
function cashReadRunStatus_(cashbookId) {
  var id = String(cashbookId || '');
  if (!CASH_ID_PATTERN_.test(id)) return null;
  var sheet;
  try {
    sheet = SpreadsheetApp.openById(id).getSheetByName(CASH_RUN_STATUS_TAB_);
  } catch (error) {
    return null;
  }
  if (!sheet) return [];
  var values;
  try {
    var response = sheetsReadWithRetry_(function() {
      return registrationValuesGet_(id,
        quoteSheetName_(CASH_RUN_STATUS_TAB_) + '!A:H', {
          valueRenderOption: 'UNFORMATTED_VALUE',
          dateTimeRenderOption: 'SERIAL_NUMBER',
          majorDimension: 'ROWS'
        });
    });
    values = response && response.values ? response.values : [];
  } catch (error) {
    return null;
  }
  if (!values.length || !cashRunStatusHeaderMatches_(values[0])) return [];
  return values;
}

/** `requestId`（C 列）が合う行のうち、いちばん下のもの（引き継ぎで 2 つになる）。 */
function cashRunStatusRow_(statusValues, requestId) {
  var wanted = registrationTrim_(registrationNfkc_(requestId));
  if (!wanted) return null;
  var found = null;
  for (var index = 1; index < statusValues.length; index += 1) {
    var row = padRowValues_(statusValues[index], CASH_RUN_STATUS_HEADERS_.length);
    if (registrationTrim_(registrationNfkc_(row[2])) === wanted) found = row;
  }
  return found;
}

function cashRunSummary_(value) {
  var text = value === null || value === undefined ? '' : String(value).trim();
  if (!text) return '完了';
  return text.length > 200 ? text.slice(0, 200) : text;
}

/**
 * 実行の終わりをマスターへ書く（§6.8 の 9）。**ロックの中でだけ呼ぶ。**
 * 締めは記帳でなく状態の記録なので監査は書かない。書けなければ投げる。
 * 何も書かない道では、今の行の値（13 列）をそのまま返す。
 */
function cashFinalizeLocked_(customerId, expectedRequestId, executionState, executionName) {
  var fresh = cashRowsFresh_();
  var wanted = String(customerId).toLowerCase();
  var matches = fresh.rows.filter(function(row) {
    return registrationTrim_(registrationNfkc_(row.values[0])).toLowerCase() === wanted;
  });
  if (matches.length !== 1) return null;

  var rowNumber = matches[0].rowNumber;
  var values = padRowValues_(matches[0].values, CASH_HEADERS_.length);
  var state = registrationTrim_(registrationNfkc_(values[10]));
  var requestId = registrationTrim_(registrationNfkc_(values[7]));
  if (state !== 'RUNNING' && state !== 'STARTING') return values;
  // **ほかの起動を潰さない。** H が違えば何も書かない（締めは 1 回）。
  if (String(expectedRequestId || '') !== '' && requestId !== String(expectedRequestId)) {
    return values;
  }
  // **終わったと分かった実行にだけ締める**（§6.9 の 1）。`UNKNOWN`・`RUNNING` を
  // 持って来た問い合わせは、ほかの問い合わせが `STARTING` から `RUNNING` に
  // 立て直した行を失敗にしない。何も書かずに今の行を返す。
  if (state === 'RUNNING' && String(executionState) !== 'SUCCEEDED' &&
      String(executionState) !== 'FAILED') {
    return values;
  }

  var jobResource = cashProperty_(CASH_PROPERTIES_.JOB_RESOURCE);
  var jobOk = CASH_JOB_RESOURCE_PATTERN_.test(jobResource);
  var next = values.slice();
  var firstColumn = 0;
  var lastColumn = 0;
  function setCell(index, value) {
    next[index] = value;
    var column = index + 1;
    if (!firstColumn || column < firstColumn) firstColumn = column;
    if (column > lastColumn) lastColumn = column;
  }
  function settleFailed(message) {
    setCell(10, 'FAILED');
    setCell(11, message);
    setCell(12, nowIso_());
  }

  // operation から execution の名前が分かったら、I も一緒に直す（§6.8 の 8.2）。
  if (executionName && jobOk && CASH_RUN_EXECUTION_PATTERN_.test(String(executionName)) &&
      String(executionName).indexOf(jobResource + '/executions/') === 0 &&
      String(executionName) !== String(values[8] || '')) {
    setCell(8, String(executionName));
  }

  // **「実行状況」が読めないときは締めない**（§6.10 の 2）。出納帳が開けない・
  // Sheets API の読みが投げたときは、次の問い合わせ・次の起動でやり直す。
  // 例外は K=`RUNNING` で実行が `FAILED` と分かっているときだけ（タブが要らない）。
  var statusValues = cashReadRunStatus_(registrationTrim_(registrationNfkc_(values[3])));
  if (statusValues === null && !(state === 'RUNNING' &&
      String(executionState) === 'FAILED')) {
    return values;
  }
  var statusRow = statusValues ? cashRunStatusRow_(statusValues, requestId) : null;
  var runState = statusRow ? registrationTrim_(registrationNfkc_(statusRow[5])) : '';

  if (state === 'RUNNING') {
    if (String(executionState) === 'FAILED') {
      settleFailed('記帳が途中で止まりました。出納帳を確かめてください');
    } else if (String(executionState) === 'SUCCEEDED' && runState === 'done') {
      setCell(10, 'DONE');
      setCell(11, cashRunSummary_(statusRow[6]));
      setCell(12, nowIso_());
    } else if (runState === 'yielded') {
      settleFailed('他の実行が記帳中でした');
    } else {
      settleFailed('記帳できませんでした');
    }
  } else if (runState === 'done') {
    setCell(10, 'DONE');
    setCell(11, cashRunSummary_(statusRow[6]));
    setCell(12, nowIso_());
  } else if (runState === 'yielded') {
    settleFailed('他の実行が記帳中でした');
  } else if (runState === 'error') {
    settleFailed('記帳できませんでした');
  } else if (runState === 'running') {
    var shortName = String(statusRow[1] === null || statusRow[1] === undefined ?
      '' : statusRow[1]).split(':')[0];
    if (jobOk && CASH_RUN_SHORT_NAME_PATTERN_.test(shortName)) {
      setCell(8, jobResource + '/executions/' + shortName);
      setCell(10, 'RUNNING');
    } else {
      setCell(10, 'START_FAILED');
      setCell(11, '起動を確かめられませんでした');
      setCell(12, nowIso_());
    }
  } else {
    setCell(10, 'START_FAILED');
    setCell(11, '起動を確かめられませんでした');
    setCell(12, nowIso_());
  }

  if (!firstColumn) return next;
  var spreadsheetId = String(masterSpreadsheet_().getId());
  cashWriteValues_(spreadsheetId, rowNumber, firstColumn, next.slice(firstColumn - 1, lastColumn));
  var readBack = cashReadValues_(spreadsheetId, rowNumber, 11, 11);
  if (!readBack || String(readBack[0]) !== String(next[10])) {
    throw cashError_('WRITE_VERIFY_FAILED');
  }
  return next;
}

// ---------------------------------------------------------------------------
// 状態（§6.8 の 8）
// ---------------------------------------------------------------------------

function cashStatusFromValues_(values) {
  if (!values) return {state: 'UNKNOWN'};
  var padded = padRowValues_(values, CASH_HEADERS_.length);
  var state = registrationTrim_(registrationNfkc_(padded[10]));
  return {
    state: state === '' ? 'NONE' : state,
    startedAt: String(padded[9] === null || padded[9] === undefined ? '' : padded[9]),
    finishedAt: String(padded[12] === null || padded[12] === undefined ? '' : padded[12]),
    summary: String(padded[11] === null || padded[11] === undefined ? '' : padded[11])
  };
}

function cashStatusFinalize_(customerId, row) {
  var values;
  try {
    values = withScriptLock_(function() {
      return cashFinalizeLocked_(customerId,
        registrationTrim_(registrationNfkc_(row.values[7])), row.state, row.executionName);
    });
  } catch (error) {
    return {state: 'UNKNOWN'};
  }
  if (values && registrationTrim_(registrationNfkc_(values[7])) ===
      registrationTrim_(registrationNfkc_(row.values[7]))) {
    cashRunCacheRemove_(customerId);
  }
  if (!values) return {state: 'UNKNOWN'};
  return cashStatusFromValues_(values);
}

/** 現金の記帳の状態（§6.8 の 8）。認可は入口で済ませてある。 */
function cashStatus_(customerId) {
  var wanted = String(customerId);
  var jobResource = cashProperty_(CASH_PROPERTIES_.JOB_RESOURCE);
  if (!CASH_JOB_RESOURCE_PATTERN_.test(jobResource)) return {state: 'UNKNOWN'};

  var cached = cashRunCacheGet_(wanted);
  if (cached) {
    var cachedState = cashExecutionState_(cached.name, jobResource);
    // operation から execution の名前が分かったら、キャッシュを新しい名前で入れ直す。
    if (cachedState.executionName && cachedState.executionName !== cached.name) {
      cashRunCachePut_(wanted, {name: cachedState.executionName,
        requestId: cached.requestId, startedAt: cached.startedAt});
    }
    if (cachedState.state === 'RUNNING') {
      return {state: 'RUNNING', startedAt: cached.startedAt};
    }
    if (cachedState.state === 'UNKNOWN') {
      return {state: 'UNKNOWN', startedAt: cached.startedAt};
    }
    var settled;
    try {
      settled = withScriptLock_(function() {
        return cashFinalizeLocked_(wanted, cached.requestId, cachedState.state,
          cachedState.executionName);
      });
    } catch (error) {
      return {state: 'UNKNOWN'};
    }
    // **消すのは自分の実行のときだけ**（§6.9 の 7）。ほかの起動が H を
    // 書き換えていたら、その起動のキャッシュを消さない。
    if (settled && registrationTrim_(registrationNfkc_(settled[7])) ===
        registrationTrim_(registrationNfkc_(cached.requestId))) {
      cashRunCacheRemove_(wanted);
    }
    if (!settled) return {state: 'UNKNOWN'};
    return cashStatusFromValues_(settled);
  }

  var row;
  try {
    row = cashRowFor_(wanted);
  } catch (error) {
    return {state: 'UNKNOWN'};
  }
  if (!row || !cashTruthy_(row.values[1])) return {state: 'NONE'};
  var state = registrationTrim_(registrationNfkc_(row.values[10]));
  var startedAt = String(row.values[9] === null || row.values[9] === undefined ? '' :
    row.values[9]);
  if (state === '' || state === 'DONE' || state === 'FAILED' || state === 'START_FAILED') {
    return cashStatusFromValues_(row.values);
  }
  if (state === 'RUNNING') {
    var current = cashExecutionState_(registrationTrim_(registrationNfkc_(row.values[8])),
      jobResource);
    if (current.state === 'RUNNING') {
      cashRunCachePut_(wanted, {name: registrationTrim_(registrationNfkc_(row.values[8])),
        requestId: registrationTrim_(registrationNfkc_(row.values[7])), startedAt: startedAt});
      return {state: 'RUNNING', startedAt: startedAt};
    }
    if (current.state === 'UNKNOWN') return {state: 'UNKNOWN', startedAt: startedAt};
    return cashStatusFinalize_(wanted, {values: row.values, state: current.state,
      executionName: current.executionName});
  }
  if (state === 'STARTING') {
    var startedMs = new Date(startedAt).getTime();
    if (isFinite(startedMs) && apiClockNow_() - startedMs < CASH_RUN_STARTING_TTL_MS_) {
      return {state: 'STARTING', startedAt: startedAt};
    }
    return cashStatusFinalize_(wanted, {values: row.values, state: 'UNKNOWN',
      executionName: ''});
  }
  return {state: 'UNKNOWN'};
}

// ---------------------------------------------------------------------------
// 数え（§6.8 の 10）
// ---------------------------------------------------------------------------

function cashOverviewFolderName_(folder) {
  try {
    return String(folder.getName());
  } catch (error) {
    return '';
  }
}

/** 1 つのファイルを数える。ショートカットと頭に印のあるものは数えない。 */
function cashOverviewCountFile_(file) {
  var mime = '';
  var name = '';
  try {
    mime = String(file.getMimeType() || '');
  } catch (error) {
    mime = '';
  }
  if (mime === CASH_OVERVIEW_SHORTCUT_MIME_) return '';
  try {
    name = String(file.getName() || '');
  } catch (error) {
    name = '';
  }
  for (var index = 0; index < CASH_OVERVIEW_DONE_PREFIXES_.length; index += 1) {
    if (name.indexOf(CASH_OVERVIEW_DONE_PREFIXES_[index]) === 0) return '';
  }
  if (CASH_OVERVIEW_MIMES_.indexOf(mime) >= 0) return 'pending';
  return 'excluded';
}

/**
 * 出納帳の「処理管理」を 1 回だけ読み、要確認（`manual_entry`）が残る
 * ファイル ID を集める（§7.1 の 12）。読めない・タブが無い・行が多すぎる
 * ときは `available: false`。Sheets API は使わない。出納帳には書かない。
 */
function cashOverviewReviewIds_(cashbookId) {
  var unavailable = {available: false, ids: {}};
  var id = registrationTrim_(registrationNfkc_(cashbookId));
  if (!CASH_ID_PATTERN_.test(id)) return unavailable;
  try {
    var sheet = SpreadsheetApp.openById(id).getSheetByName(CASH_OVERVIEW_LOG_TAB_);
    if (!sheet) return unavailable;
    var lastRow = sheet.getLastRow();
    if (lastRow <= 1) return {available: true, ids: {}};
    if (lastRow - 1 > CASH_OVERVIEW_LOG_MAX_ROWS_) return unavailable;
    var values = sheet.getRange(2, 1, lastRow - 1, 6).getValues();
    var ids = {};
    for (var index = 0; index < values.length; index += 1) {
      var row = values[index] || [];
      var fileId = String(row[0] === null || row[0] === undefined ? '' : row[0]).trim();
      var status = String(row[5] === null || row[5] === undefined ? '' : row[5]).trim();
      if (fileId !== '' && status === CASH_OVERVIEW_REVIEW_STATUS_) ids[fileId] = true;
    }
    return {available: true, ids: ids};
  } catch (error) {
    return unavailable;
  }
}

/** 1 ファイルの ID（取れなければ空）。数えの内訳にだけ使う。 */
function cashOverviewFileId_(file) {
  try {
    return String(file.getId() || '');
  } catch (error) {
    return '';
  }
}

/**
 * フォルダを幅優先でたどって数える。`budget` はたどったフォルダ数と見た
 * ファイル数の上限（超えたら `tooMany`）。ショートカットはたどらない。
 * `reviewIds` があれば、未記帳を「まだ読んでいない」「要確認が残る」に分ける。
 */
function cashOverviewWalk_(root, budget, reviewIds) {
  var counts = {pending: 0, excluded: 0, untouched: 0, remaining: 0};
  var queue = [root];
  while (queue.length) {
    var folder = queue.shift();
    budget.folders += 1;
    if (budget.folders > CASH_OVERVIEW_MAX_FOLDERS_) {
      budget.tooMany = true;
      return counts;
    }
    try {
      var files = folder.getFiles();
      while (files.hasNext()) {
        budget.files += 1;
        if (budget.files > CASH_OVERVIEW_MAX_FILES_) {
          budget.tooMany = true;
          return counts;
        }
        var file = files.next();
        var kind = cashOverviewCountFile_(file);
        if (kind === 'pending') {
          counts.pending += 1;
          if (reviewIds) {
            var fileId = cashOverviewFileId_(file);
            if (fileId !== '' && reviewIds.ids[fileId]) counts.remaining += 1;
            else counts.untouched += 1;
          }
        } else if (kind === 'excluded') {
          counts.excluded += 1;
        }
      }
      var folders = folder.getFolders();
      while (folders.hasNext()) queue.push(folders.next());
    } catch (error) {
      // 読めないフォルダは飛ばす（数えは目安。記帳はジョブが行う）。
    }
  }
  return counts;
}

/**
 * 未記帳と対象外の本数（§6.8 の 10）。認可は入口で済ませてある。
 * ファイルを開かない・名前を変えない・Sheets API を呼ばない。名前は返さない。
 */
function cashOverview_(customerId) {
  var wanted = String(customerId);
  var row;
  try {
    row = cashRowFor_(wanted);
  } catch (error) {
    return {ok: false, code: 'CASH_TAB_INVALID'};
  }
  if (!row || !cashTruthy_(row.values[1])) return {ok: false, code: 'CASH_NOT_REGISTERED'};
  var cashFolderId = registrationTrim_(registrationNfkc_(row.values[2]));
  if (!CASH_ID_PATTERN_.test(cashFolderId)) return {ok: false, code: 'CASH_NOT_REGISTERED'};
  var folder;
  try {
    folder = DriveApp.getFolderById(cashFolderId);
  } catch (error) {
    return {ok: false, code: 'CASH_FOLDER_NOT_FOUND'};
  }

  var cashbookId = registrationTrim_(registrationNfkc_(row.values[3]));
  var cashbookUrl = CASH_ID_PATTERN_.test(cashbookId) ?
    'https://docs.google.com/spreadsheets/d/' + cashbookId + '/edit' : '';
  var reviewIds = cashOverviewReviewIds_(cashbookId);
  var budget = {folders: 0, files: 0, tooMany: false};
  var months = [];
  var reviewMonths = [];
  var direct = {name: '', pending: 0, excluded: 0, untouched: 0, remaining: 0};
  var childFolders = [];

  budget.folders += 1;
  try {
    var files = folder.getFiles();
    while (files.hasNext()) {
      budget.files += 1;
      if (budget.files > CASH_OVERVIEW_MAX_FILES_) {
        budget.tooMany = true;
        break;
      }
      var file = files.next();
      var kind = cashOverviewCountFile_(file);
      if (kind === 'pending') {
        direct.pending += 1;
        if (reviewIds.available) {
          var fileId = cashOverviewFileId_(file);
          if (fileId !== '' && reviewIds.ids[fileId]) direct.remaining += 1;
          else direct.untouched += 1;
        }
      } else if (kind === 'excluded') {
        direct.excluded += 1;
      }
    }
  } catch (error) {
    // 直下のファイルが読めないときは数えない。
  }
  if (!budget.tooMany) {
    try {
      var folders = folder.getFolders();
      while (folders.hasNext()) childFolders.push(folders.next());
    } catch (error) {
      childFolders = [];
    }
  }
  childFolders.sort(function(a, b) {
    var left = cashOverviewFolderName_(a);
    var right = cashOverviewFolderName_(b);
    return left === right ? 0 : (left < right ? -1 : 1);
  });

  var pending = direct.pending;
  var excluded = direct.excluded;
  var untouched = direct.untouched;
  var remaining = direct.remaining;
  if (!budget.tooMany) {
    for (var index = 0; index < childFolders.length; index += 1) {
      var counted = cashOverviewWalk_(childFolders[index], budget,
        reviewIds.available ? reviewIds : null);
      pending += counted.pending;
      excluded += counted.excluded;
      untouched += counted.untouched;
      remaining += counted.remaining;
      months.push({name: cashOverviewFolderName_(childFolders[index]),
        pending: counted.pending, excluded: counted.excluded});
      reviewMonths.push({name: cashOverviewFolderName_(childFolders[index]),
        untouched: counted.untouched, remaining: counted.remaining});
      if (budget.tooMany) break;
    }
  }
  if (!budget.tooMany && (direct.pending > 0 || direct.excluded > 0)) {
    months.push({name: '', pending: direct.pending, excluded: direct.excluded});
    reviewMonths.push({name: '', untouched: direct.untouched, remaining: direct.remaining});
  }

  var reviewAvailable = reviewIds.available && !budget.tooMany;
  var linkResult = cashOverviewLink_(wanted);
  if (linkResult.conflict) return {ok: false, code: linkResult.conflict};
  var lastState = registrationTrim_(registrationNfkc_(row.values[10]));
  return {
    ok: true,
    folderName: cashOverviewFolderName_(folder),
    link: linkResult.link,
    pending: budget.tooMany ? null : pending,
    excluded: budget.tooMany ? null : excluded,
    months: budget.tooMany ? [] : months,
    tooMany: budget.tooMany,
    cashbookUrl: cashbookUrl,
    review: {
      available: reviewAvailable,
      untouched: reviewAvailable ? untouched : null,
      remaining: reviewAvailable ? remaining : null,
      months: reviewAvailable ? reviewMonths : []
    },
    last: {
      state: lastState === '' ? 'NONE' : lastState,
      summary: String(row.values[11] === null || row.values[11] === undefined ? '' :
        row.values[11]),
      startedAt: String(row.values[9] === null || row.values[9] === undefined ? '' :
        row.values[9]),
      finishedAt: String(row.values[12] === null || row.values[12] === undefined ? '' :
        row.values[12])
    }
  };
}

// ---------------------------------------------------------------------------
// `clasp run-function` からの入口（§6.8 の 12）
// ---------------------------------------------------------------------------

/** `GET <ジョブ>` が通るかと、コンテナの数だけ（§6.7 の 3・5 の確かめ）。 */
function opsCashJobProbe() {
  authorizeOwner(CASH_RUN_OPERATION_.START_OPS);
  loadSettingsFromProperties();
  var jobResource = cashProperty_(CASH_PROPERTIES_.JOB_RESOURCE);
  if (!CASH_JOB_RESOURCE_PATTERN_.test(jobResource)) return {status: 0, containers: 0};
  var response = cashRunApi_('get', jobResource, null);
  var containers = 0;
  if (response.status >= 200 && response.status < 300 && response.json &&
      typeof response.json === 'object') {
    try {
      var template = response.json.template || {};
      var inner = template.template || {};
      containers = Array.isArray(inner.containers) ? inner.containers.length : 0;
    } catch (error) {
      containers = 0;
    }
  }
  return {status: Number(response.status || 0), containers: containers};
}

function opsStartCashRun(customerId) {
  return startCashRun_(String(customerId), CASH_RUN_OPERATION_.START_OPS);
}

function opsCashStatus(customerId) {
  authorizeOwner(CASH_RUN_OPERATION_.STATUS);
  return cashStatus_(String(customerId));
}

function opsCashOverview(customerId) {
  authorizeOwner(CASH_RUN_OPERATION_.OVERVIEW);
  return cashOverview_(String(customerId));
}

/** 行の I の種類と K だけ（§6.7 の 5 の (a)）。名前そのものは返さない。 */
function opsCashLastRunShape(customerId) {
  authorizeOwner(CASH_RUN_OPERATION_.STATUS);
  var row;
  try {
    row = cashRowFor_(String(customerId));
  } catch (error) {
    return {registered: false, state: ''};
  }
  if (!row) return {registered: false, state: ''};
  var execution = registrationTrim_(registrationNfkc_(row.values[8]));
  var kind = 'EMPTY';
  if (CASH_RUN_EXECUTION_PATTERN_.test(execution)) kind = 'EXECUTION';
  else if (CASH_RUN_OPERATION_PATTERN_.test(execution)) kind = 'OPERATION';
  else if (execution !== '') kind = 'OTHER';
  return {registered: true, kind: kind,
    state: registrationTrim_(registrationNfkc_(row.values[10]))};
}
