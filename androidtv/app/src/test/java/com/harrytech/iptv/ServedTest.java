package com.harrytech.iptv;

import static org.junit.Assert.assertEquals;

import android.content.Context;

import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.test.core.app.ApplicationProvider;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.shadows.ShadowLooper;

import java.io.InputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.concurrent.TimeUnit;

/** a film or episode that does not play: what the app says about it, with the real player and a real server */
@RunWith(RobolectricTestRunner.class)
public class ServedTest {
    private static String film(String status, String type, byte[] body) throws Exception {
        final ServerSocket web = new ServerSocket(0, 20, InetAddress.getByName("127.0.0.1"));
        Thread serve = new Thread(() -> {
            while (!web.isClosed()) try (Socket k = web.accept()) {
                InputStream in = k.getInputStream();
                for (int end = 0, x; end < 4 && (x = in.read()) >= 0; ) end = x == (end % 2 == 0 ? 13 : 10) ? end + 1 : x == 13 ? 1 : 0;
                k.getOutputStream().write(("HTTP/1.1 " + status + "\r\nContent-Type: " + type + "\r\nConnection: close\r\n\r\n").getBytes("US-ASCII"));
                k.getOutputStream().write(body);
                k.getOutputStream().flush();
            } catch (java.io.IOException e) { /* closed */ }
        });
        serve.setDaemon(true);
        serve.start();
        Context c = ApplicationProvider.getApplicationContext();
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory();
        Served served = new Served();
        served.watch(http);
        ExoPlayer p = new ExoPlayer.Builder(c).setMediaSourceFactory(new DefaultMediaSourceFactory(new DefaultDataSource.Factory(c, http))).build();
        final PlaybackException[] error = new PlaybackException[1];
        p.addListener(new Player.Listener() { @Override public void onPlayerError(PlaybackException e) { error[0] = e; } });
        p.setMediaItem(MediaItem.fromUri("http://127.0.0.1:" + web.getLocalPort() + "/series/1.mp4"));
        p.prepare();
        long end = System.currentTimeMillis() + 30000;
        while (error[0] == null && System.currentTimeMillis() < end) { Thread.sleep(5); ShadowLooper.idleMainLooper(20, TimeUnit.MILLISECONDS); }
        p.release();
        web.close();
        return error[0] == null ? "no error" : served.reason(MainActivity.why(error[0]));
    }

    @Test public void emptyPage() throws Exception { assertEquals("empty", film("200 OK", "text/html; charset=UTF-8", new byte[0])); }
    @Test public void emptyVideo() throws Exception { assertEquals("empty", film("200 OK", "video/mp4", new byte[0])); }
    @Test public void pageWithText() throws Exception { assertEquals("empty", film("200 OK", "text/html", new byte[5000])); }
    @Test public void damagedFile() throws Exception { assertEquals("format", film("200 OK", "video/mp4", new byte[200000])); }
    @Test public void refused() throws Exception { assertEquals("403", film("403 Forbidden", "text/html", new byte[0])); }
}
