package com.faro.mobile;

import android.content.res.Configuration;
import android.os.Bundle;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override public void onCreate(Bundle state) {
        registerPlugin(FaroFilesPlugin.class);
        registerPlugin(FaroScreenPlugin.class);
        registerPlugin(FaroSecurePlugin.class);
        registerPlugin(FaroTailscalePlugin.class);
        super.onCreate(state);
        paintGround();
    }

    // The activity is not made again when night falls (configChanges has uiMode).
    @Override public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        paintGround();
    }

    // What is behind the page until it paints: paper by day, night by night (res/values, res/values-night). Without a web
    // view there is no page either, and Capacitor's own notice says so.
    private void paintGround() {
        if (getBridge() != null) getBridge().getWebView().setBackgroundColor(ContextCompat.getColor(this, R.color.faro_ground));
    }
}
