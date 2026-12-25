package app.hoshi.android;

import android.app.Activity;
import android.app.PendingIntent;
import android.app.PictureInPictureParams;
import android.app.RemoteAction;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.util.Log;
import android.util.Rational;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;
import java.util.List;

/**
 * What the player shows outside the app: the floating window (Android's
 * picture-in-picture) when Hoshi is left while something plays, and the
 * casting notification (CastService). The page (src/android/usePhonePlayer.ts)
 * reports what is playing and gets the buttons back as "action" events.
 */
@CapacitorPlugin(name = "HoshiPlayer")
public class PlayerPlugin extends Plugin {
    static final String ACTION = "app.hoshi.android.PLAYER";

    private static PlayerPlugin current;

    private boolean floats = false;
    private boolean playing = false;
    private boolean buttons = true;
    private Rational shape = new Rational(16, 9);

    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            send(intent.getStringExtra("name"), 0);
        }
    };

    @Override
    public void load() {
        current = this;
        ContextCompat.registerReceiver(
            getContext(), receiver, new IntentFilter(ACTION), ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @Override
    protected void handleOnDestroy() {
        getContext().unregisterReceiver(receiver);
        if (current == this) current = null;
    }

    /** a button outside the page */
    static void send(String name, double value) {
        if (current == null || name == null) return;
        JSObject data = new JSObject();
        data.put("name", name);
        data.put("value", value);
        current.notifyListeners("action", data);
    }

    /** a button for the floating window or the notification */
    static PendingIntent button(Context context, String name) {
        return PendingIntent.getBroadcast(
            context, name.hashCode(),
            new Intent(ACTION).setPackage(context.getPackageName()).putExtra("name", name),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** { casting, floats, playing, title, episode, image, position, duration, rate, hasNext, width, height } */
    @PluginMethod
    public void update(PluginCall call) {
        JSObject state = call.getData();
        if (state.optBoolean("casting")) CastService.show(state);
        floats = state.optBoolean("floats");
        playing = state.optBoolean("playing");
        buttons = state.optBoolean("buttons", true);
        int width = state.optInt("width");
        int height = state.optInt("height");
        if (width > 0 && height > 0) {
            double ratio = Math.max(0.42, Math.min(2.38, (double) width / height)); // what Android accepts
            shape = new Rational((int) Math.round(ratio * 1000), 1000);
        }
        getActivity().runOnUiThread(() -> {
            try {
                if (canFloat()) getActivity().setPictureInPictureParams(params());
            } catch (Exception error) {
                Log.w("HoshiPlayer", "floating window: " + error);
            }
            call.resolve();
        });
    }

    private boolean canFloat() {
        return getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);
    }

    private RemoteAction action(int icon, String label, String name) {
        return new RemoteAction(Icon.createWithResource(getContext(), icon), label, label, button(getContext(), name));
    }

    private PictureInPictureParams params() {
        List<RemoteAction> actions = new ArrayList<>();
        if (buttons) {
            actions.add(action(R.drawable.ic_back10, "Back 10 seconds", "back"));
            actions.add(playing ? action(R.drawable.ic_pause, "Pause", "pause") : action(R.drawable.ic_play, "Play", "play"));
            actions.add(action(R.drawable.ic_forward10, "Forward 10 seconds", "forward"));
        }
        PictureInPictureParams.Builder builder =
            new PictureInPictureParams.Builder().setAspectRatio(shape).setActions(actions);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) builder.setAutoEnterEnabled(floats && playing);
        return builder.build();
    }

    /** Home was pressed (Android 12+ does this by itself: setAutoEnterEnabled) */
    static void leaving(Activity activity) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S || current == null) return;
        if (!current.floats || !current.playing || !current.canFloat()) return;
        try {
            activity.enterPictureInPictureMode(current.params());
        } catch (Exception error) {
            Log.w("HoshiPlayer", "floating window: " + error);
        }
    }

    /** closed: the window was closed, not opened back into the app */
    static void floating(boolean on, boolean closed) {
        if (current == null) return;
        JSObject data = new JSObject();
        data.put("on", on);
        data.put("closed", closed);
        current.notifyListeners("floating", data, true);
    }
}
