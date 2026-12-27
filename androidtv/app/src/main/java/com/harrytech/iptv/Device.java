package com.harrytech.iptv;

import android.content.Context;
import android.media.AudioFormat;
import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.os.Build;

import androidx.media3.common.AudioAttributes;
import androidx.media3.common.Format;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.audio.AudioCapabilities;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** What the device can play, asked from the device (nothing is assumed per model), and the names people know the formats by. */
@UnstableApi
final class Device {
    private Device() { }

    /** Letters, digits and dots only: these names go into the page. */
    static String sound(Format f) {
        String t = f.sampleMimeType == null ? "" : f.sampleMimeType;
        switch (t) {
            case MimeTypes.AUDIO_E_AC3: case MimeTypes.AUDIO_E_AC3_JOC: return "E-AC-3";
            case MimeTypes.AUDIO_AC3: return "AC-3";
            case MimeTypes.AUDIO_AC4: return "AC-4";
            case MimeTypes.AUDIO_TRUEHD: return "TrueHD";
            case MimeTypes.AUDIO_AAC: return "AAC";
            case MimeTypes.AUDIO_MPEG: return "MP3";
            case MimeTypes.AUDIO_MPEG_L1: case MimeTypes.AUDIO_MPEG_L2: return "MP2";
            default: return t.contains("dts") ? "DTS" : t.replaceAll("^audio/", "").replaceAll("[^A-Za-z0-9.-]", "").toUpperCase(java.util.Locale.ROOT);
        }
    }

    static String picture(Format f) {
        String t = f.sampleMimeType == null ? "" : f.sampleMimeType;
        String big = f.height >= 2000 || f.width >= 3200 ? "4K " : "";
        switch (t) {
            case MimeTypes.VIDEO_H264: return big + "H.264";
            case MimeTypes.VIDEO_H265: return big + "H.265";
            case MimeTypes.VIDEO_DOLBY_VISION: return "Dolby Vision";
            case MimeTypes.VIDEO_MPEG2: return "MPEG-2";
            case MimeTypes.VIDEO_AV1: return big + "AV1";
            case MimeTypes.VIDEO_VP9: return big + "VP9";
            default: return big + t.replaceAll("^video/", "").replaceAll("[^A-Za-z0-9.-]", "").toUpperCase(java.util.Locale.ROOT);
        }
    }

    /** {"model":"…","pictures":[["H.264","4K 30"],["AV1",""]],"sounds":[["AAC","yes"],["Dolby Digital","hdmi"],["MP2","no"]]} */
    static String describe(Context context) {
        JSONObject all = new JSONObject();
        try {
            all.put("model", Build.MODEL == null ? "" : Build.MODEL);
            JSONArray pictures = new JSONArray(), sounds = new JSONArray();
            String[][] v = {{"H.264", MimeTypes.VIDEO_H264}, {"H.265 (HEVC)", MimeTypes.VIDEO_H265}, {"AV1", MimeTypes.VIDEO_AV1},
                    {"VP9", MimeTypes.VIDEO_VP9}, {"MPEG-2", MimeTypes.VIDEO_MPEG2}, {"Dolby Vision", MimeTypes.VIDEO_DOLBY_VISION}};
            for (String[] x : v) pictures.put(new JSONArray().put(x[0]).put(best(x[1])));
            AudioCapabilities hdmi = AudioCapabilities.getCapabilities(context, AudioAttributes.DEFAULT, null);
            Object[][] a = {{"AAC", MimeTypes.AUDIO_AAC, 0}, {"MP3", MimeTypes.AUDIO_MPEG, 0}, {"MP2", MimeTypes.AUDIO_MPEG_L2, 0},
                    {"Dolby Digital (AC-3)", MimeTypes.AUDIO_AC3, AudioFormat.ENCODING_AC3},
                    {"Dolby Digital Plus (E-AC-3)", MimeTypes.AUDIO_E_AC3, AudioFormat.ENCODING_E_AC3}, {"DTS", MimeTypes.AUDIO_DTS, AudioFormat.ENCODING_DTS}};
            for (Object[] x : a) sounds.put(new JSONArray().put(x[0]).put(MimeTypes.AUDIO_MPEG_L2.equals(x[1]) || decoder((String) x[1]) != null ? "yes" : (Integer) x[2] != 0 && hdmi.supportsEncoding((Integer) x[2]) ? "hdmi" : "no"));
            all.put("pictures", pictures).put("sounds", sounds);
        } catch (JSONException | RuntimeException e) { /* what is known so far */ }
        return all.toString();
    }

    private static MediaCodecInfo.CodecCapabilities decoder(String mime) {
        for (MediaCodecInfo c : new MediaCodecList(MediaCodecList.REGULAR_CODECS).getCodecInfos()) {
            if (c.isEncoder()) continue;
            for (String t : c.getSupportedTypes()) if (t.equalsIgnoreCase(mime)) return c.getCapabilitiesForType(t);
        }
        return null;
    }

    /* the largest picture and the most pictures a second, of all decoders for this format */
    private static String best(String mime) {
        int size = 0, rate = 0;
        for (MediaCodecInfo c : new MediaCodecList(MediaCodecList.REGULAR_CODECS).getCodecInfos()) {
            if (c.isEncoder()) continue;
            for (String t : c.getSupportedTypes()) {
                if (!t.equalsIgnoreCase(mime)) continue;
                MediaCodecInfo.VideoCapabilities v = c.getCapabilitiesForType(t).getVideoCapabilities();
                if (v == null) continue;
                int[][] sizes = {{3840, 2160}, {1920, 1080}, {1280, 720}, {720, 576}};
                for (int[] s : sizes) {
                    int w = s[0], h = s[1];
                    if (!v.isSizeSupported(w, h)) continue;
                    int r = v.areSizeAndRateSupported(w, h, 60) ? 60 : v.areSizeAndRateSupported(w, h, 50) ? 50 : v.areSizeAndRateSupported(w, h, 30) ? 30 : 25;
                    if (h > size || h == size && r > rate) { size = h; rate = r; }
                    break;
                }
            }
        }
        return size == 0 ? "" : (size == 2160 ? "4K" : size == 1080 ? "Full HD" : size == 720 ? "HD" : "SD") + " " + rate;
    }
}
