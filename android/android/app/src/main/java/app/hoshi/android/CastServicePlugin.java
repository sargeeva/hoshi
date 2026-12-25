package app.hoshi.android;

import android.content.Context;
import android.content.Intent;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Lets the page (src/android/cast.ts) keep the app alive while it casts. */
@CapacitorPlugin(name = "CastService")
public class CastServicePlugin extends Plugin {

    @PluginMethod
    public void start(PluginCall call) {
        try {
            Context context = getContext();
            Intent intent = new Intent(context, CastService.class).putExtra("name", call.getString("name", "TV"));
            context.startForegroundService(intent);
            call.resolve();
        } catch (Exception error) {
            // casting still works while Hoshi is open
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getContext().stopService(new Intent(getContext(), CastService.class));
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        getContext().stopService(new Intent(getContext(), CastService.class));
    }
}
