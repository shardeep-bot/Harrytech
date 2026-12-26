package com.harrytech.iptv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import androidx.media3.common.C;
import androidx.media3.common.DataReader;
import androidx.media3.common.Format;
import androidx.media3.common.util.ParsableByteArray;
import androidx.media3.common.util.TimestampAdjuster;
import androidx.media3.extractor.Extractor;
import androidx.media3.extractor.ExtractorOutput;
import androidx.media3.extractor.PositionHolder;
import androidx.media3.extractor.SeekMap;
import androidx.media3.extractor.TrackOutput;
import androidx.media3.extractor.text.SubtitleParser;
import androidx.media3.extractor.ts.DefaultTsPayloadReaderFactory;
import androidx.media3.extractor.ts.TsExtractor;
import androidx.media3.test.utils.FakeExtractorInput;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import java.util.ArrayList;
import java.util.List;

/** AAC sound whose format changes while the channel runs. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 33, manifest = Config.NONE)
public class ReaderTest {
    private static final class Sound { final List<Integer> rates = new ArrayList<>(); final List<Long> times = new ArrayList<>(); long bytes; }

    private static Sound read(Extractor e, byte[] data) throws Exception {
        final Sound s = new Sound();
        e.init(new ExtractorOutput() {
            @Override public TrackOutput track(int id, final int type) {
                return new TrackOutput() {
                    @Override public void format(Format f) { if (type == C.TRACK_TYPE_AUDIO) s.rates.add(f.sampleRate); }
                    @Override public int sampleData(DataReader in, int n, boolean end, int part) throws java.io.IOException { return in.read(new byte[n], 0, n); }
                    @Override public void sampleData(ParsableByteArray d, int n, int part) { d.skipBytes(n); }
                    @Override public void sampleMetadata(long t, int flags, int n, int off, CryptoData c) { if (type == C.TRACK_TYPE_AUDIO) { s.times.add(t); s.bytes += n; } }
                };
            }
            @Override public void endTracks() { }
            @Override public void seekMap(SeekMap m) { }
        });
        FakeExtractorInput in = new FakeExtractorInput.Builder().setData(data).setSimulateUnknownLength(true).build();
        PositionHolder h = new PositionHolder();
        for (int r; (r = e.read(in, h)) != Extractor.RESULT_END_OF_INPUT; ) if (r == Extractor.RESULT_SEEK) throw new IllegalStateException("a live stream cannot seek");
        return s;
    }

    private static Extractor usual() { return new TsExtractor(TsExtractor.MODE_SINGLE_PMT, TsExtractor.FLAG_EMIT_RAW_SUBTITLE_DATA, SubtitleParser.Factory.UNSUPPORTED, new TimestampAdjuster(0), new DefaultTsPayloadReaderFactory(0), TsExtractor.DEFAULT_TIMESTAMP_SEARCH_BYTES); }

    private static Extractor ours() { return LiveExtractor.FACTORY.createExtractors()[0]; }

    @Test public void readsAHealthyStreamAsMedia3Does() throws Exception {
        for (String f : new String[] { "sound24000.ts", "sound48000.ts" }) {
            Sound a = read(usual(), Streams.load(f)), b = read(ours(), Streams.load(f));
            System.out.println(f + ": Media3 " + a.times.size() + " frames, ours " + b.times.size());
            assertEquals(a.rates, b.rates);
            assertEquals(a.bytes, b.bytes);
            assertEquals(a.times.size(), b.times.size());
            for (int i = 0; i < a.times.size(); i++) assertEquals("frame " + i, a.times.get(i), b.times.get(i), 2);
        }
    }

    @Test public void followsAChangeOfFormat() throws Exception {
        byte[] a = Streams.load("sound24000.ts"), b = Streams.stamp(Streams.load("sound48000.ts"), (t, s) -> 24), c = Streams.stamp(a, (t, s) -> 48);
        byte[] all = Streams.join(a, b, c);
        Sound m = read(usual(), all), o = read(ours(), all);
        System.out.println("Media3: formats " + m.rates + ", frames " + m.times.size() + "; ours: " + o.rates + ", " + o.times.size());
        assertEquals(java.util.Arrays.asList(24000, 48000, 24000), o.rates);
        assertEquals("Media3's own reader misses the change: that is why ours is here", 1, m.rates.size());
        long worst = 0;      // the test files overlap by an encoder's last frame or two
        for (int i = 1; i < o.times.size(); i++) { long d = o.times.get(i) - o.times.get(i - 1); assertTrue("back at " + i + " by " + d, d > -80000); worst = Math.max(worst, d); }
        assertTrue("gap of " + worst / 1000 + " ms", worst < 120000);
    }
}
