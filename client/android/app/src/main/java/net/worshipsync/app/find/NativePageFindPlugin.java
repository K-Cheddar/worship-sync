package net.worshipsync.app.find;

import android.webkit.WebView;
import android.webkit.WebView.FindListener;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "NativePageFind")
public class NativePageFindPlugin extends Plugin implements FindListener {
    private String activeSessionId = "";
    private String countingSessionId = "";
    private PendingFind pendingFind;

    private static final class PendingFind {
        final String query;
        final String sessionId;

        PendingFind(String query, String sessionId) {
            this.query = query;
            this.sessionId = sessionId;
        }
    }

    @Override
    public void load() {
        WebView webView = getBridge().getWebView();
        if (webView != null) webView.setFindListener(this);
    }

    @PluginMethod
    public void getCapabilities(PluginCall call) {
        JSObject result = new JSObject();
        result.put("supported", getBridge().getWebView() != null);
        result.put("provider", "android-webview");
        call.resolve(result);
    }

    @PluginMethod
    public void find(PluginCall call) {
        String query = call.getString("query", "");
        String sessionId = call.getString("sessionId", "");
        if (query.length() > 500 || sessionId.isEmpty() || sessionId.length() > 100) {
            call.reject("Invalid page search request.");
            return;
        }
        WebView webView = getBridge().getWebView();
        if (webView == null) {
            call.reject("Page search is unavailable.");
            return;
        }
        activeSessionId = sessionId;
        if (query.trim().isEmpty()) {
            pendingFind = null;
            webView.clearMatches();
        } else {
            pendingFind = new PendingFind(query, sessionId);
            startPendingFind(webView);
        }
        call.resolve();
    }

    private void startPendingFind(WebView webView) {
        if (!countingSessionId.isEmpty() || pendingFind == null) return;
        PendingFind next = pendingFind;
        pendingFind = null;
        countingSessionId = next.sessionId;
        webView.findAllAsync(next.query);
    }

    @PluginMethod
    public void findNext(PluginCall call) {
        String sessionId = call.getString("sessionId", "");
        if (!sessionId.equals(activeSessionId) || pendingFind != null) {
            call.resolve();
            return;
        }
        WebView webView = getBridge().getWebView();
        if (webView != null) {
            webView.findNext(call.getBoolean("forward", true));
            call.resolve();
            return;
        }
        call.reject("Page search is unavailable.");
    }

    @PluginMethod
    public void clear(PluginCall call) {
        String sessionId = call.getString("sessionId", "");
        if (sessionId.equals(activeSessionId)) {
            activeSessionId = "";
            pendingFind = null;
            WebView webView = getBridge().getWebView();
            if (webView != null) webView.clearMatches();
        }
        call.resolve();
    }

    @Override
    public void onFindResultReceived(int activeMatchOrdinal, int numberOfMatches, boolean isDoneCounting) {
        if (countingSessionId.isEmpty()) return;
        JSObject result = new JSObject();
        result.put("sessionId", countingSessionId);
        result.put("activeMatchOrdinal", numberOfMatches > 0 ? activeMatchOrdinal + 1 : 0);
        result.put("matches", numberOfMatches);
        result.put("finalUpdate", isDoneCounting);
        notifyListeners("results", result);
        if (isDoneCounting) {
            countingSessionId = "";
            WebView webView = getBridge().getWebView();
            if (webView != null && pendingFind != null && pendingFind.sessionId.equals(activeSessionId)) {
                startPendingFind(webView);
            } else if (pendingFind != null && !pendingFind.sessionId.equals(activeSessionId)) {
                pendingFind = null;
            }
        }
    }
}
