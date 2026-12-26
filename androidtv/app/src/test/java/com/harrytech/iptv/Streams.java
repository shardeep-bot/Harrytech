package com.harrytech.iptv;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.Arrays;

/** Test streams, and the faults seen at real providers put into them. All times in seconds. */
final class Streams {
    static final long WRAP = 8589934592L;

    interface Clock { double shift(double content, boolean sound); }

    static byte[] load(String name) throws Exception {
        try (InputStream in = Streams.class.getClassLoader().getResourceAsStream(name)) {
            ByteArrayOutputStream o = new ByteArrayOutputStream();
            byte[] b = new byte[65536];
            for (int n; (n = in.read(b)) > 0; ) o.write(b, 0, n);
            return o.toByteArray();
        }
    }

    static int payload(byte[] b, int i) { return (b[i + 3] & 0x10) == 0 ? -1 : 4 + ((b[i + 3] & 0x20) != 0 ? 1 + (b[i + 4] & 0xff) : 0); }

    static long read(byte[] p, int o) {
        return (p[o] & 0x0eL) << 29 | (p[o + 1] & 0xffL) << 22 | (p[o + 2] & 0xfeL) << 14 | (p[o + 3] & 0xffL) << 7 | (p[o + 4] & 0xffL) >> 1;
    }

    static void write(byte[] p, int o, long t) {
        p[o] = (byte) (p[o] & 0xf1 | (int) (t >> 29 & 14));
        p[o + 1] = (byte) (t >> 22);
        p[o + 2] = (byte) (t >> 14 & 0xfe | 1);
        p[o + 3] = (byte) (t >> 7);
        p[o + 4] = (byte) (t << 1 & 0xfe | 1);
    }

    /** where a PES with a time begins in this packet, or -1 */
    static int pes(byte[] b, int i) {
        int o = payload(b, i);
        if ((b[i + 1] & 0x40) == 0 || o < 0 || o + 14 > 188) return -1;
        return b[i + o] == 0 && b[i + o + 1] == 0 && b[i + o + 2] == 1 && (b[i + o + 7] & 0x80) != 0 ? i + o : -1;
    }

    static boolean isSound(byte[] b, int pes) { return (b[pes + 3] & 0xe0) == 0xc0; }

    /** every time stamp moved by what the clock says for its place in the stream (the first stamp is 0) */
    static byte[] stamp(byte[] src, Clock clock) {
        byte[] b = src.clone();
        double first = -1;
        for (int i = 0; i + 188 <= b.length; i += 188) {
            int s = pes(b, i);
            if (s < 0) continue;
            boolean both = (b[s + 7] & 0x40) != 0;
            double at = read(b, both ? s + 14 : s + 9) / 90000.0;
            if (first < 0) first = at;
            long add = Math.round(clock.shift(at - first, isSound(b, s)) * 90000);
            write(b, s + 9, ((read(b, s + 9) + add) % WRAP + WRAP) % WRAP);
            if (both) write(b, s + 14, ((read(b, s + 14) + add) % WRAP + WRAP) % WRAP);
        }
        return b;
    }

    static byte[] part(byte[] b, double from, double to) {
        int n = b.length / 188;
        return Arrays.copyOfRange(b, (int) (n * from) * 188, (int) (n * to) * 188);
    }

    static byte[] join(byte[]... all) {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        for (byte[] b : all) o.write(b, 0, b.length);
        return o.toByteArray();
    }

    /** false jumps: every 0.17 s of content is numbered as 0.34 s between these moments */
    static Clock jumps(final double from, final double to, final double base) {
        return (t, sound) -> base + Math.floor(Math.max(0, Math.min(t, to) - from) / 0.1707) * 0.1707;
    }

    /** without one of the two streams (its packets become padding) */
    static byte[] without(byte[] src, int pid) {
        byte[] b = src.clone();
        for (int i = 0; i + 188 <= b.length; i += 188) if (((b[i + 1] & 31) << 8 | b[i + 2] & 0xff) == pid) { b[i + 1] = 0x1f; b[i + 2] = (byte) 0xff; b[i + 3] = 0x10; }
        return b;
    }

    private Streams() { }
}
