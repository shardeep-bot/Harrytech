package com.harrytech.iptv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Arrays;
import java.util.Random;

/** Our MP2 decoder. joint.mp2 was put together by hand (joint stereo, every kind of step); joint.pcm is another decoder's answer. */
public class Mp2Test {
    @Test public void sameAsAnotherDecoder() throws Exception {
        byte[] d = Streams.load("joint.mp2");
        ByteBuffer want = ByteBuffer.wrap(Streams.load("joint.pcm")).order(ByteOrder.LITTLE_ENDIAN), got = ByteBuffer.allocate(want.capacity()).order(ByteOrder.LITTLE_ENDIAN);
        Mp2 m = new Mp2();
        int frames = 0;
        for (int at = 0; at < d.length; frames++) {
            Mp2.Header h = Mp2.Header.read(d, at, d.length);
            assertEquals(48000, h.rate);
            assertTrue(m.decode(d, at, d.length, h, got, 2));
            at += h.bytes;
        }
        assertEquals(6, frames);
        for (int i = 0; i < want.capacity(); i += 2) assertTrue("sample " + i / 2, Math.abs(want.getShort(i) - got.getShort(i)) <= 1);
    }

    @Test public void damagedFramesDoNoHarm() throws Exception {
        byte[] d = Streams.load("joint.mp2");
        Random r = new Random(5);
        Mp2 m = new Mp2();
        for (int i = 0; i < 5000; i++) {
            byte[] e = Arrays.copyOf(d, r.nextInt(1200));
            for (int k = r.nextInt(60); k > 0 && e.length > 0; k--) e[r.nextInt(e.length)] = (byte) r.nextInt(256);
            Mp2.Header h = Mp2.Header.read(e, 0, e.length);
            if (h != null) m.decode(e, 0, e.length, h, ByteBuffer.allocate(Mp2.SAMPLES * 4), 1 + r.nextInt(2));
        }
        assertNull(Mp2.Header.read(new byte[]{(byte) 0xFF, (byte) 0xFB, (byte) 0x90, 0}, 0, 4));                    // an MP3 frame is not ours
    }
}
