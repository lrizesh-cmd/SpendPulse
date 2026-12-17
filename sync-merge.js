/**
 * SpendPulse 云端流水合并。
 *
 * 纯函数，不碰网络和 localStorage，方便在手机页面和 Node 测试里共用。
 *
 * 规则：
 * - 以 id 对齐。同一 id 的日期、金额、分类、备注、普通标签不同时，以表格为准。
 * - 手机上刚改过、还没写回的记录带 phoneDirty：这次以手机为准，写回成功后再交给表格。
 * - 临时支出不是新列。写回时标记只放在 tags 里的「临时支出」。
 *   读到「臨時出費」也当作临时支出，下次写回改成「临时支出」。
 *   手机正在改、还没写回时（phoneDirty）以手机上的标记为准。
 *   写回之后以表格为准：表格里加上或删掉这个标签，下次打开会跟着变。
 *   没有标记、也没有 oneOff 的旧记录跟以前完全一样。
 * - deletedIds 里的 id 视为手机上已删除：从结果中去掉，也不会被表格重新加回来。
 * - 只在手机上的记录保留。只在表格上的记录并入。
 * - 没有 id 的表格行按内容指纹分配稳定的本地 id，避免每次打开都复制一条。
 *   普通行的指纹和加临时支出之前一样，已保存的 id 对照不会失效。
 * - 推送载荷只含原来的 7 列，不新增字段。临时支出只多一个 tags 值。
 *   无 id 的表格行在回写时仍写空 id，避免给已有单元格填上新值。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.SpendPulseSync = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var CANONICAL_KEYS = ['id', 'date', 'amount', 'type', 'category', 'note', 'tags'];
  var ONE_OFF_TAG = '临时支出';
  var ONE_OFF_TAG_ALIAS = '臨時出費';
  var idSeq = 0;

  function defaultCreateId() {
    idSeq += 1;
    return 'fin_' + Date.now() + '_' + idSeq;
  }

  function normalizeDate(value) {
    var s = String(value == null ? '' : value).trim();
    var match = s.match(/^(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : s.slice(0, 10);
  }

  function coerceTags(tags) {
    if (Array.isArray(tags)) {
      return tags.map(function (tag) { return String(tag); });
    }
    if (typeof tags === 'string') {
      var trimmed = tags.trim();
      if (!trimmed) return [];
      try {
        var parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map(function (tag) { return String(tag); });
        }
      } catch (err) {
        return [];
      }
    }
    return [];
  }

  function isOneOffMarker(tag) {
    return tag === ONE_OFF_TAG || tag === ONE_OFF_TAG_ALIAS;
  }

  function stripOneOffTag(tags) {
    var kept = [];
    (tags || []).forEach(function (tag) {
      if (!isOneOffMarker(tag)) kept.push(tag);
    });
    return kept;
  }

  function hasOneOffTag(tags) {
    for (var i = 0; i < (tags || []).length; i++) {
      if (isOneOffMarker(tags[i])) return true;
    }
    return false;
  }

  function hasAliasOneOffTag(raw) {
    var tags = coerceTags(raw && raw.tags);
    for (var i = 0; i < tags.length; i++) {
      if (tags[i] === ONE_OFF_TAG_ALIAS) return true;
    }
    return false;
  }

  /**
   * oneOff true/false 是手机上的明确选择。
   * 缺字段的旧记录再看 tags 里有没有「临时支出」。
   */
  function isOneOff(raw) {
    if (!raw || typeof raw !== 'object') return false;
    if (raw.oneOff === true) return true;
    if (raw.oneOff === false) return false;
    return hasOneOffTag(coerceTags(raw.tags));
  }

  function normalizeRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var id = raw.id == null ? '' : String(raw.id).trim();
    var date = normalizeDate(raw.date);
    var amountNum = typeof raw.amount === 'number'
      ? raw.amount
      : Number(String(raw.amount == null ? '' : raw.amount).trim());
    var amount = Number.isFinite(amountNum) ? amountNum : 0;
    var type = raw.type == null || String(raw.type).trim() === ''
      ? 'expense'
      : String(raw.type);
    var category = raw.category == null || String(raw.category).trim() === ''
      ? 'other'
      : String(raw.category);
    var note = raw.note == null ? '' : String(raw.note);
    var tags = stripOneOffTag(coerceTags(raw.tags));
    var oneOff = isOneOff(raw);
    if (!id && !date) return null;
    return {
      id: id,
      date: date,
      amount: amount,
      type: type,
      category: category,
      note: note,
      tags: tags,
      oneOff: oneOff
    };
  }

  function isIncome(raw) {
    return !!(raw && String(raw.type) === 'income');
  }

  function baseSignature(rec) {
    return JSON.stringify([
      rec.date,
      rec.amount,
      rec.type,
      rec.category,
      rec.note,
      rec.tags
    ]);
  }

  /**
   * 空 id 行的指纹。普通行与旧版本完全相同，避免已保存的 id 对照失效。
   * 临时支出只在末尾多一段，不改普通行的键。
   */
  function rowFingerprint(rec) {
    var base = baseSignature(rec);
    return rec.oneOff === true ? base + '|oneOff' : base;
  }

  function recordsEqual(a, b) {
    var left = normalizeRecord(a);
    var right = normalizeRecord(b);
    if (!left || !right) return false;
    return baseSignature(left) === baseSignature(right) && left.oneOff === right.oneOff;
  }

  function sameBaseContent(a, b) {
    var left = normalizeRecord(a);
    var right = normalizeRecord(b);
    if (!left || !right) return false;
    return baseSignature(left) === baseSignature(right);
  }

  function canonicalRecord(rec) {
    var norm = normalizeRecord(rec);
    if (!norm) return null;
    var out = {
      id: norm.id,
      date: norm.date,
      amount: norm.amount,
      type: norm.type,
      category: norm.category,
      note: norm.note,
      tags: norm.tags.slice()
    };
    if (norm.oneOff) out.oneOff = true;
    return out;
  }

  function withResolvedOneOff(rec, oneOff) {
    var copy = Object.assign({}, rec);
    if (Array.isArray(copy.tags)) copy.tags = stripOneOffTag(copy.tags);
    if (oneOff) copy.oneOff = true;
    else delete copy.oneOff;
    return copy;
  }

  function resolveOneOff(localRaw, sheetNorm) {
    if (localRaw && localRaw.phoneDirty === true) return isOneOff(localRaw);
    return !!(sheetNorm && sheetNorm.oneOff);
  }

  function blankRowKey(rec, occurrence) {
    var base = rowFingerprint(rec);
    return occurrence === 1 ? base : base + '#' + occurrence;
  }

  function toIdSet(ids) {
    var set = new Set();
    (ids || []).forEach(function (id) {
      if (id == null) return;
      var key = String(id).trim();
      if (key) set.add(key);
    });
    return set;
  }

  function cloneAliases(aliases) {
    var copy = {};
    if (!aliases || typeof aliases !== 'object') return copy;
    Object.keys(aliases).forEach(function (key) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') return;
      var value = aliases[key];
      if (typeof value === 'string' && value.trim()) copy[key] = value.trim();
    });
    return copy;
  }

  function sameRecordList(a, b) {
    if (a === b) return true;
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
      var left = a[i];
      var right = b[i];
      if (left === right) continue;
      if (!left || !right) return false;
      if (String(left.id == null ? '' : left.id) !== String(right.id == null ? '' : right.id)) return false;
      if ((left.phoneDirty === true) !== (right.phoneDirty === true)) return false;
      if (isIncome(left) || isIncome(right)) {
        if (isIncome(left) !== isIncome(right)) return false;
        continue;
      }
      if (!recordsEqual(left, right)) return false;
    }
    return true;
  }

  /**
   * 合并本地流水和表格流水。
   * localRecords 里的 income 原样保留（不参与表格合并，也不会被推送）。
   */
  function mergeRecords(localRecords, sheetRecords, deletedIds, options) {
    var opts = options || {};
    var createId = typeof opts.createId === 'function' ? opts.createId : defaultCreateId;
    var tombstones = toIdSet(deletedIds);
    var idAliases = cloneAliases(opts.idAliases);
    var aliasIds = new Set(Object.keys(idAliases).map(function (key) { return idAliases[key]; }));
    var result = [];
    var indexById = new Map();
    var stats = { added: 0, updated: 0, removed: 0, skippedDeleted: 0 };

    (localRecords || []).forEach(function (raw) {
      if (!raw || typeof raw !== 'object') return;
      if (isIncome(raw)) {
        result.push(raw);
        return;
      }
      var norm = normalizeRecord(raw);
      if (!norm) return;
      var id = norm.id;
      if (!id) {
        id = createId();
        raw = canonicalRecord(Object.assign({}, norm, { id: id }));
      }
      if (tombstones.has(id)) {
        stats.removed += 1;
        return;
      }
      if (indexById.has(id)) return;
      var stored = raw.id != null && String(raw.id).trim() === id ? raw : canonicalRecord(Object.assign({}, norm, { id: id }));
      indexById.set(id, result.length);
      result.push(stored);
    });

    var blankOccurrence = Object.create(null);

    (sheetRecords || []).forEach(function (raw) {
      if (isIncome(raw)) return;
      var norm = normalizeRecord(raw);
      if (!norm) return;
      var id = norm.id;
      if (!id) {
        var signature = rowFingerprint(norm);
        var occurrence = (blankOccurrence[signature] || 0) + 1;
        blankOccurrence[signature] = occurrence;
        var aliasKey = blankRowKey(norm, occurrence);
        if (idAliases[aliasKey]) {
          id = idAliases[aliasKey];
        } else {
          var guard = 0;
          do {
            id = createId();
            guard += 1;
          } while ((indexById.has(id) || aliasIds.has(id)) && guard < 8);
          if (indexById.has(id) || aliasIds.has(id)) {
            id = id + '_' + guard;
          }
          idAliases[aliasKey] = id;
          aliasIds.add(id);
        }
        norm = canonicalRecord(Object.assign({}, norm, { id: id }));
      } else {
        norm = canonicalRecord(norm);
      }

      if (tombstones.has(id)) {
        stats.skippedDeleted += 1;
        return;
      }

      if (indexById.has(id)) {
        var idx = indexById.get(id);
        var current = result[idx];
        if (current && current.phoneDirty === true) {
          if (sameBaseContent(current, norm) && isOneOff(current) === (norm.oneOff === true)) {
            var synced = withResolvedOneOff(current, norm.oneOff === true);
            delete synced.phoneDirty;
            result[idx] = synced;
          } else if (hasOneOffTag(coerceTags(current.tags))) {
            var cleaned = withResolvedOneOff(current, isOneOff(current));
            cleaned.phoneDirty = true;
            result[idx] = cleaned;
          }
          return;
        }
        var baseSame = sameBaseContent(current, norm);
        var resolved = resolveOneOff(current, norm);
        if (!baseSame) {
          var adopted = canonicalRecord(norm);
          if (resolved) adopted.oneOff = true;
          else delete adopted.oneOff;
          result[idx] = adopted;
          stats.updated += 1;
        } else if (isOneOff(current) !== resolved || hasOneOffTag(coerceTags(current.tags))) {
          result[idx] = withResolvedOneOff(current, resolved);
          stats.updated += 1;
        }
        return;
      }

      indexById.set(id, result.length);
      result.push(norm);
      stats.added += 1;
    });

    return {
      records: result,
      idAliases: idAliases,
      stats: stats
    };
  }

  /**
   * 表格是否还缺本地记录、仍留着手机已删除的 id，
   * 或合并后的临时支出标记 / 手机未写回的修改还没反映到表格。
   * 普通字段在合并时已经采用表格版本，不会因为这种差异回写。
   * 没有 id 的表格行如果内容已经在本地，也不算缺行；标记不同仍要回写 tags。
   */
  function sheetNeedsUpdate(records, sheetRecords, deletedIds) {
    var tombstones = toIdSet(deletedIds);
    var sheetById = new Map();
    var blanks = [];
    var tombstoneStillOnSheet = false;
    var aliasStillOnSheet = false;

    (sheetRecords || []).forEach(function (raw) {
      if (hasAliasOneOffTag(raw)) aliasStillOnSheet = true;
      if (isIncome(raw)) return;
      var norm = normalizeRecord(raw);
      if (!norm) return;
      if (norm.id && tombstones.has(norm.id)) {
        tombstoneStillOnSheet = true;
        return;
      }
      if (!norm.id) {
        blanks.push(norm);
        return;
      }
      sheetById.set(norm.id, norm);
    });
    if (tombstoneStillOnSheet) return true;

    var matchedBlank = new Set();
    var expenses = [];
    (records || []).forEach(function (raw) {
      if (isIncome(raw)) return;
      var norm = normalizeRecord(raw);
      if (!norm || !norm.id) return;
      if (tombstones.has(norm.id)) return;
      expenses.push(norm);
    });

    for (var i = 0; i < expenses.length; i++) {
      var local = expenses[i];
      if (sheetById.has(local.id)) {
        var remote = sheetById.get(local.id);
        if (!sameBaseContent(local, remote) || local.oneOff !== remote.oneOff) return true;
        continue;
      }
      var matched = false;
      for (var j = 0; j < blanks.length; j++) {
        if (matchedBlank.has(j)) continue;
        if (sameBaseContent(blanks[j], local)) {
          matchedBlank.add(j);
          matched = true;
          if (blanks[j].oneOff !== local.oneOff) return true;
          break;
        }
      }
      if (!matched) return true;
    }
    if (aliasStillOnSheet) return true;
    return false;
  }

  /**
   * 拉取失败时不合并、不推送，并且返回调用方原来的 localRecords 引用。
   */
  function planCloudSync(input) {
    var source = input || {};
    var localRecords = Array.isArray(source.localRecords) ? source.localRecords : [];
    var deletedIds = [];
    toIdSet(source.deletedIds).forEach(function (id) { deletedIds.push(id); });
    var idAliases = cloneAliases(source.idAliases);

    if (source.pullOk !== true || !Array.isArray(source.sheetRecords)) {
      return {
        push: false,
        records: localRecords,
        deletedIds: deletedIds,
        idAliases: idAliases,
        stats: { added: 0, updated: 0, removed: 0, skippedDeleted: 0 }
      };
    }

    var merged = mergeRecords(localRecords, source.sheetRecords, deletedIds, {
      idAliases: idAliases,
      createId: source.createId
    });

    var sheetIds = toIdSet();
    (source.sheetRecords || []).forEach(function (raw) {
      if (!raw || raw.id == null) return;
      var id = String(raw.id).trim();
      if (id) sheetIds.add(id);
    });
    var stillDeleted = deletedIds.filter(function (id) { return sheetIds.has(id); });

    return {
      push: sheetNeedsUpdate(merged.records, source.sheetRecords, stillDeleted),
      records: merged.records,
      deletedIds: stillDeleted,
      idAliases: merged.idAliases,
      stats: merged.stats
    };
  }

  /**
   * 生成 sync_all 的 records。只输出表格原有的 7 个字段。
   * 临时支出写成 tags 里的「临时支出」，不增加列。
   * 由空 id 行生成的本地 id 若仍对得上一条空 id 表格行，回写时把 id 留空。
   */
  function buildSheetPayload(records, sheetRecords, idAliases) {
    var aliasIds = new Set();
    var aliases = cloneAliases(idAliases);
    Object.keys(aliases).forEach(function (key) { aliasIds.add(aliases[key]); });

    var blanks = [];
    (sheetRecords || []).forEach(function (raw) {
      if (isIncome(raw)) return;
      var norm = normalizeRecord(raw);
      if (norm && !norm.id) blanks.push(norm);
    });
    var usedBlank = new Set();

    var payload = [];
    (records || []).forEach(function (raw) {
      if (isIncome(raw)) return;
      var norm = canonicalRecord(raw);
      if (!norm || !norm.id) return;
      if (aliasIds.has(norm.id)) {
        for (var i = 0; i < blanks.length; i++) {
          if (usedBlank.has(i)) continue;
          if (sameBaseContent(blanks[i], norm)) {
            usedBlank.add(i);
            norm = canonicalRecord(Object.assign({}, norm, { id: '' }));
            break;
          }
        }
      }
      var row = {};
      CANONICAL_KEYS.forEach(function (key) { row[key] = norm[key]; });
      if (norm.oneOff) {
        var tags = Array.isArray(row.tags) ? row.tags.slice() : [];
        if (tags.indexOf(ONE_OFF_TAG) === -1) tags.push(ONE_OFF_TAG);
        row.tags = tags;
      }
      payload.push(row);
    });
    return payload;
  }

  /**
   * 推送名单必须仍包含表格上每一条未删除的有 id 流水。
   * 否则 sync_all 会先清空工作表，把表格里的行写丢。
   */
  function pushPreservesSheetRows(payloadRecords, sheetRecords, deletedIds) {
    var tombstones = toIdSet(deletedIds);
    var payload = [];
    (payloadRecords || []).forEach(function (row) {
      if (isIncome(row)) return;
      var norm = normalizeRecord(row);
      if (norm) payload.push(norm);
    });
    var payloadIds = toIdSet(payload.map(function (row) { return row.id; }));
    var used = new Set();
    var sheetRows = sheetRecords || [];

    function takeMatching(sheetRow) {
      for (var n = 0; n < payload.length; n++) {
        if (used.has(n)) continue;
        if (sameBaseContent(payload[n], sheetRow)) {
          used.add(n);
          return true;
        }
      }
      return false;
    }

    for (var i = 0; i < sheetRows.length; i++) {
      var raw = sheetRows[i];
      if (isIncome(raw)) continue;
      var norm = normalizeRecord(raw);
      if (!norm) continue;
      if (norm.id) {
        if (tombstones.has(norm.id)) continue;
        if (!payloadIds.has(norm.id)) return false;
        continue;
      }
      if (!takeMatching(norm)) return false;
    }
    return true;
  }

  /**
   * 成功推送后丢掉这次已经从表格移除的删除标记。
   * 推送过程中新记下的删除标记保留，留给下一次同步。
   */
  function pruneTombstones(deletedIds, pushedRecords, deletedIdsAtPushStart) {
    var pushed = toIdSet((pushedRecords || []).map(function (row) { return row && row.id; }));
    var snapshot = toIdSet(deletedIdsAtPushStart);
    var kept = [];
    toIdSet(deletedIds).forEach(function (id) {
      if (!snapshot.has(id)) {
        kept.push(id);
        return;
      }
      if (pushed.has(id)) kept.push(id);
    });
    return kept;
  }

  return {
    normalizeRecord: normalizeRecord,
    isOneOff: isOneOff,
    recordsEqual: recordsEqual,
    sameRecordList: sameRecordList,
    mergeRecords: mergeRecords,
    sheetNeedsUpdate: sheetNeedsUpdate,
    planCloudSync: planCloudSync,
    buildSheetPayload: buildSheetPayload,
    pushPreservesSheetRows: pushPreservesSheetRows,
    pruneTombstones: pruneTombstones
  };
});
