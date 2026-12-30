package net.worshipsync.app.find;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class NativePageFindStateTest {
    @Test
    public void rapidQueriesDiscardOldResultsAndStartOnlyTheLatestQuery() {
        NativePageFindState state = new NativePageFindState();

        NativePageFindState.Decision first = state.find("welcome", "session-1");
        assertEquals("welcome", first.start.query);
        assertNull(state.find("worship", "session-1").start);

        NativePageFindState.Decision staleProgress = state.result(2, 5, false);
        assertFalse(staleProgress.emitResult);
        NativePageFindState.Decision latestStarts = state.result(3, 6, true);
        assertFalse(latestStarts.emitResult);
        assertNotNull(latestStarts.start);
        assertEquals("worship", latestStarts.start.query);

        NativePageFindState.Decision currentResult = state.result(1, 2, true);
        assertTrue(currentResult.emitResult);
        assertEquals("session-1", currentResult.sessionId);
        assertEquals(2, currentResult.activeMatchOrdinal);
    }

    @Test
    public void clearingAndReopeningDoesNotPublishTheDismissedSession() {
        NativePageFindState state = new NativePageFindState();

        state.find("song", "dismissed");
        assertTrue(state.clear("dismissed"));
        NativePageFindState.Decision reopened = state.find("song", "reopened");
        assertNull(reopened.start);

        NativePageFindState.Decision oldCompletion = state.result(0, 4, true);
        assertFalse(oldCompletion.emitResult);
        assertNotNull(oldCompletion.start);
        assertEquals("reopened", oldCompletion.start.sessionId);

        NativePageFindState.Decision current = state.result(0, 1, true);
        assertTrue(current.emitResult);
        assertEquals("reopened", current.sessionId);
    }

    @Test
    public void blankQueryClearsMatchesAndPreventsNavigationOnOldSession() {
        NativePageFindState state = new NativePageFindState();

        state.find("plan", "session-1");
        NativePageFindState.Decision clear = state.find("  ", "session-1");
        assertTrue(clear.clearMatches);
        assertFalse(state.canFindNext("session-1"));
        assertFalse(state.result(0, 3, true).emitResult);
    }

    @Test
    public void staleClearCannotCancelAReopenedSession() {
        NativePageFindState state = new NativePageFindState();

        state.find("old page", "session-1");
        state.clear("session-1");
        state.find("new page", "session-2");
        assertFalse(state.clear("session-1"));

        NativePageFindState.Decision oldCompletion = state.result(0, 0, true);
        assertFalse(oldCompletion.emitResult);
        assertEquals("session-2", oldCompletion.start.sessionId);
        assertFalse(state.canFindNext("session-2"));

        state.result(0, 2, true);
        assertTrue(state.canFindNext("session-2"));
    }
}
