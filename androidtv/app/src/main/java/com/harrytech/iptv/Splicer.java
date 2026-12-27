package com.harrytech.iptv;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * MPEG-TS in, MPEG-TS out: the Java copy of Splicer in webos/ht_iptv_tv/livebuf.js. The provider closes a live stream
 * every so often and, on the next connection, sends again footage that was already received. After rejoin(), a PES packet
 * whose time stamp is not later than the last one passed on for that stream is a repeat and is dropped.
 *
 * Only here, for Android's player: some channels number their sound seconds or minutes away from the picture it arrives
 * with. That player starts only once both are some seconds ahead, so on such a channel it waited for ever. Sound more than
 * FAR seconds from its picture is numbered to match; all other sound is passed on as it came.
 *
 * And some channels go through spells in which the numbers jump ahead several times a second, in picture and sound alike,
 * though nothing is missing between them (the sound runs on over the jump). Played by the numbers that is a burst and a
 * pause, over and over; such jumps are taken out. Jumps in the picture alone are left as they are.
 *
 * And when the provider restarts a channel, its numbers start again (from 0, usually), also in the middle of a connection.
 * What follows is numbered on from the last picture passed on, so the player never sees it. Each stretch of numbers is an
 * "age" here; sound belongs to the newest one as soon as it fits the picture it arrives with.
 */
final class Splicer {
    interface Out { void write(byte[] data); }

    private static final int TS = 188;
    private static final long WRAP = 8589934592L;

    private static final class Pid {
        List<byte[]> pes;
        long last = -1;
        boolean rejoin;
        boolean sound, video;
        double lead = Double.NaN;                                                     // the picture's time minus this sound's, as they arrived
        long shift;                                                                   // added to this sound's time stamps (1/90000 s)
        final List<List<byte[]>> held = new ArrayList<>();                            // sound waiting for a verdict
        final List<Double> leads = new ArrayList<>();
        int age;                                                                      // which stretch of numbers this stream is in
        long raw = -1, seen = -1;                                                     // the last number it passed on, and the last it received
        long with = -1;                                                               // the picture's number when its packet began
        long heard = -1;                                                              // the last number it came with
        int first;                                                                    // it was the first to start new numbers, while there were this many ages
        boolean exact;                                                                // 'end' is known
        boolean late, mended;                                                         // 'mended': its numbers were changed at some point, so it is kept in line
        long oldShift;                                                                // the shift that went with 'age'
        long rawEnd = -1, end = -1;                                                   // where the last piece of this sound ended: as numbered by the provider, and as passed on
    }

    private static final double FAR = 5, USUAL = 0.2;                                // seconds; the usual lead of the picture in a sound stream
    private static final int SURE = 8, HOLD = 500;                                    // this many in a row, over SETTLE seconds, settle it; never hold more
    private static final double SETTLE = 1.2, LONG = 8;                               // seconds of sound
    private static final double JUMP = 0.1, LONGEST = 1, LATELY = 3;                   // seconds: what counts as a jump, and how long one is remembered
    private static final int OFTEN = 3;                                               // jumps in that time, in both, before any is taken out
    private final ArrayDeque<Long> pictureJumps = new ArrayDeque<>(), soundJumps = new ArrayDeque<>();
    private final ArrayDeque<long[]> cuts = new ArrayDeque<>();                       // { the picture's time after a jump, all that was taken out up to there }
    private long removed, before, lastPicture = -1;                                   // 1/90000 s; 'before': taken out before the oldest cut kept
    private static final double BACK = 1, AHEAD = 10, REPEAT = 60;                     // seconds: a step beyond these is a new age; a new connection repeats less than REPEAT
    private final ArrayList<Long> bases = new ArrayList<>(Collections.singletonList(0L));    // per age: what is added to its numbers
    private int behind;                                                               // connections in a row that never reached what was passed on already
    private long pictureOut = -1;                                                     // the last picture's time, as passed on
    private boolean spells;                                                           // this channel does it: the next spell is mended from its second jump
    private double step;                                                              // one picture's time
    private long picture = -1;                                                        // the newest picture's time on this connection
    private boolean hasVideo;
    private long shown = -1;                                                          // the number of the last picture passed on

    private final Out out;
    private final Map<Integer, Pid> pids = new HashMap<>();
    private final Map<Integer, Integer> counters = new HashMap<>();
    private byte[] carry = new byte[0];
    private int pmtPid = -1;
    private int dropped;

    Splicer(Out out) { this.out = out; }

    int dropped() { return dropped; }

    /* for the log: numbers only */
    String state() {
        long out = removed;
        StringBuilder b = new StringBuilder("ages " + bases.size() + ", repeats " + dropped + ", taken out " + out / 90 + " ms");
        for (Map.Entry<Integer, Pid> e : pids.entrySet()) {
            Pid s = e.getValue();
            if (s.video || s.sound) b.append(s.video ? ", picture at " : ", sound at ").append(s.seen < 0 ? "-" : String.valueOf(s.seen / 90)).append(s.shift != 0 ? " moved " + s.shift / 90 : "");
        }
        return b.toString();
    }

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

    /* the time stamp in a packet that starts a PES (the decode time if there is one), or -1 */
    private static long timeOf(byte[] p) {
        int o = payload(p);
        if (o < 0 || o + 14 > TS || p[o] != 0 || p[o + 1] != 0 || p[o + 2] != 1 || (p[o + 7] & 0x80) == 0) return -1;
        return stamp(p, (p[o + 7] & 0x40) != 0 && o + 19 <= TS ? o + 14 : o + 9);
    }

    private static void restamp(byte[] p, int o, long shift) {
        long t = ((stamp(p, o) + shift) % WRAP + WRAP) % WRAP;
        p[o] = (byte) ((p[o] & 0xf1) | (int) ((t >> 29) & 0x0e));
        p[o + 1] = (byte) (t >> 22);
        p[o + 2] = (byte) (((t >> 14) & 0xfe) | 1);
        p[o + 3] = (byte) (t >> 7);
        p[o + 4] = (byte) (((t << 1) & 0xfe) | 1);
    }

    private static void move(byte[] p, long by) {
        int o = payload(p);
        restamp(p, o + 9, by);
        if ((p[o + 7] & 0x40) != 0 && o + 19 <= TS) restamp(p, o + 14, by);
    }

    private static final int[] RATES = { 96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350 };

    /* how long the AAC sound in these packets lasts (1/90000 s), 0 when it is something else or cannot be read */
    private static long lasts(List<byte[]> list) {
        int size = 0, at = 0;
        for (byte[] p : list) { int o = payload(p); if (o >= 0) size += TS - o; }
        byte[] b = new byte[size];
        for (byte[] p : list) { int o = payload(p); if (o >= 0) { System.arraycopy(p, o, b, at, TS - o); at += TS - o; } }
        if (size < 16) return 0;
        long t = 0;
        for (int k = 9 + u(b[8]); k + 7 <= size && u(b[k]) == 0xff && (b[k + 1] & 0xf6) == 0xf0; ) {
            int rate = (b[k + 2] >> 2) & 15, len = ((b[k + 3] & 3) << 11) | (u(b[k + 4]) << 3) | (u(b[k + 5]) >> 5);
            if (rate >= RATES.length || len < 7 || k + len > size) return 0;
            t += 1024L * 90000 / RATES[rate];
            k += len;
        }
        return t;
    }

    private static void note(ArrayDeque<Long> jumps, long t) { jumps.addLast(t); }

    private boolean often(ArrayDeque<Long> jumps, long now) {
        while (!jumps.isEmpty() && Math.abs(diff(now, jumps.peekFirst())) > LATELY) jumps.removeFirst();
        return jumps.size() >= (spells ? 1 : OFTEN);
    }

    private static boolean newAge(double d) { return d < -BACK || d > AHEAD; }

    private void sendPicture(Pid s, List<byte[]> list, long t) {
        if (t >= 0) {
            if (s.raw >= 0 && (diff(t, s.raw) <= 0 || diff(t, s.raw) > (step > 0 ? LONGEST : AHEAD))) {      // decode times only go up; a hole of over a second is closed
                int now = bases.size() - 1;
                bases.set(now, bases.get(now) - removed);                             // for what is still to come of the old age
                bases.add(0L);
                bases.set(now + 1, pictureOut + Math.round((step > 0 ? step : 0.04) * 90000) - t);
                s.age = now + 1;
                removed = before = 0;
                cuts.clear(); pictureJumps.clear(); soundJumps.clear();
                lastPicture = -1;
            }
            s.raw = shown = t;
            if (lastPicture >= 0) {
                double d = diff(t, lastPicture);
                if (d > 0.005 && d <= JUMP) step = d;
                else if (d > JUMP && d <= LONGEST && step > 0 && d > 4 * step) {
                    note(pictureJumps, t);
                    if (often(pictureJumps, t) & often(soundJumps, t)) {
                        spells = true;
                        removed += Math.round((d - step) * 90000);
                        cuts.addLast(new long[] { t, removed });
                        if (cuts.size() > 200) before = cuts.removeFirst()[1];
                    }
                }
            }
            lastPicture = t;
            long by = bases.get(s.age) - removed;
            pictureOut = ((t + by) % WRAP + WRAP) % WRAP;
            if (by != 0) move(list.get(0), by);
        }
        send(list);
    }

    /* where sound numbered t (its shift added) goes when it belongs to this age */
    private long placeIn(int age, long t) {
        long out = 0;
        if (age == bases.size() - 1) { out = before; for (long[] c : cuts) { if (diff(t, c[0]) < 0) break; out = c[1]; } }
        return ((t + bases.get(age) - out) % WRAP + WRAP) % WRAP;                     // never negative: that means 'none' elsewhere
    }

    /* 'sure': it fits the picture it came with, so it is of the newest age; otherwise of whichever carries the sound on best */
    private void sendSound(Pid s, List<byte[]> list, boolean sure) {
        byte[] p = list.get(0);
        final long own = timeOf(p);
        if (own < 0) { send(list); return; }
        final int now = bases.size() - 1;
        if (!hasVideo && s.raw >= 0 && s.end >= 0 && newAge(diff(own, s.raw))) s.shift = s.oldShift = s.end - own;      // radio: just number it on
        s.raw = own;
        long t = own + s.shift, to = placeIn(now, t);
        if (s.age != now || s.shift != s.oldShift) {
            long t0 = own + s.oldShift, old = placeIn(s.age, t0);
            if (!sure && s.end >= 0 && Math.abs(diff(old, s.end)) < Math.abs(diff(to, s.end))) { t = t0; to = old; }
            else { s.age = now; s.oldShift = s.shift; s.rawEnd = -1; }
        }
        if (!sure && s.end >= 0 && Math.abs(diff(to, s.end)) > 1) { dropped++; return; }        // a stray from between two ages
        if (hasVideo && s.end >= 0 && pictureOut >= 0 && Math.abs(diff(pictureOut, to)) > FAR + LONGEST) { dropped++; return; }      // nowhere near the picture
        // never a step back: what would sound on top of what was passed on already is left out until the sound has caught up with its picture
        s.mended |= removed != 0 || now > 0 || s.shift != 0;
        double over = s.end < 0 ? 0 : diff(s.end, to);
        if (over > (s.late ? 0.03 : 0.25)) { s.late = s.mended = true; s.rawEnd = -1; dropped++; return; }
        s.late = false;
        long len = lasts(list);
        double d = s.rawEnd < 0 || len == 0 ? 0 : diff(t, s.rawEnd);
        if (d > JUMP && d <= LONGEST) note(soundJumps, t);
        if (s.mended && s.exact && len > 0 && Math.abs(diff(to, s.end)) < 0.25) to = s.end;      // the sound runs on: no small steps in it
        else if (over > 0.001) to = s.end;                                            // a small overlap: straight after it
        if (to != own) move(p, to - own);
        s.rawEnd = len == 0 ? -1 : t + len;
        s.exact = len > 0;                                                            // else its length is not known: the end is where it began
        s.end = to + len;
        send(list);
    }

    private void release(Pid s) {
        for (List<byte[]> l : s.held) sendSound(s, l, false);
        s.held.clear();
        s.leads.clear();
    }

    /* how much sound is kept back, by its own numbers; a start of new numbers in between counts from there */
    private static double heldFor(Pid s) {
        double sum = 0;
        long last = -1;
        for (List<byte[]> l : s.held) {
            long t = timeOf(l.get(0));
            if (t < 0) continue;
            double d = last < 0 ? 0 : diff(t, last);
            if (d > 0 && d < LONGEST) sum += d;
            last = t;
        }
        return sum;
    }

    /* sound that fits its picture goes straight on; sound that does not is kept back until SURE pieces in a row say so */
    private void sound(Pid s, List<byte[]> list) {
        double off = s.lead - s.shift / 90000.0;
        // the picture it came with has not been passed on yet, or its numbers have started again since: wait for the next piece
        if (hasVideo && s.with >= 0 && shown >= 0 && diff(s.with, shown) < -3 && !pictureIsNew()) { dropped++; return; }      // it came with a repeated picture
        boolean waits = hasVideo && s.with >= 0 && shown >= 0 && (diff(s.with, shown) > 0.5 || diff(s.with, shown) < -3);
        // its own numbers jumped first: the picture's will follow in a moment
        long t = timeOf(list.get(0));
        if (hasVideo && t >= 0 && s.heard >= 0 && Math.abs(diff(t, s.heard)) > 0.5 && s.age == bases.size() - 1) s.first = bases.size();
        if (t >= 0) s.heard = t;
        if (s.first == bases.size() && heldFor(s) < SETTLE) waits = true; else s.first = 0;
        if (!waits && (!hasVideo || (!Double.isNaN(off) && Math.abs(off) <= FAR))) { release(s); sendSound(s, list, true); return; }
        s.held.add(list);
        double held = heldFor(s);
        if (waits) { if (s.held.size() >= HOLD || held > LONG) release(s); return; }
        if (!Double.isNaN(off)) s.leads.add(s.lead);
        if (s.leads.size() >= SURE && held >= SETTLE) {
            List<Double> l = new ArrayList<>(s.leads);
            Collections.sort(l);
            double lead = l.get(l.size() / 2);
            s.shift = Math.abs(lead) <= FAR ? 0 : Math.round((lead - USUAL) * 90000);
            release(s);
        } else if (s.held.size() >= HOLD || held > LONG) release(s);
    }

    /* the picture of this connection is past what was shown: sound that comes with it is new too, whatever its number */
    private boolean pictureIsNew() {
        for (Pid s : pids.values()) if (s.video && !s.rejoin) return true;
        return false;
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
        if (t >= 0) s.seen = t;
        if (t >= 0 && s.last >= 0) {
            double d = diff(t, s.last);
            if (s.rejoin && d <= 0.0001 && d > -REPEAT && behind < 2 && !(s.sound && d < -3 && pictureIsNew())) { dropped++; return; }      // seen before
        }
        if (s.rejoin && t < 0 && s.last >= 0) return;
        s.rejoin = false;
        if (t >= 0) s.last = t;
        if (s.sound) sound(s, list); else if (s.video) sendPicture(s, list, t); else send(list);
    }

    /* a stream's kind in the table; DVB lists Dolby sound as private data (6) with a descriptor that names it */
    private static int kind(byte[] p, int k) {
        if (p[k] != 0x06) return u(p[k]);
        int end = k + 5 + (((p[k + 3] & 15) << 8) | u(p[k + 4]));
        for (int i = k + 5; i + 2 <= end && i + 2 <= TS; i += 2 + u(p[i + 1])) if (u(p[i]) == 0x6a || u(p[i]) == 0x7a) return 0x81;
        return 0x06;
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
                        if (!pids.containsKey(e)) {
                            Pid n = new Pid();
                            int type = kind(p, k);
                            n.video = type == 0x01 || type == 0x02 || type == 0x1b || type == 0x24;
                            n.sound = type == 0x03 || type == 0x04 || type == 0x0f || type == 0x11 || type == 0x81 || type == 0x87;
                            hasVideo |= n.video;
                            pids.put(e, n);
                        }
                        k += 5 + (((p[k + 3] & 15) << 8) | u(p[k + 4]));
                    }
                }
            }
            send(one);
            return;
        }
        Pid s = pids.get(pid);
        if (s == null) return;                                                        // other tables and padding
        if (start) {
            finish(s);
            s.pes = one;
            long t = timeOf(p);
            if (s.video && t >= 0) picture = t;
            if (s.sound) s.with = picture;
            if (s.sound) s.lead = t >= 0 && picture >= 0 ? diff(picture, t) : Double.NaN;
        } else if (s.pes != null) s.pes.add(p);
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
        picture = -1;
        // a channel that was restarted counts from 0 again and may look like a repeat: two connections in a row that ended well short of what was shown
        boolean isBehind = false;
        for (Pid s : pids.values()) if (s.video && s.rejoin && s.seen >= 0 && s.last >= 0 && diff(s.seen, s.last) < -3) isBehind = true;
        behind = isBehind ? behind + 1 : 0;
        for (Pid s : pids.values()) s.seen = -1;
        for (Pid s : pids.values()) { s.pes = null; s.rejoin = true; }
    }
}
