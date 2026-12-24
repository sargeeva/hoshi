package app.hoshi.android;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.net.Uri;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;

import androidx.core.content.FileProvider;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import java.io.File;
import java.io.FileOutputStream;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;

/** starts the local proxy (ProxyServer) and takes per-host headers from the page */
@CapacitorPlugin(
    name = "HoshiProxy",
    permissions = { @Permission(strings = { "android.permission.ACCESS_LOCAL_NETWORK" }, alias = "localNetwork") }
)
public class HoshiProxyPlugin extends Plugin {
    private static final ProxyServer PROXY = new ProxyServer();

    @PluginMethod
    public void start(PluginCall call) {
        try {
            JSObject result = new JSObject();
            result.put("port", PROXY.start());
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Could not start the proxy: " + error.getMessage());
        }
    }

    @PluginMethod
    public void setHostHeaders(PluginCall call) {
        String host = call.getString("host");
        JSObject headers = call.getObject("headers", new JSObject());
        if (host == null) {
            call.reject("host is required");
            return;
        }
        Map<String, String> map = new HashMap<>();
        Iterator<String> keys = headers.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            map.put(key, headers.optString(key));
        }
        PROXY.setHostHeaders(host, map);
        call.resolve();
    }

    /** PCs on the network that run Hoshi: { answers: [{ host, text }] } (PcFinder) */
    @PluginMethod
    public void findPcs(PluginCall call) {
        new Thread(() -> {
            try {
                JSArray answers = new JSArray();
                for (Map.Entry<String, String> found : PcFinder.find(2000).entrySet()) {
                    JSObject answer = new JSObject();
                    answer.put("host", found.getKey());
                    answer.put("text", found.getValue());
                    answers.put(answer);
                }
                JSObject result = new JSObject();
                result.put("answers", answers);
                call.resolve(result);
            } catch (Exception error) {
                call.reject("Could not search the network: " + error.getMessage());
            }
        }, "hoshi-pc-finder").start();
    }

    /** puts a PNG (base64) on the clipboard; the web view itself can only copy text */
    @PluginMethod
    public void copyImage(PluginCall call) {
        try {
            byte[] bytes = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
            if (bytes.length == 0) {
                call.reject("No picture");
                return;
            }
            File file = new File(getContext().getCacheDir(), "hoshi-profile.png");
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(bytes);
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            ClipboardManager clipboard = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
            clipboard.setPrimaryClip(ClipData.newUri(getContext().getContentResolver(), "Hoshi", uri));
            call.resolve();
        } catch (Exception error) {
            call.reject("Could not copy the picture: " + error.getMessage());
        }
    }

    /** AniList sign-in with a local redirect address: resolves with the code (LoginListener) */
    @PluginMethod
    public void waitForLogin(PluginCall call) {
        int port = call.getInt("port", 47822);
        String path = call.getString("path", "/callback");
        call.setKeepAlive(true);
        LoginListener.listen(port, path, new LoginListener.Callback() {
            @Override
            public void onCode(String code) {
                JSObject result = new JSObject();
                result.put("code", code);
                call.resolve(result);
                call.setKeepAlive(false);
            }

            @Override
            public void onError(String message) {
                call.reject(message);
                call.setKeepAlive(false);
            }
        });
    }

    /** full screen while the player is open: hides the status and navigation bars (swipe to peek) */
    @PluginMethod
    public void setImmersive(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        getActivity().runOnUiThread(() -> {
            WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(getActivity().getWindow(), getActivity().getWindow().getDecorView());
            if (on) {
                controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                controller.hide(WindowInsetsCompat.Type.systemBars());
            } else {
                controller.show(WindowInsetsCompat.Type.systemBars());
            }
            call.resolve();
        });
    }
}
