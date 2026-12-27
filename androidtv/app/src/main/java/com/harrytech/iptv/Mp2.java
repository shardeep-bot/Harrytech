package com.harrytech.iptv;

import java.nio.ByteBuffer;

/**
 * MPEG audio Layer II (MP2) to 16-bit sound, written for this app from the published standard (ISO/IEC 11172-3 and the
 * lower sampling rates of 13818-3). Many Android TV devices have no decoder for it, and many channels use it.
 * One frame is 1152 samples a channel. Damaged input never throws: the frame gives no sound and the next one goes on.
 */
final class Mp2 {
    static final int SAMPLES = 1152;

    private static final int[] RATES = {44100, 48000, 32000};
    private static final int[] KBITS = {0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384};
    private static final int[] KBITS_LOW = {0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160};

    /* quantiser steps a band can choose from, by the value of its allocation field; 0: nothing sent */
    private static final int[] A = {0, 3, 7, 15, 31, 63, 127, 255, 511, 1023, 2047, 4095, 8191, 16383, 32767, 65535};
    private static final int[] B = {0, 3, 5, 7, 9, 15, 31, 63, 127, 255, 511, 1023, 2047, 4095, 8191, 65535};
    private static final int[] C = {0, 3, 5, 7, 9, 15, 31, 65535};
    private static final int[] D = {0, 3, 5, 65535};
    private static final int[] E = {0, 3, 5, 9, 15, 31, 63, 127, 255, 511, 1023, 2047, 4095, 8191, 16383, 32767};
    private static final int[] F = {0, 3, 5, 9, 15, 31, 63, 127};
    private static final int[] G = {0, 3, 5, 7, 9, 15, 31, 63, 127, 255, 511, 1023, 2047, 4095, 8191, 16383};
    private static final int[] H = {0, 3, 5, 9};

    private static final float[] SCALE = new float[64];
    private static final float[][] COS = new float[64][32];
    private static final float[] WINDOW = new float[512];

    /* the standard's synthesis window, in 1/65536, with the sign of the cosine in it */
    private static final int[] WINDOW_65536 = {
            0, -1, -1, -1, -1, -1, -1, -2, -2, -2, -2, -3, -3, -4, -4, -5,
            0, -6, -7, -7, -8, -9, -10, -11, -13, -14, -16, -17, -19, -21, -24, -26,
            -29, -31, -35, -38, -41, -45, -49, -53, -58, -63, -68, -73, -79, -85, -91, -97,
            -104, -111, -117, -125, -132, -139, -147, -154, -161, -169, -176, -183, -190, -196, -202, -208,
            213, 218, 222, 225, 227, 228, 228, 227, 224, 221, 215, 208, 200, 189, 177, 163,
            0, 127, 106, 83, 57, 29, -2, -36, -72, -111, -153, -197, -244, -294, -347, -401,
            -459, -519, -581, -645, -711, -779, -848, -919, -991, -1064, -1137, -1210, -1283, -1356, -1428, -1498,
            -1567, -1634, -1698, -1759, -1817, -1870, -1919, -1962, -2001, -2032, -2057, -2075, -2085, -2087, -2080, -2063,
            2037, 2000, 1952, 1893, 1822, 1739, 1644, 1535, 1414, 1280, 1131, 970, 794, 605, 402, 185,
            0, -288, -545, -814, -1095, -1388, -1692, -2006, -2330, -2663, -3004, -3351, -3705, -4063, -4425, -4788,
            -5153, -5517, -5879, -6237, -6589, -6935, -7271, -7597, -7910, -8209, -8491, -8755, -8998, -9219, -9416, -9585,
            -9727, -9838, -9916, -9959, -9966, -9935, -9863, -9750, -9592, -9389, -9139, -8840, -8492, -8092, -7640, -7134,
            6574, 5959, 5288, 4561, 3776, 2935, 2037, 1082, 70, -998, -2122, -3300, -4533, -5818, -7154, -8540,
            0, -11455, -12980, -14548, -16155, -17799, -19478, -21189, -22929, -24694, -26482, -28289, -30112, -31947, -33791, -35640,
            -37489, -39336, -41176, -43006, -44821, -46617, -48390, -50137, -51853, -53534, -55178, -56778, -58333, -59838, -61289, -62684,
            -64019, -65290, -66494, -67629, -68692, -69679, -70590, -71420, -72169, -72835, -73415, -73908, -74313, -74630, -74856, -74992,
            75038, 74992, 74856, 74630, 74313, 73908, 73415, 72835, 72169, 71420, 70590, 69679, 68692, 67629, 66494, 65290,
            0, 62684, 61289, 59838, 58333, 56778, 55178, 53534, 51853, 50137, 48390, 46617, 44821, 43006, 41176, 39336,
            37489, 35640, 33791, 31947, 30112, 28289, 26482, 24694, 22929, 21189, 19478, 17799, 16155, 14548, 12980, 11455,
            9975, 8540, 7154, 5818, 4533, 3300, 2122, 998, -70, -1082, -2037, -2935, -3776, -4561, -5288, -5959,
            6574, 7134, 7640, 8092, 8492, 8840, 9139, 9389, 9592, 9750, 9863, 9935, 9966, 9959, 9916, 9838,
            0, 9585, 9416, 9219, 8998, 8755, 8491, 8209, 7910, 7597, 7271, 6935, 6589, 6237, 5879, 5517,
            5153, 4788, 4425, 4063, 3705, 3351, 3004, 2663, 2330, 2006, 1692, 1388, 1095, 814, 545, 288,
            45, -185, -402, -605, -794, -970, -1131, -1280, -1414, -1535, -1644, -1739, -1822, -1893, -1952, -2000,
            2037, 2063, 2080, 2087, 2085, 2075, 2057, 2032, 2001, 1962, 1919, 1870, 1817, 1759, 1698, 1634,
            0, 1498, 1428, 1356, 1283, 1210, 1137, 1064, 991, 919, 848, 779, 711, 645, 581, 519,
            459, 401, 347, 294, 244, 197, 153, 111, 72, 36, 2, -29, -57, -83, -106, -127,
            -146, -163, -177, -189, -200, -208, -215, -221, -224, -227, -228, -228, -227, -225, -222, -218,
            213, 208, 202, 196, 190, 183, 176, 169, 161, 154, 147, 139, 132, 125, 117, 111,
            0, 97, 91, 85, 79, 73, 68, 63, 58, 53, 49, 45, 41, 38, 35, 31,
            29, 26, 24, 21, 19, 17, 16, 14, 13, 11, 10, 9, 8, 7, 7, 6,
            5, 5, 4, 4, 3, 3, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1
    };

    static {
        for (int i = 0; i < 63; i++) SCALE[i] = (float) Math.pow(2, 1 - i / 3.0);
        for (int i = 0; i < 64; i++) for (int k = 0; k < 32; k++) COS[i][k] = (float) Math.cos((16 + i) * (2 * k + 1) * Math.PI / 64);
        for (int i = 0; i < 512; i++) WINDOW[i] = WINDOW_65536[i] / 65536f;
    }

    /** What a frame's header says; null when it is no Layer II frame. */
    static final class Header {
        int rate, channels, bytes, bound, bands, kbits;
        boolean low, crc;

        static Header read(byte[] b, int at, int end) {
            if (end - at < 4 || (b[at] & 0xFF) != 0xFF || (b[at + 1] & 0xF0) != 0xF0) return null;
            int b1 = b[at + 1] & 0xFF, b2 = b[at + 2] & 0xFF, b3 = b[at + 3] & 0xFF;
            if ((b1 >> 1 & 3) != 2) return null;                                         // Layer II only
            int bits = b2 >> 4, rate = b2 >> 2 & 3, mode = b3 >> 6;
            if (bits == 0 || bits == 15 || rate == 3) return null;
            Header h = new Header();
            h.low = (b1 >> 3 & 1) == 0;
            h.crc = (b1 & 1) == 0;
            h.rate = h.low ? RATES[rate] / 2 : RATES[rate];
            h.kbits = (h.low ? KBITS_LOW : KBITS)[bits];
            h.channels = mode == 3 ? 1 : 2;
            h.bytes = 144000 * h.kbits / h.rate + (b2 >> 1 & 1);
            int each = h.kbits / h.channels;
            if (h.low) h.bands = 30;
            else if (each <= 48) h.bands = h.rate == 32000 ? 12 : 8;
            else if (each <= 80 || h.rate == 48000) h.bands = 27;
            else h.bands = 30;
            h.bound = mode == 1 ? Math.min(h.bands, ((b3 >> 4 & 3) + 1) * 4) : h.bands;
            return h;
        }

        int[] steps(int band) {
            if (low) return band < 4 ? G : band < 11 ? F : H;
            if (bands <= 12) return band < 2 ? E : F;
            return band < 3 ? A : band < 11 ? B : band < 23 ? C : D;
        }
    }

    private final float[][][] past = new float[2][16][64];
    private final int[] at = new int[2];
    private final int[][] alloc = new int[2][32], select = new int[2][32];
    private final float[][][] scale = new float[2][3][32], sample = new float[2][3][32];
    private final float[][] raw = new float[3][32];                                       // the first channel's values before their loudness
    private byte[] in;
    private int bit, last;

    void reset() { for (float[][] c : past) for (float[] p : c) java.util.Arrays.fill(p, 0); }

    private int bits(int n) {
        int v = 0;
        for (; n > 0; n--, bit++) v = v << 1 | (bit < last ? in[bit >> 3] >> (7 - (bit & 7)) & 1 : 0);
        return v;
    }

    /** Decodes the frame at from into out (16-bit, `channels` interleaved); false when it is incomplete. */
    boolean decode(byte[] data, int from, int end, Header h, ByteBuffer out, int channels) {
        if (from + h.bytes > end) return false;
        in = data;
        last = (from + h.bytes) * 8;
        bit = (from + 4) * 8 + (h.crc ? 16 : 0);
        for (int b = 0; b < h.bands; b++) {
            int[] steps = h.steps(b);
            int n = steps.length == 16 ? 4 : steps.length == 8 ? 3 : 2;
            for (int c = 0; c < h.channels; c++) alloc[c][b] = b < h.bound || c == 0 ? steps[bits(n)] : alloc[0][b];
        }
        for (int b = 0; b < h.bands; b++) for (int c = 0; c < h.channels; c++) if (alloc[c][b] != 0) select[c][b] = bits(2);
        for (int b = 0; b < h.bands; b++) for (int c = 0; c < h.channels; c++) {
            if (alloc[c][b] == 0) continue;
            float x = SCALE[bits(6)], y = x, z = x;
            switch (select[c][b]) {
                case 0: y = SCALE[bits(6)]; z = SCALE[bits(6)]; break;
                case 1: z = SCALE[bits(6)]; break;
                case 3: y = z = SCALE[bits(6)]; break;
                default: break;
            }
            scale[c][0][b] = x; scale[c][1][b] = y; scale[c][2][b] = z;
        }
        for (int g = 0; g < 12; g++) {
            int part = g >> 2;
            for (int b = 0; b < h.bands; b++) for (int c = 0; c < h.channels; c++) {
                int steps = alloc[c][b];
                if (b >= h.bound && c == 1) {                                               // one set of values, each channel its own loudness
                    for (int s = 0; s < 3; s++) sample[1][s][b] = steps == 0 ? 0 : raw[s][b] * scale[1][part][b];
                    continue;
                }
                if (steps == 0) { sample[c][0][b] = sample[c][1][b] = sample[c][2][b] = 0; continue; }
                float f = scale[c][part][b], one = 1f / steps;
                float[][] to = c == 0 ? raw : sample[1];
                if (steps == 3 || steps == 5 || steps == 9) {                               // three values in one number
                    int v = bits(steps == 3 ? 5 : steps == 5 ? 7 : 10);
                    for (int s = 0; s < 3; s++, v /= steps) to[s][b] = (2 * (v % steps) - steps + 1) * one;
                } else {
                    int n = 32 - Integer.numberOfLeadingZeros(steps);
                    for (int s = 0; s < 3; s++) to[s][b] = (2 * bits(n) - steps + 1) * one;
                }
                for (int s = 0; s < 3; s++) sample[c][s][b] = to[s][b] * f;
            }
            for (int s = 0; s < 3; s++) {
                for (int c = 0; c < h.channels; c++) turn(c, sample[c][s], h.bands);
                for (int j = 0; j < 32; j++) {
                    float l = sum(0, j), r = h.channels == 2 ? sum(1, j) : l;
                    if (channels == 1) out.putShort(pcm((l + r) / 2));
                    else { out.putShort(pcm(l)); out.putShort(pcm(r)); }
                }
            }
        }
        return true;
    }

    /* 32 bands to the 64 values the window works on */
    private void turn(int c, float[] s, int bands) {
        at[c] = at[c] - 1 & 15;
        float[] v = past[c][at[c]];
        for (int i = 0; i < 64; i++) {
            float[] k = COS[i];
            float sum = 0;
            for (int b = 0; b < bands; b++) sum += s[b] * k[b];
            v[i] = sum;
        }
    }

    private float sum(int c, int j) {
        float x = 0;
        for (int p = 0; p < 16; p++) x += WINDOW[p * 32 + j] * past[c][at[c] + p & 15][(p & 1) * 32 + j];
        return x;
    }

    private static short pcm(float x) { return (short) Math.max(-32768, Math.min(32767, Math.round(x * 32768f))); }
}
