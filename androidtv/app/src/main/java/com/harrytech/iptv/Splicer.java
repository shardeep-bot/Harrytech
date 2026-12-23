package com.harrytech.iptv;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * MPEG-TS in, MPEG-TS out: the Java copy of Splicer in webos/ht_iptv_tv/livebuf.js. The provider closes a live stream
 * every so often and, on the next connection, sends again footage that was already received. After rejoin(), a PES packet
 * whose time stamp is not later than the last one passed on for that stream is a repeat and is dropped.
 */
final class Splicer {
    interface Out { void write(byte[] data); }

    private static final int TS = 188;
    private static final long WRAP = 8589934592L;

    private static final class Pid {
        List<byte[]> pes;
        long last = -1;
        boolean rejoin;
    }

    private final Out out;
    private final Map<Integer, Pid> pids = new HashMap<>();
    private final Map<Integer, Integer> counters = new HashMap<>();
    private byte[] carry = new byte[0];
    private int pmtPid = -1;
    private int dropped;

    Splicer(Out out) { this.out = out; }

    int dropped() { return dropped; }

    private static int u(byte b) { return b & 0xff; }

    private static long stamp(byte[] p, int o) {
        return (u(p[o]) & 0x0e) * 536870912L + u(p[o + 1]) * 4194304L + (u(p[o + 2]) & 0xfe) * 16384L + u(p[o + 3]) * 128L + (u(p[o + 4]) >> 1);
    }

    private static double diff(long a, long b) {
        long d = (a - b) % WRAP;
        if (d > WRAP / 2) d -= WRAP;
        if (d < -WRAP / 2) d += WRAP;
        return d / 90000.0;
    }

    private static int payload(byte[] p) {
        int o = 4;
        if ((p[3] & 0x20) != 0) o += 1 + u(p[4]);
        return (p[3] & 0x10) != 0 && o < TS ? o : -1;
    }

    /* continuity counters run on across the join */
    private void send(List<byte[]> list) {
        byte[] d = new byte[list.size() * TS];
        for (int i = 0; i < list.size(); i++) {
            System.arraycopy(list.get(i), 0, d, i * TS, TS);
            int at = i * TS;
            int pid = ((d[at + 1] & 0x1f) << 8) | u(d[at + 2]);
            Integer c = counters.get(pid);
            if ((d[at + 3] & 0x10) != 0) { c = ((c == null ? 15 : c) + 1) & 15; counters.put(pid, c); }
            d[at + 3] = (byte) ((d[at + 3] & 0xf0) | (c == null ? 0 : c));
        }
        out.write(d);
    }

    private void finish(Pid s) {
        List<byte[]> list = s.pes;
        s.pes = null;
        if (list == null) return;
        byte[] p = list.get(0);
        int o = payload(p);
        long t = -1;
        if (o >= 0 && o + 14 <= TS && p[o] == 0 && p[o + 1] == 0 && p[o + 2] == 1 && (p[o + 7] & 0x80) != 0) {
            t = stamp(p, (p[o + 7] & 0x40) != 0 && o + 19 <= TS ? o + 14 : o + 9);   // the decode time if there is one: it only goes up
        }
        if (t >= 0 && s.last >= 0) {
            double d = diff(t, s.last);
            if (s.rejoin && d <= 0.0001 && d > -180) { dropped++; return; }          // seen before
        }
        if (s.rejoin && t < 0 && s.last >= 0) return;
        s.rejoin = false;
        if (t >= 0) s.last = t;
        send(list);
    }

    private void packet(byte[] p) {
        int pid = ((p[1] & 0x1f) << 8) | u(p[2]);
        boolean start = (p[1] & 0x40) != 0;
        int o = payload(p);
        List<byte[]> one = new ArrayList<>(1);
        one.add(p);
        if (pid == 0) {
            if (start && o >= 0) {
                int s = o + 1 + u(p[o]);
                if (s + 12 <= TS && p[s] == 0) {
                    int end = s + 3 + (((p[s + 1] & 15) << 8) | u(p[s + 2])) - 4;
                    for (int k = s + 8; k + 4 <= end && k + 4 <= TS; k += 4) {
                        if (((u(p[k]) << 8) | u(p[k + 1])) != 0) { pmtPid = ((p[k + 2] & 31) << 8) | u(p[k + 3]); break; }
                    }
                }
            }
            send(one);
            return;
        }
        if (pid == pmtPid) {
            if (start && o >= 0) {
                int s = o + 1 + u(p[o]);
                if (s + 12 <= TS && p[s] == 2) {
                    int end = s + 3 + (((p[s + 1] & 15) << 8) | u(p[s + 2])) - 4;
                    int k = s + 12 + (((p[s + 10] & 15) << 8) | u(p[s + 11]));
                    while (k + 5 <= end && k + 5 <= TS) {
                        int e = ((p[k + 1] & 31) << 8) | u(p[k + 2]);
                        if (!pids.containsKey(e)) pids.put(e, new Pid());
                        k += 5 + (((p[k + 3] & 15) << 8) | u(p[k + 4]));
                    }
                }
            }
            send(one);
            return;
        }
        Pid s = pids.get(pid);
        if (s == null) return;                                                        // other tables and padding
        if (start) { finish(s); s.pes = one; } else if (s.pes != null) s.pes.add(p);
    }

    void feed(byte[] chunk, int length) {
        byte[] b = new byte[carry.length + length];
        System.arraycopy(carry, 0, b, 0, carry.length);
        System.arraycopy(chunk, 0, b, carry.length, length);
        int i = 0, n = b.length;
        while (i + TS <= n) {
            if (b[i] != 0x47 || (i + TS < n && b[i + TS] != 0x47)) { i++; continue; }
            byte[] p = new byte[TS];
            System.arraycopy(b, i, p, 0, TS);
            packet(p);
            i += TS;
        }
        carry = new byte[n - i];
        System.arraycopy(b, i, carry, 0, n - i);
    }

    /* a new connection: throw away what was half received and compare what comes with what was passed on */
    void rejoin() {
        carry = new byte[0];
        for (Pid s : pids.values()) { s.pes = null; s.rejoin = true; }
    }
}
