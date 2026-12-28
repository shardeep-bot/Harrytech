package com.harrytech.iptv;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ValueAnimator;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.animation.DecelerateInterpolator;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;

import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.Tracks;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.exoplayer.DecoderCounters;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlaybackException;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.Renderer;
import androidx.media3.exoplayer.audio.AudioRendererEventListener;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.source.ProgressiveMediaSource;
import androidx.media3.ui.AspectRatioFrameLayout;
import androidx.media3.ui.PlayerView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Map;

/** The screens are a web page (the same as on the LG TV); the picture is Android's own player, underneath it. */
@UnstableApi
public class MainActivity extends Activity {
    private final Handler ui = new Handler(Looper.getMainLooper());
    private WebView web;
    private PlayerView screen;
    private ExoPlayer player;
    private String agent;
    private LiveJoinSource.Stats joinStats;
    private volatile boolean editing;
    private boolean okDown, okLong;
    private String fitMode = "contain";
    private boolean small;                              // the player is showing the preview box in Favourites
    private int generation;
    private volatile boolean ready;                     // the player has a picture: the preview may grow to full screen
    private ValueAnimator growing;
    private PairServer pair;
    private volatile boolean pairing;

    /* Multiview: one player of Android's own for each picture, under the page, which leaves a hole where each one is */
    private static final int TILES = 4;
    private final ExoPlayer[] tiles = new ExoPlayer[TILES];
    private final PlayerView[] tileViews = new PlayerView[TILES];
    private int tileSound;
    private boolean ticking;

    private final Runnable tileTick = new Runnable() {
        @Override
        public void run() {
            boolean any = false;
            for (int i = 0; i < TILES; i++) {
                if (tiles[i] == null) continue;
                any = true;
                js("tileTime(" + i + "," + (tiles[i].getCurrentPosition() / 1000.0) + ")");
                js("tileLost(" + i + ",'" + lostSound(tiles[i].getCurrentTracks()) + "','" + lostPicture(tiles[i].getCurrentTracks()) + "')");
                Format v = tiles[i].getVideoFormat(), a = null;     // from the stream's tracks: a silent picture plays no audio
                for (Tracks.Group g : tiles[i].getCurrentTracks().getGroups())
                    if (a == null && g.getType() == C.TRACK_TYPE_AUDIO) a = g.getTrackFormat(0);
                if (v != null) {
                    String type = a == null || a.sampleMimeType == null ? "" : a.sampleMimeType.replaceAll("[^A-Za-z0-9/+.-]", "");
                    js("tileFormat(" + i + "," + tiles[i].getVideoSize().width + "," + tiles[i].getVideoSize().height + ",'" + type + "',"
                            + (a == null ? 0 : Math.max(0, a.channelCount)) + "," + (v.colorInfo == null ? -1 : v.colorInfo.colorTransfer) + ")");
                }
            }
            ticking = any;
            if (any) ui.postDelayed(this, 1000);
        }
    };

    private void place(View v, double x, double y, double w, double h) {
        View root = (View) screen.getParent();
        FrameLayout.LayoutParams at = new FrameLayout.LayoutParams((int) Math.round(w * root.getWidth()), (int) Math.round(h * root.getHeight()));
        at.leftMargin = (int) Math.round(x * root.getWidth());
        at.topMargin = (int) Math.round(y * root.getHeight());
        v.setLayoutParams(at);
    }

    private void tileOpen(final int i, String url, double x, double y, double w, double h) {
        tileClose(i);
        FrameLayout root = (FrameLayout) screen.getParent();
        screen.setVisibility(View.INVISIBLE);                 // two video surfaces must not lie over each other
        PlayerView view = new PlayerView(this);
        view.setUseController(false);
        view.setFocusable(false);
        view.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
        view.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
        root.addView(view, 1);
        place(view, x, y, w, h);
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory().setUserAgent(agent).setAllowCrossProtocolRedirects(true);
        DefaultLoadControl load = new DefaultLoadControl.Builder()
                .setBufferDurationsMs(10000, 20000, 2000, 3000)
                .setTargetBufferBytes(24 * 1024 * 1024)
                .setPrioritizeTimeOverSizeThresholds(false)
                .build();
        final ExoPlayer p = new ExoPlayer.Builder(this, renderers())
                .setLoadControl(load)
                .setMediaSourceFactory(new DefaultMediaSourceFactory(new DefaultDataSource.Factory(this, http)))
                .build();
        tiles[i] = p;
        tileViews[i] = view;
        view.setPlayer(p);
        p.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int state) {
                if (tiles[i] != p) return;
                if (state == Player.STATE_READY) js("tileState(" + i + ",'playing')");
                if (state == Player.STATE_ENDED) js("tileState(" + i + ",'ended')");
            }

            @Override
            public void onPlayerError(PlaybackException error) {
                if (tiles[i] == p) js("tileState(" + i + ",'error')");
            }
        });
        tileAudio(p, tileSound == i);
        MediaItem item = MediaItem.fromUri(Uri.parse(url));
        if (url.split("\\?")[0].toLowerCase().endsWith(".ts")) {
            final LiveJoinSource.Stats stats = new LiveJoinSource.Stats();
            p.setMediaSource(LiveJoinSource.media(url, agent, stats));
        } else {
            p.setMediaItem(item);
        }
        p.prepare();
        p.setPlayWhenReady(true);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (!ticking) { ticking = true; ui.postDelayed(tileTick, 1000); }
    }

    /* Only the chosen picture opens a sound track. Turning the others down is not enough: Dolby sound goes to the
       TV untouched, the volume does nothing to it, and a second sound output can leave no sound at all. */
    private void tileAudio(ExoPlayer p, boolean on) {
        p.setTrackSelectionParameters(p.getTrackSelectionParameters().buildUpon()
                .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, !on).build());
    }

    private void tileClose(int i) {
        if (tiles[i] == null) return;
        tileViews[i].setPlayer(null);
        ((ViewGroup) tileViews[i].getParent()).removeView(tileViews[i]);
        tiles[i].release();
        tiles[i] = null;
        tileViews[i] = null;
        for (ExoPlayer p : tiles) if (p != null) return;
        screen.setVisibility(View.VISIBLE);
    }

    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            if (player == null) return;
            report("timeupdate");
            ui.postDelayed(this, 500);
        }
    };

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        screen = new PlayerView(this);
        screen.setUseController(false);
        screen.setFocusable(false);
        screen.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
        root.addView(screen, new FrameLayout.LayoutParams(-1, -1));

        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        // the page is a file inside the app and has to reach the playlist server; only the app's own page is ever loaded
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setTextZoom(100);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setMediaPlaybackRequiresUserGesture(false);      // the start-up sound
        agent = s.getUserAgentString();
        web.addJavascriptInterface(new Bridge(), "HTNative");
        web.setWebViewClient(new android.webkit.WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, android.webkit.WebResourceRequest request) {
                return true;                                   // never leave the app's page
            }
        });
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        setContentView(root);
        root.setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        web.requestFocus();
        pair = new PairServer(asset("pair.html"), this::paired);
        web.loadUrl("file:///android_asset/index.html");
    }

    private String asset(String name) {
        try (InputStream in = getAssets().open(name)) {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] part = new byte[4096];
            for (int n; (n = in.read(part)) > 0; ) b.write(part, 0, n);
            return b.toString("UTF-8");
        } catch (IOException e) {
            return "";
        }
    }

    /* the phone has sent sign-in details: hand them to the sign-in screen */
    private void paired(Map<String, String> details) {
        final String json = new JSONObject(details).toString();
        ui.post(() -> js("paired(" + json + ")"));
    }

    private void js(String code) { web.evaluateJavascript("window.HTAndroid&&HTAndroid." + code, null); }

    /* ---------- the remote ---------- */
    private static int webKey(int code) {
        switch (code) {
            case KeyEvent.KEYCODE_DPAD_LEFT: return 37;
            case KeyEvent.KEYCODE_DPAD_UP: return 38;
            case KeyEvent.KEYCODE_DPAD_RIGHT: return 39;
            case KeyEvent.KEYCODE_DPAD_DOWN: return 40;
            case KeyEvent.KEYCODE_PROG_RED: return 403;
            case KeyEvent.KEYCODE_PROG_GREEN: return 404;
            case KeyEvent.KEYCODE_INFO:
            case KeyEvent.KEYCODE_MENU: return 457;
            case KeyEvent.KEYCODE_MEDIA_PLAY: return 415;
            case KeyEvent.KEYCODE_MEDIA_PAUSE: return 19;
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE: return -1;
            case KeyEvent.KEYCODE_MEDIA_STOP: return 413;
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD: return 417;
            case KeyEvent.KEYCODE_MEDIA_REWIND: return 412;
            case KeyEvent.KEYCODE_CHANNEL_UP: return 427;
            case KeyEvent.KEYCODE_CHANNEL_DOWN: return 428;
            default: return 0;
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        int code = e.getKeyCode();
        boolean down = e.getAction() == KeyEvent.ACTION_DOWN;
        if (code == KeyEvent.KEYCODE_BACK) {
            if (!down) js("key(461)");
            return true;
        }
        if (code == KeyEvent.KEYCODE_DPAD_CENTER || code == KeyEvent.KEYCODE_ENTER || code == KeyEvent.KEYCODE_NUMPAD_ENTER) {
            if (editing) {                                    // a text field: OK opens the keyboard
                if (!down) ((InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE)).showSoftInput(web, 0);
                return true;
            }
            // a short press is OK; holding it adds a favourite (these remotes have no red button)
            if (down) {
                if (e.getRepeatCount() == 0) { okDown = true; okLong = false; }
                else if (okDown && !okLong && e.getEventTime() - e.getDownTime() > 600) { okLong = true; js("key(403)"); }
            } else if (okDown) {
                okDown = false;
                if (!okLong) js("key(13)");
            }
            return true;
        }
        int key = webKey(code);
        if (key == 0 || (editing && (key == 37 || key == 39))) return super.dispatchKeyEvent(e);
        if (down) js("key(" + key + ")");
        return true;
    }

    /* ---------- the player ---------- */
    private void applyFit() {
        screen.setResizeMode("cover".equals(fitMode) || "zoom".equals(fitMode) ? AspectRatioFrameLayout.RESIZE_MODE_ZOOM
                : "fill".equals(fitMode) ? AspectRatioFrameLayout.RESIZE_MODE_FILL : AspectRatioFrameLayout.RESIZE_MODE_FIT);
        float scale = "zoom".equals(fitMode) ? 1.15f : 1f;
        screen.setScaleX(scale);
        screen.setScaleY(scale);
    }

    /* the preview: the player laid over a box of the page (given as parts of the screen), and back */
    private void box(double x, double y, double w, double h) {
        View root = (View) screen.getParent();
        FrameLayout.LayoutParams at = new FrameLayout.LayoutParams((int) (w * root.getWidth()), (int) (h * root.getHeight()));
        at.leftMargin = (int) (x * root.getWidth());
        at.topMargin = (int) (y * root.getHeight());
        screen.setLayoutParams(at);
        screen.setScaleX(1f);
        screen.setScaleY(1f);
        screen.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
        screen.bringToFront();
        small = true;
    }

    private void full() {
        if (!small) return;
        small = false;
        screen.setLayoutParams(new FrameLayout.LayoutParams(-1, -1));
        web.bringToFront();
        applyFit();
    }

    /* the preview grows to full screen, or full screen goes back into the preview, while it keeps playing */
    private void expand(int ms) {
        if (player == null || !small) return;
        small = false;
        View root = (View) screen.getParent();
        glide(0, 0, root.getWidth(), root.getHeight(), ms, this::covered);
    }

    private void shrink(double px, double py, double pw, double ph, int ms) {
        if (player == null) return;
        View root = (View) screen.getParent();
        small = true;
        screen.setScaleX(1f);
        screen.setScaleY(1f);
        screen.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
        screen.bringToFront();
        glide((int) (px * root.getWidth()), (int) (py * root.getHeight()), (int) (pw * root.getWidth()), (int) (ph * root.getHeight()), ms, null);
    }

    private void glide(final int toX, final int toY, final int toW, final int toH, int ms, final Runnable done) {
        if (growing != null) growing.cancel();
        final int x = screen.getLeft(), y = screen.getTop(), w = screen.getWidth(), h = screen.getHeight();
        growing = ValueAnimator.ofFloat(0f, 1f);
        growing.setDuration(ms);
        growing.setInterpolator(new DecelerateInterpolator(1.6f));
        growing.addUpdateListener(a -> {
            float t = (float) a.getAnimatedValue();
            FrameLayout.LayoutParams at = new FrameLayout.LayoutParams(Math.round(w + (toW - w) * t), Math.round(h + (toH - h) * t));
            at.leftMargin = Math.round(x + (toX - x) * t);
            at.topMargin = Math.round(y + (toY - y) * t);
            screen.setLayoutParams(at);
        });
        growing.addListener(new AnimatorListenerAdapter() {
            private boolean cancelled;

            @Override
            public void onAnimationCancel(Animator a) { cancelled = true; }

            @Override
            public void onAnimationEnd(Animator a) { if (!cancelled && done != null) done.run(); }
        });
        growing.start();
    }

    private void covered() {
        screen.setLayoutParams(new FrameLayout.LayoutParams(-1, -1));
        web.bringToFront();
        applyFit();
    }

    private void release() {
        ready = false;
        if (growing != null) {
            boolean running = growing.isRunning();
            growing.cancel();
            growing = null;
            if (running && !small) covered();
        }
        full();
        ui.removeCallbacks(tick);
        generation++;
        if (player != null) {
            screen.setPlayer(null);
            player.release();
            player = null;
        }
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    /* the sound tracks of what is playing, as the page lists them */
    private volatile String audioList = "[]";
    private String why = "";

    private void listAudio(Tracks tracks) {
        JSONArray all = new JSONArray();
        for (Tracks.Group g : tracks.getGroups()) {
            if (g.getType() != C.TRACK_TYPE_AUDIO) continue;
            Format f = g.getTrackFormat(0);
            String type = f.sampleMimeType == null ? "" : f.sampleMimeType;
            String kind = Device.sound(f);
            try {
                all.put(new JSONObject().put("lang", f.language == null ? "" : f.language).put("kind", kind).put("on", g.isSelected()).put("ok", g.isTrackSupported(0, true)));
            } catch (JSONException e) { return; }
        }
        audioList = all.toString();
    }

    private void pickAudio(int n) {
        if (player == null) return;
        int i = 0;
        for (Tracks.Group g : player.getCurrentTracks().getGroups()) {
            if (g.getType() != C.TRACK_TYPE_AUDIO) continue;
            if (i++ == n) {
                if (!g.isTrackSupported(0, true)) return;       // no decoder for it: choosing it would stop the channel
                player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false).setOverrideForType(new TrackSelectionOverride(g.getMediaTrackGroup(), 0)).build());
                return;
            }
        }
    }

    /* the device's own decoders first, Dolby untouched over HDMI when the TV takes it, and our own decoder for MP2 */
    private DefaultRenderersFactory renderers() {
        return new DefaultRenderersFactory(this) {
            @Override
            protected void buildAudioRenderers(Context context, int mode, MediaCodecSelector selector, boolean fallback, AudioSink sink,
                                               Handler handler, AudioRendererEventListener listener, ArrayList<Renderer> out) {
                super.buildAudioRenderers(context, mode, selector, fallback, sink, handler, listener, out);
                out.add(new Mp2Renderer(handler, listener, sink));
            }
        }.setEnableDecoderFallback(true);
    }

    /* why the player stopped: the server's answer ("403"), "network", "format", "video:H.264", "sound:AAC" */
    static String why(PlaybackException error) {
        for (Throwable t = error; t != null; t = t.getCause())
            if (t instanceof HttpDataSource.InvalidResponseCodeException) return String.valueOf(((HttpDataSource.InvalidResponseCodeException) t).responseCode);
        int code = error.errorCode;
        if (code >= 2000 && code < 3000) return "network";
        if (code >= 3000 && code < 4000) return "format";
        if (code >= 5000 && code < 6000) return "sound:";
        if (code >= 4000 && code < 5000) {
            Format f = error instanceof ExoPlaybackException ? ((ExoPlaybackException) error).rendererFormat : null;
            if (f == null) return "video:";
            return MimeTypes.isAudio(f.sampleMimeType) ? "sound:" + Device.sound(f) : "video:" + Device.picture(f);
        }
        return "";
    }

    /* the picture formats in the stream when the device can show none of them ("" when it can) */
    private static String lostPicture(Tracks tracks) {
        String first = "";
        for (Tracks.Group g : tracks.getGroups()) {
            if (g.getType() != C.TRACK_TYPE_VIDEO) continue;
            for (int i = 0; i < g.length; i++) if (g.isTrackSupported(i, true)) return "";
            if (first.isEmpty()) first = Device.picture(g.getTrackFormat(0));
        }
        return first;
    }

    /* the same for sound, in a Multiview picture */
    private static String lostSound(Tracks tracks) {
        String first = "";
        for (Tracks.Group g : tracks.getGroups()) {
            if (g.getType() != C.TRACK_TYPE_AUDIO) continue;
            if (g.isTrackSupported(0, true)) return "";
            if (first.isEmpty()) first = Device.sound(g.getTrackFormat(0));
        }
        return first;
    }

    private void open(String url, boolean join) {
        release();
        audioList = "[]";
        final int mine = generation;
        boolean hls = url.split("\\?")[0].toLowerCase().endsWith(".m3u8");
        boolean live = join && !hls;
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory().setUserAgent(agent).setAllowCrossProtocolRedirects(true);
        final Served served = live || hls || url.contains("/live/") ? null : new Served();       // films and episodes
        if (served != null) served.watch(http);
        // hold about 30 seconds ahead; a live channel starts once 4 seconds are in
        DefaultLoadControl load = new DefaultLoadControl.Builder()
                .setBufferDurationsMs(30000, 60000, 4000, 5000)
                .setTargetBufferBytes(96 * 1024 * 1024)
                .setPrioritizeTimeOverSizeThresholds(false)
                .build();
        player = new ExoPlayer.Builder(this, renderers())
                .setLoadControl(load)
                .setMediaSourceFactory(new DefaultMediaSourceFactory(new DefaultDataSource.Factory(this, http)))
                .build();
        screen.setPlayer(player);
        why = "";
        player.addListener(new Player.Listener() {
            private boolean described, started, muted;

            @Override
            public void onPlaybackStateChanged(int state) {
                if (mine != generation) return;
                if (state == Player.STATE_BUFFERING && started) report("waiting");
                if (state == Player.STATE_ENDED || state == Player.STATE_IDLE) ready = false;
                if (state == Player.STATE_READY) {
                    ready = true;
                    started = true;
                    if (!described) { described = true; report("loadedmetadata"); }
                    report("playing");
                }
                if (state == Player.STATE_ENDED) report("ended");
            }

            @Override
            public void onTracksChanged(Tracks tracks) {
                if (mine == generation) listAudio(tracks);
            }

            @Override
            public void onPlayerError(PlaybackException error) {
                if (mine != generation) return;
                why = served == null ? why(error) : served.reason(why(error));
                if (why.startsWith("sound:") && !muted) {                    // only the sound failed: go on with the picture, and say so
                    muted = true;
                    player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, true).build());
                    player.prepare();
                    return;
                }
                ready = false;
                report("error");
            }
        });
        MediaItem item = MediaItem.fromUri(Uri.parse(url));
        if (live) {
            final LiveJoinSource.Stats stats = joinStats = new LiveJoinSource.Stats();
            player.setMediaSource(LiveJoinSource.media(url, agent, stats));
        } else if (!hls && url.contains("/live/")) {                                   // Live buffer off: straight from the provider, with the same sound reader
            joinStats = null;
            player.setMediaSource(new ProgressiveMediaSource.Factory(new DefaultDataSource.Factory(this, http), LiveExtractor.FACTORY).createMediaSource(item));
        } else {
            joinStats = null;
            player.setMediaItem(item);
        }
        player.prepare();
        player.setPlayWhenReady(true);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        ui.postDelayed(tick, 500);
    }

    /* what the page needs to know, sent as it changes */
    private void report(String event) {
        if (player == null) return;
        try {
            JSONObject o = new JSONObject();
            o.put("time", player.getCurrentPosition() / 1000.0);
            long d = player.getDuration();
            o.put("duration", d == C.TIME_UNSET || player.isCurrentMediaItemLive() ? 0 : d / 1000.0);
            o.put("paused", !player.getPlayWhenReady());
            o.put("ready", player.getPlaybackState() == Player.STATE_READY ? 4 : 1);
            o.put("ahead", player.getTotalBufferedDuration() / 1000.0);
            o.put("width", player.getVideoSize().width);
            o.put("height", player.getVideoSize().height);
            Tracks all = player.getCurrentTracks();
            o.put("soundOnly", all.containsType(C.TRACK_TYPE_AUDIO) && !all.containsType(C.TRACK_TYPE_VIDEO));
            o.put("lostPicture", lostPicture(all));
            o.put("why", !why.isEmpty() ? why : joinStats != null ? joinStats.fault : "");
            DecoderCounters c = player.getVideoDecoderCounters();
            o.put("frames", c == null ? 0 : c.renderedOutputBufferCount);
            o.put("dropped", c == null ? 0 : c.droppedBufferCount);
            Format v = player.getVideoFormat(), a = player.getAudioFormat();
            if (v != null) {
                o.put("videoType", String.valueOf(v.sampleMimeType));
                o.put("videoCodec", v.codecs == null ? "" : v.codecs);
                int tr = v.colorInfo == null ? -1 : v.colorInfo.colorTransfer;
                o.put("range", tr == C.COLOR_TRANSFER_ST2084 ? "PQ" : tr == C.COLOR_TRANSFER_HLG ? "HLG" : "");
            }
            if (a != null) {
                o.put("audioType", String.valueOf(a.sampleMimeType));
                o.put("channels", Math.max(0, a.channelCount));
            }
            if (joinStats != null) { o.put("bytes", joinStats.bytes); o.put("joins", joinStats.joins); }
            js("on('" + event + "'," + o + ")");
        } catch (JSONException e) { /* nothing to tell */ }
    }

    private final class Bridge {
        @JavascriptInterface
        public void open(String url, boolean join) {
            ui.post(() -> {
                if (url.startsWith("http://") || url.startsWith("https://")) MainActivity.this.open(url, join);
            });
        }

        @JavascriptInterface
        public void close() { ui.post(MainActivity.this::release); }

        @JavascriptInterface
        public void preview(String url, double x, double y, double w, double h) {
            ui.post(() -> {
                if (!url.startsWith("http://") && !url.startsWith("https://")) return;
                MainActivity.this.open(url, true);
                box(x, y, w, h);
            });
        }

        @JavascriptInterface
        public String audioTracks() { return audioList; }

        /** What this device can play, read from the device itself. */
        @JavascriptInterface
        public String device() { return Device.describe(MainActivity.this); }

        /** the signed release for Google Play, not the build for our own devices */
        @JavascriptInterface
        public boolean store() { return (getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) == 0; }

        @JavascriptInterface
        public void audioPick(int n) { ui.post(() -> pickAudio(n)); }

        @JavascriptInterface
        public boolean canExpand() { return ready; }

        @JavascriptInterface
        public void expand(int ms) { ui.post(() -> MainActivity.this.expand(ms)); }

        @JavascriptInterface
        public void shrink(double x, double y, double w, double h, int ms) { ui.post(() -> MainActivity.this.shrink(x, y, w, h, ms)); }

        @JavascriptInterface
        public void play(boolean on) { ui.post(() -> { if (player != null) { player.setPlayWhenReady(on); report("timeupdate"); } }); }

        @JavascriptInterface
        public void seek(double seconds) { ui.post(() -> { if (player != null) player.seekTo((long) (seconds * 1000)); }); }

        @JavascriptInterface
        public void tile(int i, String url, double x, double y, double w, double h) {
            ui.post(() -> {
                if (i < 0 || i >= TILES || !(url.startsWith("http://") || url.startsWith("https://"))) return;
                tileOpen(i, url, x, y, w, h);
            });
        }

        @JavascriptInterface
        public void tileStop(int i) { ui.post(() -> { if (i >= 0 && i < TILES) tileClose(i); }); }

        @JavascriptInterface
        public void tileSound(int i) {
            ui.post(() -> {
                tileSound = i;
                for (int k = 0; k < TILES; k++) if (tiles[k] != null && k != i) tileAudio(tiles[k], false);
                if (i >= 0 && i < TILES && tiles[i] != null) tileAudio(tiles[i], true);
            });
        }

        /** One picture over the whole screen (the others are only hidden, so they keep their connection), or back. */
        @JavascriptInterface
        public void tileBox(int i, double x, double y, double w, double h, boolean alone) {
            ui.post(() -> {
                if (i < 0 || i >= TILES || tiles[i] == null) return;
                for (int k = 0; k < TILES; k++) if (tileViews[k] != null) tileViews[k].setVisibility(!alone || k == i ? View.VISIBLE : View.INVISIBLE);
                place(tileViews[i], x, y, w, h);
            });
        }

        /** Smart buffer: play a little slower (the pitch is kept) so that the buffer ahead grows. */
        @JavascriptInterface
        public void rate(double speed) { ui.post(() -> { if (player != null) player.setPlaybackSpeed((float) speed); }); }

        @JavascriptInterface
        public void fit(String mode) { ui.post(() -> { fitMode = mode; applyFit(); }); }

        @JavascriptInterface
        public String pairStart() {
            pairing = true;
            String url = pair.start();
            return url == null ? "" : url;
        }

        @JavascriptInterface
        public void pairStop() { pairing = false; pair.stop(); }

        @JavascriptInterface
        public void pairResult(String error) { pair.result(error); }

        @JavascriptInterface
        public void editing(boolean on) { editing = on; }

        @JavascriptInterface
        public void exit() { ui.post(MainActivity.this::finish); }
    }

    @Override
    protected void onStop() {
        super.onStop();
        js("leave()");                 // stop and remember the place: the connection is not held in the background
        release();
        for (int i = 0; i < TILES; i++) tileClose(i);
        pair.stop();                   // no sign-in page while the app is not on screen
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (pairing) pair.start();
    }

    @Override
    protected void onDestroy() {
        pair.stop();
        release();
        web.destroy();
        super.onDestroy();
    }
}
