package app.hoshi.android;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.CookieHandler;
import java.net.CookieManager;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * A tiny HTTP proxy on 127.0.0.1 for the app's page.
 *
 * The page asks for  http://127.0.0.1:PORT/https/example.com/path?query
 * and gets https://example.com/path?query back, fetched with the Referer /
 * Origin headers registered for that host and with CORS allowed. HLS
 * playlists are rewritten so every segment and key also comes through here.
 */
public class ProxyServer {
    private static final String DEFAULT_UA =
        "Mozilla/5.0 (Linux; Android 14; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

    private final Map<String, Map<String, String>> hostHeaders = new ConcurrentHashMap<>();
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private ServerSocket server;
    private int port;

    public synchronized int start() throws IOException {
        if (server != null) return port;
        if (CookieHandler.getDefault() == null) CookieHandler.setDefault(new CookieManager());
        server = new ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"));
        port = server.getLocalPort();
        Thread accept = new Thread(() -> {
            while (!server.isClosed()) {
                try {
                    Socket socket = server.accept();
                    pool.execute(() -> handle(socket));
                } catch (IOException ignored) {
                    // closed
                }
            }
        }, "hoshi-proxy");
        accept.setDaemon(true);
        accept.start();
        return port;
    }

    public void setHostHeaders(String host, Map<String, String> headers) {
        // (looked up without the port)
        hostHeaders.put(host.toLowerCase(Locale.ROOT).replaceFirst(":\\d+$", ""), headers);
    }

    private Map<String, String> headersFor(String host) {
        Map<String, String> result = new HashMap<>();
        host = host.toLowerCase(Locale.ROOT);
        // domain entries (".example.com") first, the exact host wins
        for (Map.Entry<String, Map<String, String>> entry : hostHeaders.entrySet()) {
            String key = entry.getKey();
            if (key.startsWith(".") && (host.endsWith(key) || host.equals(key.substring(1))))
                result.putAll(entry.getValue());
        }
        Map<String, String> exact = hostHeaders.get(host);
        if (exact != null) result.putAll(exact);
        return result;
    }

    private void handle(Socket socket) {
        try (Socket s = socket) {
            s.setSoTimeout(60000);
            InputStream in = new BufferedInputStream(s.getInputStream());
            OutputStream out = s.getOutputStream();

            String requestLine = readLine(in);
            if (requestLine == null || requestLine.isEmpty()) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0];
            String path = parts[1];

            Map<String, String> requestHeaders = new LinkedHashMap<>();
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                int colon = line.indexOf(':');
                if (colon > 0) requestHeaders.put(line.substring(0, colon).trim(), line.substring(colon + 1).trim());
            }

            if (method.equals("OPTIONS")) {
                writeHead(out, 204, "No Content", new LinkedHashMap<>(), requestHeaders);
                out.flush();
                return;
            }

            String target = toTarget(path);
            if (target == null) {
                writeSimple(out, 400, "Bad Request", "bad proxy path");
                return;
            }

            byte[] body = null;
            String length = header(requestHeaders, "Content-Length");
            if (length != null) {
                int n = Integer.parseInt(length);
                body = new byte[n];
                int read = 0;
                while (read < n) {
                    int r = in.read(body, read, n - read);
                    if (r < 0) break;
                    read += r;
                }
            }

            forward(method, target, requestHeaders, body, out, 0);
        } catch (Exception error) {
            // usually the page gave up; otherwise tell it why
            android.util.Log.w("HoshiProxy", "request failed: " + error);
        }
    }

    /** /https/host/path?q -> https://host/path?q */
    private static String toTarget(String path) {
        Matcher m = Pattern.compile("^/(https?)/(.+)$").matcher(path);
        if (!m.matches()) return null;
        return m.group(1) + "://" + m.group(2);
    }

    private String proxied(String absolute) {
        int idx = absolute.indexOf("://");
        if (idx < 0) return absolute;
        return "http://127.0.0.1:" + port + "/" + absolute.substring(0, idx).toLowerCase(Locale.ROOT) + "/" + absolute.substring(idx + 3);
    }

    private void forward(String method, String target, Map<String, String> requestHeaders, byte[] body,
                         OutputStream out, int redirects) throws IOException {
        URL url = new URL(target);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setInstanceFollowRedirects(false);
        conn.setConnectTimeout(20000);
        conn.setReadTimeout(30000);
        conn.setRequestMethod(method.equals("HEAD") ? "HEAD" : method);

        for (Map.Entry<String, String> h : requestHeaders.entrySet()) {
            String name = h.getKey().toLowerCase(Locale.ROOT);
            // the page's own origin / referer mean nothing to the site
            if (name.equals("host") || name.equals("origin") || name.equals("referer") || name.equals("connection")
                || name.equals("accept-encoding") || name.equals("content-length") || name.startsWith("sec-")
                || name.equals("user-agent") || name.equals("x-hoshi-from"))
                continue;
            conn.setRequestProperty(h.getKey(), h.getValue());
        }
        conn.setRequestProperty("User-Agent", DEFAULT_UA);
        Map<String, String> known = headersFor(url.getHost());
        // downloads: pieces on a site nobody has seen yet get the headers of the stream they belong to
        String from = header(requestHeaders, "X-Hoshi-From");
        if (known.isEmpty() && from != null) known = headersFor(from);
        for (Map.Entry<String, String> h : known.entrySet())
            conn.setRequestProperty(h.getKey(), h.getValue());

        if (body != null && body.length > 0 && !method.equals("GET") && !method.equals("HEAD")) {
            conn.setDoOutput(true);
            conn.getOutputStream().write(body);
        }

        int code = conn.getResponseCode();
        // follow redirects ourselves (also https -> http, and keep headers)
        if (code >= 300 && code < 400 && conn.getHeaderField("Location") != null && redirects < 6) {
            String next = new URL(url, conn.getHeaderField("Location")).toString();
            conn.disconnect();
            forward(code == 303 ? "GET" : method, next, requestHeaders, code == 303 ? null : body, out, redirects + 1);
            return;
        }

        InputStream stream = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
        String type = conn.getContentType() == null ? "" : conn.getContentType().toLowerCase(Locale.ROOT);
        boolean playlist = type.contains("mpegurl") || url.getPath().toLowerCase(Locale.ROOT).endsWith(".m3u8");

        Map<String, String> responseHeaders = new LinkedHashMap<>();
        for (Map.Entry<String, List<String>> h : conn.getHeaderFields().entrySet()) {
            if (h.getKey() == null || h.getValue().isEmpty()) continue;
            String name = h.getKey().toLowerCase(Locale.ROOT);
            if (name.equals("transfer-encoding") || name.equals("connection") || name.equals("keep-alive")
                || name.startsWith("access-control-") || name.equals("set-cookie") || name.equals("content-encoding")
                || name.equals("content-security-policy") || name.equals("x-frame-options"))
                continue;
            responseHeaders.put(h.getKey(), h.getValue().get(0));
        }

        if (stream == null) {
            responseHeaders.remove("Content-Length");
            writeHead(out, code, conn.getResponseMessage(), responseHeaders, requestHeaders);
            out.flush();
            return;
        }

        byte[] first = null;
        if (!playlist && method.equals("GET")) {
            // some servers send playlists as text/plain or octet-stream
            stream = new BufferedInputStream(stream);
            stream.mark(16);
            first = new byte[7];
            int n = stream.read(first);
            stream.reset();
            if (n == 7 && new String(first, StandardCharsets.US_ASCII).equals("#EXTM3U")) playlist = true;
        }

        if (playlist && code < 400) {
            String text = new String(readAll(stream), StandardCharsets.UTF_8);
            byte[] rewritten = rewritePlaylist(text, url).getBytes(StandardCharsets.UTF_8);
            responseHeaders.keySet().removeIf(k -> k.equalsIgnoreCase("Content-Length") || k.equalsIgnoreCase("Content-Type"));
            responseHeaders.put("Content-Type", "application/vnd.apple.mpegurl");
            responseHeaders.put("Content-Length", String.valueOf(rewritten.length));
            writeHead(out, code, conn.getResponseMessage(), responseHeaders, requestHeaders);
            out.write(rewritten);
            out.flush();
            return;
        }

        writeHead(out, code, conn.getResponseMessage(), responseHeaders, requestHeaders);
        if (!method.equals("HEAD")) {
            byte[] buffer = new byte[64 * 1024];
            int r;
            while ((r = stream.read(buffer)) > 0) out.write(buffer, 0, r);
        }
        out.flush();
        stream.close();
    }

    private static final Pattern URI_ATTR = Pattern.compile("URI=\"([^\"]+)\"");

    /** every URI in the playlist becomes an absolute proxy address */
    private String rewritePlaylist(String text, URL base) {
        StringBuilder result = new StringBuilder();
        for (String raw : text.split("\r?\n")) {
            String line = raw.trim();
            if (line.isEmpty()) {
                result.append('\n');
                continue;
            }
            if (line.startsWith("#")) {
                Matcher m = URI_ATTR.matcher(line);
                StringBuffer sb = new StringBuffer();
                while (m.find()) {
                    String abs = resolve(base, m.group(1));
                    m.appendReplacement(sb, Matcher.quoteReplacement("URI=\"" + proxied(abs) + "\""));
                }
                m.appendTail(sb);
                result.append(sb).append('\n');
            } else {
                result.append(proxied(resolve(base, line))).append('\n');
            }
        }
        return result.toString();
    }

    private static String resolve(URL base, String ref) {
        try {
            return new URL(base, ref).toString();
        } catch (Exception e) {
            return ref;
        }
    }

    private static void writeHead(OutputStream out, int code, String message, Map<String, String> headers,
                                  Map<String, String> requestHeaders) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(code).append(' ').append(message == null ? "" : message).append("\r\n");
        for (Map.Entry<String, String> h : headers.entrySet())
            sb.append(h.getKey()).append(": ").append(h.getValue()).append("\r\n");
        String origin = header(requestHeaders, "Origin");
        sb.append("Access-Control-Allow-Origin: ").append(origin == null ? "*" : origin).append("\r\n");
        sb.append("Access-Control-Allow-Credentials: true\r\n");
        sb.append("Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS\r\n");
        String asked = header(requestHeaders, "Access-Control-Request-Headers");
        sb.append("Access-Control-Allow-Headers: ").append(asked == null ? "*" : asked).append("\r\n");
        sb.append("Access-Control-Expose-Headers: *\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
    }

    private static void writeSimple(OutputStream out, int code, String message, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        String head = "HTTP/1.1 " + code + " " + message + "\r\nContent-Length: " + bytes.length
            + "\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.UTF_8));
        out.write(bytes);
        out.flush();
    }

    private static String header(Map<String, String> headers, String name) {
        for (Map.Entry<String, String> h : headers.entrySet())
            if (h.getKey().equalsIgnoreCase(name)) return h.getValue();
        return null;
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') buffer.write(c);
        }
        if (c == -1 && buffer.size() == 0) return null;
        return buffer.toString("UTF-8");
    }

    private static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        byte[] chunk = new byte[16 * 1024];
        int r;
        while ((r = in.read(chunk)) > 0) buffer.write(chunk, 0, r);
        return buffer.toByteArray();
    }

    @SuppressWarnings("unused")
    private static String decode(String s) {
        try {
            return URLDecoder.decode(s, "UTF-8");
        } catch (Exception e) {
            return s;
        }
    }
}
