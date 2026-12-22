'use strict';

/**
 * 管理者がカードの明細ファイルを「取り込み直す」サーバー部品
 * （`docs/spec_card_reimport.md` §5）。
 *
 * 段階は LOG → ROWS → HASH → STATE の順。LOG で取引ログ・取引インデックス・
 * 要確認・監査を書き（転記先には触らない）、ROWS で転記先の行を取引 ID で
 * 探して消し、HASH で内容ハッシュを消し、STATE でファイルを取り込み待ちへ
 * 戻す。すべての関数名は末尾を `_` にして画面から直接呼べないようにする。
 */

var REIMPORT_MARKER_PREFIX_ = 'CARD_REIMPORT_PENDING:';   // 印のキー＝これ＋fileId
var REIMPORT_MAX_TRANSACTIONS_ = 300;
var REIMPORT_MARKER_MAX_BYTES_ = 8500;                   // utf8Bytes(JSON).length
var REIMPORT_START_BUDGET_MS_ = 180000;                  // 印を書く前に見る（入口から 3 分）
var REIMPORT_TIME_BUDGET_MS_ = 240000;                   // 各段階の前に見る（入口から 4 分）
var REIMPORT_STATUS_CODES_ = ['PREPARED', 'WRITING', 'COMMITTED', 'REVIEW_REQUIRED',
  'CANCELED', 'DELETED_ACCEPTED'];                       // 印の中の状態は添字で持つ
var REIMPORT_LIVE_STATUSES_ = ['PREPARED', 'WRITING', 'COMMITTED', 'REVIEW_REQUIRED'];
var REIMPORT_TXLOG_BATCH_ = 100;    // 取引ログ 1 回の batchUpdate の取引の数（1 件 3 範囲）
var REIMPORT_INDEX_BATCH_ = 200;    // 取引インデックス（1 件 2 範囲）
var REIMPORT_REVIEW_BATCH_ = 80;    // 要確認（1 件 4 範囲）
var REIMPORT_CLEAR_MAX_RANGES_ = 5000;   // 転記先の消去 1 回の範囲の上限（行の途中で切らない）

function reimportMarkerKey_(fileId) {
  return REIMPORT_MARKER_PREFIX_ + String(fileId);
}

/** 印の形が §5.2 のとおりか。1 つでも外れれば broken。 */
function reimportMarkerShapeValid_(marker, fileId) {
  if (!marker || typeof marker !== 'object' || Array.isArray(marker)) return false;
  if (marker.v !== 2) return false;
  if (typeof marker.opId !== 'string' || marker.opId.indexOf('RI_') !== 0) return false;
  if (String(marker.fileId) !== String(fileId)) return false;
  if (typeof marker.customerId !== 'string' || marker.customerId.trim() === '') return false;
  if (marker.fromState !== 'REVIEW_WAIT' && marker.fromState !== 'COMPLETED') return false;
  if (['LOG', 'ROWS', 'HASH', 'STATE'].indexOf(marker.step) < 0) return false;
  if (!Array.isArray(marker.tx)) return false;
  var previousRow = null;
  for (var i = 0; i < marker.tx.length; i += 1) {
    var entry = marker.tx[i];
    if (!Array.isArray(entry) || entry.length !== 3) return false;
    if (!Number.isInteger(entry[0]) || !Number.isInteger(entry[1]) || !Number.isInteger(entry[2])) return false;
    if (entry[0] < 2 || entry[1] < 0 || entry[2] < 0 || entry[2] > 5) return false;
    if (previousRow !== null && entry[0] <= previousRow) return false;
    previousRow = entry[0];
  }
  var hasDest = marker.dest !== null;
  if (hasDest) {
    if (marker.dest === undefined || typeof marker.dest !== 'object' || Array.isArray(marker.dest)) return false;
    if (typeof marker.dest.id !== 'string' || marker.dest.id === '') return false;
    if (typeof marker.dest.sheet !== 'string' || marker.dest.sheet === '') return false;
    if (!Array.isArray(marker.cols) || !marker.cols.length) return false;
    var previousColumn = 0;
    for (var c = 0; c < marker.cols.length; c += 1) {
      var column = marker.cols[c];
      if (!Number.isInteger(column) || column < 1 || column <= previousColumn) return false;
      previousColumn = column;
    }
  } else {
    if (!Array.isArray(marker.cols) || marker.cols.length !== 0) return false;
    for (var t = 0; t < marker.tx.length; t += 1) {
      if (marker.tx[t][1] !== 0) return false;
    }
  }
  if (!reimportCountsShapeValid_(marker.counts, ['transactions', 'rowsToClear', 'openReviews'])) return false;
  if (!reimportCountsShapeValid_(marker.done, ['rowsCleared', 'reviewsClosed'])) return false;
  if (!(marker.runningSince === null ||
      (typeof marker.runningSince === 'string' &&
        isFinite(new Date(marker.runningSince).getTime())))) return false;
  if (!reimportNullableString_(marker.lastCode)) return false;
  if (!reimportNullableString_(marker.processRunId)) return false;
  if (marker.step === 'STATE' && typeof marker.processRunId !== 'string') return false;
  return true;
}

function reimportCountsShapeValid_(object, keys) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) return false;
  for (var i = 0; i < keys.length; i += 1) {
    var value = object[keys[i]];
    if (!Number.isInteger(value) || value < 0) return false;
  }
  return true;
}

function reimportNullableString_(value) {
  return value === null || typeof value === 'string';
}

/** 印を読む。無ければ null、壊れていれば `{broken: true}`。 */
function readReimportMarker_(fileId) {
  var raw = PropertiesService.getScriptProperties().getProperty(reimportMarkerKey_(fileId));
  if (raw === null || raw === undefined || String(raw) === '') return null;
  var parsed;
  try {
    parsed = JSON.parse(String(raw));
  } catch (error) {
    return {broken: true};
  }
  if (!reimportMarkerShapeValid_(parsed, fileId)) return {broken: true};
  return parsed;
}

function writeReimportMarker_(marker) {
  var serialized = JSON.stringify(marker);
  if (utf8Bytes(serialized).length > REIMPORT_MARKER_MAX_BYTES_) {
    var error = new IntegrityError(null, 'REIMPORT_MARKER_TOO_LARGE');
    error.code = 'REIMPORT_MARKER_TOO_LARGE';
    throw error;
  }
  PropertiesService.getScriptProperties().setProperty(
    reimportMarkerKey_(marker.fileId), serialized);
}

function deleteReimportMarker_(fileId) {
  PropertiesService.getScriptProperties().deleteProperty(reimportMarkerKey_(fileId));
}

function reimportPendingFileIds_() {
  var properties = PropertiesService.getScriptProperties().getProperties();
  var result = Object.create(null);
  Object.keys(properties).forEach(function(key) {
    if (key.indexOf(REIMPORT_MARKER_PREFIX_) === 0) {
      result[key.slice(REIMPORT_MARKER_PREFIX_.length)] = true;
    }
  });
  return result;
}

/** 引数と役割の確かめ（§5.5・§5.6）。何も読まずに投げる。 */
function reimportValidateInputs_(customerId, fileId, context) {
  if (typeof customerId !== 'string' || !customerId.trim()) {
    throw new TypeError('customerId must be a non-empty string');
  }
  if (typeof fileId !== 'string' || !fileId.trim()) {
    throw new TypeError('fileId must be a non-empty string');
  }
  if (!context || typeof context !== 'object' || Array.isArray(context)) {
    throw new TypeError('context is required');
  }
  if (!context.customer || typeof context.customer !== 'object' ||
      String(context.customer.customerId || '') !== customerId) {
    throw new TypeError('context.customer.customerId must match customerId');
  }
  if (!hasRole(context.role, ROLE.SYSTEM_ADMIN)) {
    throw new AuthorizationError('システム管理者の権限が必要です。');
  }
}

function reimportYearOf_(registeredAt) {
  return Number(String(registeredAt === undefined || registeredAt === null ? '' : registeredAt).slice(0, 4));
}

function reimportElapsedMs_(run) {
  return partnerBatchClockNow_() - run.startedAt;
}

function reimportSortedCols_(destCustomer) {
  return excludeBatchClearColumns_(destCustomer).map(function(entry) {
    return Number(entry.column);
  }).sort(function(a, b) { return a - b; });
}

function reimportSameNumberArray_(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  for (var i = 0; i < left.length; i += 1) {
    if (Number(left[i]) !== Number(right[i])) return false;
  }
  return true;
}

function reimportAddBlocker_(blockers, code, count) {
  var amount = count === undefined ? 1 : Number(count);
  for (var i = 0; i < blockers.length; i += 1) {
    if (blockers[i].code === code) {
      blockers[i].count += amount;
      return;
    }
  }
  blockers.push({code: code, count: amount});
}

function reimportRowSnapshot_(index, rowNumber, colsInfo) {
  var values = getAllValuesByRow(index, rowNumber) || [];
  return colsInfo.map(function(entry) {
    var value = values[Number(entry.column) - 1];
    return String(value === undefined || value === null ? '' : value);
  });
}

/**
 * §5.3 の 7 の表で取引を転記先の索引に対して分類する。
 * `targets` は取引オブジェクトの配列。`dest` が null なら全部 `NO_ROW`。
 */
function reimportClassifyTargets_(targets, dest, destCustomer, index) {
  var result = {items: [], blockers: [], terminalRows: 0};
  if (!dest) {
    targets.forEach(function(tx) {
      result.items.push({kind: 'NO_ROW',
        clearRow: txHasDestinationRow_(tx) ? Number(tx.destinationRow) : 0, snapshot: null});
    });
    return result;
  }
  var colsInfo = excludeBatchClearColumns_(destCustomer);
  var liveByAe = Object.create(null);
  targets.forEach(function(tx) {
    if (REIMPORT_LIVE_STATUSES_.indexOf(String(tx.transactionStatus)) < 0) return;
    if (!txHasDestinationRow_(tx)) return;
    var key = String(Number(tx.destinationRow));
    if (!liveByAe[key]) liveByAe[key] = [];
    liveByAe[key].push(String(tx.fullTxId));
  });
  var conflictIds = Object.create(null);
  Object.keys(liveByAe).forEach(function(key) {
    if (liveByAe[key].length >= 2) {
      liveByAe[key].forEach(function(id) { conflictIds[id] = true; });
    }
  });
  targets.forEach(function(tx) {
    var item = {kind: null, clearRow: txHasDestinationRow_(tx) ? Number(tx.destinationRow) : 0, snapshot: null};
    if (conflictIds[String(tx.fullTxId)]) {
      reimportAddBlocker_(result.blockers, 'DESTINATION_ROW_CONFLICT', 1);
    }
    var live = REIMPORT_LIVE_STATUSES_.indexOf(String(tx.transactionStatus)) >= 0;
    var terminal = String(tx.transactionStatus) === TX_STATUS.CANCELED ||
      String(tx.transactionStatus) === TX_STATUS.DELETED_ACCEPTED;
    var hit = getRowByTxId(index, tx.fullTxId);
    var X = tx.destinationRow;
    if (hit.matchCount >= 2) {
      reimportAddBlocker_(result.blockers, 'DESTINATION_ROW_CONFLICT', 1);
    } else if (hit.matchCount === 1) {
      var rowNumber = Number(hit.rowNumber);
      if (txDestinationEmpty_(X) || Number(X) === rowNumber) {
        item.kind = 'CLEAR';
        item.clearRow = rowNumber;
        item.snapshot = reimportRowSnapshot_(index, rowNumber, colsInfo);
        if (terminal) result.terminalRows += 1;
      } else {
        reimportAddBlocker_(result.blockers, 'DESTINATION_ROW_MISMATCH', 1);
      }
    } else if (txDestinationEmpty_(X)) {
      item.kind = 'NO_ROW';
      item.clearRow = 0;
    } else {
      var xNumber = Number(X);
      var row = Number.isInteger(xNumber) && xNumber >= 1 ? getAllValuesByRow(index, xNumber) : null;
      if (excludeBatchRowIsClear_(row, colsInfo)) {
        item.kind = 'ALREADY_EMPTY';
        item.clearRow = Number.isInteger(xNumber) ? xNumber : 0;
      } else if (live) {
        reimportAddBlocker_(result.blockers, 'DESTINATION_ROW_MISMATCH', 1);
      } else if (terminal) {
        item.kind = 'NO_ROW';
        item.clearRow = Number.isInteger(xNumber) ? xNumber : 0;
      } else {
        reimportAddBlocker_(result.blockers, 'DESTINATION_ROW_MISMATCH', 1);
      }
    }
    result.items.push(item);
  });
  return result;
}

function reimportMarkerTx_(plan) {
  return plan.targets.slice().sort(function(a, b) {
    return Number(a.tx._rowNumber) - Number(b.tx._rowNumber);
  }).map(function(target) {
    return [Number(target.tx._rowNumber),
      String(target.kind) === 'CLEAR' ? (Number(target.clearRow) || 0) : 0,
      REIMPORT_STATUS_CODES_.indexOf(String(target.tx.transactionStatus))];
  });
}

function reimportMarkerForPlan_(plan, parts) {
  var cols = plan.dest && plan.destCustomer ? reimportSortedCols_(plan.destCustomer) : [];
  return {
    v: 2,
    opId: parts.opId,
    customerId: parts.customerId,
    fileId: parts.fileId,
    fromState: plan.state,
    actor: parts.actor,
    role: parts.role,
    at: parts.at,
    runningSince: parts.runningSince,
    lastCode: null,
    dest: plan.dest ? {id: plan.dest.id, sheet: plan.dest.sheet} : null,
    cols: cols,
    step: 'LOG',
    tx: reimportMarkerTx_(plan),
    counts: {transactions: plan.counts.transactions,
      rowsToClear: plan.counts.rowsToClear, openReviews: plan.counts.openReviews},
    done: {rowsCleared: 0, reviewsClosed: 0},
    processRunId: null
  };
}

function reimportFileName_(fileId) {
  try {
    var permanent = getPermanentFileIndexRecord_(fileId);
    if (!permanent) return '';
    return String(permanent.values[2] || '').replace(removableStatePrefixRegex_(), '');
  } catch (error) {
    return '';
  }
}

/** §5.3 共通の計画（読むだけ）。 */
function reimportPlan_(customerId, fileId, context) {
  reimportValidateInputs_(customerId, fileId, context);
  var process = getProcessLogRecord_(fileId);
  var permanent = getPermanentFileIndexRecord_(fileId);
  if (!process || !permanent) return {ok: false, code: 'STATE_CHANGED', state: null};
  var processCustomerId = String(process.values[PROCESS_FIELD_COLUMNS_.customerId - 1] || '');
  var permanentCustomerId = String(permanent.values[1] || '');
  if (processCustomerId !== customerId || permanentCustomerId !== customerId) {
    throw new AuthorizationError('選択されたファイルはこのフォルダにありません。');
  }
  var state = String(process.values[PROCESS_FIELD_COLUMNS_.internalState - 1] || '');
  var fileName = String(permanent.values[2] || '').replace(removableStatePrefixRegex_(), '');
  if (state !== FILE_STATE.REVIEW_WAIT && state !== FILE_STATE.COMPLETED) {
    return {ok: false, code: 'STATE_CHANGED', state: state,
      stateLabel: menuFileStateLabel_(state), fileName: fileName};
  }

  var blockers = [];
  var targets = getTransactionsForFile_(fileId);
  var idCounts = Object.create(null);
  targets.forEach(function(tx) {
    var key = String(tx.fullTxId);
    idCounts[key] = (idCounts[key] || 0) + 1;
  });
  targets.forEach(function(tx) {
    if (String(tx.customerId || '') !== customerId) reimportAddBlocker_(blockers, 'DATA_MISMATCH', 1);
    if (REIMPORT_STATUS_CODES_.indexOf(String(tx.transactionStatus)) < 0) {
      reimportAddBlocker_(blockers, 'DATA_MISMATCH', 1);
    }
    if (idCounts[String(tx.fullTxId)] > 1) reimportAddBlocker_(blockers, 'DATA_MISMATCH', 1);
    if (tx.freeeStatus === FREEE_IMPORT_STATUS.IMPORTED ||
        tx.freeeStatus === FREEE_IMPORT_STATUS.NEEDS_FREEE_FIX) {
      reimportAddBlocker_(blockers, 'FREEE_IMPORTED', 1);
    } else if (tx.freeeStatus !== FREEE_IMPORT_STATUS.NOT_IMPORTED) {
      reimportAddBlocker_(blockers, 'DATA_MISMATCH', 1);
    }
  });
  if (targets.length > REIMPORT_MAX_TRANSACTIONS_) {
    reimportAddBlocker_(blockers, 'TOO_MANY_TRANSACTIONS', targets.length);
  }

  var reviews = allReviewRecords_().filter(function(review) {
    return String(review.fileId) === fileId;
  });
  reviews.forEach(function(review) {
    if (String(review.customerId || '') !== customerId) reimportAddBlocker_(blockers, 'DATA_MISMATCH', 1);
  });
  var openReviews = reviews.filter(function(review) {
    return review.status === 'OPEN' || review.status === 'IN_PROGRESS';
  }).sort(function(a, b) {
    var left = String(a.reviewId); var right = String(b.reviewId);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  openReviews.forEach(function(review) {
    if (review.reviewType === 'FORMAT_UNKNOWN') reimportAddBlocker_(blockers, 'FORMAT_UNKNOWN', 1);
  });
  var personDecisions = 0;
  var reviewerExcludedIds = Object.create(null);
  reviews.forEach(function(review) {
    if (review.status === 'RESOLVED') personDecisions += 1;
    else if (review.status === 'EXCLUDED' && review.excludeReason === REVIEW_EXCLUDE_REASON.REVIEWER_JUDGEMENT) {
      personDecisions += 1;
      if (review.fullTxId) reviewerExcludedIds[String(review.fullTxId)] = true;
    }
  });
  var reviewerExcluded = 0;
  targets.forEach(function(tx) {
    if (String(tx.transactionStatus) === TX_STATUS.CANCELED &&
        reviewerExcludedIds[String(tx.fullTxId)]) reviewerExcluded += 1;
  });

  var destinationKeys = Object.create(null);
  var destinations = [];
  targets.forEach(function(tx) {
    var hasAc = !txDestinationEmpty_(tx.destinationSpreadsheetId);
    var hasAd = !txDestinationEmpty_(tx.destinationSheetName);
    if (hasAc && !hasAd) {
      reimportAddBlocker_(blockers, 'UNRECORDED_DESTINATION', 1);
      return;
    }
    if (!hasAc) {
      if (REIMPORT_LIVE_STATUSES_.indexOf(String(tx.transactionStatus)) >= 0 || txHasDestinationRow_(tx)) {
        reimportAddBlocker_(blockers, 'UNRECORDED_DESTINATION', 1);
      }
      return;
    }
    var key = JSON.stringify([String(tx.destinationSpreadsheetId), String(tx.destinationSheetName)]);
    if (!destinationKeys[key]) {
      destinationKeys[key] = {id: String(tx.destinationSpreadsheetId),
        sheet: String(tx.destinationSheetName)};
      destinations.push(destinationKeys[key]);
    }
  });
  if (destinations.length > 1) {
    reimportAddBlocker_(blockers, 'DESTINATION_MISMATCH', destinations.length);
  }
  var dest = destinations.length === 1 ? destinations[0] : null;
  var destCustomer = dest ? Object.assign({}, context.customer, {
    destinationSpreadsheetId: dest.id, destinationSheetName: dest.sheet}) : null;

  var targetItems = targets.map(function(tx) {
    return {tx: tx, statusCode: String(tx.transactionStatus), kind: null,
      clearRow: txHasDestinationRow_(tx) ? Number(tx.destinationRow) : 0, snapshot: null};
  });
  var index = null;
  var counts = {
    transactions: targets.length, rowsToClear: 0, alreadyEmpty: 0, noRow: 0,
    terminalRows: 0, openReviews: openReviews.length, personDecisions: personDecisions,
    reviewerExcluded: reviewerExcluded, manualEdits: 0, uncheckedRows: 0, canceledOrDeleted: 0
  };
  if (!blockers.length) {
    if (dest) index = buildIndex(destCustomer, {valuesOnly: true});
    var classified = reimportClassifyTargets_(targets, dest, destCustomer, index);
    classified.blockers.forEach(function(entry) {
      reimportAddBlocker_(blockers, entry.code, entry.count);
    });
    classified.items.forEach(function(item, position) {
      targetItems[position].kind = item.kind;
      targetItems[position].clearRow = item.clearRow;
      targetItems[position].snapshot = item.snapshot;
      if (item.kind === 'CLEAR') counts.rowsToClear += 1;
      else if (item.kind === 'ALREADY_EMPTY') counts.alreadyEmpty += 1;
      else if (item.kind === 'NO_ROW') counts.noRow += 1;
    });
    counts.terminalRows = classified.terminalRows;
    counts.canceledOrDeleted = targetItems.filter(function(item) {
      var status = String(item.tx.transactionStatus);
      return status === TX_STATUS.CANCELED || status === TX_STATUS.DELETED_ACCEPTED;
    }).length;
  }

  if (!blockers.length && dest) {
    var colsInfo = excludeBatchClearColumns_(destCustomer);
    targetItems.forEach(function(item) {
      if (item.kind !== 'CLEAR') return;
      var status = String(item.tx.transactionStatus);
      if (status !== TX_STATUS.COMMITTED && status !== TX_STATUS.REVIEW_REQUIRED) return;
      var rowNumber = Number(item.clearRow);
      var current = readDestinationRows_(destCustomer, [rowNumber], index)[rowNumber] || {};
      if (destCustomer.columnMapping && destCustomer.columnMapping.G) {
        var rawRow = getAllValuesByRow(index, rowNumber);
        var rawG = rawRow ? rawRow[Number(destCustomer.columnMapping.G) - 1] : undefined;
        current.g = rawG;
      }
      var verified = item.tx.verified || {};
      var keys = ['b', 'f', 'i', 'k', 'm'];
      var allEmpty = keys.every(function(key) {
        return verified[key] === '' || verified[key] === null || verified[key] === undefined;
      });
      if (allEmpty) {
        counts.uncheckedRows += 1;
        return;
      }
      var differs = keys.some(function(key) {
        return !canonicalReadValuesEqual(key, verified[key], current[key]);
      });
      var textOf = function(value) {
        return String(value === undefined || value === null ? '' : value);
      };
      if (!differs && verified.g !== undefined && textOf(verified.g) !== textOf(current.g)) differs = true;
      if (!differs && verified.c !== undefined && textOf(verified.c) !== textOf(current.c)) differs = true;
      if (differs) counts.manualEdits += 1;
    });
  }

  if (!blockers.length) {
    // §5.3 の 9：取引インデックスの確かめ（書く前）。
    var indexGroups = [];
    var indexGroupByKey = Object.create(null);
    targetItems.forEach(function(item) {
      var tx = item.tx;
      var year = reimportYearOf_(tx.registeredAt);
      if (!(Number.isInteger(year) && year >= 2000 && year <= 2100)) {
        reimportAddBlocker_(blockers, 'TX_INDEX_MISMATCH', 1);
        return;
      }
      var key = String(tx.customerId) + '|' + year;
      if (!indexGroupByKey[key]) {
        indexGroupByKey[key] = {customerId: String(tx.customerId), year: year, items: []};
        indexGroups.push(indexGroupByKey[key]);
      }
      indexGroupByKey[key].items.push(item);
    });
    indexGroups.forEach(function(group) {
      var sheet = null;
      try {
        sheet = getTxIndexSheet(group.customerId, group.year, false);
      } catch (error) {
        sheet = null;
      }
      if (!sheet) {
        reimportAddBlocker_(blockers, 'TX_INDEX_MISMATCH', group.items.length);
        return;
      }
      var ids = group.items.map(function(item) { return item.tx.fullTxId; });
      var found = findRowsByColumnValues_(sheet, 1, ids, TX_INDEX_WIDTH_);
      group.items.forEach(function(item) {
        var rows = found[String(item.tx.fullTxId)] || [];
        var active = rows.filter(function(row) { return toBool(row.values[8]); });
        var good = active.length === 1 &&
          String(active[0].values[1]) === group.customerId &&
          String(active[0].values[2]) === fileId &&
          String(active[0].values[7]) === String(item.tx.freeeStatus);
        if (!good) reimportAddBlocker_(blockers, 'TX_INDEX_MISMATCH', 1);
      });
    });
  }

  if (!blockers.length) {
    // §5.3 の 10：印の大きさ。
    var previewMarker = reimportMarkerForPlan_({
      state: state, dest: dest, destCustomer: destCustomer, targets: targetItems,
      counts: counts
    }, {opId: 'RI_' + '00000000-0000-0000-0000-000000000000',
      customerId: customerId, fileId: fileId, actor: context.actor, role: context.role,
      at: '2000-01-01T00:00:00+09:00', runningSince: '2000-01-01T00:00:00+09:00'});
    if (utf8Bytes(JSON.stringify(previewMarker)).length > REIMPORT_MARKER_MAX_BYTES_) {
      reimportAddBlocker_(blockers, 'TOO_MANY_TRANSACTIONS', 1);
    }
  }

  // §5.3 の 11：確認と実行で同じ材料から token を作る。
  var sortedTargets = targetItems.slice().sort(function(a, b) {
    var left = String(a.tx.fullTxId); var right = String(b.tx.fullTxId);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  var targetMaterial = sortedTargets.map(function(item) {
    var tx = item.tx;
    return [String(tx.fullTxId), Number(tx._rowNumber), String(tx.transactionStatus),
      String(tx.freeeStatus), String(tx.destinationSpreadsheetId === undefined || tx.destinationSpreadsheetId === null ? '' : tx.destinationSpreadsheetId),
      String(tx.destinationSheetName === undefined || tx.destinationSheetName === null ? '' : tx.destinationSheetName),
      String(tx.destinationRow === undefined || tx.destinationRow === null ? '' : tx.destinationRow),
      item.kind, Number(item.clearRow) || 0, item.snapshot];
  });
  var reviewMaterial = openReviews.map(function(review) {
    return [String(review.reviewId), String(review.status), String(review.reviewType),
      String(review.fullTxId || '')];
  });
  var material = ['REIMPORT_V1', customerId, fileId, state,
    dest ? [dest.id, dest.sheet] : null,
    targetMaterial, reviewMaterial,
    personDecisions, counts.manualEdits, counts.uncheckedRows];
  var token = sha256Hex(utf8Bytes(JSON.stringify(material)));

  return {
    ok: true, state: state, stateLabel: menuFileStateLabel_(state), fileName: fileName,
    dest: dest, destCustomer: destCustomer, index: index,
    targets: targetItems, openReviews: openReviews, blockers: blockers, token: token,
    counts: counts
  };
}

/** §5.5 確認（読むだけ。何も書かない）。 */
function reimportPreview_(customerId, fileId, context) {
  reimportValidateInputs_(customerId, fileId, context);
  var marker = readReimportMarker_(fileId);
  if (marker && marker.broken === true) return {ok: false, code: 'REIMPORT_PENDING_BROKEN'};
  if (marker && String(marker.customerId) !== String(customerId)) {
    return {ok: false, code: 'REIMPORT_PENDING_BROKEN'};
  }
  if (marker) {
    var process = null;
    var permanent = null;
    try {
      process = getProcessLogRecord_(fileId);
      permanent = getPermanentFileIndexRecord_(fileId);
    } catch (error) {
      return {ok: false, code: 'REIMPORT_PENDING_BROKEN'};
    }
    if (!process || !permanent) return {ok: false, code: 'REIMPORT_PENDING_BROKEN'};
    var state = String(process.values[PROCESS_FIELD_COLUMNS_.internalState - 1] || '');
    var fileName = String(permanent.values[2] || '').replace(removableStatePrefixRegex_(), '');
    var threshold = leaseForceReleaseMinSeconds_();
    var running = false;
    var waitMinutes = 0;
    if (typeof marker.runningSince === 'string' && marker.runningSince !== '') {
      var elapsed = Math.max(0, (Date.now() - new Date(marker.runningSince).getTime()) / 1000);
      if (isFinite(elapsed) && elapsed <= threshold) {
        running = true;
        waitMinutes = Math.max(1, Math.ceil((threshold - elapsed) / 60));
      }
    }
    return {
      ok: true, resume: true, step: marker.step, state: state, fileName: fileName,
      counts: Object.assign({}, marker.counts, marker.done),
      token: marker.opId, running: running, waitMinutes: waitMinutes,
      blockers: [], requiresFreeeConfirmation: false
    };
  }
  var plan = reimportPlan_(customerId, fileId, context);
  if (!plan.ok) return plan;
  return {
    ok: true, resume: false, state: plan.state, stateLabel: plan.stateLabel,
    fileName: plan.fileName, counts: plan.counts, blockers: plan.blockers,
    token: plan.token, requiresFreeeConfirmation: plan.state === 'COMPLETED'
  };
}

function reimportNewRun_(context) {
  var now = partnerBatchClockNow_();
  var startedAt = (typeof context.startedAt === 'number' && isFinite(context.startedAt)) ?
    context.startedAt : now;
  return {startedAt: startedAt, readsAtStart: Number(apiReadCount_) || 0,
    opId: null, step: null, state: null, fileName: '', resumed: false,
    canceled: 0, rowsCleared: 0, alreadyEmpty: 0, noRow: 0, reviewsClosed: 0,
    logged: false};
}

function reimportLogRun_(run, code, detailCode) {
  if (run.logged) return;
  run.logged = true;
  var elapsed = partnerBatchClockNow_() - run.startedAt;
  Logger.log('REIMPORT ' + JSON.stringify({
    opId: run.opId || null,
    code: String(code || 'OK'),
    detailCode: detailCode === undefined || detailCode === null ? null : String(detailCode),
    step: run.step || null,
    state: run.state === undefined ? null : run.state,
    resumed: Boolean(run.resumed),
    canceled: Number(run.canceled) || 0,
    rowsCleared: Number(run.rowsCleared) || 0,
    alreadyEmpty: Number(run.alreadyEmpty) || 0,
    noRow: Number(run.noRow) || 0,
    reviewsClosed: Number(run.reviewsClosed) || 0,
    ms: isFinite(elapsed) ? elapsed : 0,
    reads: (Number(apiReadCount_) || 0) - Number(run.readsAtStart)
  }));
}

function reimportEmit_(run, result, code, detailCode) {
  reimportLogRun_(run, code || result.code || 'OK', detailCode || null);
  return result;
}

function reimportStop_(detailCode, rows, resultCode) {
  var error = new Error(String(detailCode || 'UNEXPECTED'));
  error.__reimportStop = true;
  error.reimportDetailCode = String(detailCode || 'UNEXPECTED');
  error.reimportResultCode = resultCode || null;
  if (Array.isArray(rows)) {
    error.reimportRows = rows.map(Number).filter(function(value, index, list) {
      return isFinite(value) && list.indexOf(value) === index;
    }).sort(function(a, b) { return a - b; });
  }
  return error;
}

function reimportErrorInfo_(error) {
  if (error && error.__reimportStop) {
    return {detailCode: error.reimportDetailCode, resultCode: error.reimportResultCode || null,
      rows: error.reimportRows || null};
  }
  var detail = error && error.code ? String(error.code) : 'UNEXPECTED';
  var rows = error && Array.isArray(error.rows) ? error.rows.slice() : null;
  return {detailCode: detail, resultCode: null, rows: rows};
}

/** §5.6 共通の出口。リースは外さない。 */
function reimportExit_(run, marker, context, fileId, leaseId, error) {
  var info = reimportErrorInfo_(error);
  try {
    faultInjectionPoint('REIMPORT_EXIT_HANDLER');
    var fresh = readReimportMarker_(fileId);
    if (fresh && fresh.broken !== true) {
      fresh.runningSince = null;
      fresh.lastCode = info.detailCode;
      writeReimportMarker_(fresh);
    }
  } catch (ignored) { /* 強制終了と同じ形：何もしない */ }
  if (marker) {
    run.opId = marker.opId || run.opId;
    if (marker.step) run.step = marker.step;
    if (marker.fromState) run.state = run.state || marker.fromState;
    if (Array.isArray(marker.tx)) run.canceled = marker.tx.length;
    if (marker.done) {
      run.rowsCleared = Number(marker.done.rowsCleared) || 0;
      run.reviewsClosed = Number(marker.done.reviewsClosed) || 0;
    }
  }
  var fileName = run.fileName || reimportFileName_(fileId);
  var result = {
    ok: false,
    code: info.resultCode || 'INTERRUPTED',
    detailCode: info.detailCode,
    step: marker && marker.step ? marker.step : run.step,
    fileName: fileName
  };
  if (info.detailCode === 'DESTINATION_VALUE_MISMATCH' ||
      info.detailCode === 'DESTINATION_ROW_MOVED') {
    result.rows = (info.rows || []).slice().sort(function(a, b) { return a - b; });
  }
  reimportLogRun_(run, result.code, info.detailCode);
  return result;
}

/** §5.6 入口。 */
function reimportRun_(customerId, fileId, context, request) {
  var run = reimportNewRun_(context && typeof context === 'object' ? context : {});
  try {
    reimportValidateInputs_(customerId, fileId, context);
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      throw new TypeError('request is required');
    }
    if (typeof request.token !== 'string' || request.token.length === 0) {
      throw new TypeError('request.token must be a non-empty string');
    }
    if (typeof request.notImportedToFreee !== 'boolean') {
      throw new TypeError('request.notImportedToFreee must be a boolean');
    }
    var marker = readReimportMarker_(fileId);
    if (marker && marker.broken === true) {
      return reimportEmit_(run, {ok: false, code: 'REIMPORT_PENDING_BROKEN'},
        'REIMPORT_PENDING_BROKEN', null);
    }
    if (marker && String(marker.customerId) !== String(customerId)) {
      run.opId = marker.opId || null;
      return reimportEmit_(run, {ok: false, code: 'REIMPORT_PENDING_BROKEN'},
        'REIMPORT_PENDING_BROKEN', null);
    }
    if (marker) return reimportResumeRun_(run, customerId, fileId, context, request, marker);
    return reimportFreshRun_(run, customerId, fileId, context, request);
  } catch (error) {
    reimportLogRun_(run, String(error && error.code || 'ERROR'), null);
    throw error;
  }
}

/** §5.7 F2：リースを取る。`RI_` の残りは閾値と印なしのときだけ外す。 */
function reimportAcquireLease_(customerId, fileId, opId, context, run) {
  try {
    return {ok: true, leaseId: acquireLease(customerId, fileId, opId, context.actor,
      LEASE_PURPOSE.WRITE_ONLY)};
  } catch (error) {
    if (String(error && error.code || '') !== 'LEASE_CONFLICT') throw error;
  }
  var leases = activeLeases_().filter(function(lease) {
    return String(lease.fileId) === String(fileId);
  });
  if (!leases.length) {
    return {ok: false, result: {ok: false, code: 'LEASE_CONFLICT',
      waitMinutes: 1, staleLease: false}};
  }
  var threshold = leaseForceReleaseMinSeconds_();
  var nowMs = Date.now();
  function elapsedOf_(lease) {
    return (nowMs - new Date(lease.lastHeartbeat).getTime()) / 1000;
  }
  var staleAll = leases.every(function(lease) {
    var elapsed = elapsedOf_(lease);
    return isFinite(elapsed) && elapsed > threshold;
  });
  var allRi = leases.every(function(lease) {
    return String(lease.runId || '').indexOf('RI_') === 0;
  });
  var markerExists = readReimportMarker_(fileId) !== null;
  if (allRi && staleAll && !markerExists) {
    leases.forEach(function(lease) {
      releaseLeaseById(lease.leaseId, 'REIMPORT_STALE_LEASE');
    });
    try {
      return {ok: true, leaseId: acquireLease(customerId, fileId, opId, context.actor,
        LEASE_PURPOSE.WRITE_ONLY)};
    } catch (secondError) {
      if (String(secondError && secondError.code || '') !== 'LEASE_CONFLICT') throw secondError;
      leases = activeLeases_().filter(function(lease) {
        return String(lease.fileId) === String(fileId);
      });
      if (!leases.length) {
        return {ok: false, result: {ok: false, code: 'LEASE_CONFLICT',
          waitMinutes: 1, staleLease: false}};
      }
      threshold = leaseForceReleaseMinSeconds_();
      nowMs = Date.now();
    }
  }
  var youngest = Math.min.apply(null, leases.map(function(lease) {
    var elapsed = elapsedOf_(lease);
    return isFinite(elapsed) ? elapsed : 0;
  }));
  var waitMinutes = youngest > threshold ? 0 :
    Math.max(1, Math.ceil((threshold - youngest) / 60));
  var staleLease = leases.every(function(lease) {
    var elapsed = elapsedOf_(lease);
    return isFinite(elapsed) && elapsed > threshold;
  });
  return {ok: false, result: {ok: false, code: 'LEASE_CONFLICT',
    waitMinutes: waitMinutes, staleLease: staleLease}};
}

function reimportClassificationChanged_(planTargets, freshTargets) {
  if (!Array.isArray(planTargets) || !Array.isArray(freshTargets)) return true;
  if (planTargets.length !== freshTargets.length) return true;
  for (var i = 0; i < planTargets.length; i += 1) {
    var planned = planTargets[i];
    var fresh = freshTargets[i];
    if (String(planned.tx.fullTxId) !== String(fresh.tx.fullTxId)) return true;
    if (planned.kind !== fresh.kind) return true;
    if (Number(planned.clearRow) !== Number(fresh.clearRow)) return true;
    var left = planned.snapshot;
    var right = fresh.snapshot;
    if ((left === null) !== (right === null)) return true;
    if (left && right) {
      if (left.length !== right.length) return true;
      for (var j = 0; j < left.length; j += 1) {
        if (String(left[j]) !== String(right[j])) return true;
      }
    }
  }
  return false;
}

/** §5.7 新しく始める。 */
function reimportFreshRun_(run, customerId, fileId, context, request) {
  var opId = generateId('RI');
  run.opId = opId;
  var acquired = reimportAcquireLease_(customerId, fileId, opId, context, run);
  if (!acquired.ok) {
    return reimportEmit_(run, acquired.result, 'LEASE_CONFLICT', null);
  }
  var leaseId = acquired.leaseId;
  var keepLease = false;
  try {
    var plan = reimportPlan_(customerId, fileId, context);
    if (!plan.ok) return reimportEmit_(run, plan, plan.code, null);
    run.state = plan.state;
    run.fileName = plan.fileName;
    run.canceled = plan.counts.transactions;
    run.alreadyEmpty = plan.counts.alreadyEmpty;
    run.noRow = plan.counts.noRow;
    if (plan.token !== request.token) {
      return reimportEmit_(run, {ok: false, code: 'CHANGED_SINCE_PREVIEW'},
        'CHANGED_SINCE_PREVIEW', null);
    }
    if (plan.blockers && plan.blockers.length) {
      return reimportEmit_(run, {ok: false, code: plan.blockers[0].code,
        fileName: plan.fileName, blockers: plan.blockers}, plan.blockers[0].code, null);
    }
    if (plan.state === FILE_STATE.COMPLETED && request.notImportedToFreee !== true) {
      return reimportEmit_(run, {ok: false, code: 'FREEE_CONFIRMATION_REQUIRED'},
        'FREEE_CONFIRMATION_REQUIRED', null);
    }
    if (reimportElapsedMs_(run) > REIMPORT_START_BUDGET_MS_) {
      return reimportEmit_(run, {ok: false, code: 'TIME_BUDGET'}, 'TIME_BUDGET', null);
    }
    var marker = reimportMarkerForPlan_(plan, {
      opId: opId, customerId: customerId, fileId: fileId,
      actor: context.actor, role: context.role, at: nowIso_(), runningSince: nowIso_()
    });
    run.step = marker.step;

    var f7Result = null;
    var postMarkerError = null;
    var markerWritten = false;
    try {
      withScriptLock_(function() {
        if (reimportElapsedMs_(run) > REIMPORT_START_BUDGET_MS_) {
          f7Result = {timeBudget: true};
          return;
        }
        assertLeaseHeldForWrite(fileId, leaseId);
        if (plan.dest) {
          var freshIndex = buildIndex(plan.destCustomer, {valuesOnly: true});
          var rawTargets = plan.targets.map(function(item) { return item.tx; });
          var freshClassified = reimportClassifyTargets_(rawTargets, plan.dest, plan.destCustomer, freshIndex);
          var freshTargets = plan.targets.map(function(item, position) {
            var freshItem = freshClassified.items[position] || {kind: null, clearRow: 0, snapshot: null};
            return {tx: item.tx, kind: freshItem.kind, clearRow: freshItem.clearRow,
              snapshot: freshItem.snapshot};
          });
          if (freshClassified.blockers.length ||
              reimportClassificationChanged_(plan.targets, freshTargets)) {
            f7Result = {changed: true};
            return;
          }
        }
        faultInjectionPoint('REIMPORT_BEFORE_MARKER');
        writeReimportMarker_(marker);
        markerWritten = true;
        keepLease = true;
        try {
          faultInjectionPoint('REIMPORT_AFTER_MARKER');
          reimportLogLocked_(marker, context, {resumed: false});
        } catch (error) {
          postMarkerError = error;
        }
      });
    } catch (error) {
      if (markerWritten) {
        postMarkerError = error;
      } else if (String(error && error.code || '') === 'LEASE_CONFLICT') {
        return reimportEmit_(run, {ok: false, code: 'LEASE_CONFLICT',
          waitMinutes: 1, staleLease: false}, 'LEASE_CONFLICT', null);
      } else {
        throw error;
      }
    }
    if (f7Result && f7Result.timeBudget) {
      return reimportEmit_(run, {ok: false, code: 'TIME_BUDGET'}, 'TIME_BUDGET', null);
    }
    if (f7Result && f7Result.changed) {
      return reimportEmit_(run, {ok: false, code: 'CHANGED_SINCE_PREVIEW'},
        'CHANGED_SINCE_PREVIEW', null);
    }
    if (postMarkerError) {
      return reimportExit_(run, marker, context, fileId, leaseId, postMarkerError);
    }
    run.step = marker.step;
    return reimportRunPhases_(run, marker, context, fileId, leaseId,
      plan.dest, plan.destCustomer, false);
  } finally {
    if (!keepLease) releaseLeaseById(leaseId, 'REIMPORT_DONE');
  }
}

/** §5.8 印があるとき。 */
function reimportResumeRun_(run, customerId, fileId, context, request, initialMarker) {
  run.resumed = true;
  run.opId = initialMarker.opId;
  run.step = initialMarker.step;
  run.canceled = initialMarker.tx.length;
  run.rowsCleared = initialMarker.done.rowsCleared;
  run.reviewsClosed = initialMarker.done.reviewsClosed;
  run.state = initialMarker.fromState;
  var marker = initialMarker;
  var leaseId = null;
  var c1 = {result: null, marker: null, leaseId: null};
  try {
    withScriptLock_(function() {
      var m = readReimportMarker_(fileId);
      if (!m || m.broken === true) {
        c1.result = {ok: false, code: m && m.broken === true ?
          'REIMPORT_PENDING_BROKEN' : 'CHANGED_SINCE_PREVIEW'};
        return;
      }
      if (request.token !== m.opId) {
        c1.result = {ok: false, code: 'CHANGED_SINCE_PREVIEW'};
        return;
      }
      var threshold = leaseForceReleaseMinSeconds_();
      if (typeof m.runningSince === 'string' && m.runningSince !== '') {
        var elapsed = Math.max(0, (Date.now() - new Date(m.runningSince).getTime()) / 1000);
        if (isFinite(elapsed) && elapsed <= threshold) {
          c1.result = {ok: false, code: 'STILL_RUNNING',
            waitMinutes: Math.max(1, Math.ceil((threshold - elapsed) / 60))};
          return;
        }
      }
      var leases = activeLeases_().filter(function(lease) {
        return String(lease.fileId) === String(fileId);
      });
      var own = leases.filter(function(lease) {
        return String(lease.runId) === String(m.opId);
      })[0] || null;
      var others = leases.filter(function(lease) {
        return String(lease.runId) !== String(m.opId);
      });
      if (others.length) {
        c1.result = {ok: false, code: 'LEASE_CONFLICT'};
        return;
      }
      if (own) c1.leaseId = String(own.leaseId);
      m.runningSince = nowIso_();
      m.lastCode = null;
      writeReimportMarker_(m);
      c1.marker = m;
    });
  } catch (error) {
    if (String(error && error.code || '') === 'LEASE_CONFLICT') {
      return reimportEmit_(run, {ok: false, code: 'LEASE_CONFLICT',
        waitMinutes: 1, staleLease: false}, 'LEASE_CONFLICT', null);
    }
    throw error;
  }
  if (c1.result) return reimportEmit_(run, c1.result, c1.result.code, null);
  marker = c1.marker;
  leaseId = c1.leaseId || null;

  // C2：リースが無ければ取り直す。
  if (!leaseId) {
    try {
      leaseId = acquireLease(customerId, fileId, marker.opId, context.actor, LEASE_PURPOSE.WRITE_ONLY);
    } catch (error) {
      if (String(error && error.code || '') === 'LEASE_CONFLICT') {
        return reimportExit_(run, marker, context, fileId, null, reimportStop_('LEASE_CONFLICT'));
      }
      return reimportExit_(run, marker, context, fileId, null, error);
    }
  }

  // C4：状態の確かめ。
  var state = null;
  try {
    state = getFileState(fileId);
  } catch (error) {
    return reimportExit_(run, marker, context, fileId, leaseId,
      reimportStop_('FILE_STATE', null, 'REIMPORT_PENDING_BROKEN'));
  }
  run.state = state;
  if ((marker.step === 'LOG' || marker.step === 'ROWS' || marker.step === 'HASH') &&
      state !== marker.fromState) {
    return reimportExit_(run, marker, context, fileId, leaseId,
      reimportStop_('FILE_STATE', null, 'REIMPORT_PENDING_BROKEN'));
  }

  // C5：列対応が途中で変わっていないか。
  var destCustomer = null;
  if (marker.dest) {
    var columnsMatch = false;
    try {
      destCustomer = Object.assign({}, context.customer, {
        destinationSpreadsheetId: marker.dest.id, destinationSheetName: marker.dest.sheet});
      columnsMatch = reimportSameNumberArray_(reimportSortedCols_(destCustomer), marker.cols);
    } catch (error) {
      columnsMatch = false;
    }
    if (!columnsMatch) {
      return reimportExit_(run, marker, context, fileId, leaseId,
        reimportStop_('COLUMNS', null, 'REIMPORT_PENDING_BROKEN'));
    }
  }
  run.fileName = reimportFileName_(fileId);

  // C6：印の step から続ける。
  try {
    if (marker.step === 'LOG') {
      if (reimportElapsedMs_(run) > REIMPORT_TIME_BUDGET_MS_) {
        return reimportExit_(run, marker, context, fileId, leaseId, reimportStop_('TIME_BUDGET'));
      }
      try {
        withScriptLock_(function() {
          if (reimportElapsedMs_(run) > REIMPORT_TIME_BUDGET_MS_) {
            throw reimportStop_('TIME_BUDGET');
          }
          assertLeaseHeldForWrite(fileId, leaseId);
          reimportLogLocked_(marker, context, {resumed: true});
        });
      } catch (error) {
        return reimportExit_(run, marker, context, fileId, leaseId, error);
      }
      run.step = marker.step;
    }
    return reimportRunPhases_(run, marker, context, fileId, leaseId,
      marker.dest, destCustomer, true);
  } catch (error) {
    return reimportExit_(run, marker, context, fileId, leaseId, error);
  }
}

/** ROWS → HASH → STATE を印の step に合わせて進める。 */
function reimportRunPhases_(run, marker, context, fileId, leaseId, dest, destCustomer, resumed) {
  if (marker.step === 'ROWS') {
    var rowsStop = null;
    try {
      rowsStop = reimportRows_(run, marker, context, fileId, leaseId, dest, destCustomer);
    } catch (error) {
      rowsStop = error;
    }
    if (rowsStop) return reimportExit_(run, marker, context, fileId, leaseId, rowsStop);
    run.step = marker.step;
  }
  if (marker.step === 'HASH') {
    var hashStop = null;
    try {
      hashStop = reimportHash_(run, marker, context, fileId, leaseId);
    } catch (error) {
      hashStop = error;
    }
    if (hashStop) return reimportExit_(run, marker, context, fileId, leaseId, hashStop);
    run.step = marker.step;
  }
  try {
    return reimportStatePhase_(run, marker, context, fileId, leaseId, resumed);
  } catch (error) {
    return reimportExit_(run, marker, context, fileId, leaseId, error);
  }
}

/**
 * §5.9 段階 LOG。ロックの中で呼ぶ。ここでは転記先には触らない。
 */
function reimportLogLocked_(marker, context, options) {
  var resumed = Boolean(options && options.resumed);
  var customerId = marker.customerId;
  var fileId = marker.fileId;
  var opId = marker.opId;
  var current = allReviewRecordsAndAuditTail_();

  // 2：取引ログの行を読む。
  var markerRows = marker.tx.map(function(entry) { return Number(entry[0]); });
  var logRows = readRowsByNumbers_(transactionLogSheet_(), markerRows, 5, [fileId],
    TRANSACTION_LOG_WIDTH_);
  if (!logRows) throw reimportStop_('TXLOG_ROWS', null, 'REIMPORT_PENDING_BROKEN');
  var byRow = Object.create(null);
  logRows.forEach(function(row) { byRow[row.rowNumber] = row; });
  var txRecords = [];
  for (var i = 0; i < marker.tx.length; i += 1) {
    var entry = marker.tx[i];
    var row = byRow[entry[0]];
    if (!row) throw reimportStop_('TXLOG_ROWS', null, 'REIMPORT_PENDING_BROKEN');
    var tx = txLogFromRecord_(row);
    if (String(tx.customerId) !== customerId) {
      throw reimportStop_('TXLOG_ROWS', null, 'REIMPORT_PENDING_BROKEN');
    }
    var expectedStatus = REIMPORT_STATUS_CODES_[entry[2]];
    if (tx.active) {
      if (tx.transactionStatus !== expectedStatus && tx.transactionStatus !== TX_STATUS.CANCELED) {
        throw reimportStop_('TXLOG_STATUS', null, 'REIMPORT_PENDING_BROKEN');
      }
    } else if (tx.invalidationReason !== DICT_INVALIDATION_REASON.CANCEL_REPROCESS) {
      throw reimportStop_('TXLOG_STATUS', null, 'REIMPORT_PENDING_BROKEN');
    }
    txRecords.push(tx);
  }

  // 3：取引インデックス。
  var indexGroups = [];
  var indexGroupByKey = Object.create(null);
  txRecords.forEach(function(tx) {
    var year = reimportYearOf_(tx.registeredAt);
    if (!(Number.isInteger(year) && year >= 2000 && year <= 2100)) {
      throw reimportStop_('TX_INDEX', null, 'REIMPORT_PENDING_BROKEN');
    }
    var key = String(year);
    if (!indexGroupByKey[key]) {
      indexGroupByKey[key] = {year: year, items: []};
      indexGroups.push(indexGroupByKey[key]);
    }
    indexGroupByKey[key].items.push(tx);
  });
  var indexWriteGroups = [];
  indexGroups.forEach(function(group) {
    var sheet = null;
    try {
      sheet = getTxIndexSheet(customerId, group.year, false);
    } catch (error) {
      sheet = null;
    }
    if (!sheet) throw reimportStop_('TX_INDEX', null, 'REIMPORT_PENDING_BROKEN');
    var ids = group.items.map(function(tx) { return tx.fullTxId; });
    var found = findRowsByColumnValues_(sheet, 1, ids, TX_INDEX_WIDTH_);
    var rowsToWrite = [];
    group.items.forEach(function(tx) {
      var rows = found[String(tx.fullTxId)] || [];
      var activeRows = rows.filter(function(row) { return toBool(row.values[8]); });
      if (activeRows.length > 1) throw reimportStop_('TX_INDEX', null, 'REIMPORT_PENDING_BROKEN');
      if (activeRows.length === 1) {
        var activeRow = activeRows[0];
        if (String(activeRow.values[1]) !== customerId ||
            String(activeRow.values[2]) !== fileId) {
          throw reimportStop_('TX_INDEX', null, 'REIMPORT_PENDING_BROKEN');
        }
        rowsToWrite.push(Number(activeRow.rowNumber));
      }
    });
    if (rowsToWrite.length) {
      indexWriteGroups.push({sheetName: sheet.getName(), rows: rowsToWrite});
    }
  });

  // 4：要確認。
  var openReviews = current.reviews.filter(function(review) {
    return String(review.fileId) === fileId &&
      (review.status === 'OPEN' || review.status === 'IN_PROGRESS');
  });
  openReviews.forEach(function(review) {
    if (String(review.customerId || '') !== customerId) {
      throw reimportStop_('REVIEW_CUSTOMER', null, 'REIMPORT_PENDING_BROKEN');
    }
  });

  // 5：監査の行（前もって ID を決める）。
  var allAuditEntries = txRecords.map(function(tx, index) {
    var statusCode = REIMPORT_STATUS_CODES_[marker.tx[index][2]];
    return {
      auditId: opId + '-T' + index, type: 'CANCEL', actor: context.actor,
      targetType: 'TRANSACTION', targetId: tx.fullTxId, customerId: customerId,
      before: {AP: true, transactionStatus: statusCode},
      after: {AP: false, transactionStatus: statusCode === TX_STATUS.DELETED_ACCEPTED ?
        TX_STATUS.DELETED_ACCEPTED : TX_STATUS.CANCELED, operationId: opId},
      reason: 'CANCEL_REPROCESS'
    };
  });
  var auditEntries = allAuditEntries;
  if (resumed && allAuditEntries.length) {
    var auditIds = allAuditEntries.map(function(audit) { return audit.auditId; });
    var existing = findRowsByColumnValues_(auditSheet_(), 1, auditIds, 1);
    auditEntries = allAuditEntries.filter(function(audit) {
      var rows = existing[audit.auditId] || [];
      return rows.length === 0;
    });
  }

  // 6：書く（同じ値を何度書いてもよい）。
  var now = nowIso_();
  // 6.1 取引インデックス（年ごとに 200 件ずつ・1 件の 2 範囲は同じ回）。
  var indexSpreadsheetId = null;
  indexWriteGroups.forEach(function(group) {
    for (var start = 0; start < group.rows.length; start += REIMPORT_INDEX_BATCH_) {
      var chunk = group.rows.slice(start, start + REIMPORT_INDEX_BATCH_);
      var data = [];
      chunk.forEach(function(rowNumber) {
        data.push({range: a1Range_(group.sheetName, rowNumber, 9, 9), values: [[false]]});
        data.push({range: a1Range_(group.sheetName, rowNumber, 11, 11), values: [[now]]});
      });
      if (indexSpreadsheetId === null) indexSpreadsheetId = txIndexSpreadsheet_().getId();
      Sheets.Spreadsheets.Values.batchUpdate(
        {valueInputOption: 'RAW', data: data}, indexSpreadsheetId);
    }
  });
  faultInjectionPoint('REIMPORT_AFTER_INDEX');

  // 6.2 取引ログ（100 件ずつ・1 件の範囲は同じ回）。
  if (marker.tx.length) {
    var txLogSheetName = transactionLogSheet_().getName();
    var masterId = masterSpreadsheet_().getId();
    for (var txStart = 0; txStart < marker.tx.length; txStart += REIMPORT_TXLOG_BATCH_) {
      var txChunk = marker.tx.slice(txStart, txStart + REIMPORT_TXLOG_BATCH_);
      var txData = [];
      txChunk.forEach(function(entry) {
        var rowNumber = entry[0];
        var statusCode = REIMPORT_STATUS_CODES_[entry[2]];
        if (statusCode !== TX_STATUS.DELETED_ACCEPTED) {
          txData.push({range: a1Range_(txLogSheetName, rowNumber, 10, 10),
            values: [[TX_STATUS.CANCELED]]});
        }
        txData.push({range: a1Range_(txLogSheetName, rowNumber, 42, 43),
          values: [[false, DICT_INVALIDATION_REASON.CANCEL_REPROCESS]]});
        txData.push({range: a1Range_(txLogSheetName, rowNumber, 45, 45),
          values: [[now]]});
      });
      Sheets.Spreadsheets.Values.batchUpdate(
        {valueInputOption: 'RAW', data: txData}, masterId);
    }
  }
  faultInjectionPoint('REIMPORT_AFTER_TXLOG');

  // 6.3 要確認（80 件ずつ・26 列目は書かない）。
  if (openReviews.length) {
    var reviewSheetName = reviewSheet_().getName();
    var masterIdForReviews = masterSpreadsheet_().getId();
    for (var reviewStart = 0; reviewStart < openReviews.length; reviewStart += REIMPORT_REVIEW_BATCH_) {
      var reviewChunk = openReviews.slice(reviewStart, reviewStart + REIMPORT_REVIEW_BATCH_);
      var reviewData = [];
      reviewChunk.forEach(function(review) {
        var rowNumber = review._rowNumber;
        reviewData.push({range: a1Range_(reviewSheetName, rowNumber, 2, 2),
          values: [['EXCLUDED']]});
        reviewData.push({range: a1Range_(reviewSheetName, rowNumber, 28, 30),
          values: [[context.actor, now, 'CANCEL_FILE']]});
        if (context.role) {
          reviewData.push({range: a1Range_(reviewSheetName, rowNumber, 31, 31),
            values: [[String(context.role)]]});
        }
        reviewData.push({range: a1Range_(reviewSheetName, rowNumber, 32, 32),
          values: [[REVIEW_EXCLUDE_REASON.CANCELED]]});
      });
      Sheets.Spreadsheets.Values.batchUpdate(
        {valueInputOption: 'RAW', data: reviewData}, masterIdForReviews);
    }
  }
  faultInjectionPoint('REIMPORT_AFTER_REVIEWS');

  // 6.4 監査。
  if (auditEntries.length) {
    appendAuditRowsUnlocked_(auditEntries, current.auditTail);
  }
  faultInjectionPoint('REIMPORT_AFTER_AUDIT');

  // 7：印を進める。
  marker.done.reviewsClosed = Number(marker.done.reviewsClosed || 0) + openReviews.length;
  marker.step = 'ROWS';
  writeReimportMarker_(marker);
}

/** §5.10 段階 ROWS。 */
function reimportRows_(run, marker, context, fileId, leaseId, dest, destCustomer) {
  if (reimportElapsedMs_(run) > REIMPORT_TIME_BUDGET_MS_) {
    return reimportStop_('TIME_BUDGET');
  }
  if (!dest) {
    marker.step = 'HASH';
    writeReimportMarker_(marker);
    return null;
  }
  var stopError = null;
  var colsShape = marker.cols.map(function(column) { return {column: Number(column)}; });
  try {
    withScriptLock_(function() {
      if (reimportElapsedMs_(run) > REIMPORT_TIME_BUDGET_MS_) {
        throw reimportStop_('TIME_BUDGET');
      }
      assertLeaseHeldForWrite(fileId, leaseId);
      // 2：取引ログの行を読む（§5.9 の 2 と同じ読み方）。
      var markerRows = marker.tx.map(function(entry) { return Number(entry[0]); });
      var logRows = readRowsByNumbers_(transactionLogSheet_(), markerRows, 5, [fileId],
        TRANSACTION_LOG_WIDTH_);
      if (!logRows) throw reimportStop_('TXLOG_ROWS', null, 'REIMPORT_PENDING_BROKEN');
      var byRow = Object.create(null);
      logRows.forEach(function(row) { byRow[row.rowNumber] = row; });
      var txs = [];
      for (var i = 0; i < marker.tx.length; i += 1) {
        var row = byRow[marker.tx[i][0]];
        if (!row) throw reimportStop_('TXLOG_ROWS', null, 'REIMPORT_PENDING_BROKEN');
        var tx = txLogFromRecord_(row);
        if (String(tx.customerId) !== marker.customerId) {
          throw reimportStop_('TXLOG_ROWS', null, 'REIMPORT_PENDING_BROKEN');
        }
        txs.push(tx);
      }
      var ourIds = Object.create(null);
      txs.forEach(function(tx) { ourIds[String(tx.fullTxId)] = true; });

      // 3：転記先を読む。
      var before = buildIndex(destCustomer, {valuesOnly: true});
      var otherIds = [];
      before.byTxId.forEach(function(_, key) {
        if (!ourIds[String(key)]) otherIds.push(String(key));
      });

      // 4：印の各取引の行を決める。
      var rowsToClear = [];
      var valueMismatchRows = [];
      txs.forEach(function(tx, index) {
        var markerEntry = marker.tx[index];
        var clearRowFromPlan = Number(markerEntry[1]) || 0;
        var hit = getRowByTxId(before, tx.fullTxId);
        if (hit.matchCount >= 2) {
          throw reimportStop_('DUPLICATE_ROW', null, 'REIMPORT_PENDING_BROKEN');
        }
        if (hit.matchCount === 1) {
          var rowNumber = Number(hit.rowNumber);
          if (rowsToClear.indexOf(rowNumber) < 0) rowsToClear.push(rowNumber);
          return;
        }
        if (clearRowFromPlan <= 0) return;
        var rowValues = getAllValuesByRow(before, clearRowFromPlan);
        if (rowValues === null) return;
        if (excludeBatchRowIsClear_(rowValues, colsShape)) return;
        var txIdColumn = Number(destCustomer.columnMapping.txId) - 1;
        var existingId = rowValues ? rowValues[txIdColumn] : '';
        if (existingId !== '' && existingId !== null && existingId !== undefined) return;
        valueMismatchRows.push(clearRowFromPlan);
      });
      if (valueMismatchRows.length) {
        throw reimportStop_('DESTINATION_VALUE_MISMATCH', valueMismatchRows);
      }
      rowsToClear.sort(function(a, b) { return a - b; });

      // 5：消す（範囲は行の途中で切らない）。
      if (rowsToClear.length) {
        var data = [];
        var rangesInChunk = 0;
        rowsToClear.forEach(function(rowNumber) {
          var rowRanges = [];
          marker.cols.forEach(function(column) {
            rowRanges.push({range: a1Range_(dest.sheet, rowNumber, Number(column), Number(column)),
              values: [['']]});
          });
          if (rangesInChunk && rangesInChunk + rowRanges.length > REIMPORT_CLEAR_MAX_RANGES_) {
            Sheets.Spreadsheets.Values.batchUpdate(
              {valueInputOption: 'RAW', data: data}, dest.id);
            data = [];
            rangesInChunk = 0;
          }
          rowRanges.forEach(function(item) { data.push(item); });
          rangesInChunk += rowRanges.length;
        });
        if (data.length) {
          Sheets.Spreadsheets.Values.batchUpdate(
            {valueInputOption: 'RAW', data: data}, dest.id);
        }
      }
      faultInjectionPoint('REIMPORT_AFTER_CLEAR');

      // 7：読み直して確かめる（S5）。
      if (rowsToClear.length) {
        var after = buildIndex(destCustomer, {valuesOnly: true});
        var stillDirty = rowsToClear.filter(function(rowNumber) {
          return !excludeBatchRowIsClear_(getAllValuesByRow(after, rowNumber), colsShape);
        });
        if (stillDirty.length) {
          throw reimportStop_('DESTINATION_VALUE_MISMATCH', stillDirty);
        }
        var moved = false;
        var afterKeys = Object.create(null);
        after.byTxId.forEach(function(_, key) { afterKeys[String(key)] = true; });
        Object.keys(ourIds).forEach(function(id) {
          if (afterKeys[id]) moved = true;
        });
        otherIds.forEach(function(id) {
          if (!afterKeys[id]) moved = true;
        });
        if (moved) throw reimportStop_('DESTINATION_ROW_MOVED', rowsToClear);
      }

      // 8・9：印を進める。
      marker.done.rowsCleared = Number(marker.done.rowsCleared || 0) + rowsToClear.length;
      marker.step = 'HASH';
      writeReimportMarker_(marker);
    });
  } catch (error) {
    if (error && error.__reimportStop) stopError = error;
    else throw error;
  }
  return stopError;
}

/** §5.11 段階 HASH（ロックの外）。 */
function reimportHash_(run, marker, context, fileId, leaseId) {
  if (reimportElapsedMs_(run) > REIMPORT_TIME_BUDGET_MS_) return reimportStop_('TIME_BUDGET');
  try {
    assertLeaseHeldForWrite(fileId, leaseId);
  } catch (error) {
    return error;
  }
  var ok = null;
  try {
    ok = clearSubmittedContentHash(fileId);
  } catch (error) {
    return error;
  }
  if (!ok) return reimportStop_('HASH', null, 'REIMPORT_PENDING_BROKEN');
  try {
    faultInjectionPoint('REIMPORT_AFTER_HASH');
  } catch (error) {
    return error;
  }
  try {
    var process = getProcessLogRecord_(fileId);
    if (!process) return reimportStop_('FILE_STATE', null, 'REIMPORT_PENDING_BROKEN');
    marker.processRunId = String(process.values[PROCESS_FIELD_COLUMNS_.runId - 1]);
    marker.step = 'STATE';
    writeReimportMarker_(marker);
  } catch (error) {
    return error;
  }
  return null;
}

/** §5.12 段階 STATE（ロックの外。自分でロックを取る関数だけを使う）。 */
function reimportStatePhase_(run, marker, context, fileId, leaseId, resumed) {
  if (reimportElapsedMs_(run) > REIMPORT_TIME_BUDGET_MS_) {
    return reimportExit_(run, marker, context, fileId, leaseId, reimportStop_('TIME_BUDGET'));
  }
  var process = null;
  try {
    process = getProcessLogRecord_(fileId);
  } catch (error) {
    process = null;
  }
  if (!process) {
    return reimportExit_(run, marker, context, fileId, leaseId,
      reimportStop_('FILE_STATE', null, 'REIMPORT_PENDING_BROKEN'));
  }
  var state = String(process.values[PROCESS_FIELD_COLUMNS_.internalState - 1] || '');
  run.state = state;
  var active = 0;
  try {
    active = getTransactionsForFile_(fileId).length;
  } catch (error) {
    return reimportExit_(run, marker, context, fileId, leaseId,
      reimportStop_('FILE_STATE', null, 'REIMPORT_PENDING_BROKEN'));
  }

  // 2：古い印か。
  var actualRunId = String(process.values[PROCESS_FIELD_COLUMNS_.runId - 1] || '');
  var submittedHash = process.values[PROCESS_FIELD_COLUMNS_.submittedContentHash - 1];
  var hasSubmittedHash = submittedHash !== '' && submittedHash !== null && submittedHash !== undefined;
  if (actualRunId !== String(marker.processRunId) || hasSubmittedHash) {
    try {
      if (leaseId) releaseLeaseById(leaseId, 'REIMPORT_DONE');
    } catch (error) {
      return reimportExit_(run, marker, context, fileId, leaseId, error);
    }
    try {
      deleteReimportMarker_(fileId);
    } catch (error) {
      return reimportExit_(run, marker, context, fileId, leaseId, error);
    }
    var renameStateDone = String(process.values[PROCESS_FIELD_COLUMNS_.renameState - 1] || '');
    run.canceled = marker.tx.length;
    run.rowsCleared = Number(marker.done.rowsCleared) || 0;
    run.reviewsClosed = Number(marker.done.reviewsClosed) || 0;
    run.step = 'STATE';
    var alreadyDone = {
      ok: true, code: 'ALREADY_DONE', fileId: fileId,
      fileName: run.fileName || reimportFileName_(fileId),
      previousState: marker.fromState, nextState: state,
      canceled: marker.tx.length,
      rowsCleared: Number(marker.done.rowsCleared) || 0,
      reviewsClosed: Number(marker.done.reviewsClosed) || 0,
      renameState: renameStateDone, resumed: Boolean(resumed),
      ms: reimportElapsedMs_(run),
      reads: (Number(apiReadCount_) || 0) - Number(run.readsAtStart)
    };
    reimportLogRun_(run, 'ALREADY_DONE', null);
    return alreadyDone;
  }

  // 3：リースの門。
  try {
    assertLeaseHeldForWrite(fileId, leaseId);
  } catch (error) {
    return reimportExit_(run, marker, context, fileId, leaseId, error);
  }

  // 4：状態の遷移（必ず CANCELED を経る）。
  try {
    if (state === marker.fromState && active === 0) {
      transitionFileState(fileId, state, 'CANCELED', null);
      faultInjectionPoint('REIMPORT_AFTER_CANCELED');
      transitionFileState(fileId, 'CANCELED', 'DISCOVERED', null);
    } else if (state === 'CANCELED') {
      transitionFileState(fileId, 'CANCELED', 'DISCOVERED', null);
    } else if (state === 'DISCOVERED' && active === 0) {
      // 遷移は済んでいる。
    } else {
      return reimportExit_(run, marker, context, fileId, leaseId,
        reimportStop_('FILE_STATE', null, 'REIMPORT_PENDING_BROKEN'));
    }
    run.state = 'DISCOVERED';
    faultInjectionPoint('REIMPORT_AFTER_DISCOVERED');
  } catch (error) {
    return reimportExit_(run, marker, context, fileId, leaseId, error);
  }

  // 5：ファイルの監査。
  try {
    var auditId = marker.opId + '-F';
    var auditEntry = {
      auditId: auditId, type: 'REVIEW_RESOLVE', actor: context.actor,
      targetType: 'FILE', targetId: fileId, customerId: marker.customerId,
      before: {fileState: marker.fromState},
      after: {fileState: 'DISCOVERED', operation: 'REIMPORT_FILE',
        operationId: marker.opId, canceled: marker.tx.length,
        rowsCleared: Number(marker.done.rowsCleared) || 0,
        reviewsClosed: Number(marker.done.reviewsClosed) || 0},
      reason: 'WEBAPP'
    };
    withScriptLock_(function() {
      if (resumed) {
        var existing = findRowsByColumnValues_(auditSheet_(), 1, [auditId], 1);
        var rows = existing[auditId] || [];
        if (rows.length) return;
      }
      appendAuditRowsUnlocked_([auditEntry]);
    });
  } catch (error) {
    return reimportExit_(run, marker, context, fileId, leaseId, error);
  }

  // 6：リースを外す。
  try {
    releaseLeaseById(leaseId, 'REIMPORT_DONE');
    faultInjectionPoint('REIMPORT_AFTER_LEASE_RELEASE');
  } catch (error) {
    return reimportExit_(run, marker, context, fileId, leaseId, error);
  }

  // 7：印を消す（リースを外した後）。
  try {
    deleteReimportMarker_(fileId);
  } catch (error) {
    return reimportExit_(run, marker, context, fileId, leaseId, error);
  }

  // 8：改名状態を読み直す。
  var renameState = '';
  try {
    var after = getProcessLogRecord_(fileId);
    renameState = after ? String(after.values[PROCESS_FIELD_COLUMNS_.renameState - 1] || '') : '';
  } catch (ignored) {
    renameState = '';
  }

  // 9：記録して成功の戻り値（§5.6）。
  run.step = 'STATE';
  run.canceled = marker.tx.length;
  run.rowsCleared = Number(marker.done.rowsCleared) || 0;
  run.reviewsClosed = Number(marker.done.reviewsClosed) || 0;
  var result = {
    ok: true, fileId: fileId, fileName: run.fileName || reimportFileName_(fileId),
    previousState: marker.fromState, nextState: 'DISCOVERED',
    canceled: marker.tx.length,
    rowsCleared: Number(marker.done.rowsCleared) || 0,
    reviewsClosed: Number(marker.done.reviewsClosed) || 0,
    renameState: renameState, resumed: Boolean(resumed),
    ms: reimportElapsedMs_(run),
    reads: (Number(apiReadCount_) || 0) - Number(run.readsAtStart)
  };
  reimportLogRun_(run, 'OK', null);
  return result;
}
