package app.hoshi.android;

import android.content.res.Configuration;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import androidx.annotation.NonNull;
import androidx.lifecycle.Lifecycle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(HoshiProxyPlugin.class);
        registerPlugin(NodeEnginePlugin.class);
        registerPlugin(CastServicePlugin.class);
        registerPlugin(PlayerPlugin.class);
        registerPlugin(DownloadServicePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }

    @Override
    public void onUserLeaveHint() {
        super.onUserLeaveHint();
        PlayerPlugin.leaving(this);
    }

    @Override
    public void onPictureInPictureModeChanged(boolean on, @NonNull Configuration config) {
        super.onPictureInPictureModeChanged(on, config);
        // closing the window stops the activity first; opening it back into the app doesn't
        PlayerPlugin.floating(on, !on && !getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED));
    }
}
