package app.hoshi.android;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.os.Environment;
import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.ServerSocket;
import java.net.URL;
import java.security.SecureRandom;

/**
 * The torrent engine (and casting and downloads): the desktop app's torrent-worker.mjs (bundled to
 * assets/nodejs-project/main.mjs) running on Node.js inside the app.
 * The page talks to it over HTTP on 127.0.0.1 with a per-launch token.
 * Node can only start once per process, so it stays up until the app ends.
 */
@CapacitorPlugin(name = "NodeEngine")
public class NodeEnginePlugin extends Plugin {
    private static final String TAG = "HoshiEngine";

    static {
        System.loadLibrary("node");
        System.loadLibrary("hoshi-node");
    }

    private static native int startNode(String[] arguments);

    private static int port = 0;
    private static String token = null;
    private static boolean started = false;

    @PluginMethod
    public void start(PluginCall call) {
        new Thread(() -> {
            try {
                synchronized (NodeEnginePlugin.class) {
                    if (!started) launch(getContext());
                }
                waitUntilReady(30000);
                JSObject result = new JSObject();
                result.put("port", port);
                result.put("token", token);
                call.resolve(result);
            } catch (Exception error) {
                Log.e(TAG, "engine start failed", error);
                call.reject("The torrent engine didn't start: " + error.getMessage());
            }
        }).start();
    }

    private static void launch(Context context) throws Exception {
        File project = new File(context.getFilesDir(), "nodejs-project");
        File script = new File(project, "main.mjs");
        copyAssetsIfNewer(context, "nodejs-project", project, "main.mjs", "repack.mjs");
        File tmp = new File(context.getCacheDir(), "engine");
        tmp.mkdirs();

        try (ServerSocket probe = new ServerSocket(0)) {
            port = probe.getLocalPort();
        }
        byte[] bytes = new byte[24];
        new SecureRandom().nextBytes(bytes);
        StringBuilder hex = new StringBuilder();
        for (byte b : bytes) hex.append(String.format("%02x", b));
        token = hex.toString();

        String[] arguments = {
            "node",
            script.getAbsolutePath(),
            "--control-port=" + port,
            "--token=" + token,
            "--tmp=" + tmp.getAbsolutePath(),
            // the app's own folder, out of Android's backups (they would be far too big)
            "--downloads=" + new File(context.getNoBackupFilesDir(), "downloads").getAbsolutePath(),
            // used when chosen in the settings (DownloadServicePlugin.folderAccess)
            "--shared-downloads=" + new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Hoshi").getAbsolutePath()
        };
        started = true;
        // node needs a big stack
        Thread thread = new Thread(null, () -> {
            int code = startNode(arguments);
            Log.e(TAG, "node exited with " + code);
            started = false;
        }, "hoshi-node", 8 * 1024 * 1024);
        thread.setDaemon(true);
        thread.start();
    }

    /** tells the engine something without the page; not on the main thread */
    static void command(String cmd) {
        if (!started) return;
        try {
            HttpURLConnection connection = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/cmd").openConnection();
            connection.setRequestMethod("POST");
            connection.setRequestProperty("X-Hoshi-Token", token);
            connection.setConnectTimeout(1000);
            connection.setReadTimeout(4000);
            connection.setDoOutput(true);
            connection.getOutputStream().write(("{\"cmd\":\"" + cmd + "\"}").getBytes());
            connection.getResponseCode();
        } catch (Exception error) {
            Log.w(TAG, cmd + " failed: " + error);
        }
    }

    private static void waitUntilReady(long timeout) throws Exception {
        long until = System.currentTimeMillis() + timeout;
        while (System.currentTimeMillis() < until) {
            try {
                HttpURLConnection connection = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/ping").openConnection();
                connection.setConnectTimeout(500);
                connection.setReadTimeout(1000);
                if (connection.getResponseCode() == 200) return;
            } catch (Exception notYet) {
                // still starting
            }
            Thread.sleep(250);
        }
        throw new Exception("no answer after " + (timeout / 1000) + " s");
    }

    /** copies the bundled engine on first run and after app updates */
    private static void copyAssetsIfNewer(Context context, String from, File folder, String... names) throws Exception {
        PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
        File stamp = new File(folder, ".installed-" + info.lastUpdateTime);
        boolean complete = stamp.exists();
        for (String name : names) complete &= new File(folder, name).exists();
        if (complete) return;
        folder.mkdirs();
        File[] old = folder.listFiles((dir, name) -> name.startsWith(".installed-"));
        if (old != null) for (File f : old) f.delete();
        for (String name : names) {
            try (InputStream in = context.getAssets().open(from + "/" + name);
                 OutputStream out = new FileOutputStream(new File(folder, name))) {
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
            }
        }
        stamp.createNewFile();
    }
}
