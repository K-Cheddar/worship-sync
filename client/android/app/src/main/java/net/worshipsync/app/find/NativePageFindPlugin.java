package net.worshipsync.app.find;

import android.os.Looper;
import android.webkit.WebView;
import android.webkit.WebView.FindListener;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "NativePageFind")
public class NativePageFindPlugin extends Plugin implements FindListener {
    private final NativePageFindState state = new NativePageFindState();

    @Override
    public void load() {
        WebView webView = getBridge().getWebView();
        if (webView != null) runOnWebViewThread(webView, () -> webView.setFindListener(this), null);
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
        runOnWebViewThread(webView, () -> {
            NativePageFindState.Decision decision = state.find(query, sessionId);
            if (decision.clearMatches) webView.clearMatches();
            startIfRequested(webView, decision.start);
            call.resolve();
        }, call);
    }

    @PluginMethod
    public void findNext(PluginCall call) {
        String sessionId = call.getString("sessionId", "");
        boolean forward = call.getBoolean("forward", true);
        WebView webView = getBridge().getWebView();
        if (webView == null) {
            call.reject("Page search is unavailable.");
            return;
        }
        runOnWebViewThread(webView, () -> {
            if (state.canFindNext(sessionId)) webView.findNext(forward);
            call.resolve();
        }, call);
    }

    @PluginMethod
    public void clear(PluginCall call) {
        String sessionId = call.getString("sessionId", "");
        WebView webView = getBridge().getWebView();
        if (webView == null) {
            call.resolve();
            return;
        }
        runOnWebViewThread(webView, () -> {
            if (state.clear(sessionId)) webView.clearMatches();
            call.resolve();
        }, call);
    }

    @Override
    public void onFindResultReceived(int activeMatchOrdinal, int numberOfMatches, boolean isDoneCounting) {
        WebView webView = getBridge().getWebView();
        if (webView == null) return;
        runOnWebViewThread(webView, () -> {
            NativePageFindState.Decision decision =
                state.result(activeMatchOrdinal, numberOfMatches, isDoneCounting);
            if (decision.emitResult) {
                JSObject result = new JSObject();
                result.put("sessionId", decision.sessionId);
                result.put("activeMatchOrdinal", decision.activeMatchOrdinal);
                result.put("matches", decision.numberOfMatches);
                result.put("finalUpdate", decision.finalUpdate);
                notifyListeners("results", result);
            }
            startIfRequested(webView, decision.start);
        }, null);
    }

    private void startIfRequested(WebView webView, NativePageFindState.Request request) {
        if (request != null) webView.findAllAsync(request.query);
    }

    private void runOnWebViewThread(WebView webView, Runnable action, PluginCall call) {
        Runnable guardedAction = () -> {
            if (Looper.myLooper() != webView.getHandler().getLooper()) {
                if (call != null) call.reject("Page search could not reach the WebView thread.");
                return;
            }
            action.run();
        };
        if (!webView.post(guardedAction) && call != null) {
            call.reject("Page search is unavailable.");
        }
    }
}
