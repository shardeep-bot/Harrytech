package com.harrytech.iptv;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Before;
import org.junit.Test;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;

/** The joined stream: whatever the provider sends, picture and sound must run on together. */
public class SplicerTest {
    private byte[] good;

    @Before
    public void load() throws Exception { good = Streams.load("sound48000.ts"); }

    private static byte[] through(byte[]... connections) {
        final ByteArrayOutputStream o = new ByteArrayOutputStream();
        Splicer s = new Splicer(d -> o.write(d, 0, d.length));
        for (byte[] c : connections) {
            for (int k = 0; k < c.length; k += 65536) { int n = Math.min(65536, c.length - k); byte[] x = new byte[n]; System.arraycopy(c, k, x, 0, n); s.feed(x, n); }
            s.rejoin();
        }
        return o.toByteArray();
    }

    private static final class Result { List<Double> picture = new ArrayList<>(), sound = new ArrayList<>(), lead = new ArrayList<>(); }

    private static double wrap(double d) { double w = Streams.WRAP / 90000.0; d %= w; return d > w / 2 ? d - w : d < -w / 2 ? d + w : d; }

    private static Result read(byte[] b) {
        Result r = new Result();
        for (int i = 0; i + 188 <= b.length; i += 188) {
            int s = Streams.pes(b, i);
            if (s < 0) continue;
            double t = Streams.read(b, (b[s + 7] & 0x40) != 0 ? s + 14 : s + 9) / 90000.0;
            if (Streams.isSound(b, s)) { r.sound.add(t); if (!r.picture.isEmpty()) r.lead.add(wrap(r.picture.get(r.picture.size() - 1) - t)); } else r.picture.add(t);
        }
        return r;
    }

    /** runs on: no step back, none forward beyond 'gap' (sound may miss a moment at a break); at the end in step */
    private static void runsOn(String what, byte[] out, double gap) {
        Result r = read(out);
        double worstP = 0, worstS = 0;
        for (int i = 1; i < r.picture.size(); i++) { double d = wrap(r.picture.get(i) - r.picture.get(i - 1)); assertTrue(what + ": picture steps back " + d, d > 0); worstP = Math.max(worstP, d); }
        for (int i = 1; i < r.sound.size(); i++) { double d = wrap(r.sound.get(i) - r.sound.get(i - 1)); assertTrue(what + ": sound steps back " + d + " at " + i, d > 0); worstS = Math.max(worstS, d); }
        double end = r.lead.get(r.lead.size() - 1);
        System.out.println(what + ": pictures " + r.picture.size() + ", sound " + r.sound.size() + ", largest step " + worstP + " / " + worstS + ", lead at the end " + end);
        assertTrue(what + ": picture gap " + worstP, worstP < 1.01);
        assertTrue(what + ": sound gap " + worstS, worstS <= gap);
        assertTrue(what + ": out of step by " + end, Math.abs(end) < 1);
    }

    private byte[] at(double base) { return Streams.stamp(good, (t, s) -> base); }

    @Test public void healthyStreamIsNotTouched() {
        Result in = read(good), out = read(through(good));
        assertEquals(in.picture.subList(0, out.picture.size()), out.picture);
        assertEquals(in.sound.subList(0, out.sound.size()), out.sound);
        assertTrue(in.picture.size() - out.picture.size() <= 1);
    }

    @Test public void repeatsAfterAReconnectAreLeftOut() {
        byte[] whole = through(good), joined = through(Streams.part(good, 0, .4), Streams.part(good, .2, .7), Streams.part(good, .2, .7), Streams.part(good, .5, 1));
        assertArrayEquals(read(whole).picture.toArray(), read(joined).picture.toArray());
        assertArrayEquals(read(whole).sound.toArray(), read(joined).sound.toArray());
    }

    @Test public void soundNumberedFarAway() {
        for (double off : new double[] { -77, -18, 40, 87, -3000 }) runsOn("sound off by " + off, through(Streams.stamp(good, (t, s) -> s ? off : 0)), .6);
    }

    @Test public void soundThatDriftsAwayHalfway() { runsOn("off halfway", through(Streams.stamp(good, (t, s) -> s && t > 11 ? -77 : 0)), .6); }

    @Test public void falseJumps() {
        byte[] out = through(Streams.stamp(good, Streams.jumps(4, 20, 0)));
        runsOn("false jumps", out, .6);
        Result r = read(out);
        int jumps = 0;
        for (int i = 1; i < r.picture.size(); i++) if (r.picture.get(i) - r.picture.get(i - 1) > .1) jumps++;
        assertTrue("jumps left: " + jumps, jumps <= 6);
    }

    @Test public void aSecondSpellIsMendedSooner() {
        byte[] in = Streams.stamp(good, (t, s) -> Streams.jumps(3, 7, 0).shift(t, s) + Streams.jumps(12, 20, 0).shift(t, s));
        int late = 0;
        List<Double> l = read(through(in)).picture;
        double from = l.get(0);
        for (int i = 1; i < l.size(); i++) if (l.get(i) - l.get(i - 1) > .1 && l.get(i) - from > 9) late++;
        System.out.println("jumps left in the second spell: " + late);
        assertTrue("jumps left in the second spell: " + late, late <= 2);
    }

    @Test public void jumpsInThePictureAloneStay() {
        byte[] in = Streams.stamp(good, (t, s) -> s ? 0 : Streams.jumps(4, 9, 0).shift(t, false));
        double a = 0, b = 0;
        for (double x : steps(read(in).picture)) if (x > .1) a++;
        for (double x : steps(read(through(in)).picture)) if (x > .1) b++;
        assertTrue(a > 20);
        assertEquals(a, b, 1);
    }

    private static List<Double> steps(List<Double> l) {
        List<Double> d = new ArrayList<>();
        for (int i = 1; i < l.size(); i++) d.add(wrap(l.get(i) - l.get(i - 1)));
        return d;
    }

    @Test public void restartInsideAConnection() {
        runsOn("restart from 5000 to 0", through(Streams.join(at(4900), at(-100))), .6);
        runsOn("restart shortly after a start", through(Streams.join(at(-90), at(-100), at(-100))), .6);
        runsOn("restart far ahead", through(Streams.join(at(0), at(70000))), .6);
        runsOn("past the end of the counter", through(at(Streams.WRAP / 90000.0 - 110)), .6);
    }

    @Test public void restartAtAReconnect() {
        runsOn("reconnect to a restarted channel", through(at(4900), at(-100)), .6);
        runsOn("reconnect to one restarted just before", through(at(-60), at(-100), at(-100), at(-100)), 3.1);
    }

    @Test public void soundOnlyAndPictureOnly() {
        assertTrue(read(through(Streams.without(good, 256))).sound.size() > 50);
        assertTrue(read(through(Streams.without(good, 257))).picture.size() > 500);
    }

    @Test public void rubbishBetweenPackets() {
        Random z = new Random(5);
        byte[] junk = new byte[1000];
        z.nextBytes(junk);
        runsOn("rubbish", through(Streams.join(Streams.part(good, 0, .3), junk, Streams.part(good, .3, .6), junk, Streams.part(good, .6, 1))), 1);
    }

    /** 5000 random mixes of everything above */
    @Test public void randomMixes() {
        Random z = new Random(2026);
        byte[][] all = { at(-100), at(-80), at(4900), Streams.stamp(good, (t, s) -> s ? -77 : 0), Streams.stamp(good, Streams.jumps(2, 22, 0)), Streams.stamp(good, (t, s) -> s ? 40 : 0), at(Streams.WRAP / 90000.0 - 110) };
        int gaps = 0;
        for (int n = 0; n < 5000; n++) {
            byte[][] con = new byte[1 + z.nextInt(3)][];
            StringBuilder log = new StringBuilder("mix " + n + ":");
            for (int c = 0; c < con.length; c++) {
                con[c] = new byte[0];
                for (int k = 1 + z.nextInt(3); k > 0; k--) { int w = z.nextInt(all.length); double a = z.nextDouble() / 3, b = .5 + z.nextDouble() / 2; con[c] = Streams.join(con[c], Streams.part(all[w], a, b)); log.append(" " + c + "/" + w); }
            }
            Result r = read(through(con));
            for (int i = 1; i < r.picture.size(); i++) assertTrue(log + " picture back", wrap(r.picture.get(i) - r.picture.get(i - 1)) > 0);
            double worst = 0;
            for (int i = 1; i < r.sound.size(); i++) { double d = wrap(r.sound.get(i) - r.sound.get(i - 1)); assertTrue(log + " sound back " + d, d > 0); worst = Math.max(worst, d); }
            if (worst > 1) gaps++;
            assertTrue(log + " ends out of step " + r.lead.get(r.lead.size() - 1), Math.abs(r.lead.get(r.lead.size() - 1)) < 2.5);
        }
        System.out.println("random mixes with a sound gap over a second: " + gaps + " of 5000");
        assertTrue("too many gaps: " + gaps, gaps < 50);
    }
}
