package net.worshipsync.app.find;

/** UI-thread-confined state for Android WebView's untagged asynchronous find callbacks. */
final class NativePageFindState {
    static final class Request {
        final String query;
        final String sessionId;

        Request(String query, String sessionId) {
            this.query = query;
            this.sessionId = sessionId;
        }
    }

    static final class Decision {
        final Request start;
        final boolean clearMatches;
        final boolean emitResult;
        final String sessionId;
        final int activeMatchOrdinal;
        final int numberOfMatches;
        final boolean finalUpdate;

        private Decision(
            Request start,
            boolean clearMatches,
            boolean emitResult,
            String sessionId,
            int activeMatchOrdinal,
            int numberOfMatches,
            boolean finalUpdate
        ) {
            this.start = start;
            this.clearMatches = clearMatches;
            this.emitResult = emitResult;
            this.sessionId = sessionId;
            this.activeMatchOrdinal = activeMatchOrdinal;
            this.numberOfMatches = numberOfMatches;
            this.finalUpdate = finalUpdate;
        }

        static Decision idle() {
            return new Decision(null, false, false, "", 0, 0, false);
        }

        static Decision clear() {
            return new Decision(null, true, false, "", 0, 0, false);
        }

        static Decision start(Request request) {
            return new Decision(request, false, false, "", 0, 0, false);
        }

        static Decision result(String sessionId, int ordinal, int count, boolean done, Request next) {
            return new Decision(next, false, true, sessionId, ordinal, count, done);
        }
    }

    private String activeSessionId = "";
    private Request counting;
    private Request pending;
    private boolean countingSuperseded;

    Decision find(String query, String sessionId) {
        activeSessionId = sessionId;
        if (query.trim().isEmpty()) {
            pending = null;
            countingSuperseded = counting != null;
            return Decision.clear();
        }

        Request request = new Request(query, sessionId);
        if (counting != null) {
            pending = request;
            countingSuperseded = true;
            return Decision.idle();
        }

        counting = request;
        countingSuperseded = false;
        return Decision.start(request);
    }

    boolean canFindNext(String sessionId) {
        return sessionId.equals(activeSessionId) && counting == null && pending == null;
    }

    boolean clear(String sessionId) {
        if (!sessionId.equals(activeSessionId)) return false;
        activeSessionId = "";
        pending = null;
        countingSuperseded = counting != null;
        return true;
    }

    Decision result(int activeMatchOrdinal, int numberOfMatches, boolean isDoneCounting) {
        if (counting == null) return Decision.idle();

        boolean emit = !countingSuperseded
            && pending == null
            && counting.sessionId.equals(activeSessionId);
        String resultSessionId = counting.sessionId;
        Request next = null;
        if (isDoneCounting) {
            counting = null;
            countingSuperseded = false;
            if (pending != null) {
                if (pending.sessionId.equals(activeSessionId)) {
                    counting = pending;
                    next = pending;
                }
                pending = null;
            }
        }

        if (!emit) return next == null ? Decision.idle() : Decision.start(next);
        return Decision.result(
            resultSessionId,
            numberOfMatches > 0 ? activeMatchOrdinal + 1 : 0,
            numberOfMatches,
            isDoneCounting,
            next
        );
    }
}
