package app.hoshi.android;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;

/**
 * AniList sign-in with a local redirect address (http://127.0.0.1:<port>/...):
 * the phone's browser comes back here with ?code=..., this answers with a
 * "back to Hoshi" page and hands the code to the app. Gives up after 10 minutes.
 */
public class LoginListener {
    public interface Callback {
        void onCode(String code);
        void onError(String message);
    }

    private static final String PAGE =
        "<!doctype html><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\">"
            + "<title>Hoshi</title><body style=\"font-family:sans-serif;background:#16161e;color:#eee;text-align:center;padding-top:30vh\">"
            + "<h2>Signed in to Hoshi</h2>"
            + "<p><a style=\"color:#a78bfa;font-size:20px\" href=\"intent://index#Intent;scheme=hoshi;package=app.hoshi.android;end\">Back to Hoshi</a></p>"
            + "<script>setTimeout(function(){location.href='intent://index#Intent;scheme=hoshi;package=app.hoshi.android;end'},300)</script>";

    private static ServerSocket current;

    public static synchronized void listen(int port, String path, Callback callback) {
        stop();
        try {
            ServerSocket server = new ServerSocket(port, 4, InetAddress.getByName("127.0.0.1"));
            server.setSoTimeout(10 * 60 * 1000);
            current = server;
            new Thread(() -> {
                try {
                    while (!server.isClosed()) {
                        try (Socket socket = server.accept()) {
                            BufferedReader in = new BufferedReader(
                                new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
                            String line = in.readLine(); // GET /callback?code=... HTTP/1.1
                            String code = null;
                            if (line != null && line.startsWith("GET ")) {
                                String target = line.split(" ")[1];
                                int q = target.indexOf('?');
                                String reqPath = q >= 0 ? target.substring(0, q) : target;
                                if (q >= 0 && reqPath.equals(path)) {
                                    for (String pair : target.substring(q + 1).split("&")) {
                                        if (pair.startsWith("code=")) {
                                            code = URLDecoder.decode(pair.substring(5), "UTF-8");
                                        }
                                    }
                                }
                            }
                            OutputStream out = socket.getOutputStream();
                            byte[] body = (code != null ? PAGE : "").getBytes(StandardCharsets.UTF_8);
                            String head = (code != null ? "HTTP/1.1 200 OK" : "HTTP/1.1 404 Not Found")
                                + "\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: " + body.length
                                + "\r\nConnection: close\r\n\r\n";
                            out.write(head.getBytes(StandardCharsets.UTF_8));
                            out.write(body);
                            out.flush();
                            if (code != null) {
                                callback.onCode(code);
                                stop();
                                return;
                            }
                        }
                    }
                } catch (SocketTimeoutException timeout) {
                    callback.onError("Timed out waiting for the browser.");
                    stop();
                } catch (Exception error) {
                    if (!server.isClosed()) callback.onError(String.valueOf(error.getMessage()));
                }
            }, "hoshi-login").start();
        } catch (Exception error) {
            callback.onError("Couldn't listen on port " + port + ": " + error.getMessage());
        }
    }

    public static synchronized void stop() {
        if (current != null) {
            try {
                current.close();
            } catch (Exception ignored) {
                // already closed
            }
            current = null;
        }
    }
}
