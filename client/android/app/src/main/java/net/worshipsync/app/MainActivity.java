package net.worshipsync.app;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;

import com.getcapacitor.BridgeActivity;
import net.worshipsync.app.find.NativePageFindPlugin;
import net.worshipsync.app.external.ExternalUrlPlugin;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ExternalUrlPlugin.class);
        registerPlugin(NativePageFindPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
    }
}
