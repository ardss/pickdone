package com.pickdone.mobile;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private String pendingPairUrl = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        capturePairIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        capturePairIntent(intent);
        deliverPendingPairUrl();
    }

    @Override
    public void onResume() {
        super.onResume();
        deliverPendingPairUrl();
    }

    private void capturePairIntent(Intent intent) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data != null && "pickdone".equalsIgnoreCase(data.getScheme())) {
            pendingPairUrl = data.toString();
        }
    }

    private void deliverPendingPairUrl() {
        if (pendingPairUrl == null || getBridge() == null || getBridge().getWebView() == null) return;
        final String url = pendingPairUrl;
        pendingPairUrl = null;
        final String quoted = JSONObject.quote(url);
        final String js = "window.__pickdonePendingPairUrl=" + quoted
                + ";window.dispatchEvent(new CustomEvent('pickdone-pair-url',{detail:{url:" + quoted + "}}));";
        getBridge().getWebView().post(() -> getBridge().getWebView().evaluateJavascript(js, null));
    }
}
