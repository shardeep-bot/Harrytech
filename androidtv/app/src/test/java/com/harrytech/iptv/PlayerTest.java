package com.harrytech.iptv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.graphics.SurfaceTexture;
import android.os.Handler;
import android.os.SystemClock;
import android.view.Surface;

import androidx.media3.common.Format;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.exoplayer.DecoderReuseEvaluation;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.Renderer;
import androidx.media3.exoplayer.analytics.AnalyticsListener;
import androidx.media3.exoplayer.audio.AudioRendererEventListener;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.audio.ForwardingAudioSink;
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector;
import androidx.media3.test.utils.robolectric.ShadowMediaCodecConfig;
import androidx.test.core.app.ApplicationProvider;

import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowLooper;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/** Broken channels through the real player, from a web server that behaves like a provider. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 33, manifest = Config.NONE)
public class PlayerTest {
    @Rule public ShadowMediaCodecConfig codecs = ShadowMediaCodecConfig.withAllDefaultSupportedCodecs();
    private byte[] a24, a48;

    @Before public void load() throws Exception { a24 = Streams.load("sound24000.ts"); a48 = Streams.load("sound48000.ts"); }

    private static final class Run {
        PlaybackException error;
        final List<Integer> rates = new ArrayList<>();
        final List<String> sound = new ArrayList<>();
        double position, ahead;
        int state, pictures, connections;
    }

    /** A sound output that runs on the test's clock: the test's decoders pass the coded sound on, so its length says nothing. It notes every step in the sound's time. */
    private static final class Speaker extends ForwardingAudioSink {
        private final Run run;
        private long from = -1, last = -1, wall;
        private boolean on;

        Speaker(AudioSink s, Run run) { super(s); this.run = run; }

        private long now() { return SystemClock.elapsedRealtime() * 1000; }
        @Override public void configure(Format f, int size, int[] channels) { }
        @Override public void play() { if (!on) { on = true; wall = now(); } }
        @Override public void pause() { if (on) { if (from >= 0) from = at(); on = false; } }
        private long at() { return Math.min(from + (on ? now() - wall : 0), Math.max(last, from)); }
        @Override public long getCurrentPositionUs(boolean ended) { return from < 0 ? CURRENT_POSITION_NOT_SET : at(); }
        @Override public void handleDiscontinuity() { }
        @Override public boolean handleBuffer(ByteBuffer b, long t, int n) {
            if (from < 0) { from = t; wall = now(); }
            if (t - at() > 500000) return false;
            if (last >= 0 && Math.abs(t - last) > 90000) { run.sound.add("sound steps " + (t - last) / 1000 + " ms at " + t / 1000); if (t < last || t - last > 400000) { from = t; wall = now(); } }
            last = t;
            b.position(b.limit());
            return true;
        }
        @Override public boolean hasPendingData() { return last >= 0 && last > at(); }
        @Override public void playToEndOfStream() { }
        @Override public boolean isEnded() { return !hasPendingData(); }
        @Override public void flush() { from = last = -1; }
        @Override public void reset() { from = last = -1; }
    }

    /** null in the list: the server says 503 */
    private static Run play(String what, double seconds, byte[]... connections) throws Exception { return play(what, false, seconds, connections); }

    /** own: only the app's own sound decoder, as on a device without one for MP2 */
    private static Run play(String what, boolean own, double seconds, byte[]... connections) throws Exception {
        final Run r = new Run();
        final AtomicInteger n = new AtomicInteger();
        final ServerSocket web = new ServerSocket(0, 20, InetAddress.getByName("127.0.0.1"));
        Thread accept = new Thread(() -> {
            while (!web.isClosed()) {
                final Socket k;
                try { k = web.accept(); } catch (IOException e) { return; }
                final byte[] b = connections[Math.min(n.getAndIncrement(), connections.length - 1)];
                Thread t = new Thread(() -> {
                    try (Socket q = k) {
                        InputStream in = q.getInputStream();
                        for (int end = 0, x; end < 4 && (x = in.read()) >= 0; ) end = x == (end % 2 == 0 ? 13 : 10) ? end + 1 : x == 13 ? 1 : 0;
                        OutputStream o = q.getOutputStream();
                        o.write((b == null ? "HTTP/1.1 503 Busy\r\nContent-Length: 0\r\nConnection: close\r\n\r\n" : "HTTP/1.1 200 OK\r\nContent-Type: video/mp2t\r\nConnection: close\r\n\r\n").getBytes("US-ASCII"));
                        if (b != null) o.write(b);
                        o.flush();
                    } catch (IOException e) { /* the player left */ }
                });
                t.setDaemon(true);
                t.start();
            }
        });
        accept.setDaemon(true);
        accept.start();
        Context c = ApplicationProvider.getApplicationContext();
        ExoPlayer p = new ExoPlayer.Builder(c, new DefaultRenderersFactory(c) {
            @Override protected AudioSink buildAudioSink(Context x, boolean f, boolean s) { return new Speaker(super.buildAudioSink(x, f, s), r); }
            @Override protected void buildAudioRenderers(Context x, int mode, MediaCodecSelector m, boolean fallback, AudioSink sink, Handler h, AudioRendererEventListener l, ArrayList<Renderer> out) {
                if (own) out.add(new Mp2Renderer(h, l, sink)); else super.buildAudioRenderers(x, mode, m, fallback, sink, h, l, out);
            }
        }).build();
        SurfaceTexture t = new SurfaceTexture(1);
        p.setVideoSurface(new Surface(t));
        p.addListener(new Player.Listener() { @Override public void onPlayerError(PlaybackException e) { r.error = e; } });
        p.addAnalyticsListener(new AnalyticsListener() {
            @Override public void onAudioInputFormatChanged(EventTime e, Format f, DecoderReuseEvaluation d) { r.rates.add(f.sampleRate); }
        });
        p.setMediaSource(LiveJoinSource.media("http://127.0.0.1:" + web.getLocalPort() + "/live/1.ts", "test", new LiveJoinSource.Stats()));
        p.prepare();
        p.setPlayWhenReady(true);
        long end = System.currentTimeMillis() + (long) (seconds * 1000) + 30000;
        while (System.currentTimeMillis() < end && r.error == null && p.getCurrentPosition() < seconds * 1000) { Thread.sleep(5); ShadowLooper.idleMainLooper(20, TimeUnit.MILLISECONDS); }
        r.position = p.getCurrentPosition() / 1000.0;
        r.ahead = p.getTotalBufferedDuration() / 1000.0;
        r.state = p.getPlaybackState();
        r.pictures = p.getVideoDecoderCounters() == null ? 0 : p.getVideoDecoderCounters().renderedOutputBufferCount;
        r.connections = n.get();
        p.release();
        web.close();
        System.out.println(what + ": at " + r.position + " s, state " + r.state + ", ahead " + r.ahead + ", pictures " + r.pictures + ", sound formats " + r.rates + ", sound breaks " + r.sound.size() + ", connections " + r.connections + (r.error == null ? "" : ", ERROR " + r.error.getErrorCodeName()));
        for (int i = 0; i < Math.min(4, r.sound.size()); i++) System.out.println("     " + r.sound.get(i));
        return r;
    }

    private static void plays(Run r, double to, int breaks) {
        assertNull("the player gave up", r.error);
        assertTrue("stuck at " + r.position, r.position >= to);
        assertTrue("sound breaks: " + r.sound.size(), r.sound.size() <= breaks);
    }

    @Test public void healthy() throws Exception { plays(play("healthy", 18, a48), 18, 0); }

    @Test public void soundFarAway() throws Exception { plays(play("sound 77 s off", 18, Streams.stamp(a48, (t, s) -> s ? -77 : 0)), 18, 1); }

    @Test public void falseJumps() throws Exception { plays(play("false jumps", 16, Streams.stamp(a48, Streams.jumps(3, 20, 0))), 16, 3); }

    @Test public void restart() throws Exception { plays(play("restart", 40, Streams.join(Streams.stamp(a48, (t, s) -> 4900), Streams.stamp(a48, (t, s) -> -100))), 40, 1); }

    @Test public void formatSwitch() throws Exception {
        Run r = play("format switch", 60, Streams.join(a24, Streams.stamp(a48, (t, s) -> 24), Streams.stamp(a24, (t, s) -> 48)));
        plays(r, 60, 3);
        assertEquals(java.util.Arrays.asList(24000, 48000, 24000), r.rates.subList(0, 3));
    }

    @Test public void likeFoxNews() throws Exception {
        byte[] spell = Streams.stamp(a48, Streams.jumps(0, 24, 24));                     // the spell: another format and false jumps
        Run r = play("like Fox News", 60, Streams.join(a24, spell, Streams.stamp(a24, (t, s) -> -100)));
        plays(r, 60, 6);
        assertEquals(java.util.Arrays.asList(24000, 48000, 24000), r.rates.subList(0, 3));
    }

    @Test public void ownMp2Decoder() throws Exception {
        byte[] m = Streams.load("soundmp2.ts");
        Run r = play("MP2 with our own decoder", true, 40, m, Streams.stamp(m, (t, s) -> -100));
        plays(r, 40, 2);
        assertEquals(48000, (int) r.rates.get(0));
    }

    @Test public void serverRefusesForAWhile() throws Exception { plays(play("503 in between", 20, Streams.part(a48, 0, .5), null, null, a48), 20, 1); }
}
