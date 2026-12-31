// Maintained compatibility patch for the pouchdb-utils@7.0.0 dependency used
// by pouchdb-adapter-websql-core@7.0.0.
Changes.prototype.addListener = function (dbName, id, db, opts) {
  if (this._listeners[id]) return;
  var self = this;
  var inprogress = false;
  var pageSize = 4;

  function eventFunction() {
    if (!self._listeners[id]) return;
    if (inprogress) {
      inprogress = 'waiting';
      return;
    }
    inprogress = true;
    var changesSeen = 0;
    var changesOpts = pick(opts, [
      'style', 'include_docs', 'attachments', 'conflicts', 'filter',
      'doc_ids', 'view', 'since', 'query_params', 'binary'
    ]);
    changesOpts.limit = pageSize;
    changesOpts.return_docs = false;

    function onError(error) {
      inprogress = false;
      if (error && error.code === 'NATIVE_SQLITE_DOCUMENT_TOO_LARGE' &&
          self._listeners[id]) {
        opts.complete(error);
      }
    }

    db.changes(changesOpts).on('change', function (change) {
      if (change.seq > opts.since && !opts.cancelled) {
        opts.since = change.seq;
        changesSeen++;
        opts.onChange(change);
      }
    }).on('complete', function (result) {
      var previousSince = opts.since;
      var sequenceAdvanced = result && result.last_seq > previousSince;
      if (sequenceAdvanced) opts.since = result.last_seq;
      // Continue when SQLite scanned a full page even if the selector hid
      // some rows. The adapter reports the last scanned sequence separately
      // from the filtered change callbacks.
      var shouldContinue = inprogress === 'waiting' || changesSeen >= pageSize || sequenceAdvanced;
      inprogress = false;
      if (shouldContinue) immediate(eventFunction);
    }).on('error', onError);
  }

  this._listeners[id] = eventFunction;
  this.on(dbName, eventFunction);
};
