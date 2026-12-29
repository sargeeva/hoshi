package app.hoshi.android;

import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import android.util.Log;

import androidx.activity.result.ActivityResult;
import androidx.annotation.NonNull;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Lets the page (src/android/downloads.ts) keep the app alive while it
 * downloads, and tells it when the phone is on mobile data ("network").
 */
@CapacitorPlugin(
    name = "HoshiDownloads",
    permissions = {
        @Permission(strings = { "android.permission.POST_NOTIFICATIONS" }, alias = "notifications"),
        @Permission(strings = { "android.permission.WRITE_EXTERNAL_STORAGE" }, alias = "storage")
    }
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

    /**
     * { ask } -> { granted }: may Hoshi use Downloads/Hoshi? Since Android 11 an
     * app may write there anyway, but after a reinstall it only sees its old
     * files with "All files access", a switch on a page of Android's settings.
     */
    @PluginMethod
    public void folderAccess(PluginCall call) {
        if (mayUseFolder() || !Boolean.TRUE.equals(call.getBoolean("ask", false))) {
            answerAccess(call);
            return;
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            requestPermissionForAlias("storage", call, "storageAnswered");
            return;
        }
        Uri hoshi = Uri.parse("package:" + getContext().getPackageName());
        Intent page = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, hoshi);
        if (page.resolveActivity(getContext().getPackageManager()) == null) page = new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
        try {
            startActivityForResult(call, page, "accessPageClosed");
        } catch (Exception error) {
            call.reject(error.getMessage());
        }
    }

    @PermissionCallback
    private void storageAnswered(PluginCall call) {
        answerAccess(call);
    }

    @ActivityCallback
    private void accessPageClosed(PluginCall call, ActivityResult result) {
        answerAccess(call);
    }

    private boolean mayUseFolder() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
            ? Environment.isExternalStorageManager()
            : getPermissionState("storage") == PermissionState.GRANTED;
    }

    private void answerAccess(PluginCall call) {
        if (call == null) return;
        JSObject answer = new JSObject();
        answer.put("granted", mayUseFolder());
        call.resolve(answer);
    }

    @Override
    protected void handleOnDestroy() {
        if (callback != null) getContext().getSystemService(ConnectivityManager.class).unregisterNetworkCallback(callback);
        getContext().stopService(new Intent(getContext(), DownloadService.class));
    }
}
