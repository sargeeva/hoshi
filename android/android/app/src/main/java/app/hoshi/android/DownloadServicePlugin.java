package app.hoshi.android;

import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.util.Log;

import androidx.annotation.NonNull;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;

/**
 * Lets the page (src/android/downloads.ts) keep the app alive while it
 * downloads, and tells it when the phone is on mobile data ("network").
 */
@CapacitorPlugin(
    name = "HoshiDownloads",
    permissions = { @Permission(strings = { "android.permission.POST_NOTIFICATIONS" }, alias = "notifications") }
)
public class DownloadServicePlugin extends Plugin {
    private ConnectivityManager.NetworkCallback callback;

    @Override
    public void load() {
        callback = new ConnectivityManager.NetworkCallback() {
            private Boolean last;

            @Override
            public void onCapabilitiesChanged(@NonNull Network network, @NonNull NetworkCapabilities can) {
                tell(can.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
                    && !can.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                    && !can.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET));
            }

            private void tell(boolean cellular) {
                if (last != null && last == cellular) return;
                last = cellular;
                JSObject data = new JSObject();
                data.put("cellular", cellular);
                notifyListeners("network", data, true);
            }
        };
        try {
            getContext().getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(callback);
        } catch (Exception error) {
            Log.w("HoshiDownloads", "network: " + error);
            callback = null;
        }
    }

    /** { title, text, done } */
    @PluginMethod
    public void show(PluginCall call) {
        try {
            Context context = getContext();
            Intent intent = new Intent(context, DownloadService.class)
                .putExtra("title", call.getString("title", "Hoshi"))
                .putExtra("text", call.getString("text", ""))
                .putExtra("done", call.getInt("done", -1));
            if (!DownloadService.update(intent)) context.startForegroundService(intent);
            call.resolve();
        } catch (Exception error) {
            // downloads still work while Hoshi is open
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void hide(PluginCall call) {
        getContext().stopService(new Intent(getContext(), DownloadService.class));
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        if (callback != null) getContext().getSystemService(ConnectivityManager.class).unregisterNetworkCallback(callback);
        getContext().stopService(new Intent(getContext(), DownloadService.class));
    }
}
