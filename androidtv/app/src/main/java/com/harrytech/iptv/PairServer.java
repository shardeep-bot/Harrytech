package com.harrytech.iptv;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.security.SecureRandom;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.TimeUnit;

/**
 * Sign-in from a phone: a tiny web page on the home network, served only while the TV shows its sign-in screen. The
 * address holds a random code (it is in the QR code), so only someone who can see the screen can use it. Nothing is
 * written down here; what the phone sends is handed to the sign-in screen.
 */
final class PairServer {
    interface Listener { void onDetails(Map<String, String> details); }

    private static final int MAX_BODY = 8192;
    private final String page;
    private final Listener listener;
    private final String code;
    private ServerSocket server;
    private int port;
    private volatile BlockingQueue<String> waiting;

    PairServer(String page, Listener listener) {
        this.page = page;
        this.listener = listener;
        SecureRandom r = new SecureRandom();
        String abc = "abcdefghijkmnpqrstuvwxyz23456789";
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < 10; i++) b.append(abc.charAt(r.nextInt(abc.length())));
        code = b.toString();
    }

    /** The address for the QR code; null without a home network. */
    synchronized String start() {
        String ip = localAddress();
        if (ip == null) return null;
        if (server == null) {
            try {
                ServerSocket s = new ServerSocket();
                s.setReuseAddress(true);
                s.bind(new InetSocketAddress(port));
                server = s;
                port = s.getLocalPort();
                Thread t = new Thread(() -> accept(s), "pair");
                t.setDaemon(true);
                t.start();
            } catch (IOException e) {
                return null;
            }
        }
        return "http://" + ip + ":" + port + "/" + code;
    }

    synchronized void stop() {
        if (server == null) return;
        try { server.close(); } catch (IOException e) { /* closed */ }
        server = null;
    }

    /** What the sign-in screen made of it: an empty message means signed in. */
    void result(String error) {
        BlockingQueue<String> q = waiting;
        if (q != null) q.offer(error == null ? "" : error);
    }

    private static String localAddress() {
        String other = null;
        try {
            for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!n.isUp() || n.isLoopback()) continue;
                for (InetAddress a : Collections.list(n.getInetAddresses())) {
                    if (a.getAddress().length != 4 || !a.isSiteLocalAddress()) continue;
                    if (n.getName().startsWith("wlan") || n.getName().startsWith("eth")) return a.getHostAddress();
                    other = a.getHostAddress();
                }
            }
        } catch (IOException e) { /* no network */ }
        return other;
    }

    private void accept(ServerSocket s) {
        while (!s.isClosed()) {
            try {
                Socket c = s.accept();
                Thread t = new Thread(() -> serve(c), "pair-phone");
                t.setDaemon(true);
                t.start();
            } catch (IOException e) { /* closing */ }
        }
    }

    private static String line(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1 && c != '\n') {
            if (b.size() > MAX_BODY) throw new IOException("too long");
            if (c != '\r') b.write(c);
        }
        return b.toString("UTF-8");
    }

    private void serve(Socket c) {
        try (Socket s = c) {
            s.setSoTimeout(10000);
            InetAddress from = s.getInetAddress();
            if (!from.isSiteLocalAddress() && !from.isLoopbackAddress() && !from.isLinkLocalAddress()) return;
            InputStream in = new BufferedInputStream(s.getInputStream());
            String[] first = line(in).split(" ");
            int length = 0;
            String h;
            for (int i = 0; i < 60 && !(h = line(in)).isEmpty(); i++) {
                if (h.toLowerCase().startsWith("content-length:")) length = Integer.parseInt(h.substring(15).trim());
            }
            if (first.length < 2 || !first[1].equals("/" + code)) { reply(s, "404 Not Found", "text/plain", "Scan the code on the TV."); return; }
            if (first[0].equals("GET")) { reply(s, "200 OK", "text/html", page); return; }
            if (!first[0].equals("POST") || length <= 0 || length > MAX_BODY) { reply(s, "400 Bad Request", "text/plain", "Not understood."); return; }
            byte[] body = new byte[length];
            for (int n = 0, k; n < length; n += k) if ((k = in.read(body, n, length - n)) < 0) return;
            Map<String, String> m = new HashMap<>();
            for (String pair : new String(body, "UTF-8").split("&")) {
                int eq = pair.indexOf('=');
                if (eq > 0) m.put(URLDecoder.decode(pair.substring(0, eq), "UTF-8"), URLDecoder.decode(pair.substring(eq + 1), "UTF-8"));
            }
            String answer;
            synchronized (listener) {                               // one phone at a time
                BlockingQueue<String> q = new ArrayBlockingQueue<>(1);
                waiting = q;
                listener.onDetails(m);
                try { answer = q.poll(60, TimeUnit.SECONDS); } catch (InterruptedException e) { answer = null; }
                waiting = null;
            }
            reply(s, "200 OK", "text/plain", answer == null ? "The TV did not answer. Look at its screen." : answer.isEmpty() ? "OK" : answer);
        } catch (IOException | RuntimeException e) { /* that phone's connection only */ }
    }

    private static void reply(Socket s, String status, String type, String body) throws IOException {
        byte[] b = body.getBytes("UTF-8");
        OutputStream out = s.getOutputStream();
        out.write(("HTTP/1.1 " + status + "\r\nContent-Type: " + type + "; charset=utf-8\r\nContent-Length: " + b.length
                + "\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n").getBytes("US-ASCII"));
        out.write(b);
        out.flush();
    }
}
