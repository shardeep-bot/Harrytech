package com.harrytech.iptv;

import android.net.Uri;

import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.BaseDataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.exoplayer.source.MediaSource;
import androidx.media3.exoplayer.source.ProgressiveMediaSource;

import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

/**
 * A live stream that does not end when the provider closes it: it is opened again and the joined result is handed to the
 * player. The address holds the login: it is kept in memory only and never logged.
 */
@UnstableApi
final class LiveJoinSource extends BaseDataSource {
    /** read by the statistics on screen */
    static final class Stats {
        volatile long bytes;
        volatile int joins;
        /** why nothing comes in: the server's answer ("403"), "network" or "empty"; "" when it does */
        volatile String fault = "";
    }

    private final String agent;
    private final Stats stats;
    private Reader reader;
    private Uri uri;
    private byte[] head;
    private int headAt;

    LiveJoinSource(String agent, Stats stats) {
        super(true);
        this.agent = agent;
        this.stats = stats;
    }

    /** what the player plays: the joined stream, read by our own reader */
    static MediaSource media(String url, String agent, Stats stats) {
        return new ProgressiveMediaSource.Factory(() -> new LiveJoinSource(agent, stats), LiveExtractor.FACTORY)
                .createMediaSource(new MediaItem.Builder().setUri(Uri.parse(url)).setMimeType(MimeTypes.VIDEO_MP2T).build());
    }

    private static HttpURLConnection connect(String address, String agent, Stats stats) throws IOException {
        URL url = new URL(address);
        for (int hop = 0; hop < 6; hop++) {
            HttpURLConnection c = (HttpURLConnection) url.openConnection();
            c.setConnectTimeout(8000);
            c.setReadTimeout(8000);
            c.setInstanceFollowRedirects(false);
            c.setRequestProperty("User-Agent", agent);
            int code;
            try { code = c.getResponseCode(); } catch (IOException e) { stats.fault = "network"; throw e; }
            String to = c.getHeaderField("Location");
            if (code >= 300 && code < 400 && to != null) { url = new URL(url, to); c.disconnect(); continue; }
            if (code != 200) { stats.fault = String.valueOf(code); c.disconnect(); throw new IOException("http " + code); }
            return c;
        }
        throw new IOException("too many redirects");
    }

    private final class Reader extends Thread {
        final LinkedBlockingQueue<byte[]> queue = new LinkedBlockingQueue<>(4000);
        private final String address;
        private volatile HttpURLConnection connection;
        private volatile boolean stopped;

        Reader(String address, HttpURLConnection first) {
            super("ht-live");
            this.address = address;
            this.connection = first;
        }

        @Override
        public void run() {
            Splicer splicer = new Splicer(data -> {
                try {
                    while (!stopped && !queue.offer(data, 200, TimeUnit.MILLISECONDS)) { /* the player is full: wait */ }
                } catch (InterruptedException e) { stopped = true; }
            });
            long backoff = 200;
            byte[] buffer = new byte[64 * 1024];
            while (!stopped) {
                long got = 0;
                try {
                    if (connection == null) { connection = connect(address, agent, stats); stats.joins++; }
                    try (InputStream in = connection.getInputStream()) {
                        int n;
                        while (!stopped && (n = in.read(buffer)) != -1) {
                            got += n;
                            stats.bytes += n;
                            stats.fault = "";
                            splicer.feed(buffer, n);
                        }
                        if (got == 0) stats.fault = "empty";
                    }
                } catch (IOException | RuntimeException e) {                 // closed or failed: open again
                    if (got == 0 && stats.fault.isEmpty() && !stopped) stats.fault = "empty";
                }
                HttpURLConnection old = connection;
                connection = null;
                if (old != null) old.disconnect();
                android.util.Log.i("HTLive", "connection " + stats.joins + " ended after " + got / 1000 + " kB: " + splicer.state());      // no address, no names
                if (stopped) break;
                splicer.rejoin();
                backoff = got > 100000 ? 200 : Math.min(4000, backoff * 2);
                try { Thread.sleep(backoff); } catch (InterruptedException e) { break; }
            }
        }

        void end() {
            stopped = true;
            queue.clear();
            interrupt();
            HttpURLConnection c = connection;
            if (c != null) new Thread(c::disconnect).start();      // the account allows one connection: give it back at once
        }
    }

    @Override
    public long open(DataSpec spec) throws IOException {
        uri = spec.uri;
        transferInitializing(spec);
        // the first connection is made here, so a refused stream is reported to the player as an error
        HttpURLConnection first = connect(uri.toString(), agent, stats);
        reader = new Reader(uri.toString(), first);
        reader.start();
        head = null;
        transferStarted(spec);
        return C.LENGTH_UNSET;
    }

    @Override
    public int read(byte[] target, int offset, int length) throws IOException {
        if (length == 0) return 0;
        while (head == null || headAt >= head.length) {
            if (reader == null) return C.RESULT_END_OF_INPUT;
            try { head = reader.queue.poll(200, TimeUnit.MILLISECONDS); } catch (InterruptedException e) { throw new InterruptedIOException(); }
            headAt = 0;
        }
        int n = Math.min(length, head.length - headAt);
        System.arraycopy(head, headAt, target, offset, n);
        headAt += n;
        bytesTransferred(n);
        return n;
    }

    @Override
    public Uri getUri() { return uri; }

    @Override
    public void close() {
        if (reader != null) { reader.end(); reader = null; transferEnded(); }
        head = null;
        uri = null;
    }
}
