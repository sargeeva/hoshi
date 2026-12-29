package app.hoshi.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.Icon;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import org.json.JSONObject;

import java.io.InputStream;
import java.net.URL;
import java.net.URLConnection;

/**
 * Runs only while casting. The TV gets the video from this phone, so the app
 * must go on with the screen off: Android stops apps in the background unless
 * they show that they are busy, and slows the Wi-Fi and processor down.
 * What it shows is a media notification: what is on which TV, with controls
 * (also on the lock screen).
 */
public class CastService extends Service {
    private static final String CHANNEL = "cast";
    private static final int ID = 7;

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static CastService running;
    /** what the page said last (PlayerPlugin.update) */
    private static JSONObject now;

    private PowerManager.WakeLock wake;
    private WifiManager.WifiLock wifi;
    private MediaSession session;
    private String tv = "TV";
    private String imageUrl = "";
    private Bitmap image;

    static void show(JSONObject state) {
        MAIN.post(() -> {
            now = state;
            if (running != null) running.refresh();
        });
    }

    @Override
    @SuppressWarnings("deprecation")
    public int onStartCommand(Intent intent, int flags, int startId) {
        String name = intent == null ? null : intent.getStringExtra("name");
        if (name != null) tv = name;
        running = this;
        getSystemService(NotificationManager.class)
            .createNotificationChannel(new NotificationChannel(CHANNEL, "Casting", NotificationManager.IMPORTANCE_LOW));
        if (session == null) {
            session = new MediaSession(this, "hoshi-cast");
            session.setCallback(new MediaSession.Callback() {
                @Override
                public void onPlay() {
                    PlayerPlugin.send("play", 0);
                }

                @Override
                public void onPause() {
                    PlayerPlugin.send("pause", 0);
                }

                @Override
                public void onSkipToNext() {
                    PlayerPlugin.send("next", 0);
                }

                @Override
                public void onSeekTo(long position) {
                    PlayerPlugin.send("seek", position / 1000.0);
                }

                @Override
                public void onStop() {
                    PlayerPlugin.send("stop-cast", 0);
                }

                @Override
                public void onCustomAction(String action, Bundle extras) {
                    PlayerPlugin.send(action, 0);
                }
            });
            session.setActive(true);
        }
        describe();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
            startForeground(ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        else startForeground(ID, notification());

        if (wake == null) {
            wake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "hoshi:cast");
            wake.acquire();
            wifi = ((WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE))
                .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "hoshi:cast");
            wifi.acquire();
            HoshiWebView.setKeepRunning("cast", true);
        }
        return START_NOT_STICKY;
    }

    private void refresh() {
        if (session == null) return;
        describe();
        getSystemService(NotificationManager.class).notify(ID, notification());
    }

    private String text(String key, String otherwise) {
        String value = now == null ? "" : now.optString(key);
        return value.isEmpty() ? otherwise : value;
    }

    private boolean isPlaying() {
        return now == null || now.optBoolean("playing", true);
    }

    private boolean hasNext() {
        return now != null && now.optBoolean("hasNext");
    }

    private String where() {
        String episode = text("episode", "");
        return (episode.isEmpty() ? "" : episode + " · ") + "Casting to " + tv;
    }

    /** tells Android what is playing: the title, the seek bar and the buttons */
    private void describe() {
        loadImage(text("image", ""));
        MediaMetadata.Builder about = new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, text("title", "Hoshi"))
            .putString(MediaMetadata.METADATA_KEY_ARTIST, where())
            .putLong(MediaMetadata.METADATA_KEY_DURATION, now == null ? -1 : (long) (now.optDouble("duration", 0) * 1000));
        if (image != null) about.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, image);
        session.setMetadata(about.build());

        long can = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
            | PlaybackState.ACTION_SEEK_TO | PlaybackState.ACTION_STOP;
        if (hasNext()) can |= PlaybackState.ACTION_SKIP_TO_NEXT;
        session.setPlaybackState(new PlaybackState.Builder()
            .setActions(can)
            .setState(
                isPlaying() ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                now == null ? 0 : (long) (now.optDouble("position", 0) * 1000),
                isPlaying() && now != null ? (float) now.optDouble("rate", 1) : 0)
            .addCustomAction("back", "Back 10 seconds", R.drawable.ic_back10)
            .addCustomAction("forward", "Forward 10 seconds", R.drawable.ic_forward10)
            .addCustomAction("stop-cast", "Stop casting", R.drawable.ic_close)
            .build());
    }

    private Notification.Action action(int icon, String label, String name) {
        return new Notification.Action.Builder(Icon.createWithResource(this, icon), label, PlayerPlugin.button(this, name)).build();
    }

    private Notification notification() {
        PendingIntent open = PendingIntent.getActivity(
            this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        // (Android 13+ takes the buttons from the session instead)
        Notification.Builder builder = new Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_cast)
            .setContentTitle(text("title", "Hoshi"))
            .setContentText(where())
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .addAction(action(R.drawable.ic_back10, "Back 10 seconds", "back"))
            .addAction(isPlaying() ? action(R.drawable.ic_pause, "Pause", "pause") : action(R.drawable.ic_play, "Play", "play"))
            .addAction(action(R.drawable.ic_forward10, "Forward 10 seconds", "forward"))
            .addAction(action(R.drawable.ic_close, "Stop casting", "stop-cast"))
            .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0, 1, 2));
        if (image != null) builder.setLargeIcon(image);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
            builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return builder.build();
    }

    private void loadImage(String url) {
        if (url.equals(imageUrl)) return;
        imageUrl = url;
        image = null;
        if (!url.startsWith("https://")) return;
        new Thread(() -> {
            try {
                URLConnection connection = new URL(url).openConnection();
                connection.setConnectTimeout(10000);
                connection.setReadTimeout(10000);
                Bitmap loaded;
                try (InputStream in = connection.getInputStream()) {
                    loaded = BitmapFactory.decodeStream(in);
                }
                MAIN.post(() -> {
                    if (running != this || !url.equals(imageUrl)) return;
                    image = loaded;
                    refresh();
                });
            } catch (Exception ignored) {
                // no picture then
            }
        }, "hoshi-cast-image").start();
    }

    /** the app was swiped away, and the page that runs everything with it: free the TV */
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        new Thread(() -> {
            NodeEnginePlugin.command("cast-stop");
            stopSelf();
        }).start();
    }

    @Override
    public void onDestroy() {
        running = null;
        now = null;
        HoshiWebView.setKeepRunning("cast", false);
        if (session != null) session.release();
        session = null;
        if (wake != null && wake.isHeld()) wake.release();
        if (wifi != null && wifi.isHeld()) wifi.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
