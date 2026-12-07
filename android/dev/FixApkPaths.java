import java.io.ByteArrayOutputStream;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.zip.CRC32;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

/**
 * aapt2 on Windows stores asset paths with backslashes ("assets/public\tv.html"), which Android can't open.
 * Rewrites every entry name with forward slashes, keeping stored (uncompressed) entries stored.
 * Usage: java FixApkPaths in.apk out.apk
 */
public class FixApkPaths {
    public static void main(String[] args) throws Exception {
        int fixed = 0;
        try (ZipInputStream in = new ZipInputStream(new FileInputStream(args[0]));
             ZipOutputStream out = new ZipOutputStream(new FileOutputStream(args[1]))) {
            ZipEntry e;
            while ((e = in.getNextEntry()) != null) {
                byte[] data = readAll(in);
                String name = e.getName().replace('\\', '/');
                if (!name.equals(e.getName())) fixed++;
                ZipEntry n = new ZipEntry(name);
                n.setTime(e.getTime());
                if (e.getMethod() == ZipEntry.STORED) {
                    CRC32 crc = new CRC32();
                    crc.update(data);
                    n.setMethod(ZipEntry.STORED);
                    n.setSize(data.length);
                    n.setCompressedSize(data.length);
                    n.setCrc(crc.getValue());
                } else {
                    n.setMethod(ZipEntry.DEFLATED);
                }
                out.putNextEntry(n);
                out.write(data);
                out.closeEntry();
            }
        }
        System.out.println("fixed " + fixed + " entry paths");
    }

    private static byte[] readAll(InputStream in) throws Exception {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        byte[] buf = new byte[65536];
        int n;
        while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
        return b.toByteArray();
    }
}
