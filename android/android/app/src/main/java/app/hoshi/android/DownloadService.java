package app.hoshi.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;

/**
 * Runs only while episodes are downloading. The page finds the streams and
 * the Node engine saves them; Android stops both in the background unless
 * the app shows that it is busy, so this shows how far it is.
 */
public class DownloadService extends Service {
    private static final String CHANNEL = "downloads";
    private static final int ID = 8;

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static volatile DownloadService running;

    private PowerManager.WakeLock wake;
    private WifiManager.WifiLock wifi;

    /** false: it isn't running yet */
    static boolean update(Intent state) {
        DownloadService service = running;
        if (service == null) return false;
        MAIN.post(() -> {
            if (running == service) service.getSystemService(NotificationManager.class).notify(ID, service.notification(state));
        });
        return true;
    }

    @Override
    @SuppressWarnings("deprecation")
    public int onStartCommand(Intent intent, int flags, int startId) {
        getSystemService(NotificationManager.class)
            .createNotificationChannel(new NotificationChannel(CHANNEL, "Downloads", NotificationManager.IMPORTANCE_LOW));
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
                startForeground(ID, notification(intent), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(ID, notification(intent));
        } catch (Exception error) {
            // not now, says Android: downloads go on while Hoshi is open
            Log.w("HoshiDownloads", "service: " + error);
            stopSelf();
            return START_NOT_STICKY;
        }
        running = this;
        if (wake == null) {
            wake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "hoshi:downloads");
            wake.acquire(6 * 60 * 60 * 1000L);
            wifi = ((WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE))
                .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "hoshi:downloads");
            wifi.acquire();
            HoshiWebView.setKeepRunning("downloads", true);
        }
        return START_NOT_STICKY;
    }

    private Notification notification(Intent state) {
        String title = state == null ? null : state.getStringExtra("title");
        String text = state == null ? null : state.getStringExtra("text");
        int done = state == null ? -1 : state.getIntExtra("done", -1);
        PendingIntent open = PendingIntent.getActivity(
            this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = new Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(title == null ? "Downloading" : title)
            .setContentText(text == null ? "" : text)
            .setContentIntent(open)
            .setCategory(Notification.CATEGORY_PROGRESS)
            .setProgress(100, Math.max(done, 0), done < 0)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
            builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return builder.build();
    }

    /** Android 15+ allows this for 6 hours a day in the background; the rest is for when Hoshi is opened */
    @Override
    public void onTimeout(int startId, int type) {
        stopSelf();
    }

    /** swiped away, and the page that runs everything with it: goes on the next time */
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        stopSelf();
    }

    @Override
    public void onDestroy() {
        running = null;
        HoshiWebView.setKeepRunning("downloads", false);
        if (wake != null && wake.isHeld()) wake.release();
        if (wifi != null && wifi.isHeld()) wifi.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
